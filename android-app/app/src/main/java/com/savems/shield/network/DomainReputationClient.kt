package com.savems.shield.network

import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.Locale
import java.util.concurrent.TimeUnit

@Serializable
private data class DomainOnlyReputationRequest(
    @SerialName("domains")
    val domains: List<String>,
    @SerialName("urls")
    val urls: List<String>,
    @SerialName("live_lookup")
    val liveLookup: Boolean = true
)

data class DomainReputationDetail(
    val domain: String,
    val originalUrl: String?,
    val finalUrl: String?,
    val redirectChain: List<String>,
    val domainAgeDays: Int?,
    val whoisSource: String,
    val registrar: String?,
    val threatIntelHit: Boolean,
    val threatIntelSource: String?,
    val riskScore: Int,
    val reasons: List<String>
)

data class ReputationResult(
    val invoked: Boolean,
    val reachable: Boolean,
    val latencyMs: Float,
    val score: Int,
    val domainsChecked: List<DomainReputationDetail>,
    val outboundBytes: Int = 0,
    val errorMessage: String? = null
) {
    fun topReasons(limit: Int = 3): List<String> {
        return domainsChecked
            .sortedByDescending { it.riskScore }
            .flatMap { it.reasons }
            .distinct()
            .take(limit)
    }

    companion object {
        fun skipped(): ReputationResult = ReputationResult(
            invoked = false,
            reachable = true,
            latencyMs = 0f,
            score = 0,
            domainsChecked = emptyList(),
            outboundBytes = 0
        )
    }
}

/**
 * Privacy-strict asynchronous Domain Reputation HTTP client.
 *
 * By type-system design, this client's public API accepts ONLY extracted `domains` and `urls`.
 * It is structurally impossible to pass message text, sender identity, phone numbers, or channel metadata.
 */
