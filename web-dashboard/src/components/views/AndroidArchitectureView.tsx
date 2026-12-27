import { useState } from 'react';
import {
  ArrowRight,
  Bell,
  CheckCircle2,
  Code2,
  Cpu,
  Globe,
  Layers,
  Lock,
  Shield,
  Smartphone,
} from 'lucide-react';

interface StageSpec {
  id: string;
  step: string;
  title: string;
  kotlinClass: string;
  filePath: string;
  environment: 'on-device' | 'async-domain';
  latencyBudget: string;
  icon: typeof Bell;
  summary: string;
  details: string[];
  privacyBoundary: string;
}

const PIPELINE_STAGES: StageSpec[] = [
  {
    id: 'listener',
    step: '01',
    title: 'Bildirim Yakalama Servisi',
    kotlinClass: 'MessagingNotificationListener',
    filePath: 'android-app/app/src/main/java/com/savems/shield/services/MessagingNotificationListener.kt',
    environment: 'on-device',
    latencyBudget: '< 2 ms',
    icon: Bell,
    summary:
      'WhatsApp, Telegram, Instagram DM ve SMS bildirimlerinden gönderici + mesaj metnini Android NotificationListenerService üzerinden okur.',
    details: [
      'Desteklenen paketler: com.whatsapp, org.telegram.messenger, com.instagram.android ve varsayılan SMS uygulamaları.',
      'FLAG_GROUP_SUMMARY ve FLAG_ONGOING_EVENT bildirimlerini atlayarak gereksiz tetiklemeleri engeller.',
      'SHA-256 parmak izi (recentMessageCache) ile yinelenen bildirim güncellemelerini tekilleştirir.',
      'Opsiyonel READ_CONTACTS izniyle göndericinin rehberde kayıtlı olup olmadığını tamamen yerelde kontrol eder.',
    ],
    privacyBoundary: 'Mesaj metni ve gönderici yalnızca CoroutineScope(Dispatchers.Default) içinde cihaz belleğinde tutulur.',
  },
  {
    id: 'engine',
    step: '02',
    title: 'Cihaz İçi Analiz Motoru',
    kotlinClass: 'OnDeviceRuleEngine + OnDeviceTfIdfClassifier + DecisionEngine',
    filePath: 'android-app/app/src/main/java/com/savems/shield/engine/OnDeviceTfIdfClassifier.kt',
    environment: 'on-device',
    latencyBudget: '3 – 15 ms',
    icon: Cpu,
    summary:
      'Kural/URL motoru ve compact_tfidf_model.json dosyasından yüklenen çift Word+Char TF-IDF sınıflandırıcısı tamamen çevrimdışı çalışır.',
    details: [
      'OnDeviceRuleEngine: aciliyet/korku kalıpları, riskli TLD (.xyz, .top, .site), kısa linkler, marka taklidi (Levenshtein) ve OTP tespiti.',
      'OnDeviceTfIdfClassifier: Türkçe karakter normalizasyonu + sublinear TF + L2 normalizasyonu + Platt kalibrasyonu.',
      'DecisionEngine: Rehber güven indirimini uygular ancak OTP / doğrulama kodu taleplerinde bu indirimi otomatik iptal eder.',
      'Room/SQLite tabanlı LocalDatabase üzerinden yerel tarama geçmişi ve beyaz liste sorgulanır.',
    ],
    privacyBoundary: '%100 çevrimdışı (0 byte ağ trafiği). URL içermeyen mesajlar bu aşamada kesin sonuca ulaşır.',
  },
  {
    id: 'reputation',
    step: '03',
    title: 'Anonim Domain İtibar İstemcisi',
    kotlinClass: 'DomainReputationClient',
    filePath: 'android-app/app/src/main/java/com/savems/shield/network/DomainReputationClient.kt',
    environment: 'async-domain',
    latencyBudget: '150 – 700 ms (Asenkron)',
    icon: Globe,
    summary:
      'Yalnızca mesajda URL tespit edilirse tetiklenir. Tip sistemi gereği API’ye mesaj metni veya gönderici aktarmak yapısal olarak imkansızdır.',
    details: [
      'Yalnızca DomainOnlyReputationRequest(domains, urls, liveLookup) şemasını serileştirir.',
      'Backend tarafında Pydantic extra="forbid" kısıtı ile mesaj metni gönderimi HTTP 422 ile reddedilir.',
      'Redirect zinciri, WHOIS/RDAP domain yaşı (<14 gün sıfır-gün uyarısı) ve URLHaus/OpenPhish eşleşmesini döner.',
      'Sunucuya ulaşılamasa bile cihaz içi skor kullanıcıyı anında korur (graceful degradation).',
    ],
    privacyBoundary: 'Ağa çıkan tek veri: ayıklanan domain/URL listesi. Kullanıcı kimliği, cihaz ID ve mesaj içeriği aktarılmaz.',
  },
  {
    id: 'overlay',
    step: '04',
    title: 'Yüzen Mini Pop-up Yöneticisi',
    kotlinClass: 'MiniPopupOverlayManager',
    filePath: 'android-app/app/src/main/java/com/savems/shield/overlay/MiniPopupOverlayManager.kt',
    environment: 'on-device',
    latencyBudget: '< 16 ms (UI Frame)',
    icon: Layers,
    summary:
      'WindowManager + TYPE_APPLICATION_OVERLAY kullanarak ekranın üst kısmında arka plandaki uygulamayı kilitlemeden kompakt uyarı kartı gösterir.',
    details: [
      'Üst reklam bandı gibi değil, gelen mesaj balonunun hemen yanında (alt-sol mesaj bölgesinde) belirir.',
      'Yalnızca risk kararını (Riskli / Şüpheli / Güvenli) ve kısa nedeni gösterir; detay kalabalığı oluşturmaz.',
      'FLAG_NOT_FOCUSABLE bayrağı ile WhatsApp/SMS ekranında kaydırma ve yazma etkileşimini engellemez.',
      'Sağa veya aşağı sürükleyerek anında kapatılabilir; kompakt "Güvenli" butonu yanlış alarmı yerel beyaz listeye işler.',
    ],
    privacyBoundary: 'Tüm uyarı verileri cihaz içinde çizilir; SYSTEM_ALERT_WINDOW yalnızca riskli mesajlarda tetiklenir.',
  },
];

