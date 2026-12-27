import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Brain,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  Globe,
  Link2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  UserCheck,
} from 'lucide-react';
import type { AnalyzeResponse, HighlightedSpan } from '../../types/api';
import {
  categoryLabelTr,
  CHANNELS,
  formatMs,
  formatPct,
  riskLabelTr,
  riskStyles,
  severityToRiskLevel,
} from '../../lib/format';
import { PrivacyWireInspector } from './PrivacyWireInspector';

interface ForensicInspectorProps {
  result: AnalyzeResponse | null;
  analyzing: boolean;
  error: string | null;
}

interface TextSegment {
  text: string;
  span: HighlightedSpan | null;
}

function buildHighlightedSegments(text: string, spans: HighlightedSpan[]): TextSegment[] {
  if (!spans || spans.length === 0) return [{ text, span: null }];

  // Sort by start ascending, longer spans first on tie, and filter valid non-overlapping spans
  const sorted = [...spans]
    .filter((s) => s.start >= 0 && s.end > s.start && s.end <= text.length)
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const nonOverlapping: HighlightedSpan[] = [];
  let cursor = 0;
  for (const s of sorted) {
    if (s.start >= cursor) {
      nonOverlapping.push(s);
      cursor = s.end;
    }
  }

  const segments: TextSegment[] = [];
  let pos = 0;
  for (const s of nonOverlapping) {
    if (s.start > pos) {
      segments.push({ text: text.slice(pos, s.start), span: null });
    }
    segments.push({ text: text.slice(s.start, s.end), span: s });
    pos = s.end;
  }
  if (pos < text.length) {
    segments.push({ text: text.slice(pos), span: null });
  }
  return segments;
}

