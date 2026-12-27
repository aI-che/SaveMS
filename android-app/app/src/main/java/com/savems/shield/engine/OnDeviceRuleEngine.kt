package com.savems.shield.engine

import java.util.Locale
import kotlin.math.min

data class RuleSignal(
    val code: String,
    val category: String, // "url" | "urgency" | "otp" | "financial" | "social_engineering" | "credential"
    val severity: String, // "high" | "medium" | "low"
    val weight: Int,
    val label: String,
    val detail: String,
    val matchedText: String
)

data class HighlightedSpan(
    val start: Int,
    val end: Int,
    val text: String,
    val category: String,
    val severity: String,
    val label: String
)

data class RuleAnalysisResult(
    val score: Int,
    val latencyMs: Float,
    val signals: List<RuleSignal>,
    val extractedUrls: List<String>,
    val extractedDomains: List<String>,
    val highlightedSpans: List<HighlightedSpan>,
    val isOtpRequest: Boolean
)

class OnDeviceRuleEngine {

    private data class PatternRule(
        val code: String,
        val category: String,
        val severity: String,
        val weight: Int,
        val label: String,
        val detail: String,
        val regex: Regex
    )

    private data class ProtectedBrand(
        val displayName: String,
        val keywords: List<String>,
        val officialDomains: Set<String>
    )

    private val trLocale = Locale("tr", "TR")

    // URL extraction: full http(s), www., or bare domain with path/risky TLD
    private val fullUrlRegex = Regex(
        """(?i)\b((?:https?://|www\.)[^\s<>"'()\[\]{}]+)"""
    )
    private val bareDomainRegex = Regex(
        """(?i)(?<![@\w.-])\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:xyz|top|site|click|vip|shop|online|icu|buzz|work|tk|ml|ga|cf|gq|loan|club|pro|live|store|link|cc|pw|ru|com|net|org|co|io|me|tr|gov\.tr|com\.tr|ly|im|gd|at|gy|gg)(?:/[^\s<>"'()\[\]{}]*)?)\b"""
    )

    private val ipHostRegex = Regex("""^\d{1,3}(\.\d{1,3}){3}$""")

    private val riskyTlds = setOf(
        "xyz", "top", "site", "click", "vip", "shop", "online", "icu", "buzz",
        "work", "tk", "ml", "ga", "cf", "gq", "loan", "club", "info", "pro",
        "live", "store", "link", "cc", "pw", "ru", "cn", "monster", "quest", "sbs", "cfd"
    )

    private val urlShorteners = setOf(
        "bit.ly", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly",
        "rebrand.ly", "cutt.ly", "shorturl.at", "rb.gy", "lnkd.in", "t.ly",
        "s.id", "tiny.cc", "short.io", "kisa.link", "l24.im", "bit.do", "v.gd"
    )