interface PermissionItem {
  name: string;
  required: boolean;
  purpose: string;
  privacyNote: string;
}

const MANIFEST_PERMISSIONS: PermissionItem[] = [
  {
    name: 'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE',
    required: true,
    purpose: 'WhatsApp, Telegram, Instagram DM ve SMS bildirimlerinden gelen metni cihaz içinde okumak.',
    privacyNote: 'Okunan metin hiçbir zaman ağa çıkmaz.',
  },
  {
    name: 'android.permission.SYSTEM_ALERT_WINDOW',
    required: true,
    purpose: 'Diğer uygulamaların üzerinde ekranı kilitlemeyen TYPE_APPLICATION_OVERLAY mini pop-up kartı çizmek.',
    privacyNote: 'Yalnızca risk puanı eşiği aşılınca görünür.',
  },
  {
    name: 'android.permission.INTERNET',
    required: true,
    purpose: 'Yalnızca URL içeren mesajlarda anonim domain itibar / WHOIS / redirect sorgusu yapmak.',
    privacyNote: 'Linksiz mesajlarda 0 byte ağ kullanımı.',
  },
  {
    name: 'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
    required: true,
    purpose: 'Android 14+ cihazlarda gerçek zamanlı bildirim koruma servisinin kesintisiz çalışmasını sağlamak.',
    privacyNote: 'android:allowBackup="false" ile yedekleme dışı.',
  },
  {
    name: 'android.permission.READ_CONTACTS',
    required: false,
    purpose: 'Rehberde kayıtlı kişileri tanıyıp yanlış alarmı azaltmak (OTP talepleri hariç).',
    privacyNote: 'Opsiyonel; rehber verisi cihaz dışına çıkmaz.',
  },
];

interface CodeTab {
  id: string;
  label: string;
  path: string;
  code: string;
}

