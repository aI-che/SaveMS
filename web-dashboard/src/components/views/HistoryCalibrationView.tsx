import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Eye,
  History,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sliders,
  Trash2,
} from 'lucide-react';
import type {
  AllowlistEntry,
  AnalyzeResponse,
  Channel,
  DatasetSample,
  HistorySummaryItem,
  SettingsPayload,
} from '../../types/api';
import {
  deleteAllowlistEntry,
  getAllowlist,
  getHistory,
  getHistoryDetail,
  markFeedbackSafe,
  updateSettings,
} from '../../lib/api';
import {
  CHANNEL_LIST,
  CHANNELS,
  formatDateTimeTr,
  formatMs,
  riskLabelTr,
  riskStyles,
} from '../../lib/format';

interface HistoryCalibrationViewProps {
  settings: SettingsPayload | null;
  onSettingsUpdated: (next: SettingsPayload) => void;
  onOpenInSimulator: (sample: DatasetSample) => void;
  refreshSignal: number;
}

const DEFAULT_SETTINGS: SettingsPayload = {
  suspicious_threshold: 40,
  high_threshold: 70,
  contact_trust_offset: 18,
  enable_live_reputation: true,
  auto_dismiss_ms: 7000,
};

export function HistoryCalibrationView({
  settings,
  onSettingsUpdated,
  onOpenInSimulator,
  refreshSignal,
}: HistoryCalibrationViewProps) {
  const [history, setHistory] = useState<HistorySummaryItem[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [channelFilter, setChannelFilter] = useState('');
  const [riskFilter, setRiskFilter] = useState('');

  const [selectedDetail, setSelectedDetail] = useState<AnalyzeResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [allowlist, setAllowlist] = useState<AllowlistEntry[]>([]);
  const [allowlistLoading, setAllowlistLoading] = useState(true);

  const [draftSettings, setDraftSettings] = useState<SettingsPayload>(
    settings ?? DEFAULT_SETTINGS,
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (settings) {
      setDraftSettings(settings);
    }
  }, [settings]);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await getHistory({
        limit: 60,
        channel: channelFilter || undefined,
        risk_level: riskFilter || undefined,
      });
      setHistory(res.items ?? []);
      setHistoryTotal(res.total ?? res.items?.length ?? 0);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Geçmiş yüklenemedi');
    } finally {
      setHistoryLoading(false);
    }
  }, [channelFilter, riskFilter]);

  const loadAllowlist = useCallback(async () => {
    setAllowlistLoading(true);
    try {
      const list = await getAllowlist();
      setAllowlist(list);
    } catch {
      setAllowlist([]);
    } finally {
      setAllowlistLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory, refreshSignal]);

  useEffect(() => {
    void loadAllowlist();
  }, [loadAllowlist, refreshSignal]);

  const handleInspect = async (scanId: number) => {
    setDetailLoading(true);
    try {
      const detail = await getHistoryDetail(scanId);
      setSelectedDetail(detail);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Detay alınamadı');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleMarkSafe = async (item: HistorySummaryItem) => {
    const id = item.scan_id ?? item.id;
    try {
      await markFeedbackSafe({
        scan_id: id,
        sender: item.sender,
        note: 'Geçmiş tablosundan güvenli işaretlendi',
      });
      await Promise.all([loadHistory(), loadAllowlist()]);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Beyaz liste güncellenemedi');
    }
  };

  const handleDeleteAllowlist = async (entryId: number) => {
    try {
      await deleteAllowlistEntry(entryId);
      setAllowlist((prev) => prev.filter((e) => e.id !== entryId));
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Kayıt silinemedi');
    }
  };

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    setSaveMessage(null);
    setErrorMessage(null);
    try {
      // Ensure high_threshold stays above suspicious_threshold
      const payload: SettingsPayload = {
        ...draftSettings,
        high_threshold: Math.max(draftSettings.suspicious_threshold + 5, draftSettings.high_threshold),
      };
      const updated = await updateSettings(payload);
      setDraftSettings(updated);
      onSettingsUpdated(updated);
      setSaveMessage('Kalibrasyon eşikleri SQLite veritabanına kaydedildi.');
      setTimeout(() => setSaveMessage(null), 3200);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Ayarlar kaydedilemedi');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleResetDefaults = () => {
    setDraftSettings(DEFAULT_SETTINGS);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* LEFT MAIN: Persisted SQLite Scan Log */}
      <div className="lg:col-span-8 space-y-4">
        <section className="panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4" strokeWidth={1.7} />
              <div>
                <h2 className="text-[13.5px] font-semibold">
                  Yerel Tarama Geçmişi (SQLite · {historyTotal} kayıt)
                </h2>
                <p className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  Cihaz içi veritabanında saklanan tüm mesaj analizleri ve risk kararları
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={channelFilter}
                onChange={(e) => setChannelFilter(e.target.value)}
                className="rounded-[4px] border px-2 py-1 text-[11.5px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-inset)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-primary)',
                }}
              >
                <option value="">Tüm Kanallar</option>
                {CHANNEL_LIST.map((ch) => (
                  <option key={ch} value={ch}>
                    {CHANNELS[ch].label}
                  </option>
                ))}
              </select>

              <select
                value={riskFilter}
                onChange={(e) => setRiskFilter(e.target.value)}
                className="rounded-[4px] border px-2 py-1 text-[11.5px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-inset)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-primary)',
                }}
              >
                <option value="">Tüm Riskler</option>
                <option value="high">Yüksek Risk</option>
                <option value="suspicious">Şüpheli</option>
                <option value="safe">Güvenli</option>
              </select>

              <button
                type="button"
                onClick={() => void loadHistory()}
                className="inline-flex items-center gap-1 rounded-[4px] border px-2.5 py-1 text-[11.5px] font-medium cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-inset)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <RefreshCw className="h-3 w-3" />
                <span>Yenile</span>
              </button>
            </div>
          </div>

          {errorMessage && (
            <div
              className="rounded-[4px] border px-3 py-2 text-[11.5px] font-mono"
              style={{
                backgroundColor: 'var(--risk-bg)',
                borderColor: 'var(--risk-border)',
                color: 'var(--risk-fg)',
              }}
            >
              {errorMessage}
            </div>
          )}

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
                  <th className="px-3 py-2 font-semibold">Zaman</th>
                  <th className="px-3 py-2 font-semibold">Kanal &amp; Gönderici</th>
                  <th className="px-3 py-2 font-semibold">Mesaj</th>
                  <th className="px-3 py-2 font-semibold text-right">Skor</th>
                  <th className="px-3 py-2 font-semibold text-right">İşlem</th>
                </tr>
              </thead>
              <tbody>
                {historyLoading ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-8 text-center" style={{ color: 'var(--ink-muted)' }}>
                      <Loader2 className="h-4 w-4 animate-spin inline mr-1.5" />
                      Tarama geçmişi yükleniyor...
                    </td>
                  </tr>
                ) : history.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-8 text-center" style={{ color: 'var(--ink-muted)' }}>
                      Henüz kayıtlı tarama yok. Canlı Simülatör üzerinden bir mesaj analiz edin.
                    </td>
                  </tr>
                ) : (
                  history.map((item) => {
                    const id = item.scan_id ?? item.id ?? 0;
                    const rStyle = riskStyles(item.risk_level);
                    const isSelected = selectedDetail?.scan_id === id;
                    return (
                      <tr
                        key={id}
                        className="border-b last:border-b-0 transition-colors"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: isSelected ? 'var(--bg-inset)' : 'transparent',
                        }}
                      >
                        <td className="px-3 py-2 align-top font-mono text-[11px] whitespace-nowrap tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
                          <div>{formatDateTimeTr(item.timestamp)}</div>
                          {item.total_latency_ms !== undefined && (
                            <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                              {formatMs(item.total_latency_ms)}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 align-top whitespace-nowrap">
                          <div className="font-medium text-[11.5px]">
                            {CHANNELS[item.channel]?.shortLabel ?? item.channel}
                          </div>
                          <div className="font-mono text-[10.5px]" style={{ color: 'var(--ink-secondary)' }}>
                            {item.sender}
                          </div>
                        </td>
                        <td className="px-3 py-2 align-top max-w-[300px]">
                          <p className="text-[11.5px] line-clamp-2 leading-snug">{item.text}</p>
                        </td>
                        <td className="px-3 py-2 align-top text-right whitespace-nowrap">
                          <span
                            className="inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums"
                            style={{
                              backgroundColor: rStyle.bg,
                              borderColor: rStyle.border,
                              color: rStyle.fg,
                            }}
                          >
                            {item.final_score} · {riskLabelTr(item.risk_level)}
                          </span>
                        </td>
                        <td className="px-3 py-2 align-top text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleInspect(id)}
                              className="rounded-[4px] border p-1 cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-inset)',
                                borderColor: 'var(--border-hairline)',
                              }}
                              title="Kayıt Detayını İncele"
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onOpenInSimulator({
                                  id: `hist-${id}`,
                                  source_id: 'history',
                                  source_name: 'Tarama Geçmişi',
                                  language: 'tr',
                                  channel: (item.channel as Channel) || 'sms',
                                  sender: item.sender,
                                  text: item.text,
                                  label: item.risk_level === 'safe' ? 0 : 1,
                                  category: 'history',
                                  is_known_contact: Boolean(item.is_known_contact),
                                })
                              }
                              className="rounded-[4px] border p-1 cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-inset)',
                                borderColor: 'var(--border-hairline)',
                              }}
                              title="Canlı Simülatörde Tekrar Çalıştır"
                            >
                              <Play className="h-3.5 w-3.5" />
                            </button>
                            {!item.allowlisted && item.risk_level !== 'safe' && (
                              <button
                                type="button"
                                onClick={() => void handleMarkSafe(item)}
                                className="rounded-[4px] border px-1.5 py-1 text-[10.5px] font-medium cursor-pointer inline-flex items-center gap-1"
                                style={{
                                  backgroundColor: 'var(--bg-surface)',
                                  borderColor: 'var(--border-strong)',
                                }}
                                title="Göndericiyi Güvenli İşaretle"
                              >
                                <Check className="h-3 w-3" />
                                <span>Güvenli</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Selected History Record Inspector */}
        {(detailLoading || selectedDetail) && (
          <section className="panel p-4 space-y-3">
            {detailLoading ? (
              <div className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Kayıt detayı yükleniyor...</span>
              </div>
            ) : selectedDetail ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-[13px]">
                    Kayıt #{selectedDetail.scan_id} — Adli Özet
                  </div>
                  <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    Cihaz içi: {formatMs(selectedDetail.on_device_latency_ms)} · Toplam:{' '}
                    {formatMs(selectedDetail.total_latency_ms)}
                  </span>
                </div>

                <div
                  className="rounded-[5px] border p-3 text-[12.5px] leading-relaxed"
                  style={{
                    backgroundColor: 'var(--bg-inset)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  {selectedDetail.text}
                </div>

                <div className="grid grid-cols-3 gap-2 font-mono text-[11.5px]">
                  <div className="panel-inset p-2.5">
                    <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                      Katman 1 · Kural
                    </div>
                    <div className="font-semibold mt-0.5 tabular-nums">
                      {selectedDetail.layers.rule_engine.score}/100 (
                      {selectedDetail.layers.rule_engine.signals.length} sinyal)
                    </div>
                  </div>
                  <div className="panel-inset p-2.5">
                    <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                      Katman 2 · NLP
                    </div>
                    <div className="font-semibold mt-0.5 tabular-nums">
                      {selectedDetail.layers.nlp_classifier.score}/100
                    </div>
                  </div>
                  <div className="panel-inset p-2.5">
                    <div className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                      Katman 3 · İtibar
                    </div>
                    <div className="font-semibold mt-0.5 tabular-nums">
                      {selectedDetail.layers.reputation.invoked
                        ? `${selectedDetail.layers.reputation.score}/100`
                        : '0 byte (URL yok)'}
                    </div>
                  </div>
                </div>
              </>
            ) : null}
          </section>
        )}
      </div>

      {/* RIGHT COLUMN: Live Calibration Controls + Allowlist */}
      <div className="lg:col-span-4 space-y-4">
        {/* Calibration Sliders */}
        <section className="panel p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sliders className="h-4 w-4" strokeWidth={1.7} />
              <div>
                <h2 className="text-[13.5px] font-semibold">Risk Kalibrasyon Eşikleri</h2>
                <p className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  PUT /api/settings ile canlı güncellenir
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleResetDefaults}
              className="inline-flex items-center gap-1 text-[11px] hover:underline cursor-pointer"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <RotateCcw className="h-3 w-3" />
              <span>Varsayılan</span>
            </button>
          </div>

          <div className="space-y-3.5">
            <SliderField
              label="Şüpheli Eşiği (Sarı Mini Pop-up)"
              value={draftSettings.suspicious_threshold}
              min={20}
              max={65}
              step={1}
              unit="puan"
              onChange={(val) =>
                setDraftSettings((prev) => ({
                  ...prev,
                  suspicious_threshold: val,
                  high_threshold: Math.max(val + 5, prev.high_threshold),
                }))
              }
            />

            <SliderField
              label="Yüksek Risk Eşiği (Kırmızı Mini Pop-up)"
              value={draftSettings.high_threshold}
              min={45}
              max={95}
              step={1}
              unit="puan"
              onChange={(val) =>
                setDraftSettings((prev) => ({
                  ...prev,
                  high_threshold: Math.max(prev.suspicious_threshold + 5, val),
                }))
              }
            />

            <SliderField
              label="Rehber Güven İndirimi (OTP Hariç)"
              value={draftSettings.contact_trust_offset}
              min={0}
              max={35}
              step={1}
              unit="-puan"
              onChange={(val) =>
                setDraftSettings((prev) => ({ ...prev, contact_trust_offset: val }))
              }
            />

            <SliderField
              label="Pop-up Otomatik Kapanma Süresi"
              value={draftSettings.auto_dismiss_ms}
              min={3000}
              max={15000}
              step={500}
              unit="ms"
              onChange={(val) =>
                setDraftSettings((prev) => ({ ...prev, auto_dismiss_ms: val }))
              }
            />

            <label
              className="flex items-center justify-between gap-2 rounded-[5px] border px-3 py-2 cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-inset)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <div>
                <div className="text-[12px] font-medium">Canlı WHOIS &amp; Redirect Çözücü</div>
                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                  URL içeren mesajlarda gerçek RDAP/HTTP yönlendirme sorgusu
                </div>
              </div>
              <input
                type="checkbox"
                checked={draftSettings.enable_live_reputation}
                onChange={(e) =>
                  setDraftSettings((prev) => ({
                    ...prev,
                    enable_live_reputation: e.target.checked,
                  }))
                }
                className="h-4 w-4 cursor-pointer accent-current"
              />
            </label>
          </div>

          {saveMessage && (
            <div
              className="flex items-center gap-1.5 rounded-[4px] border px-2.5 py-1.5 text-[11.5px]"
              style={{
                backgroundColor: 'var(--safe-bg)',
                borderColor: 'var(--safe-border)',
                color: 'var(--safe-fg)',
              }}
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>{saveMessage}</span>
            </div>
          )}

          <button
            type="button"
            disabled={savingSettings}
            onClick={() => void handleSaveSettings()}
            className="flex w-full items-center justify-center gap-1.5 rounded-[5px] px-3 py-2 text-[12.5px] font-semibold cursor-pointer disabled:opacity-50"
            style={{
              backgroundColor: 'var(--ink-primary)',
              color: 'var(--bg-surface)',
            }}
          >
            {savingSettings ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            <span>Kalibrasyonu Kaydet</span>
          </button>
        </section>

        {/* Local Allowlist Management */}
        <section className="panel p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4" style={{ color: 'var(--safe-fg)' }} strokeWidth={1.7} />
              <div>
                <h2 className="text-[13.5px] font-semibold">
                  Yerel Beyaz Liste ({allowlist.length})
                </h2>
                <p className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  &quot;Güvenli İşaretle&quot; geri bildirimleri yalnızca cihazda tutulur
                </p>
              </div>
            </div>
          </div>

          {allowlistLoading ? (
            <p className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              Yükleniyor...
            </p>
          ) : allowlist.length === 0 ? (
            <div
              className="rounded-[5px] border border-dashed p-3 text-[11.5px]"
              style={{
                borderColor: 'var(--border-strong)',
                color: 'var(--ink-muted)',
              }}
            >
              Henüz beyaz listeye eklenmiş gönderici veya alan adı yok. Mini pop-up üzerindeki
              &quot;Güvenli İşaretle&quot; aksiyonu ile ekleyebilirsiniz.
            </div>
          ) : (
            <ul className="space-y-2">
              {allowlist.map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-start justify-between gap-2 rounded-[5px] border p-2.5"
                  style={{
                    backgroundColor: 'var(--bg-inset)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="rounded-[3px] border px-1.5 py-0.5 font-mono text-[9.5px] uppercase"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        {entry.entry_type === 'domain' ? 'Domain' : 'Gönderici'}
                      </span>
                      <span className="font-mono text-[11.5px] font-medium truncate">
                        {entry.value}
                      </span>
                    </div>
                    {entry.note && (
                      <p className="mt-1 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                        {entry.note}
                      </p>
                    )}
                    <div className="mt-0.5 font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                      {formatDateTimeTr(entry.created_at)}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleDeleteAllowlist(entry.id)}
                    className="rounded-[4px] border p-1.5 shrink-0 hover:opacity-80 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--risk-fg)',
                    }}
                    title="Beyaz listeden çıkar"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function SliderField({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[12px]">
        <span style={{ color: 'var(--ink-secondary)' }}>{label}</span>
        <span className="font-mono font-semibold tabular-nums">
          {value} {unit}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="precision-slider"
      />
    </div>
  );
}