    private val protectedBrands = listOf(
        ProtectedBrand("e-Devlet", listOf("edevlet", "e-devlet", "turkiyegov", "turkiye-gov"), setOf("turkiye.gov.tr", "giris.turkiye.gov.tr")),
        ProtectedBrand("PTT", listOf("ptt", "pttkargo", "pttbank", "pttodeme"), setOf("ptt.gov.tr", "pttavm.com", "gonderitakip.ptt.gov.tr")),
        ProtectedBrand("Ziraat Bankası", listOf("ziraat", "ziraatbank", "ziraatmobil"), setOf("ziraatbank.com.tr")),
        ProtectedBrand("Garanti BBVA", listOf("garanti", "garantibbva"), setOf("garantibbva.com.tr")),
        ProtectedBrand("İş Bankası", listOf("isbank", "isbankasi", "isbankas"), setOf("isbank.com.tr")),
        ProtectedBrand("Akbank", listOf("akbank", "axess"), setOf("akbank.com")),
        ProtectedBrand("Yapı Kredi", listOf("yapikredi", "worldcard"), setOf("yapikredi.com.tr")),
        ProtectedBrand("VakıfBank", listOf("vakifbank"), setOf("vakifbank.com.tr")),
        ProtectedBrand("Halkbank", listOf("halkbank"), setOf("halkbank.com.tr")),
        ProtectedBrand("QNB Finansbank", listOf("qnbfinansbank", "finansbank", "enpara"), setOf("qnbfinansbank.com", "qnb.com.tr", "enpara.com")),
        ProtectedBrand("DenizBank", listOf("denizbank"), setOf("denizbank.com")),
        ProtectedBrand("Papara", listOf("papara"), setOf("papara.com")),
        ProtectedBrand("Yurtiçi Kargo", listOf("yurtici", "yurticikargo"), setOf("yurticikargo.com")),
        ProtectedBrand("Aras Kargo", listOf("araskargo"), setOf("araskargo.com.tr")),
        ProtectedBrand("MNG Kargo", listOf("mngkargo"), setOf("mngkargo.com.tr")),
        ProtectedBrand("Sürat Kargo", listOf("suratkargo"), setOf("suratkargo.com.tr")),
        ProtectedBrand("HepsiJET", listOf("hepsijet", "hepsiburada"), setOf("hepsijet.com", "hepsiburada.com")),
        ProtectedBrand("Trendyol", listOf("trendyol"), setOf("trendyol.com", "ty.gl")),
        ProtectedBrand("Turkcell", listOf("turkcell", "paycell"), setOf("turkcell.com.tr", "paycell.com.tr")),
        ProtectedBrand("Vodafone", listOf("vodafone"), setOf("vodafone.com.tr", "vodafone.com")),
        ProtectedBrand("Türk Telekom", listOf("turktelekom", "ttnet"), setOf("turktelekom.com.tr")),
        ProtectedBrand("HGS / KGM", listOf("hgsodeme", "hgsborc", "hgsmusteri"), setOf("hgsmusteri.ptt.gov.tr", "kgm.gov.tr")),
        ProtectedBrand("GİB / Vergi", listOf("gibgov", "vergi-iade", "vergiiade", "ivdgib"), setOf("gib.gov.tr", "ivd.gib.gov.tr", "dijital.gib.gov.tr")),
        ProtectedBrand("UYAP / Adalet", listOf("uyap", "adaletgov"), setOf("uyap.gov.tr", "adalet.gov.tr")),
        ProtectedBrand("WhatsApp", listOf("whatsapp"), setOf("whatsapp.com", "wa.me")),
        ProtectedBrand("Instagram", listOf("instagram"), setOf("instagram.com")),
        ProtectedBrand("Telegram", listOf("telegram"), setOf("telegram.org", "t.me")),
        ProtectedBrand("Netflix", listOf("netflix"), setOf("netflix.com")),
        ProtectedBrand("Apple", listOf("icloud", "appleid"), setOf("apple.com", "icloud.com")),
        ProtectedBrand("Sahibinden", listOf("sahibinden", "paramguvende"), setOf("sahibinden.com"))
    )

    private val otpRules = listOf(
        PatternRule(
            code = "OTP_THEFT_TR",
            category = "otp",
            severity = "high",
            weight = 48,
            label = "Doğrulama kodu (OTP) talebi",
            detail = "Mesajda SMS/doğrulama kodunuzu paylaşmanız isteniyor; hesabı ele geçirilmiş bir tanıdıktan geliyor olabilir.",
            regex = Regex(
                """(?i)(?:do[gğ]rulama|onay|g[uü]venlik|sms|giri[sş]|tek\s+kullan[ıi]ml[ıi]k|6\s*haneli)\s*(?:kodu|kodunu|kod|şifresi|sifresi|pin).{0,45}(?:at|atar\s*m[ıi]s[ıi]n|g[oö]nder|yolla|yaz|payla[sş]|ilet|s[oö]yle|ver|geldi\s*mi)|(?:yanl[ıi][sş]l[ıi]kla|sehven|yanl[ıi][sş]).{0,40}(?:kod|şifre|sifre|do[gğ]rulama|onay).{0,35}(?:gitti|geldi|g[oö]nderildi|at|yolla)"""
            )
        ),
        PatternRule(
            code = "OTP_THEFT_EN",
            category = "otp",
            severity = "high",
            weight = 48,
            label = "OTP / verification code request",
            detail = "The message asks you to forward or share a one-time verification code.",
            regex = Regex(
                """(?i)(?:verification|security|login|6[- ]?digit|sms|otp)\s*code.{0,45}(?:send|forward|share|tell|give|accidentally|mistake)|(?:accidentally|mistakenly)\s+sent.{0,30}(?:code|otp|pin)"""
            )
        ),
        PatternRule(
            code = "OTP_SHORT_REQUEST",
            category = "otp",
            severity = "high",
            weight = 42,
            label = "Şüpheli kod isteme kalıbı",
            detail = "Telefonunuza gelen bir kodun acilen iletilmesi isteniyor.",
            regex = Regex(
                """(?i)(?:sana|telefonuna|numarana)\s+(?:gelen\s+)?(?:kodu|kod|sms)\s*(?:hemen|acil)?\s*(?:atar\s*m[ıi]s[ıi]n|g[oö]nderir\s*misin|yazar\s*m[ıi]s[ıi]n|yolla|at)"""
            )
        )
    )

