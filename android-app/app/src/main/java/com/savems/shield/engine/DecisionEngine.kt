package com.savems.shield.engine

import com.savems.shield.data.AllowlistDao
import com.savems.shield.data.AllowlistEntity
import com.savems.shield.data.ProtectionSettings
import com.savems.shield.network.ReputationResult
import kotlin.math.max
import kotlin.math.roundToInt

enum class RiskLevel(val wireValue: String) {
    SAFE("safe"),
    SUSPICIOUS("suspicious"),
    HIGH("high");

    companion object {
        fun fromWire(value: String): RiskLevel = when (value.lowercase()) {
            "high" -> HIGH
            "suspicious" -> SUSPICIOUS
            else -> SAFE
        }
    }
}

data class PopupAlertModel(
    val alertKey: String,
    val scanId: Long?,
    val severity: RiskLevel,
    val score: Int,
    val channel: String,
    val channelDisplayName: String,
    val sender: String,
    val primaryDomain: String?,
    val title: String,
    val subtitle: String,
    val detailedReasons: List<String>,
    val autoDismissMs: Long,
    val reputationPending: Boolean = false
)

data class DecisionResult(
    val finalScore: Int,
    val riskLevel: RiskLevel,
    val action: String, // "popup_high" | "popup_suspicious" | "silent"
    val summaryReasons: List<String>,
    val detailedReasons: List<String>,
    val allowlisted: Boolean,
    val otpExceptionTriggered: Boolean,
    val contactOffsetApplied: Int,
    val popupModel: PopupAlertModel?
) {
    val shouldShowPopup: Boolean
        get() = popupModel != null && riskLevel != RiskLevel.SAFE && !allowlisted
}