export function ForensicInspector({ result, analyzing, error }: ForensicInspectorProps) {
  const [activeSpan, setActiveSpan] = useState<HighlightedSpan | null>(null);

  const segments = useMemo(() => {
    if (!result) return [];
    return buildHighlightedSegments(result.text, result.layers.rule_engine.highlighted_spans ?? []);
  }, [result]);

  if (error) {
    return (
      <div
        className="panel p-6 space-y-2"
        style={{ borderColor: 'var(--risk-border)', backgroundColor: 'var(--risk-bg)' }}
      >
        <div className="flex items-center gap-2 font-semibold text-[13.5px]" style={{ color: 'var(--risk-fg)' }}>
          <ShieldAlert className="h-4 w-4" />
          <span>Analiz İsteği Başarısız Oldu</span>
        </div>
        <p className="font-mono text-[12px]" style={{ color: 'var(--ink-primary)' }}>
          {error}
        </p>
        <p className="text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
          FastAPI sunucusunun <code className="font-mono">http://127.0.0.1:8000</code> adresinde
          çalıştığından emin olun.
        </p>
      </div>
    );
  }

  if (!result) {
    return (
      <div className="panel p-8 flex flex-col items-center justify-center text-center min-h-[420px]">
        <Cpu className="h-7 w-7 mb-3" style={{ color: 'var(--ink-muted)' }} strokeWidth={1.5} />
        <h2 className="text-[14px] font-semibold">3 Katmanlı Adli Analiz Müfettişi</h2>
        <p className="mt-1.5 max-w-md text-[12.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
          Sol panelden bir senaryo seçin veya kendi mesajınızı gönderin. SaveMS kural motoru,
          Türkçe/çok dilli TF-IDF sınıflandırıcısı, WHOIS/redirect zinciri ve canlı gizlilik ağ
          denetimi burada anlık olarak görüntülenecektir.
        </p>
      </div>
    );
  }

  const rStyles = riskStyles(result.risk_level);
  const ruleLayer = result.layers.rule_engine;
  const nlpLayer = result.layers.nlp_classifier;
  const repLayer = result.layers.reputation;

  const maxNlpWeight = Math.max(
    0.1,
    ...(nlpLayer.top_contributors ?? []).map((c) => Math.abs(c.weight)),
  );

  return (
    <div className={`space-y-4 transition-opacity ${analyzing ? 'opacity-65' : 'opacity-100'}`}>
      {/* TOP SCORE HEADER */}
      <section className="panel p-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          {/* Score & Classification */}
          <div className="flex items-center gap-4">
            <div
              className="flex flex-col items-center justify-center rounded-[6px] border px-4 py-2.5 min-w-[104px]"
              style={{
                backgroundColor: rStyles.bg,
                borderColor: rStyles.border,
              }}
            >
              <span
                className="font-mono text-[30px] font-bold leading-none tabular-nums tracking-[-0.03em]"
                style={{ color: rStyles.fg }}
              >
                {result.final_score}
              </span>
              <span className="font-mono text-[10px] mt-1" style={{ color: rStyles.fg }}>
                / 100 RİSK
              </span>
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="inline-flex items-center gap-1 rounded-[4px] border px-2 py-0.5 text-[11.5px] font-semibold"
                  style={{
                    backgroundColor: rStyles.bg,
                    borderColor: rStyles.border,
                    color: rStyles.fg,
                  }}
                >
                  {result.risk_level === 'high' ? (
                    <ShieldAlert className="h-3.5 w-3.5" />
                  ) : result.risk_level === 'suspicious' ? (
                    <AlertTriangle className="h-3.5 w-3.5" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  )}
                  <span>{riskLabelTr(result.risk_level)}</span>
                </span>

                <span
                  className="rounded-[4px] border px-2 py-0.5 font-mono text-[10.5px]"
                  style={{
                    backgroundColor: 'var(--bg-inset)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  {CHANNELS[result.channel]?.label ?? result.channel} · {result.action}
                </span>

                {result.allowlisted && (
                  <span
                    className="inline-flex items-center gap-1 rounded-[4px] border px-2 py-0.5 text-[10.5px] font-medium"
                    style={{
                      backgroundColor: 'var(--safe-bg)',
                      borderColor: 'var(--safe-border)',
                      color: 'var(--safe-fg)',
                    }}
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    <span>Yerel Beyaz Liste</span>
                  </span>
                )}

                {result.otp_exception_triggered && (
                  <span
                    className="inline-flex items-center gap-1 rounded-[4px] border px-2 py-0.5 text-[10.5px] font-semibold"
                    style={{
                      backgroundColor: 'var(--risk-bg)',
                      borderColor: 'var(--risk-border)',
                      color: 'var(--risk-fg)',
                    }}
                  >
                    <ShieldAlert className="h-3 w-3" />
                    <span>OTP İstisnası: Rehber İndirimi Devre Dışı</span>
                  </span>
                )}

                {result.contact_offset_applied !== 0 && !result.otp_exception_triggered && (
                  <span
                    className="inline-flex items-center gap-1 rounded-[4px] border px-2 py-0.5 font-mono text-[10.5px] tabular-nums"
                    style={{
                      backgroundColor: 'var(--safe-bg)',
                      borderColor: 'var(--safe-border)',
                      color: 'var(--safe-fg)',
                    }}
                  >
                    <UserCheck className="h-3 w-3" />
                    <span>Rehber indirimi: -{Math.abs(result.contact_offset_applied)} puan</span>
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                {result.summary_reasons.length > 0 ? (
                  result.summary_reasons.map((reason, idx) => (
                    <span
                      key={idx}
                      className="rounded-[3px] px-1.5 py-0.5 text-[11.5px]"
                      style={{
                        backgroundColor: 'var(--bg-inset)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      {reason}
                    </span>
                  ))
                ) : (
                  <span style={{ color: 'var(--ink-secondary)' }}>
                    Belirgin phishing sinyali tespit edilmedi.
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Latency Telemetry Block */}
          <div className="grid grid-cols-2 gap-2 shrink-0">
            <div className="panel-inset px-3 py-2 text-right">
              <div className="text-[10px] uppercase tracking-[0.04em]" style={{ color: 'var(--ink-muted)' }}>
                Cihaz İçi Gecikme
              </div>
              <div className="mt-0.5 font-mono text-[15px] font-semibold tabular-nums">
                {formatMs(result.on_device_latency_ms)}
              </div>
            </div>
            <div className="panel-inset px-3 py-2 text-right">
              <div className="text-[10px] uppercase tracking-[0.04em]" style={{ color: 'var(--ink-muted)' }}>
                Toplam Gecikme
              </div>
              <div className="mt-0.5 font-mono text-[15px] font-semibold tabular-nums">
                {formatMs(result.total_latency_ms)}
              </div>
            </div>
          </div>
        </div>

        {/* Highlighted Message Text with interactive spans */}
        <div
          className="mt-3.5 pt-3.5 border-t space-y-2"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className="text-[11px] font-semibold uppercase tracking-[0.04em]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              İşaretlenen Mesaj Metni ({ruleLayer.highlighted_spans?.length ?? 0} eşleşme)
            </span>
            {activeSpan ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor: riskStyles(severityToRiskLevel(activeSpan.severity)).bg,
                  borderColor: riskStyles(severityToRiskLevel(activeSpan.severity)).border,
                  color: riskStyles(severityToRiskLevel(activeSpan.severity)).fg,
                }}
              >
                <span>{categoryLabelTr(activeSpan.category)}:</span>
                <span className="font-semibold">{activeSpan.label}</span>
              </span>
            ) : (
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                Sinyal detayını görmek için vurgulu ifadelerin üzerine gelin
              </span>
            )}
          </div>

          <div
            className="rounded-[5px] border p-3 text-[13px] leading-[1.7] whitespace-pre-wrap break-words"
            style={{
              backgroundColor: 'var(--bg-inset)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            {segments.map((seg, idx) => {
              if (!seg.span) return <span key={idx}>{seg.text}</span>;
              const sStyle = riskStyles(severityToRiskLevel(seg.span.severity));
              return (
                <mark
                  key={idx}
                  onMouseEnter={() => setActiveSpan(seg.span)}
                  onMouseLeave={() => setActiveSpan(null)}
                  onClick={() => setActiveSpan(seg.span)}
                  className="rounded-[3px] px-1 py-0.5 border-b-2 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: sStyle.bg,
                    borderBottomColor: sStyle.fg,
                    color: sStyle.fg,
                  }}
                  title={`${categoryLabelTr(seg.span.category)} — ${seg.span.label}`}
                >
                  {seg.text}
                </mark>
              );
            })}
          </div>
        </div>
      </section>

      {/* 3-LAYER PIPELINE TIMELINE */}
      <div className="space-y-3">
        {/* LAYER 1: Rule & URL Engine */}
        <section className="panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className="flex h-6 w-6 items-center justify-center rounded-[4px] border font-mono text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--bg-inset)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                01
              </span>
              <div>
                <h3 className="text-[13px] font-semibold flex items-center gap-1.5">
                  <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span>Katman 1 — Kural &amp; URL Motoru</span>
                  <span
                    className="font-mono text-[10px] font-normal px-1.5 py-0.5 rounded-[3px]"
                    style={{ backgroundColor: 'var(--bg-inset)', color: 'var(--ink-secondary)' }}
                  >
                    Cihaz İçi · Offline
                  </span>
                </h3>
              </div>
            </div>

            <div className="flex items-center gap-3 font-mono text-[12px] tabular-nums">
              <span className="inline-flex items-center gap-1" style={{ color: 'var(--ink-secondary)' }}>
                <Clock className="h-3 w-3" />
                {formatMs(ruleLayer.latency_ms)}
              </span>
              <span className="font-semibold">Skor: {ruleLayer.score}/100</span>
            </div>
          </div>

          {/* Score Bar */}
          <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }}>
            <div
              className="h-full transition-all duration-300"
              style={{
                width: `${Math.min(100, Math.max(0, ruleLayer.score))}%`,
                backgroundColor:
                  ruleLayer.score >= 70
                    ? 'var(--risk-fg)'
                    : ruleLayer.score >= 40
                      ? 'var(--warn-fg)'
                      : 'var(--safe-fg)',
              }}
            />
          </div>

          {/* Extracted URLs / Domains */}
          {(ruleLayer.extracted_urls.length > 0 || ruleLayer.extracted_domains.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span
                className="inline-flex items-center gap-1 font-medium mr-1"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <Link2 className="h-3.5 w-3.5" />
                Ayıklanan Domain:
              </span>
              {ruleLayer.extracted_domains.map((d) => (
                <span
                  key={d}
                  className="rounded-[4px] border px-2 py-0.5 font-mono text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-inset)',
                    borderColor: 'var(--border-strong)',
                  }}
                >
                  {d}
                </span>
              ))}
            </div>
          )}

          {/* Triggered Signals Table */}
          {ruleLayer.signals.length === 0 ? (
            <p className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              Bu mesajda yüksek riskli statik kural veya URL sinyali tetiklenmedi.
            </p>
          ) : (
            <div
              className="overflow-x-auto rounded-[5px] border"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <table className="w-full text-left border-collapse text-[12px]">
                <thead>
                  <tr
                    className="border-b text-[10.5px] uppercase tracking-[0.04em]"
                    style={{
                      backgroundColor: 'var(--bg-inset)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    <th className="px-3 py-1.5 font-semibold">Sinyal</th>
                    <th className="px-3 py-1.5 font-semibold">Kategori</th>
                    <th className="px-3 py-1.5 font-semibold">Eşleşme</th>
                    <th className="px-3 py-1.5 font-semibold text-right">Ağırlık</th>
                  </tr>
                </thead>
                <tbody>
                  {ruleLayer.signals.map((sig, i) => {
                    const sStyle = riskStyles(severityToRiskLevel(sig.severity));
                    return (
                      <tr
                        key={`${sig.code}-${i}`}
                        className="border-b last:border-b-0"
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        <td className="px-3 py-2 align-top">
                          <div className="font-medium">{sig.label}</div>
                          {sig.detail && (
                            <div className="text-[11px] mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
                              {sig.detail}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 align-top whitespace-nowrap">
                          <span
                            className="inline-block rounded-[3px] border px-1.5 py-0.5 text-[10.5px] font-medium"
                            style={{
                              backgroundColor: sStyle.bg,
                              borderColor: sStyle.border,
                              color: sStyle.fg,
                            }}
                          >
                            {categoryLabelTr(sig.category)}
                          </span>
                        </td>
                        <td className="px-3 py-2 align-top font-mono text-[11px]">
                          {sig.matched_text ? (
                            <span
                              className="rounded px-1.5 py-0.5"
                              style={{ backgroundColor: 'var(--bg-inset)' }}
                            >
                              {sig.matched_text}
                            </span>
                          ) : (
                            <span style={{ color: 'var(--ink-muted)' }}>—</span>
                          )}
                        </td>
                        <td
                          className="px-3 py-2 align-top text-right font-mono font-semibold tabular-nums"
                          style={{ color: sStyle.fg }}
                        >
                          +{sig.weight}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* LAYER 2: Multilingual / Turkish NLP Classifier */}
        <section className="panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className="flex h-6 w-6 items-center justify-center rounded-[4px] border font-mono text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--bg-inset)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                02
              </span>
              <div>
                <h3 className="text-[13px] font-semibold flex items-center gap-1.5">
                  <Brain className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span>Katman 2 — Türkçe/Çok Dilli NLP Modeli</span>
                  <span
                    className="font-mono text-[10px] font-normal px-1.5 py-0.5 rounded-[3px]"
                    style={{ backgroundColor: 'var(--bg-inset)', color: 'var(--ink-secondary)' }}
                  >
                    Cihaz İçi · TF-IDF
                  </span>
                </h3>
                <p className="text-[11px] font-mono" style={{ color: 'var(--ink-muted)' }}>
                  {nlpLayer.model_version}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 font-mono text-[12px] tabular-nums">
              <span className="inline-flex items-center gap-1" style={{ color: 'var(--ink-secondary)' }}>
                <Clock className="h-3 w-3" />
                {formatMs(nlpLayer.latency_ms)}
              </span>
              <span>Olasılık: {formatPct(nlpLayer.probability, 1)}</span>
              <span className="font-semibold">Skor: {nlpLayer.score}/100</span>
            </div>
          </div>

          {/* Diverging horizontal bar chart for top_contributors */}
          {nlpLayer.top_contributors && nlpLayer.top_contributors.length > 0 ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10.5px] font-mono">
                <span style={{ color: 'var(--safe-fg)' }}>← Güvenli Yönü (Negatif Katkı)</span>
                <span style={{ color: 'var(--risk-fg)' }}>Risk Yönü (Pozitif Katkı) →</span>
              </div>

              <div
                className="rounded-[5px] border p-3 space-y-2"
                style={{
                  backgroundColor: 'var(--bg-inset)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                {nlpLayer.top_contributors.slice(0, 8).map((item, idx) => {
                  const isRisk = item.direction === 'risk';
                  const pct = Math.min(100, (Math.abs(item.weight) / maxNlpWeight) * 100);
                  return (
                    <div key={`${item.token}-${idx}`} className="grid grid-cols-[120px_1fr_56px] items-center gap-2 text-[11.5px]">
                      <span
                        className="font-mono truncate text-right"
                        style={{ color: 'var(--ink-primary)' }}
                        title={item.token}
                      >
                        {item.token}
                      </span>

                      {/* Center-zero diverging track */}
                      <div className="grid grid-cols-2 items-center h-4 relative">
                        <div
                          className="absolute inset-y-0 left-1/2 w-[1px]"
                          style={{ backgroundColor: 'var(--border-strong)' }}
                        />
                        {/* Left half (safe) */}
                        <div className="flex justify-end pr-1">
                          {!isRisk && (
                            <div
                              className="h-2.5 rounded-l-[2px]"
                              style={{
                                width: `${pct}%`,
                                backgroundColor: 'var(--safe-fg)',
                              }}
                            />
                          )}
                        </div>
                        {/* Right half (risk) */}
                        <div className="flex justify-start pl-1">
                          {isRisk && (
                            <div
                              className="h-2.5 rounded-r-[2px]"
                              style={{
                                width: `${pct}%`,
                                backgroundColor: 'var(--risk-fg)',
                              }}
                            />
                          )}
                        </div>
                      </div>

                      <span
                        className="font-mono text-[11px] text-right tabular-nums"
                        style={{ color: isRisk ? 'var(--risk-fg)' : 'var(--safe-fg)' }}
                      >
                        {item.weight >= 0 ? `+${item.weight.toFixed(2)}` : item.weight.toFixed(2)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <p className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              Bu mesaj için belirgin TF-IDF kelime katkısı raporlanmadı.
            </p>
          )}
        </section>

        {/* LAYER 3: Domain Infrastructure & Reputation Service */}
        <section className="panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className="flex h-6 w-6 items-center justify-center rounded-[4px] border font-mono text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--bg-inset)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                03
              </span>
              <div>
                <h3 className="text-[13px] font-semibold flex items-center gap-1.5">
                  <Globe className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span>Katman 3 — Altyapı &amp; İtibar Servisi</span>
                  <span
                    className="font-mono text-[10px] font-normal px-1.5 py-0.5 rounded-[3px]"
                    style={{ backgroundColor: 'var(--bg-inset)', color: 'var(--ink-secondary)' }}
                  >
                    Asenkron · Yalnızca Domain
                  </span>
                </h3>
              </div>
            </div>

            <div className="flex items-center gap-3 font-mono text-[12px] tabular-nums">
              {repLayer.invoked ? (
                <>
                  <span className="inline-flex items-center gap-1" style={{ color: 'var(--ink-secondary)' }}>
                    <Clock className="h-3 w-3" />
                    {formatMs(repLayer.latency_ms)}
                  </span>
                  <span className="font-semibold">Skor: {repLayer.score}/100</span>
                </>
              ) : (
                <span style={{ color: 'var(--safe-fg)' }}>0 ms · 0 byte</span>
              )}
            </div>
          </div>

          {!repLayer.invoked ? (
            <div
              className="flex items-center justify-between gap-3 rounded-[5px] border px-3 py-2.5 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-inset)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-secondary)',
              }}
            >
              <span>
                <strong style={{ color: 'var(--ink-primary)' }}>Tetiklenmedi</strong> — Mesajda URL
                bulunmadığı için uzak sunucuya istek yapılmadı (0 byte ağ trafiği).
              </span>
              <span className="font-mono text-[10.5px] shrink-0" style={{ color: 'var(--safe-fg)' }}>
                %100 OFFLINE
              </span>
            </div>
          ) : (
            <div className="space-y-2.5">
              {repLayer.domains_checked.map((dom, idx) => {
                const isYoungDomain = dom.domain_age_days !== null && dom.domain_age_days < 14;
                return (
                  <div
                    key={`${dom.domain}-${idx}`}
                    className="rounded-[5px] border p-3 space-y-2.5"
                    style={{
                      backgroundColor: 'var(--bg-inset)',
                      borderColor:
                        dom.threat_intel_hit || isYoungDomain
                          ? 'var(--risk-border)'
                          : 'var(--border-hairline)',
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[12.5px] font-semibold">{dom.domain}</span>
                        {dom.threat_intel_hit && (
                          <span
                            className="inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10.5px] font-semibold"
                            style={{
                              backgroundColor: 'var(--risk-bg)',
                              borderColor: 'var(--risk-border)',
                              color: 'var(--risk-fg)',
                            }}
                          >
                            <ShieldAlert className="h-3 w-3" />
                            <span>
                              Tehdit İstihbaratı: {dom.threat_intel_source ?? 'URLHaus / OpenPhish'}
                            </span>
                          </span>
                        )}
                        {isYoungDomain && (
                          <span
                            className="inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 font-mono text-[10.5px] font-semibold"
                            style={{
                              backgroundColor: 'var(--warn-bg)',
                              borderColor: 'var(--warn-border)',
                              color: 'var(--warn-fg)',
                            }}
                          >
                            &lt;14 gün · Sıfır-Gün Riski
                          </span>
                        )}
                      </div>

                      <span className="font-mono text-[11.5px] font-semibold tabular-nums">
                        Domain Skoru: {dom.risk_score}/100
                      </span>
                    </div>

                    {/* Metadata grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11.5px]">
                      <div
                        className="rounded-[4px] border px-2.5 py-1.5"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      >
                        <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                          Domain Yaşı (WHOIS/RDAP)
                        </div>
                        <div className="mt-0.5 font-mono font-semibold tabular-nums">
                          {dom.domain_age_days !== null ? `${dom.domain_age_days} gün` : 'Bilinmiyor'}
                        </div>
                      </div>

                      <div
                        className="rounded-[4px] border px-2.5 py-1.5"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      >
                        <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                          Kayıt Kuruluşu (Registrar)
                        </div>
                        <div className="mt-0.5 font-mono truncate" title={dom.registrar ?? ''}>
                          {dom.registrar || '—'}
                        </div>
                      </div>

                      <div
                        className="rounded-[4px] border px-2.5 py-1.5"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      >
                        <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                          Sorgu Kaynağı
                        </div>
                        <div className="mt-0.5 font-mono">{dom.whois_source}</div>
                      </div>
                    </div>

                    {/* Redirect Chain */}
                    {dom.redirect_chain && dom.redirect_chain.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[10.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                          Yönlendirme (Redirect) Zinciri ({dom.redirect_chain.length} adım)
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
                          {dom.redirect_chain.map((hop, hIdx) => (
                            <div key={`${hop}-${hIdx}`} className="flex items-center gap-1.5">
                              <span
                                className="inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 break-all"
                                style={{
                                  backgroundColor: 'var(--bg-surface)',
                                  borderColor: 'var(--border-hairline)',
                                }}
                              >
                                <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-60" />
                                <span>{hop}</span>
                              </span>
                              {hIdx < dom.redirect_chain.length - 1 && (
                                <ArrowRight className="h-3 w-3 shrink-0" style={{ color: 'var(--ink-muted)' }} />
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Domain Reasons */}
                    {dom.reasons && dom.reasons.length > 0 && (
                      <ul className="space-y-0.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                        {dom.reasons.map((r, rIdx) => (
                          <li key={rIdx}>• {r}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* LIVE PRIVACY WIRE AUDIT */}
      <PrivacyWireInspector result={result} />
    </div>
  );
}