    private val patternRules = listOf(
        // Urgency & legal fear (Turkish)
        PatternRule(
            code = "LEGAL_FEAR_TR",
            category = "urgency",
            severity = "high",
            weight = 34,
            label = "Hukuki / icra tehdit dili",
            detail = "İcra, haciz, dava veya uzlaşma tehdidi ile panik oluşturmaya çalışıyor.",
            regex = Regex(
                """(?i)\b(?:icra\s*takib[ıi]|haciz\s*i[sş]lem|ceza\s*dosya|uzla[sş]ma\s*dosya|hakk[ıi]n[ıi]zda\s*(?:dava|soru[sş]turma|icra)|adli\s*i[sş]lem|yasal\s*takip|son\s*ihbar|hukuk\s*b[uü]rosu)\b"""
            )
        ),
        PatternRule(
            code = "ACCOUNT_SUSPENSION_TR",
            category = "urgency",
            severity = "high",
            weight = 30,
            label = "Hesap kapatma / bloke uyarısı",
            detail = "Hesabınızın askıya alınacağı veya bloke edileceği tehdidiyle acil işlem istiyor.",
            regex = Regex(
                """(?i)(?:hesab[ıi]n[ıi]z|kart[ıi]n[ıi]z|hatt[ıi]n[ıi]z|eri[sş]iminiz).{0,35}(?:ask[ıi]ya|bloke|kapat[ıi]lacak|k[ıi]s[ıi]tland[ıi]|donduruldu|iptal\s*edilecek)|(?:ask[ıi]ya\s*al[ıi]nd[ıi]|bloke\s*edildi|kapat[ıi]lacakt[ıi]r)"""
            )
        ),
        PatternRule(
            code = "CARGO_LURE_TR",
            category = "social_engineering",
            severity = "medium",
            weight = 26,
            label = "Sahte kargo / adres eksik kalıbı",
            detail = "Kargo teslimatı, eksik adres veya gümrük ücreti bahanesiyle linke yönlendirme.",
            regex = Regex(
                """(?i)(?:adres(?:iniz)?\s*eksik|eksik\s*adres|teslim\s*edilemedi|kargonuz\s*(?:beklemede|iade|g[uü]mr[uü]kte|teslim)|g[uü]mr[uü]k\s*(?:vergisi|[uü]creti|bedeli)|paketiniz\s*(?:da[gğ][ıi]t[ıi]ma|bekletiliyor))"""
            )
        ),
        PatternRule(
            code = "URGENCY_DEADLINE_TR",
            category = "urgency",
            severity = "medium",
            weight = 20,
            label = "Aciliyet / süre baskısı",
            detail = "Kısa süre içinde (ör. 24 saat, bugün son) işlem yapmanız için baskı kuruyor.",
            regex = Regex(
                """(?i)\b(?:24\s*saat\s*i[cç]inde|bug[uü]n\s*son|son\s*g[uü]n|hemen\s*(?:t[ıi]kla|g[uü]ncelle|onayla|[oö]de|do[gğ]rula)|acil\s*(?:i[sş]lem|onay|[oö]deme|g[uü]ncelleme)|gecikmeden|vakit\s*kaybetmeden)\b"""
            )
        ),
        PatternRule(
            code = "FINANCIAL_LURE_TR",
            category = "financial",
            severity = "medium",
            weight = 24,
            label = "Finansal vaat / iade / borç kalıbı",
            detail = "Vergi iadesi, HGS borcu, çekiliş ödülü veya kredi/IBAN talebi içeriyor.",
            regex = Regex(
                """(?i)(?:vergi\s*iade|aidat\s*iade|hgs\s*(?:bor[cç]|ge[cç]i[sş]|ceza)|[cç]ekili[sş].{0,20}kazand|[oö]d[uü]l\s*kazand|hediye\s*[cç]eki|bedava\s*(?:internet|bakiye|bonus)|[uü]cretsiz\s*kredi|faizsiz\s*kredi|iban.{0,25}(?:at|g[oö]nder|havale|acil))"""
            )
        ),
        PatternRule(
            code = "CREDENTIAL_HARVEST_TR",
            category = "credential",
            severity = "high",
            weight = 28,
            label = "Kimlik / kart bilgisi talebi",
            detail = "Şifre, kart bilgisi, CVV veya e-Devlet girişi doğrulaması talep ediyor.",
            regex = Regex(
                """(?i)(?:kart\s*bilgi|şifrenizi\s*(?:g[uü]ncelle|gir|do[gğ]rula)|sifrenizi\s*(?:guncelle|gir|dogrula)|tc\s*kimlik.{0,20}(?:gir|do[gğ]rula)|cvv|mobil\s*bankac[ıi]l[ıi]k\s*(?:giri[sş]|do[gğ]rula)|bilgilerinizi\s*g[uü]ncelleyin)"""
            )
        ),
        PatternRule(
            code = "SOCIAL_ENGINEERING_IMPERSONATION_TR",
            category = "social_engineering",
            severity = "medium",
            weight = 24,
            label = "Acil para / tanıdık taklidi",
            detail = "Hesabı ele geçirilmiş bir yakın gibi acil para veya borç talep ediyor.",
            regex = Regex(
                """(?i)(?:m[uü]sait\s*misin.{0,40}(?:para|iban|havale|eft|bor[cç]|tl)|acil\s*(?:para|laz[ıi]m|bor[cç]|havale|eft)|ak[sş]am\s*geri\s*(?:atar[ıi]m|g[oö]nderirim|[oö]derim)|numaram\s*de[gğ]i[sş]ti.{0,30}(?:para|yard[ıi]m|iban))"""
            )
        ),
        // English phishing patterns
        PatternRule(
            code = "URGENCY_EN",
            category = "urgency",
            severity = "medium",
            weight = 24,
            label = "İngilizce aciliyet / hesap uyarısı",
            detail = "İngilizce acil hesap doğrulama veya askıya alma tehdidi içeriyor.",
            regex = Regex(
                """(?i)\b(?:account\s*(?:has\s*been\s*)?(?:suspended|locked|restricted|compromised)|verify\s*(?:your\s*)?(?:account|identity)\s*(?:now|immediately)|within\s*24\s*hours|unusual\s*activity|click\s*(?:here|the\s*link)\s*(?:immediately|now)|action\s*required)\b"""
            )
        ),
        PatternRule(
            code = "PRIZE_DELIVERY_EN",
            category = "financial",
            severity = "medium",
            weight = 24,
            label = "İngilizce ödül / kargo tuzağı",
            detail = "İngilizce sahte ödül, para transferi veya paket teslimat kalıbı.",
            regex = Regex(
                """(?i)\b(?:congratulations.{0,25}(?:won|winner|prize)|claim\s*your\s*(?:prize|reward|refund)|parcel\s*(?:on\s*hold|could\s*not\s*be\s*delivered)|customs\s*fee|update\s*delivery\s*address)\b"""
            )
        ),
        PatternRule(
            code = "CLICK_CTA_TR",
            category = "social_engineering",
            severity = "low",
            weight = 14,
            label = "Linke tıklama yönlendirmesi",
            detail = "Kullanıcıyı doğrudan bağlantıya tıklamaya yönlendiren çağrı ifadesi.",
            regex = Regex(
                """(?i)\b(?:linke\s*t[ıi]kla|a[sş]a[gğ][ıi]daki\s*(?:link|ba[gğ]lant[ıi])|t[ıi]klayarak\s*(?:onayla|g[uü]ncelle|giri[sş]|incele)|buradan\s*(?:giri[sş]|onayla|[oö]de))\b"""
            )
        )
    )