const KOTLIN_SNIPPETS: CodeTab[] = [
  {
    id: 'listener',
    label: 'MessagingNotificationListener.kt',
    path: 'com.savems.shield.services.MessagingNotificationListener',
    code: `override fun onNotificationPosted(sbn: StatusBarNotification?) {
    if (sbn == null) return
    val packageName = sbn.packageName ?: return
    val channel = SUPPORTED_PACKAGES[packageName] ?: return

    val notification = sbn.notification ?: return
    if ((notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return
    if ((notification.flags and Notification.FLAG_ONGOING_EVENT) != 0) return

    val (sender, messageText) = extractSenderAndText(notification) ?: return
    val fingerprint = sha256Hex("$packageName|$sender|$messageText")
    if (isDuplicateRecent(fingerprint)) return

    serviceScope.launch {
        // 1) Cihaz içi Kural + TF-IDF + Rehber/OTP kontrolü (offline)
        // 2) URL varsa asenkron DomainReputationClient (sadece domain)
        // 3) Eşik aşılırsa MiniPopupOverlayManager.showOrUpdate(alert)
        analyzeAndProtect(fingerprint, channel, sender, messageText)
    }
}`,
  },
  {
    id: 'tfidf',
    label: 'OnDeviceTfIdfClassifier.kt',
    path: 'com.savems.shield.engine.OnDeviceTfIdfClassifier',
    code: `fun classify(rawText: String): TfIdfResult {
    val startNs = System.nanoTime()
    val activeModel = model ?: return TfIdfResult.empty()

    val normalized = preprocessTurkish(rawText)
    val contributions = mutableListOf<TokenContribution>()

    // Dual Word (1-2 gram) + Char_WB (3-5 gram) TF-IDF skorlama
    val wordScore = scoreWordBlock(normalized, activeModel.wordBlock, activeModel, contributions)
    val charScore = scoreCharBlock(normalized, activeModel.charBlock, activeModel, contributions)

    val logit = activeModel.intercept + wordScore + charScore
    val probability = calibratePlatt(logit, activeModel.plattA, activeModel.plattB)

    return TfIdfResult(
        score = (probability * 100.0).roundToInt().coerceIn(0, 100),
        probability = probability,
        latencyMs = (System.nanoTime() - startNs) / 1_000_000f,
        modelVersion = activeModel.modelVersion,
        topContributors = contributions.sortedByDescending { abs(it.weight) }.take(8),
        isModelLoaded = true
    )
}`,
  },
  {
    id: 'privacy',
    label: 'DomainReputationClient.kt',
    path: 'com.savems.shield.network.DomainReputationClient',
    code: `@Serializable
private data class DomainOnlyReputationRequest(
    @SerialName("domains") val domains: List<String>,
    @SerialName("urls") val urls: List<String>,
    @SerialName("live_lookup") val liveLookup: Boolean = true
)

/**
 * Tip sistemi gereği yalnızca ayıklanan domain ve URL listesi kabul edilir.
 * Mesaj metni, gönderici veya kanal bilgisi bu sınıfa hiçbir şekilde iletilemez.
 */
suspend fun checkDomains(
    domains: List<String>,
    urls: List<String>,
    liveLookup: Boolean = true
): ReputationResult = withContext(Dispatchers.IO) {
    if (domains.isEmpty() && urls.isEmpty()) return@withContext ReputationResult.skipped()

    val payloadJson = jsonSerializer.encodeToString(
        DomainOnlyReputationRequest(domains = domains, urls = urls, liveLookup = liveLookup)
    )
    val request = Request.Builder()
        .url("\${baseUrlProvider().trimEnd('/')}/api/reputation/domain")
        .post(payloadJson.toRequestBody("application/json".toMediaType()))
        .build()
    executeAndParse(request, payloadJson.toByteArray().size)
}`,
  },
  {
    id: 'overlay',
    label: 'MiniPopupOverlayManager.kt',
    path: 'com.savems.shield.overlay.MiniPopupOverlayManager',
    code: `private fun buildOverlayLayoutParams(): WindowManager.LayoutParams {
    val cardWidth = (appContext.resources.displayMetrics.widthPixels * 0.88f).toInt()
    return WindowManager.LayoutParams(
        cardWidth,
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        // Arka plandaki mesajlaşma uygulamasında dokunma ve klavye odağını kilitlemez
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT
    ).apply {
        // Üst reklam bandı gibi değil, gelen mesaj bölgesinin hemen yanında açılır
        gravity = Gravity.BOTTOM or Gravity.START
        x = dp(4)
        y = dp(78)
    }
}`,
  },
];

