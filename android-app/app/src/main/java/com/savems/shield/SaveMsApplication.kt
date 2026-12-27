package com.savems.shield

import android.app.Application
import com.savems.shield.data.AllowlistEntity
import com.savems.shield.data.LocalDatabase
import com.savems.shield.data.ProtectionPreferences
import com.savems.shield.engine.DecisionEngine
import com.savems.shield.engine.OnDeviceRuleEngine
import com.savems.shield.engine.OnDeviceTfIdfClassifier
import com.savems.shield.engine.PopupAlertModel
import com.savems.shield.network.DomainReputationClient
import com.savems.shield.overlay.MiniPopupOverlayManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class SaveMsApplication : Application() {

    val applicationScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val database: LocalDatabase by lazy { LocalDatabase.getInstance(this) }
    val preferences: ProtectionPreferences by lazy { ProtectionPreferences(this) }
    val ruleEngine: OnDeviceRuleEngine by lazy { OnDeviceRuleEngine() }
    val tfidfClassifier: OnDeviceTfIdfClassifier by lazy { OnDeviceTfIdfClassifier.fromAssets(this) }
    val decisionEngine: DecisionEngine by lazy { DecisionEngine(database.allowlistDao()) }
    val reputationClient: DomainReputationClient by lazy {
        DomainReputationClient(baseUrlProvider = { preferences.current.reputationApiBaseUrl })
    }
    val overlayManager: MiniPopupOverlayManager by lazy {
        MiniPopupOverlayManager(
            context = this,
            onMarkSafe = { alert -> markAlertSafe(alert) }
        )
    }

    fun markAlertSafe(alert: PopupAlertModel) {
        applicationScope.launch {
            val allowlistDao = database.allowlistDao()
            val scanDao = database.scanRecordDao()

            val normalizedSender = AllowlistEntity.normalizeSender(alert.sender)
            if (normalizedSender.isNotBlank() && normalizedSender != "bilinmeyen gönderici") {
                allowlistDao.upsert(
                    AllowlistEntity(
                        entryType = AllowlistEntity.TYPE_SENDER,
                        value = normalizedSender,
                        displayLabel = alert.sender,
                        note = "Pop-up üzerinden güvenli işaretlendi (${alert.channelDisplayName})"
                    )
                )
            }

            alert.primaryDomain?.takeIf { it.isNotBlank() }?.let { domain ->
                val normalizedDomain = AllowlistEntity.normalizeDomain(domain)
                allowlistDao.upsert(
                    AllowlistEntity(
                        entryType = AllowlistEntity.TYPE_DOMAIN,
                        value = normalizedDomain,
                        displayLabel = normalizedDomain,
                        note = "Pop-up üzerinden güvenli işaretlendi"
                    )
                )
            }

            alert.scanId?.let { scanId ->
                scanDao.markSafeById(scanId)
            }
        }
    }
}