    fun analyze(text: String): RuleAnalysisResult {
        val startNs = System.nanoTime()
        if (text.isBlank()) {
            return RuleAnalysisResult(
                score = 0,
                latencyMs = 0f,
                signals = emptyList(),
                extractedUrls = emptyList(),
                extractedDomains = emptyList(),
                highlightedSpans = emptyList(),
                isOtpRequest = false
            )
        }

        val signals = mutableListOf<RuleSignal>()
        val spans = mutableListOf<HighlightedSpan>()
        var isOtpRequest = false

        // 1. Check OTP theft rules first (critical exception even for known contacts)
        for (rule in otpRules) {
            val match = rule.regex.find(text)
            if (match != null) {
                isOtpRequest = true
                signals += RuleSignal(
                    code = rule.code,
                    category = rule.category,
                    severity = rule.severity,
                    weight = rule.weight,
                    label = rule.label,
                    detail = rule.detail,
                    matchedText = match.value.trim()
                )
                spans += HighlightedSpan(
                    start = match.range.first,
                    end = match.range.last + 1,
                    text = match.value,
                    category = rule.category,
                    severity = rule.severity,
                    label = rule.label
                )
                break // Avoid double-counting overlapping OTP regexes
            }
        }

        // 2. General urgency, social engineering, financial & credential regexes
        for (rule in patternRules) {
            val match = rule.regex.find(text)
            if (match != null) {
                signals += RuleSignal(
                    code = rule.code,
                    category = rule.category,
                    severity = rule.severity,
                    weight = rule.weight,
                    label = rule.label,
                    detail = rule.detail,
                    matchedText = match.value.trim()
                )
                spans += HighlightedSpan(
                    start = match.range.first,
                    end = match.range.last + 1,
                    text = match.value,
                    category = rule.category,
                    severity = rule.severity,
                    label = rule.label
                )
            }
        }

        // 3. Extract URLs and domains
        val (urls, domains) = extractUrlsAndDomains(text)

        // 4. Evaluate URL & Domain heuristics
        val seenCodesPerDomain = mutableSetOf<String>()
        for ((index, domain) in domains.withIndex()) {
            val correspondingUrl = urls.getOrNull(index) ?: "https://$domain"

            // 4a. URL shortener
            if (domain in urlShorteners) {
                signals += RuleSignal(
                    code = "URL_SHORTENER",
                    category = "url",
                    severity = "medium",
                    weight = 22,
                    label = "Kısaltılmış link ($domain)",
                    detail = "Hedef adres kısaltma servisi arkasına gizlenmiş.",
                    matchedText = domain
                )
            }

            // 4b. Raw IP host
            if (ipHostRegex.matches(domain)) {
                signals += RuleSignal(
                    code = "RAW_IP_URL",
                    category = "url",
                    severity = "high",
                    weight = 38,
                    label = "IP adresli şüpheli link",
                    detail = "Alan adı yerine doğrudan IP adresi kullanan bağlantı.",
                    matchedText = domain
                )
            }

            // 4c. Punycode / IDN homograph
            if (domain.contains("xn--")) {
                signals += RuleSignal(
                    code = "PUNYCODE_HOMOGRAPH",
                    category = "url",
                    severity = "high",
                    weight = 36,
                    label = "Punycode / karakter taklidi alan adı",
                    detail = "Uluslararası karakter taklidi (IDN homograph) tespit edildi.",
                    matchedText = domain
                )
            }

            // 4d. '@' authority spoof in URL
            if (correspondingUrl.contains("@")) {
                signals += RuleSignal(
                    code = "URL_AT_OBFUSCATION",
                    category = "url",
                    severity = "high",
                    weight = 35,
                    label = "Gizlenmiş hedef (@) linki",
                    detail = "URL içinde '@' kullanılarak gerçek hedef alan adı gizlenmeye çalışılıyor.",
                    matchedText = correspondingUrl
                )
            }

            // 4e. Risky TLD
            val tld = domain.substringAfterLast('.', "")
            if (tld in riskyTlds) {
                signals += RuleSignal(
                    code = "RISKY_TLD",
                    category = "url",
                    severity = "high",
                    weight = 28,
                    label = "Riskli alan adı uzantısı (.$tld)",
                    detail = "Phishing kampanyalarında sık kullanılan .$tld uzantılı alan adı.",
                    matchedText = domain
                )
            }

            // 4f. Excessive subdomain or hyphenated phishing domain
            val labels = domain.split('.')
            val hyphenCount = domain.count { it == '-' }
            if (labels.size >= 4 || hyphenCount >= 3) {
                signals += RuleSignal(
                    code = "SUSPICIOUS_DOMAIN_STRUCTURE",
                    category = "url",
                    severity = "medium",
                    weight = 16,
                    label = "Karmaşık / çok tireli alan adı",
                    detail = "Çok katmanlı alt alan adı veya aşırı tire kullanımı.",
                    matchedText = domain
                )
            }

            // 4g. Brand typosquatting & impersonation via homoglyph normalization + Levenshtein
            val spoof = detectBrandTyposquat(domain)
            if (spoof != null && seenCodesPerDomain.add("SPOOF:${spoof.displayName}:$domain")) {
                signals += RuleSignal(
                    code = "BRAND_TYPOSQUAT",
                    category = "url",
                    severity = "high",
                    weight = 36,
                    label = "Marka taklidi: ${spoof.displayName}",
                    detail = "'$domain' resmi ${spoof.displayName} alan adı değil; marka adını taklit ediyor.",
                    matchedText = domain
                )
            }
        }

        // 5. Synergy bonus: URL + Urgency/Financial/Credential together increases confidence
        val hasUrl = domains.isNotEmpty()
        val hasTextLure = signals.any {
            it.category in setOf("urgency", "financial", "credential", "social_engineering")
        }
        val synergyBonus = if (hasUrl && hasTextLure) 10 else 0

        // Calibrated diminishing accumulation capped at 100
        val rawWeight = signals.sumOf { it.weight } + synergyBonus
        val calibratedScore = when {
            rawWeight <= 0 -> 0
            rawWeight <= 55 -> rawWeight
            else -> min(100, 55 + ((rawWeight - 55) * 0.65).toInt())
        }.coerceIn(0, 100)

        val elapsedMs = (System.nanoTime() - startNs) / 1_000_000f

        return RuleAnalysisResult(
            score = calibratedScore,
            latencyMs = elapsedMs,
            signals = signals.sortedByDescending { it.weight },
            extractedUrls = urls,
            extractedDomains = domains,
            highlightedSpans = spans.sortedBy { it.start },
            isOtpRequest = isOtpRequest
        )
    }