export function AndroidArchitectureView() {
  const [selectedStageId, setSelectedStageId] = useState<string>('listener');
  const [activeCodeTab, setActiveCodeTab] = useState<string>('listener');

  const selectedStage =
    PIPELINE_STAGES.find((s) => s.id === selectedStageId) ?? PIPELINE_STAGES[0];
  const currentSnippet =
    KOTLIN_SNIPPETS.find((t) => t.id === activeCodeTab) ?? KOTLIN_SNIPPETS[0];

  return (
    <div className="space-y-5">
      {/* INTERACTIVE 4-STAGE LIFECYCLE & PIPELINE BLUEPRINT */}
      <section className="panel p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4" strokeWidth={1.7} />
            <div>
              <h2 className="text-[13.5px] font-semibold">
                Android Native Koruma Mimarisi (<code className="font-mono">com.savems.shield</code>)
              </h2>
              <p className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                Aşamaları seçerek Kotlin bileşenlerini, gecikme bütçelerini ve gizlilik sınırlarını
                inceleyin.
              </p>
            </div>
          </div>
          <span className="font-mono text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
            Kotlin · Jetpack Compose · Room SQLite · Target API 35
          </span>
        </div>

        {/* Interactive Stage Selector Strip */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
          {PIPELINE_STAGES.map((stage, idx) => {
            const Icon = stage.icon;
            const active = stage.id === selectedStage.id;
            return (
              <div key={stage.id} className="relative flex items-stretch">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedStageId(stage.id);
                    const codeMap: Record<string, string> = {
                      listener: 'listener',
                      engine: 'tfidf',
                      reputation: 'privacy',
                      overlay: 'overlay',
                    };
                    setActiveCodeTab(codeMap[stage.id] ?? 'listener');
                  }}
                  className="w-full text-left rounded-[5px] border p-3 transition-colors cursor-pointer flex flex-col justify-between"
                  style={{
                    backgroundColor: active ? 'var(--ink-primary)' : 'var(--bg-inset)',
                    borderColor: active ? 'var(--ink-primary)' : 'var(--border-hairline)',
                    color: active ? 'var(--bg-surface)' : 'var(--ink-primary)',
                  }}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <span
                        className="font-mono text-[10.5px] font-semibold"
                        style={{ opacity: active ? 0.8 : 0.6 }}
                      >
                        ADIM {stage.step}
                      </span>
                      <Icon className="h-4 w-4" strokeWidth={1.7} />
                    </div>
                    <div className="text-[12.5px] font-semibold leading-snug">{stage.title}</div>
                    <div
                      className="mt-1 font-mono text-[10.5px] truncate"
                      style={{ opacity: active ? 0.85 : 0.7 }}
                    >
                      {stage.kotlinClass}
                    </div>
                  </div>

                  <div className="mt-3 pt-2 border-t flex items-center justify-between text-[10px] font-mono"
                    style={{
                      borderColor: active ? 'rgba(255,255,255,0.18)' : 'var(--border-hairline)',
                    }}
                  >
                    <span>
                      {stage.environment === 'on-device' ? 'CİHAZ İÇİ' : 'ASENKRON API'}
                    </span>
                    <span>{stage.latencyBudget}</span>
                  </div>
                </button>

                {idx < PIPELINE_STAGES.length - 1 && (
                  <div className="hidden md:flex items-center justify-center -mr-2.5 pl-0.5 z-10 pointer-events-none">
                    <ArrowRight
                      className="h-3.5 w-3.5"
                      style={{ color: 'var(--ink-muted)' }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Selected Stage Detailed Engineering Spec */}
        <div
          className="rounded-[5px] border p-4 grid grid-cols-1 lg:grid-cols-12 gap-4"
          style={{
            backgroundColor: 'var(--bg-inset)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="lg:col-span-8 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded-[3px] border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                {selectedStage.kotlinClass}
              </span>
              <span className="font-mono text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                {selectedStage.filePath}
              </span>
            </div>
            <p className="text-[12.5px] leading-relaxed">{selectedStage.summary}</p>
            <ul className="space-y-1.5 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
              {selectedStage.details.map((d, i) => (
                <li key={i} className="flex items-start gap-2">
                  <CheckCircle2
                    className="h-3.5 w-3.5 shrink-0 mt-0.5"
                    style={{ color: 'var(--ink-primary)' }}
                  />
                  <span>{d}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-4 flex flex-col justify-between gap-3">
            <div
              className="rounded-[5px] border p-3 space-y-1.5"
              style={{
                backgroundColor: 'var(--safe-bg)',
                borderColor: 'var(--safe-border)',
              }}
            >
              <div
                className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.03em]"
                style={{ color: 'var(--safe-fg)' }}
              >
                <Lock className="h-3.5 w-3.5" />
                <span>Gizlilik Sınırı</span>
              </div>
              <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--ink-primary)' }}>
                {selectedStage.privacyBoundary}
              </p>
            </div>

            <div
              className="rounded-[5px] border p-3 flex items-center justify-between font-mono text-[11px]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <span style={{ color: 'var(--ink-secondary)' }}>Hedef Gecikme</span>
              <span className="font-semibold">{selectedStage.latencyBudget}</span>
            </div>
          </div>
        </div>
      </section>

      {/* BOTTOM 2-COLUMN: AndroidManifest Checklist + Kotlin Code Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* AndroidManifest Permission Checklist */}
        <section className="panel p-4 space-y-3 lg:col-span-5">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4" strokeWidth={1.7} />
            <div>
              <h2 className="text-[13.5px] font-semibold">
                AndroidManifest.xml İzin Kontrol Listesi
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                Asgari yetki prensibi (least privilege) ve yedekleme kısıtı
              </p>
            </div>
          </div>

          <div className="space-y-2">
            {MANIFEST_PERMISSIONS.map((perm) => (
              <div
                key={perm.name}
                className="rounded-[5px] border p-3 space-y-1"
                style={{
                  backgroundColor: 'var(--bg-inset)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <code className="font-mono text-[10.5px] font-semibold break-all">
                    {perm.name.replace('android.permission.', '')}
                  </code>
                  <span
                    className="rounded-[3px] border px-1.5 py-0.5 font-mono text-[9.5px] shrink-0"
                    style={{
                      backgroundColor: perm.required ? 'var(--bg-surface)' : 'var(--safe-bg)',
                      borderColor: perm.required ? 'var(--border-strong)' : 'var(--safe-border)',
                      color: perm.required ? 'var(--ink-primary)' : 'var(--safe-fg)',
                    }}
                  >
                    {perm.required ? 'ZORUNLU' : 'OPSİYONEL'}
                  </span>
                </div>
                <p className="text-[11.5px] leading-snug" style={{ color: 'var(--ink-secondary)' }}>
                  {perm.purpose}
                </p>
                <div className="text-[10.5px] font-mono" style={{ color: 'var(--safe-fg)' }}>
                  ↳ {perm.privacyNote}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Real Kotlin Implementation Snippets */}
        <section className="panel p-4 space-y-3 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Code2 className="h-4 w-4" strokeWidth={1.7} />
              <div>
                <h2 className="text-[13.5px] font-semibold">
                  Gerçek Kotlin Uygulama Kesitleri
                </h2>
                <p className="text-[11px] font-mono" style={{ color: 'var(--ink-secondary)' }}>
                  {currentSnippet.path}
                </p>
              </div>
            </div>
          </div>

          {/* Tabs */}
          <div className="flex flex-wrap gap-1.5">
            {KOTLIN_SNIPPETS.map((tab) => {
              const active = tab.id === currentSnippet.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveCodeTab(tab.id)}
                  className="rounded-[4px] border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--ink-primary)' : 'var(--bg-inset)',
                    borderColor: active ? 'var(--ink-primary)' : 'var(--border-hairline)',
                    color: active ? 'var(--bg-surface)' : 'var(--ink-secondary)',
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <pre
            className="overflow-x-auto rounded-[5px] border p-3.5 font-mono text-[11.5px] leading-[1.6]"
            style={{
              backgroundColor: 'var(--bg-inset)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-primary)',
            }}
          >
            <code>{currentSnippet.code}</code>
          </pre>
        </section>
      </div>
    </div>
  );
}