class DomainReputationClient(
    private val baseUrlProvider: () -> String,
    private val httpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(2500, TimeUnit.MILLISECONDS)
        .readTimeout(4500, TimeUnit.MILLISECONDS)
        .writeTimeout(2500, TimeUnit.MILLISECONDS)
        .callTimeout(5500, TimeUnit.MILLISECONDS)
        .build()
) {
    private val jsonSerializer = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()
    private val validDomainRegex = Regex("""^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$""")

    /**
     * Queries POST /api/reputation/domain strictly with extracted domains and sanitized URLs.
     */
    suspend fun checkReputation(
        domains: List<String>,
        urls: List<String>,
        liveLookup: Boolean = true
    ): ReputationResult = withContext(Dispatchers.IO) {
        val sanitizedDomains = domains
            .map { it.trim().lowercase(Locale.ROOT).removePrefix("www.").trimEnd('.') }
            .filter { validDomainRegex.matches(it) }
            .distinct()
            .take(5)

        val sanitizedUrls = urls
            .mapNotNull { sanitizeUrlForReputation(it) }
            .distinct()
            .take(5)

        if (sanitizedDomains.isEmpty() && sanitizedUrls.isEmpty()) {
            return@withContext ReputationResult.skipped()
        }

        val payload = DomainOnlyReputationRequest(
            domains = sanitizedDomains,
            urls = sanitizedUrls,
            liveLookup = liveLookup
        )
        val payloadJson = jsonSerializer.encodeToString(payload)
        val outboundBytes = payloadJson.toByteArray(Charsets.UTF_8).size
        val endpointUrl = "${baseUrlProvider().trimEnd('/')}/api/reputation/domain"

        val startNs = System.nanoTime()
        try {
            val request = Request.Builder()
                .url(endpointUrl)
                .header("Accept", "application/json")
                .header("X-SaveMS-Privacy", "domain-only")
                .post(payloadJson.toRequestBody(jsonMediaType))
                .build()

            httpClient.newCall(request).execute().use { response ->
                val elapsedMs = (System.nanoTime() - startNs) / 1_000_000f
                val bodyString = response.body?.string().orEmpty()

                if (!response.isSuccessful) {
                    Log.w(TAG, "Reputation API returned HTTP ${response.code}")
                    return@withContext ReputationResult(
                        invoked = true,
                        reachable = false,
                        latencyMs = elapsedMs,
                        score = 0,
                        domainsChecked = emptyList(),
                        outboundBytes = outboundBytes,
                        errorMessage = "HTTP ${response.code}"
                    )
                }

                parseReputationResponse(
                    rawBody = bodyString,
                    elapsedMs = elapsedMs,
                    outboundBytes = outboundBytes
                )
            }
        } catch (e: Exception) {
            val elapsedMs = (System.nanoTime() - startNs) / 1_000_000f
            Log.d(TAG, "Domain reputation API unreachable (continuing offline): ${e.message}")
            ReputationResult(
                invoked = true,
                reachable = false,
                latencyMs = elapsedMs,
                score = 0,
                domainsChecked = emptyList(),
                outboundBytes = outboundBytes,
                errorMessage = e.message ?: "Offline"
            )
        }
    }

    private fun parseReputationResponse(
        rawBody: String,
        elapsedMs: Float,
        outboundBytes: Int
    ): ReputationResult {
        val root = JSONObject(rawBody)
        val target = root.optJSONObject("reputation") ?: root

        val domainsArray = target.optJSONArray("domains_checked")
            ?: target.optJSONArray("results")
            ?: JSONArray()

        val details = mutableListOf<DomainReputationDetail>()
        for (i in 0 until domainsArray.length()) {
            val item = domainsArray.optJSONObject(i) ?: continue
            val domain = item.optString("domain", "").trim()
            if (domain.isBlank()) continue

            val redirectArr = item.optJSONArray("redirect_chain")
            val redirectChain = if (redirectArr != null) {
                List(redirectArr.length()) { idx -> redirectArr.optString(idx) }.filter { it.isNotBlank() }
            } else {
                emptyList()
            }

            val reasonsArr = item.optJSONArray("reasons")
            val reasons = if (reasonsArr != null) {
                List(reasonsArr.length()) { idx -> reasonsArr.optString(idx) }.filter { it.isNotBlank() }
            } else {
                emptyList()
            }

            val ageDays = if (item.has("domain_age_days") && !item.isNull("domain_age_days")) {
                item.optInt("domain_age_days")
            } else {
                null
            }

            details += DomainReputationDetail(
                domain = domain,
                originalUrl = item.optString("original_url", "").takeIf { it.isNotBlank() },
                finalUrl = item.optString("final_url", "").takeIf { it.isNotBlank() },
                redirectChain = redirectChain,
                domainAgeDays = ageDays,
                whoisSource = item.optString("whois_source", "offline_heuristic"),
                registrar = item.optString("registrar", "").takeIf { it.isNotBlank() && it != "null" },
                threatIntelHit = item.optBoolean("threat_intel_hit", false),
                threatIntelSource = item.optString("threat_intel_source", "").takeIf { it.isNotBlank() && it != "null" },
                riskScore = item.optInt("risk_score", 0).coerceIn(0, 100),
                reasons = reasons
            )
        }

        val aggregatedScore = when {
            target.has("score") -> target.optInt("score", 0)
            details.isNotEmpty() -> details.maxOf { it.riskScore }
            else -> 0
        }.coerceIn(0, 100)

        return ReputationResult(
            invoked = true,
            reachable = true,
            latencyMs = elapsedMs,
            score = aggregatedScore,
            domainsChecked = details,
            outboundBytes = outboundBytes
        )
    }

    private fun sanitizeUrlForReputation(rawUrl: String): String? {
        return try {
            val trimmed = rawUrl.trim()
            val withScheme = if (trimmed.startsWith("http://", true) || trimmed.startsWith("https://", true)) {
                trimmed
            } else {
                "https://$trimmed"
            }
            val uri = URI(withScheme)
            val host = uri.host?.lowercase(Locale.ROOT)?.trimEnd('.') ?: return null
            if (!validDomainRegex.matches(host)) return null
            val scheme = if (uri.scheme.equals("http", ignoreCase = true)) "http" else "https"
            val portPart = if (uri.port > 0 && uri.port != 80 && uri.port != 443) ":${uri.port}" else ""
            val path = uri.rawPath?.take(128).orEmpty()
            // Intentionally drop userInfo, query parameters, and fragments to avoid leaking tokens/PII
            "$scheme://$host$portPart$path"
        } catch (_: Exception) {
            null
        }
    }

    companion object {
        private const val TAG = "DomainReputationClient"
    }
}