    fun extractUrlsAndDomains(text: String): Pair<List<String>, List<String>> {
        val urls = LinkedHashSet<String>()
        val domains = LinkedHashSet<String>()

        fun processCandidate(rawMatch: String) {
            val cleaned = rawMatch.trimEnd('.', ',', ';', '!', '?', ')', ']', '}', '"', '\'')
            if (cleaned.length < 4) return
            val normalizedUrl = when {
                cleaned.startsWith("http://", ignoreCase = true) ||
                    cleaned.startsWith("https://", ignoreCase = true) -> cleaned
                else -> "https://$cleaned"
            }
            val host = extractHost(normalizedUrl) ?: return
            if (host.contains('.') && host.length in 4..253) {
                urls.add(normalizedUrl)
                domains.add(host)
            }
        }

        fullUrlRegex.findAll(text).forEach { processCandidate(it.groupValues[1]) }
        bareDomainRegex.findAll(text).forEach { match ->
            val candidate = match.groupValues[1]
            // Avoid re-adding substring of an already matched full URL
            val alreadyCaptured = urls.any { it.contains(candidate, ignoreCase = true) }
            if (!alreadyCaptured) {
                processCandidate(candidate)
            }
        }

        return urls.toList() to domains.toList()
    }

    private fun extractHost(url: String): String? {
        val withoutScheme = url
            .removePrefix("https://")
            .removePrefix("http://")
            .removePrefix("HTTPS://")
            .removePrefix("HTTP://")
        val authority = withoutScheme.substringBefore('/').substringBefore('?').substringBefore('#')
        val hostPort = authority.substringAfterLast('@')
        val host = hostPort.substringBefore(':').lowercase(Locale.ROOT).removePrefix("www.").trimEnd('.')
        return host.takeIf { it.isNotBlank() && !it.contains(' ') }
    }

