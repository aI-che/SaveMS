import { useState } from 'react';
import {
  CheckCircle2,
  Lock,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type { AnalyzeResponse, PrivacyViolationTestResult } from '../../types/api';
import { runPrivacyViolationTest } from '../../lib/api';

interface PrivacyWireInspectorProps {
  result: AnalyzeResponse;
}

export function PrivacyWireInspector({ result }: PrivacyWireInspectorProps) {
  const [testing, setTesting] = useState(false);
  const [violationResult, setViolationResult] = useState<PrivacyViolationTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const audit = result.privacy_audit;
  const zeroOutbound = !audit.outbound_payload || audit.outbound_bytes === 0;

  const handleViolationTest = async () => {
    setTesting(true);
    setTestError(null);
    try {
      const domains = result.layers.rule_engine.extracted_domains;
      const res = await runPrivacyViolationTest(result.text, result.sender, domains);
      setViolationResult(res);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Bağlantı hatası');
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="panel p-4 space-y-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Lock className="h-4 w-4" style={{ color: 'var(--safe-fg)' }} strokeWidth={1.75} />
          <div>
            <h3 className="text-[13px] font-semibold tracking-[-0.01em]">
              Canlı Gizlilik Denetimi (Sıfır Mesaj Aktarımı)
            </h3>
            <p className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
              Mesaj içeriği ve gönderici yalnızca cihaz içinde işlenir; harici API&apos;ye sadece
              ayıklanan domain gider.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            className="inline-flex items-center gap-1 rounded-[4px] border px-2 py-0.5 font-mono text-[10.5px] font-medium tabular-nums"
            style={{
              backgroundColor: 'var(--safe-bg)',
              borderColor: 'var(--safe-border)',
              color: 'var(--safe-fg)',
            }}
          >
            <ShieldCheck className="h-3 w-3" />
            <span>Ağ: {audit.outbound_bytes} byte</span>
          </span>

          <button
            type="button"
            disabled={testing}
            onClick={handleViolationTest}
            className="inline-flex items-center gap-1.5 rounded-[4px] border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-inset)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-primary)',
            }}
            title="POST /api/reputation/domain ucuna bilerek mesaj metni göndererek sunucu taraflı HTTP 422 reddini canlı kanıtla"
          >
            <Terminal className="h-3 w-3" />
            <span>{testing ? 'Test Ediliyor...' : 'Gizlilik İhlali Testi (422)'}</span>
          </button>
        </div>
      </div>

      {/* Side-by-side Wire Audit Diff */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* Left: Strictly Local On-Device Fields */}
        <div
          className="rounded-[5px] border p-3 flex flex-col justify-between"
          style={{
            backgroundColor: 'var(--bg-inset)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.04em]">
                Cihaz İçi (Yerel)
              </span>
              <span
                className="font-mono text-[9.5px] font-semibold px-1.5 py-0.5 rounded-[3px] border"
                style={{
                  backgroundColor: 'var(--safe-bg)',
                  borderColor: 'var(--safe-border)',
                  color: 'var(--safe-fg)',
                }}
              >
                CİHAZ DIŞINA ÇIKMAZ
              </span>
            </div>

            <div className="space-y-1.5 font-mono text-[11px]">
              <div className="flex items-center justify-between gap-2 py-1 border-b" style={{ borderColor: 'var(--border-hairline)' }}>
                <span style={{ color: 'var(--ink-secondary)' }}>text</span>
                <span className="truncate max-w-[220px]" style={{ color: 'var(--ink-primary)' }}>
                  &quot;{result.text.slice(0, 42)}
                  {result.text.length > 42 ? '…' : ''}&quot;
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 py-1 border-b" style={{ borderColor: 'var(--border-hairline)' }}>
                <span style={{ color: 'var(--ink-secondary)' }}>sender</span>
                <span style={{ color: 'var(--ink-primary)' }}>{result.sender}</span>
              </div>
              <div className="flex items-center justify-between gap-2 py-1 border-b" style={{ borderColor: 'var(--border-hairline)' }}>
                <span style={{ color: 'var(--ink-secondary)' }}>channel</span>
                <span style={{ color: 'var(--ink-primary)' }}>{result.channel}</span>
              </div>
              <div className="flex items-center justify-between gap-2 py-1">
                <span style={{ color: 'var(--ink-secondary)' }}>is_known_contact</span>
                <span style={{ color: 'var(--ink-primary)' }}>
                  {result.is_known_contact ? 'true' : 'false'}
                </span>
              </div>
            </div>
          </div>

          <div
            className="mt-2.5 pt-2 border-t flex items-center justify-between text-[10.5px] font-mono"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
          >
            <span>message_text_transmitted:</span>
            <span className="font-semibold" style={{ color: 'var(--safe-fg)' }}>
              {String(audit.message_text_transmitted)}
            </span>
          </div>
        </div>

        {/* Right: Outbound Anonymous Request */}
        <div
          className="rounded-[5px] border p-3 flex flex-col justify-between"
          style={{
            backgroundColor: 'var(--bg-inset)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.04em]">
                <Radio className="h-3 w-3" />
                <span>Ağa Giden Anonim İstek</span>
              </span>
              <span
                className="font-mono text-[10px] tabular-nums"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {audit.outbound_endpoint ?? 'İstek yok'}
              </span>
            </div>

            {zeroOutbound ? (
              <div
                className="rounded-[4px] border border-dashed p-3 text-[11.5px] font-mono"
                style={{
                  borderColor: 'var(--safe-border)',
                  backgroundColor: 'var(--safe-bg)',
                  color: 'var(--safe-fg)',
                }}
              >
                <div className="font-semibold">0 byte ağ trafiği</div>
                <div className="mt-1 text-[10.5px] opacity-90">
                  Mesajda URL bulunmadığı için Katman 3 tetiklenmedi. Tüm analiz %100 çevrimdışı
                  cihaz içi tamamlandı.
                </div>
              </div>
            ) : (
              <pre
                className="overflow-x-auto rounded-[4px] border p-2.5 font-mono text-[11px] leading-relaxed"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-primary)',
                }}
              >
                {JSON.stringify(audit.outbound_payload, null, 2)}
              </pre>
            )}
          </div>

          <div
            className="mt-2.5 pt-2 border-t flex items-center justify-between text-[10.5px] font-mono"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
          >
            <span>sender_transmitted:</span>
            <span className="font-semibold" style={{ color: 'var(--safe-fg)' }}>
              {String(audit.sender_transmitted)}
            </span>
          </div>
        </div>
      </div>

      {/* Live HTTP 422 Privacy Violation Proof Result */}
      {testError && (
        <div
          className="rounded-[5px] border px-3 py-2 text-[11.5px] font-mono"
          style={{
            backgroundColor: 'var(--risk-bg)',
            borderColor: 'var(--risk-border)',
            color: 'var(--risk-fg)',
          }}
        >
          Test hatası: {testError}
        </div>
      )}

      {violationResult && (
        <div
          className="rounded-[5px] border p-3 space-y-2"
          style={{
            backgroundColor: violationResult.status === 422 ? 'var(--safe-bg)' : 'var(--risk-bg)',
            borderColor:
              violationResult.status === 422 ? 'var(--safe-border)' : 'var(--risk-border)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {violationResult.status === 422 ? (
                <CheckCircle2 className="h-4 w-4" style={{ color: 'var(--safe-fg)' }} />
              ) : (
                <ShieldAlert className="h-4 w-4" style={{ color: 'var(--risk-fg)' }} />
              )}
              <span
                className="text-[12px] font-semibold"
                style={{
                  color: violationResult.status === 422 ? 'var(--safe-fg)' : 'var(--risk-fg)',
                }}
              >
                {violationResult.status === 422
                  ? 'Kanıtlandı: Backend mesaj metni içeren isteği HTTP 422 ile reddetti'
                  : `Beklenmeyen yanıt: HTTP ${violationResult.status}`}
              </span>
            </div>
            <span className="font-mono text-[10.5px] tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
              POST /api/reputation/domain · {violationResult.durationMs} ms
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            <div>
              <div className="text-[10px] font-mono uppercase mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Gönderilen Yasaklı İstek (text + sender)
              </div>
              <pre
                className="overflow-x-auto max-h-36 rounded-[4px] border p-2 font-mono text-[10.5px]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-primary)',
                }}
              >
                {JSON.stringify(violationResult.sentPayload, null, 2)}
              </pre>
            </div>
            <div>
              <div className="text-[10px] font-mono uppercase mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Sunucu Yanıtı (HTTP {violationResult.status} · extra=&quot;forbid&quot;)
              </div>
              <pre
                className="overflow-x-auto max-h-36 rounded-[4px] border p-2 font-mono text-[10.5px]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-primary)',
                }}
              >
                {JSON.stringify(violationResult.responseBody, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
