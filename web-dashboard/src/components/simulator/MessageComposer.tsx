import { Globe, Info, Loader2, Play, Sparkles, UserCheck } from 'lucide-react';
import type { Channel, DatasetSample } from '../../types/api';
import { CHANNELS } from '../../lib/format';

export interface QuickScenarioItem {
  id: string;
  label: string;
  sample: DatasetSample;
}

interface MessageComposerProps {
  channel: Channel;
  sender: string;
  onChangeSender: (v: string) => void;
  text: string;
  onChangeText: (v: string) => void;
  isKnownContact: boolean;
  onToggleKnownContact: (v: boolean) => void;
  enableLiveReputation: boolean;
  onToggleLiveReputation: (v: boolean) => void;
  onSubmit: () => void;
  analyzing: boolean;
  quickScenarios: QuickScenarioItem[];
  onSelectScenario: (sample: DatasetSample) => void;
  samplesLoading: boolean;
}

export function MessageComposer({
  channel,
  sender,
  onChangeSender,
  text,
  onChangeText,
  isKnownContact,
  onToggleKnownContact,
  enableLiveReputation,
  onToggleLiveReputation,
  onSubmit,
  analyzing,
  quickScenarios,
  onSelectScenario,
  samplesLoading,
}: MessageComposerProps) {
  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || analyzing) return;
    onSubmit();
  };

  return (
    <div className="panel p-3.5 space-y-3">
      {/* Quick Scenario Strip sourced LIVE from /api/datasets/samples */}
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <span
            className="text-[11px] font-semibold uppercase tracking-[0.04em]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            Hızlı Test Senaryoları (Canlı Veri Seti)
          </span>
          <span className="font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
            /api/datasets/samples
          </span>
        </div>

        {samplesLoading ? (
          <div className="flex flex-wrap gap-1.5">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-6 w-28 animate-pulse rounded-[4px]"
                style={{ backgroundColor: 'var(--bg-subtle)' }}
              />
            ))}
          </div>
        ) : quickScenarios.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {quickScenarios.map((item) => {
              const isRisky = item.sample.label === 1;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={analyzing}
                  onClick={() => onSelectScenario(item.sample)}
                  className="inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--bg-inset)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-primary)',
                  }}
                  title={`${item.sample.source_name} · ${CHANNELS[item.sample.channel]?.label ?? item.sample.channel}`}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: isRisky ? 'var(--risk-fg)' : 'var(--safe-fg)',
                    }}
                  />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            Backend hazır olduğunda veri seti senaryoları otomatik yüklenecektir.
          </p>
        )}
      </div>

      {/* Custom Message Form */}
      <form
        onSubmit={handleFormSubmit}
        className="space-y-2.5 pt-2.5 border-t"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="grid grid-cols-1 gap-2">
          <div>
            <label
              htmlFor="sim-sender"
              className="block text-[11px] font-medium mb-1"
              style={{ color: 'var(--ink-secondary)' }}
            >
              Gönderici ({CHANNELS[channel].label})
            </label>
            <input
              id="sim-sender"
              type="text"
              value={sender}
              onChange={(e) => onChangeSender(e.target.value)}
              placeholder="DEMO-SENDER veya PTT-KARGO"
              className="w-full rounded-[5px] border px-2.5 py-1.5 text-[12px] font-mono outline-none"
              style={{
                backgroundColor: 'var(--bg-inset)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-primary)',
              }}
            />
          </div>

          {/* Toggles Row */}
          <div className="grid grid-cols-2 gap-2">
            <label
              className="flex items-center justify-between gap-2 rounded-[5px] border px-2.5 py-1.5 cursor-pointer select-none"
              style={{
                backgroundColor: isKnownContact ? 'var(--safe-bg)' : 'var(--bg-inset)',
                borderColor: isKnownContact ? 'var(--safe-border)' : 'var(--border-hairline)',
              }}
            >
              <span className="flex items-center gap-1.5 text-[11.5px] font-medium">
                <UserCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} />
                <span>Rehberde Kayıtlı</span>
              </span>
              <input
                type="checkbox"
                checked={isKnownContact}
                onChange={(e) => onToggleKnownContact(e.target.checked)}
                className="accent-current h-3.5 w-3.5 cursor-pointer"
              />
            </label>

            <label
              className="flex items-center justify-between gap-2 rounded-[5px] border px-2.5 py-1.5 cursor-pointer select-none"
              style={{
                backgroundColor: 'var(--bg-inset)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <span className="flex items-center gap-1.5 text-[11.5px] font-medium">
                <Globe className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} />
                <span>Canlı WHOIS</span>
              </span>
              <input
                type="checkbox"
                checked={enableLiveReputation}
                onChange={(e) => onToggleLiveReputation(e.target.checked)}
                className="accent-current h-3.5 w-3.5 cursor-pointer"
              />
            </label>
          </div>

          {isKnownContact && (
            <div
              className="flex items-start gap-1.5 rounded-[4px] border px-2.5 py-1.5 text-[11px] leading-snug"
              style={{
                backgroundColor: 'var(--warn-bg)',
                borderColor: 'var(--warn-border)',
                color: 'var(--warn-fg)',
              }}
            >
              <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" strokeWidth={1.7} />
              <span>
                Rehberde kayıtlı göndericilerde yanlış alarm indirimi uygulanır; ancak{' '}
                <strong>OTP / doğrulama kodu talebi</strong> tespit edilirse bu indirim otomatik
                devre dışı kalır.
              </span>
            </div>
          )}

          <div>
            <label
              htmlFor="sim-text"
              className="block text-[11px] font-medium mb-1"
              style={{ color: 'var(--ink-secondary)' }}
            >
              Mesaj Metni
            </label>
            <textarea
              id="sim-text"
              rows={3}
              value={text}
              onChange={(e) => onChangeText(e.target.value)}
              placeholder="Analiz edilecek SMS, WhatsApp, Telegram veya Instagram DM mesajını yazın..."
              className="w-full rounded-[5px] border px-2.5 py-2 text-[12.5px] leading-relaxed outline-none resize-y"
              style={{
                backgroundColor: 'var(--bg-inset)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-primary)',
              }}
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={analyzing || !text.trim()}
          className="flex w-full items-center justify-center gap-2 rounded-[5px] px-3 py-2 text-[12.5px] font-semibold transition-opacity cursor-pointer disabled:opacity-50"
          style={{
            backgroundColor: 'var(--ink-primary)',
            color: 'var(--bg-surface)',
          }}
        >
          {analyzing ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Çok Katmanlı Analiz Çalışıyor...</span>
            </>
          ) : (
            <>
              <Play className="h-3.5 w-3.5 fill-current" />
              <span>Mesajı Gönder &amp; Analiz Et</span>
            </>
          )}
        </button>

        <div
          className="flex items-center justify-between text-[10.5px]"
          style={{ color: 'var(--ink-muted)' }}
        >
          <span className="inline-flex items-center gap-1">
            <Sparkles className="h-3 w-3" />
            Gerçek FastAPI + TF-IDF + Kural Motoru
          </span>
          <span className="font-mono tabular-nums">{text.length} karakter</span>
        </div>
      </form>
    </div>
  );
}
