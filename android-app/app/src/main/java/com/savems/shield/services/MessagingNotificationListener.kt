package com.savems.shield.services

import android.Manifest
import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.ContactsContract
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.savems.shield.SaveMsApplication
import com.savems.shield.data.JsonListCodec
import com.savems.shield.data.ScanRecordEntity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

class MessagingNotificationListener : NotificationListenerService() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val recentMessageCache = ConcurrentHashMap<String, Long>()

    private val app: SaveMsApplication
        get() = application as SaveMsApplication

    override fun onListenerConnected() {
        super.onListenerConnected()
        isConnected = true
        Log.i(TAG, "SaveMS MessagingNotificationListener connected.")
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        isConnected = false
        Log.i(TAG, "SaveMS MessagingNotificationListener disconnected.")
    }

    override fun onDestroy() {
        isConnected = false
        serviceScope.cancel()
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        val packageName = sbn.packageName ?: return
        val channel = SUPPORTED_PACKAGES[packageName] ?: return

        val settings = app.preferences.current
        if (!settings.protectionEnabled) return

        val notification = sbn.notification ?: return
        // Skip ongoing status notifications and grouped summary headers
        val flags = notification.flags
        if ((flags and Notification.FLAG_GROUP_SUMMARY) != 0) return
        if ((flags and Notification.FLAG_ONGOING_EVENT) != 0) return

        val extracted = extractSenderAndText(notification) ?: return
        val (sender, messageText) = extracted

        if (isIgnoredSystemSummary(messageText)) return

        // Deduplicate rapid repeat notifications from stacked messaging updates
        val fingerprint = sha256Hex("$packageName|$sender|$messageText")
        if (isDuplicateRecent(fingerprint)) return

        serviceScope.launch {
            analyzeAndProtect(
                alertKey = fingerprint,
                channel = channel,
                sender = sender,
                messageText = messageText
            )
        }
    }

    private suspend fun analyzeAndProtect(
        alertKey: String,
        channel: String,
        sender: String,
        messageText: String
    ) {
        val pipelineStartNs = System.nanoTime()
        val settings = app.preferences.current

        // Strictly local on-device ContactsContract check (never leaves the phone)
        val isKnownContact = withContext(Dispatchers.IO) {
            isKnownLocalContact(sender)
        }

        // Layer 1 (<5ms) + Layer 2 (offline Dual TF-IDF)
        val ruleResult = app.ruleEngine.analyze(messageText)
        val nlpResult = app.tfidfClassifier.classify(messageText)

        val willQueryReputation = settings.enableLiveReputation &&
            ruleResult.extractedDomains.isNotEmpty()

        val initialDecision = app.decisionEngine.evaluate(
            alertKey = alertKey,
            scanId = null,
            channel = channel,
            sender = sender,
            ruleResult = ruleResult,
            nlpResult = nlpResult,
            reputationResult = null,
            isKnownContact = isKnownContact,
            settings = settings,
            reputationPending = willQueryReputation
        )

        val onDeviceLatencyMs = (System.nanoTime() - pipelineStartNs) / 1_000_000f

        val initialEntity = ScanRecordEntity(
            timestampMs = System.currentTimeMillis(),
            channel = channel,
            sender = sender,
            messageText = messageText,
            isKnownContact = isKnownContact,
            finalScore = initialDecision.finalScore,
            riskLevel = initialDecision.riskLevel.wireValue,
            action = initialDecision.action,
            ruleScore = ruleResult.score,
            nlpScore = nlpResult.score,
            reputationScore = null,
            summaryReasonsJson = JsonListCodec.encode(initialDecision.summaryReasons),
            detailedReasonsJson = JsonListCodec.encode(initialDecision.detailedReasons),
            extractedDomainsJson = JsonListCodec.encode(ruleResult.extractedDomains),
            extractedUrlsJson = JsonListCodec.encode(ruleResult.extractedUrls),
            isOtpRequest = ruleResult.isOtpRequest,
            otpExceptionTriggered = initialDecision.otpExceptionTriggered,
            contactOffsetApplied = initialDecision.contactOffsetApplied,
            allowlisted = initialDecision.allowlisted,
            markedSafeByUser = false,
            onDeviceLatencyMs = onDeviceLatencyMs,
            totalLatencyMs = onDeviceLatencyMs,
            reputationChecked = false
        )

        val savedScanId = withContext(Dispatchers.IO) {
            app.database.scanRecordDao().insert(initialEntity)
        }

        // Trigger immediate non-blocking Mini Pop-up if on-device score >= threshold (default 40)
        val initialPopup = initialDecision.popupModel?.copy(scanId = savedScanId)
        val popupAlreadyShown = if (initialDecision.shouldShowPopup && initialPopup != null) {
            app.overlayManager.showOrUpdate(initialPopup)
            true
        } else {
            false
        }

        // Layer 3 (Async): Query DomainReputationClient strictly with extracted domain(s) & URL(s)
        if (willQueryReputation && !initialDecision.allowlisted) {
            val reputationResult = app.reputationClient.checkReputation(
                domains = ruleResult.extractedDomains,
                urls = ruleResult.extractedUrls,
                liveLookup = true
            )

            val updatedDecision = app.decisionEngine.evaluate(
                alertKey = alertKey,
                scanId = savedScanId,
                channel = channel,
                sender = sender,
                ruleResult = ruleResult,
                nlpResult = nlpResult,
                reputationResult = reputationResult,
                isKnownContact = isKnownContact,
                settings = settings,
                reputationPending = false
            )

            val totalLatencyMs = (System.nanoTime() - pipelineStartNs) / 1_000_000f

            val updatedEntity = initialEntity.copy(
                id = savedScanId,
                finalScore = updatedDecision.finalScore,
                riskLevel = updatedDecision.riskLevel.wireValue,
                action = updatedDecision.action,
                reputationScore = if (reputationResult.reachable) reputationResult.score else null,
                summaryReasonsJson = JsonListCodec.encode(updatedDecision.summaryReasons),
                detailedReasonsJson = JsonListCodec.encode(updatedDecision.detailedReasons),
                otpExceptionTriggered = updatedDecision.otpExceptionTriggered,
                contactOffsetApplied = updatedDecision.contactOffsetApplied,
                totalLatencyMs = totalLatencyMs,
                reputationChecked = reputationResult.reachable
            )

            withContext(Dispatchers.IO) {
                app.database.scanRecordDao().update(updatedEntity)
            }

            // Show or live-update the overlay with domain reputation findings
            val updatedPopup = updatedDecision.popupModel?.copy(scanId = savedScanId)
            if (updatedDecision.shouldShowPopup && updatedPopup != null) {
                app.overlayManager.showOrUpdate(updatedPopup)
            } else if (popupAlreadyShown && initialPopup != null) {
                // Remove "sorgulanıyor..." indicator if overlay is still on screen
                app.overlayManager.showOrUpdate(initialPopup.copy(reputationPending = false))
            }
        }
    }

    private fun extractSenderAndText(notification: Notification): Pair<String, String>? {
        val extras = notification.extras ?: return null

        // Prefer MessagingStyle latest message if present (accurate for WhatsApp/SMS stacks)
        val messagingStyle = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(notification)
        val latestStyleMessage = messagingStyle?.messages?.lastOrNull()
        if (latestStyleMessage != null) {
            val msgText = latestStyleMessage.text?.toString()?.trim().orEmpty()
            val msgSender = latestStyleMessage.person?.name?.toString()?.trim()
                ?: extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim()
                ?: "Bilinmeyen Gönderici"
            if (msgText.isNotBlank()) {
                return msgSender to msgText
            }
        }

        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim().orEmpty()
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()

        val resolvedText = when {
            bigText.isNotBlank() -> bigText
            text.isNotBlank() -> text
            else -> return null
        }

        val resolvedSender = title.ifBlank { "Bilinmeyen Gönderici" }
        return resolvedSender to resolvedText
    }

    private fun isIgnoredSystemSummary(text: String): Boolean {
        val lower = text.trim().lowercase()
        if (lower.length < 3) return true
        return IGNORED_SNIPPETS.any { lower.startsWith(it) || lower == it }
    }

    private fun isDuplicateRecent(fingerprint: String): Boolean {
        val now = System.currentTimeMillis()
        // Periodic cleanup of expired entries
        if (recentMessageCache.size > MAX_CACHE_SIZE) {
            val iterator = recentMessageCache.entries.iterator()
            while (iterator.hasNext()) {
                val entry = iterator.next()
                if (now - entry.value > DEDUP_WINDOW_MS) {
                    iterator.remove()
                }
            }
        }
        val previous = recentMessageCache.put(fingerprint, now)
        return previous != null && (now - previous) < DEDUP_WINDOW_MS
    }

    /**
     * Local-only lookup against Android ContactsContract.
     * Contact data is never serialized, logged externally, or transmitted over the network.
     */
    private fun isKnownLocalContact(sender: String): Boolean {
        if (sender.isBlank() || sender == "Bilinmeyen Gönderici") return false
        val hasPermission = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.READ_CONTACTS
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasPermission) return false

        val cleanSender = sender.substringAfter(':').trim()
        val digits = cleanSender.filter { it.isDigit() }

        return try {
            if (digits.length >= 7) {
                val lookupUri = Uri.withAppendedPath(
                    ContactsContract.PhoneLookup.CONTENT_FILTER_URI,
                    Uri.encode(cleanSender)
                )
                contentResolver.query(
                    lookupUri,
                    arrayOf(ContactsContract.PhoneLookup._ID),
                    null,
                    null,
                    null
                )?.use { cursor ->
                    cursor.moveToFirst()
                } ?: false
            } else {
                contentResolver.query(
                    ContactsContract.Contacts.CONTENT_URI,
                    arrayOf(ContactsContract.Contacts._ID),
                    "${ContactsContract.Contacts.DISPLAY_NAME_PRIMARY} = ? COLLATE NOCASE",
                    arrayOf(cleanSender),
                    null
                )?.use { cursor ->
                    cursor.moveToFirst()
                } ?: false
            }
        } catch (e: Exception) {
            Log.d(TAG, "Local ContactsContract query skipped: ${e.message}")
            false
        }
    }

    private fun sha256Hex(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    companion object {
        private const val TAG = "SaveMsNotifListener"
        private const val DEDUP_WINDOW_MS = 15_000L
        private const val MAX_CACHE_SIZE = 200

        @Volatile
        var isConnected: Boolean = false
            private set

        val SUPPORTED_PACKAGES: Map<String, String> = mapOf(
            "com.whatsapp" to "whatsapp",
            "com.whatsapp.w4b" to "whatsapp",
            "org.telegram.messenger" to "telegram",
            "com.instagram.android" to "instagram",
            "com.google.android.apps.messaging" to "sms",
            "com.samsung.android.messaging" to "sms",
            "com.android.mms" to "sms"
        )

        private val IGNORED_SNIPPETS = listOf(
            "checking for new messages",
            "yeni mesajlar kontrol ediliyor",
            "whatsapp web",
            "bağlı cihaz",
            "incoming voice call",
            "gelen sesli arama",
            "cevapsız arama",
            "missed voice call"
        )

        fun isNotificationAccessEnabled(context: Context): Boolean {
            val enabledListeners = Settings.Secure.getString(
                context.contentResolver,
                "enabled_notification_listeners"
            ).orEmpty()
            val expectedComponent = ComponentName(context, MessagingNotificationListener::class.java)
            return enabledListeners.split(':').any { raw ->
                val component = ComponentName.unflattenFromString(raw)
                component == expectedComponent || raw.contains(context.packageName)
            }
        }
    }
}