class DecisionEngine(
    private val allowlistDao: AllowlistDao
) {
    suspend fun evaluate(
        alertKey: String,
        scanId: Long?,
        channel: String,
        sender: String,
        ruleResult: RuleAnalysisResult,
        nlpResult: TfIdfResult,
        reputationResult: ReputationResult?,
        isKnownContact: Boolean,
        settings: ProtectionSettings,
        reputationPending: Boolean = false
    ): DecisionResult {
        val normalizedSender = AllowlistEntity.normalizeSender(sender)
        val senderAllowlisted = normalizedSender.isNotBlank() &&
            allowlistDao.isSenderAllowlisted(normalizedSender)

        val allowlistedDomains = if (ruleResult.extractedDomains.isNotEmpty()) {
            allowlistDao.getAllAllowlistedDomains().toSet()
        } else {
            emptySet()
        }
        val allDomainsAllowlisted = ruleResult.extractedDomains.isNotEmpty() &&
            ruleResult.extractedDomains.all { domain ->
                val clean = AllowlistEntity.normalizeDomain(domain)
                allowlistedDomains.any { allowed -> clean == allowed || clean.endsWith(".$allowed") }
            }

        // Allowlist bypasses warning (user explicitly trusted this sender or domain)
        if (senderAllowlisted || (allDomainsAllowlisted && !ruleResult.isOtpRequest)) {
            val allowReason = if (senderAllowlisted) {
                "Gönderici yerel beyaz listede"
            } else {
                "Alan adı yerel beyaz listede"
            }
            return DecisionResult(
                finalScore = 0,
                riskLevel = RiskLevel.SAFE,
                action = "silent",
                summaryReasons = listOf(allowReason),
                detailedReasons = listOf(allowReason),
                allowlisted = true,
                otpExceptionTriggered = false,
                contactOffsetApplied = 0,
                popupModel = null
            )
        }

        val ruleScore = ruleResult.score.coerceIn(0, 100)
        val nlpScore = nlpResult.score.coerceIn(0, 100)
        val hasValidReputation = reputationResult != null &&
            reputationResult.invoked &&
            reputationResult.reachable &&
            reputationResult.domainsChecked.isNotEmpty()

        var fusedScore = if (hasValidReputation) {
            val repScore = reputationResult!!.score.coerceIn(0, 100)
            var blended = (0.38 * ruleScore + 0.30 * nlpScore + 0.32 * repScore).roundToInt()

            val threatHit = reputationResult.domainsChecked.any { it.threatIntelHit }
            val veryNewDomain = reputationResult.domainsChecked.any {
                it.domainAgeDays != null && it.domainAgeDays <= 14
            }
            if (threatHit) {
                blended = max(blended, 88)
            } else if (veryNewDomain && (ruleScore >= 25 || nlpScore >= 45)) {
                blended = max(blended, 78)
            }
            blended = max(blended, (max(ruleScore, repScore) * 0.88).roundToInt())
            blended
        } else {
            if (nlpResult.isModelLoaded) {
                val weighted = (0.55 * ruleScore + 0.45 * nlpScore).roundToInt()
                val peakBoost = (max(ruleScore, nlpScore) * 0.85).roundToInt()
                max(weighted, peakBoost)
            } else {
                ruleScore
            }
        }

        // Hard floor for explicit OTP/verification code theft attempts
        if (ruleResult.isOtpRequest) {
            fusedScore = max(fusedScore, 76)
        }

        // Known-contact threshold offset — EXCEPT when OTP theft is detected
        var otpExceptionTriggered = false
        var contactOffsetApplied = 0
        if (isKnownContact) {
            if (ruleResult.isOtpRequest) {
                otpExceptionTriggered = true
                contactOffsetApplied = 0
            } else {
                contactOffsetApplied = settings.contactTrustOffset
                fusedScore = (fusedScore - contactOffsetApplied).coerceAtLeast(0)
            }
        }

        val finalScore = fusedScore.coerceIn(0, 100)
        val riskLevel = when {
            finalScore >= settings.highThreshold -> RiskLevel.HIGH
            finalScore >= settings.suspiciousThreshold -> RiskLevel.SUSPICIOUS
            else -> RiskLevel.SAFE
        }
        val action = when (riskLevel) {
            RiskLevel.HIGH -> "popup_high"
            RiskLevel.SUSPICIOUS -> "popup_suspicious"
            RiskLevel.SAFE -> "silent"
        }

        val summaryReasons = buildSummaryReasons(
            ruleResult = ruleResult,
            nlpResult = nlpResult,
            reputationResult = reputationResult,
            otpExceptionTriggered = otpExceptionTriggered
        )
        val detailedReasons = buildDetailedReasons(
            ruleResult = ruleResult,
            nlpResult = nlpResult,
            reputationResult = reputationResult,
            otpExceptionTriggered = otpExceptionTriggered,
            contactOffsetApplied = contactOffsetApplied
        )

        val popupModel = if (riskLevel != RiskLevel.SAFE) {
            val title = when (riskLevel) {
                RiskLevel.HIGH -> "YÜKSEK RİSK (%$finalScore)"
                RiskLevel.SUSPICIOUS -> "ŞÜPHELİ MESAJ (%$finalScore)"
                RiskLevel.SAFE -> "GÜVENLİ (%$finalScore)"
            }
            val subtitleReasons = summaryReasons.take(2).joinToString(" + ").ifBlank {
                "Şüpheli mesaj kalıbı tespit edildi"
            }
            PopupAlertModel(
                alertKey = alertKey,
                scanId = scanId,
                severity = riskLevel,
                score = finalScore,
                channel = channel,
                channelDisplayName = formatChannelName(channel),
                sender = sender.ifBlank { "Bilinmeyen Gönderici" },
                primaryDomain = ruleResult.extractedDomains.firstOrNull(),
                title = title,
                subtitle = subtitleReasons,
                detailedReasons = detailedReasons,
                autoDismissMs = settings.autoDismissMs,
                reputationPending = reputationPending
            )
        } else {
            null
        }

        return DecisionResult(
            finalScore = finalScore,
            riskLevel = riskLevel,
            action = action,
            summaryReasons = summaryReasons,
            detailedReasons = detailedReasons,
            allowlisted = false,
            otpExceptionTriggered = otpExceptionTriggered,
            contactOffsetApplied = contactOffsetApplied,
            popupModel = popupModel
        )
    }

    private fun buildSummaryReasons(
        ruleResult: RuleAnalysisResult,
        nlpResult: TfIdfResult,
        reputationResult: ReputationResult?,
        otpExceptionTriggered: Boolean
    ): List<String> {
        val reasons = LinkedHashSet<String>()

        if (otpExceptionTriggered) {
            reasons.add("Rehberden OTP/kod talebi")
        }

        reputationResult?.takeIf { it.invoked && it.reachable }?.domainsChecked?.forEach { detail ->
            if (detail.threatIntelHit) {
                reasons.add("Kara liste / tehdit istihbaratı eşleşmesi")
            }
            if (detail.domainAgeDays != null && detail.domainAgeDays <= 14) {
                reasons.add("Yeni alan adı (${detail.domainAgeDays} günlük)")
            }
            detail.reasons.firstOrNull()?.let { reasons.add(it) }
        }

        ruleResult.signals.take(3).forEach { signal ->
            reasons.add(signal.label)
        }

        if (nlpResult.isModelLoaded && nlpResult.score >= 55) {
            val topRiskToken = nlpResult.topContributors.firstOrNull { it.direction == "risk" }?.token
            if (topRiskToken != null) {
                reasons.add("NLP sosyal mühendislik skoru (%${nlpResult.score}: \"$topRiskToken\")")
            } else {
                reasons.add("Türkçe NLP phishing tespiti (%${nlpResult.score})")
            }
        }

        return reasons.take(4).toList()
    }

    private fun buildDetailedReasons(
        ruleResult: RuleAnalysisResult,
        nlpResult: TfIdfResult,
        reputationResult: ReputationResult?,
        otpExceptionTriggered: Boolean,
        contactOffsetApplied: Int
    ): List<String> {
        val details = mutableListOf<String>()

        if (otpExceptionTriggered) {
            details += "KRİTİK İSTİSNA: Gönderici rehberinizde kayıtlı olsa bile doğrulama kodu (OTP) talep ettiği için koruma eşiği düşürülmedi."
        }

        reputationResult?.takeIf { it.invoked && it.reachable }?.domainsChecked?.forEach { domainInfo ->
            if (domainInfo.threatIntelHit) {
                val src = domainInfo.threatIntelSource ?: "Tehdit İstihbaratı"
                details += "Alan Adı Kara Liste (${domainInfo.domain}): $src veritabanında zararlı olarak işaretli."
            }
            if (domainInfo.domainAgeDays != null && domainInfo.domainAgeDays <= 30) {
                details += "Yeni Kayıtlı Alan Adı (${domainInfo.domain}): Yalnızca ${domainInfo.domainAgeDays} gün önce açılmış (${domainInfo.whoisSource})."
            }
            if (domainInfo.redirectChain.size > 1 && domainInfo.finalUrl != null) {
                details += "Yönlendirme Zinciri: ${domainInfo.redirectChain.size} adım -> ${domainInfo.finalUrl}"
            }
            domainInfo.reasons.forEach { reason ->
                val line = "İtibar Servisi (${domainInfo.domain}): $reason"
                if (line !in details) details += line
            }
        }

        ruleResult.signals.forEach { signal ->
            details += "${signal.label}: ${signal.detail} [Eşleşme: \"${signal.matchedText}\"]"
        }

        if (nlpResult.isModelLoaded && nlpResult.score >= 40) {
            val riskTokens = nlpResult.topContributors
                .filter { it.direction == "risk" }
                .take(4)
                .joinToString(", ") { "\"${it.token}\"" }
            val tokenSuffix = if (riskTokens.isNotBlank()) " — öne çıkan ifadeler: $riskTokens" else ""
            details += "Cihaz İçi Türkçe NLP Modeli: %${nlpResult.score} phishing olasılığı$tokenSuffix"
        }

        if (contactOffsetApplied > 0) {
            details += "Rehber Güven Dengesi: Kayıtlı kişi olduğu için -$contactOffsetApplied puan yanlış alarm indirimi uygulandı."
        }

        return details.distinct()
    }

    companion object {
        fun formatChannelName(channel: String): String = when (channel.lowercase()) {
            "whatsapp" -> "WhatsApp"
            "telegram" -> "Telegram"
            "instagram" -> "Instagram"
            "sms" -> "SMS"
            else -> channel.replaceFirstChar { it.uppercase() }
        }
    }
}