    private fun detectBrandTyposquat(domain: String): ProtectedBrand? {
        val cleanDomain = domain.lowercase(Locale.ROOT).removePrefix("www.")

        // First verify it is NOT an official domain (or subdomain of an official domain)
        for (brand in protectedBrands) {
            if (brand.officialDomains.any { official ->
                    cleanDomain == official || cleanDomain.endsWith(".$official")
                }
            ) {
                return null
            }
        }

        // Normalize leetspeak/homoglyphs in the non-TLD host tokens
        val hostWithoutTld = cleanDomain.substringBeforeLast('.')
        val normalizedHost = normalizeHomoglyphs(hostWithoutTld)
        val tokens = normalizedHost
            .split('.', '-', '_')
            .filter { it.length >= 3 }

        for (brand in protectedBrands) {
            for (keyword in brand.keywords) {
                val normalizedKeyword = normalizeHomoglyphs(keyword)

                // Direct containment of a brand keyword in an unofficial domain
                if (normalizedKeyword.length >= 4 && normalizedHost.contains(normalizedKeyword)) {
                    return brand
                }
                if (normalizedKeyword == "ptt" && (tokens.contains("ptt") || normalizedHost.startsWith("ptt-") || normalizedHost.endsWith("-ptt"))) {
                    return brand
                }

                // Fuzzy Levenshtein check on individual host tokens (catches e-dev1et, ziraatbannk, turkce11, etc.)
                if (normalizedKeyword.length >= 5) {
                    val maxDist = if (normalizedKeyword.length >= 8) 2 else 1
                    for (token in tokens) {
                        if (kotlin.math.abs(token.length - normalizedKeyword.length) <= maxDist) {
                            val dist = levenshteinDistance(token, normalizedKeyword)
                            if (dist in 1..maxDist) {
                                return brand
                            }
                        }
                    }
                }
            }
        }
        return null
    }

    private fun normalizeHomoglyphs(input: String): String {
        return input
            .lowercase(trLocale)
            .replace("rn", "m")
            .replace("vv", "w")
            .replace('0', 'o')
            .replace('1', 'l')
            .replace('3', 'e')
            .replace('4', 'a')
            .replace('5', 's')
            .replace('7', 't')
            .replace('ğ', 'g')
            .replace('ü', 'u')
            .replace('ş', 's')
            .replace('ı', 'i')
            .replace('ö', 'o')
            .replace('ç', 'c')
    }

    private fun levenshteinDistance(a: String, b: String): Int {
        if (a == b) return 0
        if (a.isEmpty()) return b.length
        if (b.isEmpty()) return a.length

        var prev = IntArray(b.length + 1) { it }
        var curr = IntArray(b.length + 1)

        for (i in 1..a.length) {
            curr[0] = i
            val ca = a[i - 1]
            for (j in 1..b.length) {
                val cost = if (ca == b[j - 1]) 0 else 1
                curr[j] = min(
                    min(curr[j - 1] + 1, prev[j] + 1),
                    prev[j - 1] + cost
                )
            }
            val tmp = prev
            prev = curr
            curr = tmp
        }
        return prev[b.length]
    }
}
