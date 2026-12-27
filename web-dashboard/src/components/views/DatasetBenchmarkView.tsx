import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Database,
  ExternalLink,
  FlaskConical,
  Loader2,
  Play,
  RefreshCw,
  Search,
} from 'lucide-react';
import type {
  DatasetManifest,
  DatasetSample,
  ModelMetrics,
} from '../../types/api';
import { getDatasetManifest, getDatasetSamples, getModelMetrics } from '../../lib/api';
import { CHANNELS, formatMs, formatNumberTr, formatPct } from '../../lib/format';

interface DatasetBenchmarkViewProps {
  onTestInSimulator: (sample: DatasetSample) => void;
}

export function DatasetBenchmarkView({ onTestInSimulator }: DatasetBenchmarkViewProps) {
  const [manifest, setManifest] = useState<DatasetManifest | null>(null);
  const [metrics, setMetrics] = useState<ModelMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Sample Explorer state
  const [samples, setSamples] = useState<DatasetSample[]>([]);
  const [samplesTotal, setSamplesTotal] = useState(0);
  const [samplesLoading, setSamplesLoading] = useState(false);
  const [sourceFilter, setSourceFilter] = useState('');
  const [labelFilter, setLabelFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const loadCoreData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [m, met] = await Promise.all([getDatasetManifest(), getModelMetrics()]);
      setManifest(m);
      setMetrics(met);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Veri seti veya model metrikleri alınamadı');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSamples = useCallback(async () => {
    setSamplesLoading(true);
    try {
      const res = await getDatasetSamples({
        source: sourceFilter || undefined,
        label: labelFilter || undefined,
        q: searchQuery.trim() || undefined,
        limit: 40,
      });
      setSamples(res.samples ?? []);
      setSamplesTotal(res.total ?? res.samples?.length ?? 0);
    } catch {
      setSamples([]);
      setSamplesTotal(0);
    } finally {
      setSamplesLoading(false);
    }
  }, [sourceFilter, labelFilter, searchQuery]);

  useEffect(() => {
    void loadCoreData();
  }, [loadCoreData]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadSamples();
    }, 180);
    return () => clearTimeout(timer);
  }, [loadSamples]);

  if (loading) {
    return (
      <div className="panel p-10 flex items-center justify-center gap-2 text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Veri seti manifesti ve model benchmark metrikleri yükleniyor...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div
        className="panel p-6 space-y-3"
        style={{ borderColor: 'var(--risk-border)', backgroundColor: 'var(--risk-bg)' }}
      >
        <div className="font-semibold text-[13.5px]" style={{ color: 'var(--risk-fg)' }}>
          Veri Seti / Model Metrikleri Yüklenemedi
        </div>
        <p className="font-mono text-[12px]">{error}</p>
        <button
          type="button"
          onClick={() => void loadCoreData()}
          className="inline-flex items-center gap-1.5 rounded-[4px] border px-3 py-1.5 text-[12px] font-medium cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Tekrar Dene</span>
        </button>
      </div>
    );
  }

  const cm = metrics?.confusion_matrix;
  const cmTotal = cm ? cm.tn + cm.fp + cm.fn + cm.tp : 0;

  const maxRiskWeight = Math.max(
    0.1,
    ...(metrics?.top_risk_features ?? []).map((f) => Math.abs(f.weight)),
  );
  const maxSafeWeight = Math.max(
    0.1,
    ...(metrics?.top_safe_features ?? []).map((f) => Math.abs(f.weight)),
  );

  return (
    <div className="space-y-5">
      {/* TOP KPI STRIP */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
        <KpiCard
          label="Toplam Kayıt"
          value={formatNumberTr(manifest?.total_records)}
          sub={`${manifest?.sources.length ?? 0} kaynak`}
        />
        <KpiCard
          label="Riskli / Ham"
          value={`${formatNumberTr(manifest?.total_phishing_spam)} / ${formatNumberTr(manifest?.total_ham)}`}
          sub="Birleşik korpus"
        />
        <KpiCard
          label="Tehdit Domain"
          value={formatNumberTr(manifest?.threat_domains_count)}
          sub="URLHaus + OpenPhish"
        />
        <KpiCard
          label="Test F1 Skoru"
          value={formatPct(metrics?.metrics.f1, 2)}
          sub={`Acc: ${formatPct(metrics?.metrics.accuracy, 1)}`}
          accent="safe"
        />
        <KpiCard
          label="ROC-AUC"
          value={metrics ? metrics.metrics.roc_auc.toFixed(4) : '—'}
          sub={`Prec: ${formatPct(metrics?.metrics.precision, 1)}`}
        />
        <KpiCard
          label="Yanlış Pozitif (FPR)"
          value={formatPct(metrics?.metrics.false_positive_rate, 2)}
          sub={`Rec: ${formatPct(metrics?.metrics.recall, 1)}`}
        />
        <KpiCard
          label="Ort. Çıkarım"
          value={formatMs(metrics?.avg_inference_ms)}
          sub="Cihaz içi TF-IDF"
        />
      </div>

      {/* MULTI-SOURCE DATASET PROVENANCE TABLE */}
      {manifest && (
        <section className="panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4" strokeWidth={1.7} />
              <div>
                <h2 className="text-[13.5px] font-semibold">
                  Çok Kaynaklı Veri Seti Envanteri &amp; Provenans
                </h2>
                <p className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  Eğitim ve doğrulama hattında birleştirilen gerçek açık veri setleri ve Türkçe
                  sosyal mühendislik senaryoları
                </p>
              </div>
            </div>
            <span className="font-mono text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              dataset_manifest.json
            </span>
          </div>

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
                  <th className="px-3 py-2 font-semibold">Veri Kaynağı</th>
                  <th className="px-3 py-2 font-semibold">Dil</th>
                  <th className="px-3 py-2 font-semibold text-right">Kayıt</th>
                  <th className="px-3 py-2 font-semibold min-w-[200px]">Riskli / Güvenli Dağılımı</th>
                  <th className="px-3 py-2 font-semibold text-right">Kaynak</th>
                </tr>
              </thead>
              <tbody>
                {manifest.sources.map((src) => {
                  const total = Math.max(1, src.total);
                  const riskyPct = (src.risky / total) * 100;
                  const safePct = (src.safe / total) * 100;
                  return (
                    <tr
                      key={src.id}
                      className="border-b last:border-b-0"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <td className="px-3 py-2.5 align-top">
                        <div className="font-semibold">{src.name}</div>
                        <div className="text-[11px] mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
                          {src.description}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        <span
                          className="inline-block rounded-[3px] border px-1.5 py-0.5 font-mono text-[10.5px] uppercase"
                          style={{
                            backgroundColor: 'var(--bg-inset)',
                            borderColor: 'var(--border-hairline)',
                          }}
                        >
                          {src.language}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 align-top text-right font-mono font-semibold tabular-nums">
                        {formatNumberTr(src.total)}
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        <div className="flex items-center justify-between font-mono text-[10.5px] mb-1 tabular-nums">
                          <span style={{ color: 'var(--risk-fg)' }}>
                            Riskli: {formatNumberTr(src.risky)} ({riskyPct.toFixed(0)}%)
                          </span>
                          <span style={{ color: 'var(--safe-fg)' }}>
                            Güvenli: {formatNumberTr(src.safe)} ({safePct.toFixed(0)}%)
                          </span>
                        </div>
                        <div
                          className="flex h-2 w-full overflow-hidden rounded-[2px]"
                          style={{ backgroundColor: 'var(--bg-subtle)' }}
                        >
                          <div
                            style={{ width: `${riskyPct}%`, backgroundColor: 'var(--risk-fg)' }}
                          />
                          <div
                            style={{ width: `${safePct}%`, backgroundColor: 'var(--safe-fg)' }}
                          />
                        </div>
                      </td>
                      <td className="px-3 py-2.5 align-top text-right whitespace-nowrap">
                        {src.origin_url && src.origin_url.startsWith('http') ? (
                          <a
                            href={src.origin_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-mono text-[11px] hover:underline"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            <span>Bağlantı</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            Yerel / Kürasyon
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* MODEL BENCHMARK PANEL */}
      {metrics && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Model Comparison + Per-source + Confusion Matrix */}
          <section className="panel p-4 space-y-4 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4" strokeWidth={1.7} />
                <div>
                  <h2 className="text-[13.5px] font-semibold">Model Değerlendirme &amp; Karşılaştırma</h2>
                  <p className="text-[11px] font-mono" style={{ color: 'var(--ink-secondary)' }}>
                    {metrics.model_name} · Train {formatNumberTr(metrics.train_size)} / Val{' '}
                    {formatNumberTr(metrics.val_size)} / Test {formatNumberTr(metrics.test_size)}
                  </p>
                </div>
              </div>
            </div>

            {/* 2x2 Confusion Matrix */}
            {cm && (
              <div>
                <div
                  className="text-[11px] font-semibold uppercase tracking-[0.04em] mb-2"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  Karışıklık Matrisi (Test Seti · n={formatNumberTr(cmTotal)})
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div
                    className="rounded-[5px] border p-3"
                    style={{ backgroundColor: 'var(--safe-bg)', borderColor: 'var(--safe-border)' }}
                  >
                    <div className="flex items-center justify-between text-[10.5px] font-mono">
                      <span style={{ color: 'var(--safe-fg)' }}>Doğru Negatif (TN)</span>
                      <span style={{ color: 'var(--safe-fg)' }}>
                        {cmTotal ? ((cm.tn / cmTotal) * 100).toFixed(1) : '0'}%
                      </span>
                    </div>
                    <div
                      className="mt-1 font-mono text-[22px] font-bold tabular-nums"
                      style={{ color: 'var(--safe-fg)' }}
                    >
                      {formatNumberTr(cm.tn)}
                    </div>
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      Güvenli mesaj → Doğru şekilde sessiz
                    </div>
                  </div>

                  <div
                    className="rounded-[5px] border p-3"
                    style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)' }}
                  >
                    <div className="flex items-center justify-between text-[10.5px] font-mono">
                      <span style={{ color: 'var(--warn-fg)' }}>Yanlış Pozitif (FP)</span>
                      <span style={{ color: 'var(--warn-fg)' }}>
                        {cmTotal ? ((cm.fp / cmTotal) * 100).toFixed(1) : '0'}%
                      </span>
                    </div>
                    <div
                      className="mt-1 font-mono text-[22px] font-bold tabular-nums"
                      style={{ color: 'var(--warn-fg)' }}
                    >
                      {formatNumberTr(cm.fp)}
                    </div>
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      Normal mesaj → Yanlış alarm
                    </div>
                  </div>

                  <div
                    className="rounded-[5px] border p-3"
                    style={{ backgroundColor: 'var(--risk-bg)', borderColor: 'var(--risk-border)' }}
                  >
                    <div className="flex items-center justify-between text-[10.5px] font-mono">
                      <span style={{ color: 'var(--risk-fg)' }}>Yanlış Negatif (FN)</span>
                      <span style={{ color: 'var(--risk-fg)' }}>
                        {cmTotal ? ((cm.fn / cmTotal) * 100).toFixed(1) : '0'}%
                      </span>
                    </div>
                    <div
                      className="mt-1 font-mono text-[22px] font-bold tabular-nums"
                      style={{ color: 'var(--risk-fg)' }}
                    >
                      {formatNumberTr(cm.fn)}
                    </div>
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      Saldırı mesajı → Gözden kaçan
                    </div>
                  </div>

                  <div
                    className="rounded-[5px] border p-3"
                    style={{ backgroundColor: 'var(--safe-bg)', borderColor: 'var(--safe-border)' }}
                  >
                    <div className="flex items-center justify-between text-[10.5px] font-mono">
                      <span style={{ color: 'var(--safe-fg)' }}>Doğru Pozitif (TP)</span>
                      <span style={{ color: 'var(--safe-fg)' }}>
                        {cmTotal ? ((cm.tp / cmTotal) * 100).toFixed(1) : '0'}%
                      </span>
                    </div>
                    <div
                      className="mt-1 font-mono text-[22px] font-bold tabular-nums"
                      style={{ color: 'var(--safe-fg)' }}
                    >
                      {formatNumberTr(cm.tp)}
                    </div>
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      Saldırı mesajı → Yakalandı
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Model Comparison Table */}
            {metrics.model_comparison && metrics.model_comparison.length > 0 && (
              <div>
                <div
                  className="text-[11px] font-semibold uppercase tracking-[0.04em] mb-2"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  Aday Sınıflandırıcı Kıyaslaması (Aynı Test Bölünmesi)
                </div>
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
                        <th className="px-3 py-1.5 font-semibold">Model Mimarisi</th>
                        <th className="px-3 py-1.5 font-semibold text-right">F1</th>
                        <th className="px-3 py-1.5 font-semibold text-right">ROC-AUC</th>
                        <th className="px-3 py-1.5 font-semibold text-right">Gecikme</th>
                      </tr>
                    </thead>
                    <tbody>
                      {metrics.model_comparison.map((row, idx) => (
                        <tr
                          key={row.name}
                          className="border-b last:border-b-0"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: idx === 0 ? 'var(--bg-inset)' : 'transparent',
                          }}
                        >
                          <td className="px-3 py-2 font-medium">
                            <span>{row.name}</span>
                            {idx === 0 && (
                              <span
                                className="ml-2 rounded-[3px] border px-1.5 py-0.5 font-mono text-[9.5px]"
                                style={{
                                  backgroundColor: 'var(--safe-bg)',
                                  borderColor: 'var(--safe-border)',
                                  color: 'var(--safe-fg)',
                                }}
                              >
                                AKTİF
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                            {formatPct(row.f1, 2)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {row.roc_auc.toFixed(4)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {formatMs(row.avg_inference_ms)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Per-Source Metrics */}
            {metrics.per_source_metrics && metrics.per_source_metrics.length > 0 && (
              <div>
                <div
                  className="text-[11px] font-semibold uppercase tracking-[0.04em] mb-2"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  Kaynak Bazlı Test Performansı
                </div>
                <div
                  className="overflow-x-auto rounded-[5px] border"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <table className="w-full text-left border-collapse text-[11.5px]">
                    <thead>
                      <tr
                        className="border-b text-[10px] uppercase tracking-[0.04em]"
                        style={{
                          backgroundColor: 'var(--bg-inset)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        <th className="px-3 py-1.5 font-semibold">Kaynak</th>
                        <th className="px-3 py-1.5 font-semibold text-right">n</th>
                        <th className="px-3 py-1.5 font-semibold text-right">Acc</th>
                        <th className="px-3 py-1.5 font-semibold text-right">Prec</th>
                        <th className="px-3 py-1.5 font-semibold text-right">Rec</th>
                        <th className="px-3 py-1.5 font-semibold text-right">F1</th>
                      </tr>
                    </thead>
                    <tbody>
                      {metrics.per_source_metrics.map((row) => (
                        <tr
                          key={row.source_id}
                          className="border-b last:border-b-0"
                          style={{ borderColor: 'var(--border-hairline)' }}
                        >
                          <td className="px-3 py-1.5 font-medium">{row.source_name}</td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                            {formatNumberTr(row.test_count)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                            {formatPct(row.accuracy, 1)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                            {formatPct(row.precision, 1)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                            {formatPct(row.recall, 1)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono font-semibold tabular-nums">
                            {formatPct(row.f1, 1)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>

          {/* Right: Top Risk vs Top Safe TF-IDF Features */}
          <section className="panel p-4 space-y-4 lg:col-span-5">
            <div className="flex items-center gap-2">
              <FlaskConical className="h-4 w-4" strokeWidth={1.7} />
              <div>
                <h2 className="text-[13.5px] font-semibold">
                  TF-IDF En Yüksek Ağırlıklı Özellikler
                </h2>
                <p className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  Lojistik regresyon katsayıları (kelime + karakter n-gram)
                </p>
              </div>
            </div>

            <div className="space-y-4">
              {/* Top Risk Features */}
              <div>
                <div
                  className="text-[11px] font-semibold uppercase tracking-[0.04em] mb-2"
                  style={{ color: 'var(--risk-fg)' }}
                >
                  Riski Artıran Özellikler (Phishing / Smishing)
                </div>
                <div className="space-y-1.5">
                  {(metrics.top_risk_features ?? []).slice(0, 10).map((f, idx) => (
                    <div
                      key={`risk-${f.feature}-${idx}`}
                      className="grid grid-cols-[120px_1fr_48px] items-center gap-2 text-[11.5px]"
                    >
                      <span className="font-mono truncate" title={f.feature}>
                        {f.feature}
                      </span>
                      <div
                        className="h-2 rounded-[2px] overflow-hidden"
                        style={{ backgroundColor: 'var(--bg-subtle)' }}
                      >
                        <div
                          className="h-full"
                          style={{
                            width: `${(Math.abs(f.weight) / maxRiskWeight) * 100}%`,
                            backgroundColor: 'var(--risk-fg)',
                          }}
                        />
                      </div>
                      <span
                        className="font-mono text-[11px] text-right tabular-nums"
                        style={{ color: 'var(--risk-fg)' }}
                      >
                        +{Math.abs(f.weight).toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Top Safe Features */}
              <div className="pt-3 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                <div
                  className="text-[11px] font-semibold uppercase tracking-[0.04em] mb-2"
                  style={{ color: 'var(--safe-fg)' }}
                >
                  Güvenli Yöne Çeken Özellikler (Normal Mesaj)
                </div>
                <div className="space-y-1.5">
                  {(metrics.top_safe_features ?? []).slice(0, 10).map((f, idx) => (
                    <div
                      key={`safe-${f.feature}-${idx}`}
                      className="grid grid-cols-[120px_1fr_48px] items-center gap-2 text-[11.5px]"
                    >
                      <span className="font-mono truncate" title={f.feature}>
                        {f.feature}
                      </span>
                      <div
                        className="h-2 rounded-[2px] overflow-hidden"
                        style={{ backgroundColor: 'var(--bg-subtle)' }}
                      >
                        <div
                          className="h-full"
                          style={{
                            width: `${(Math.abs(f.weight) / maxSafeWeight) * 100}%`,
                            backgroundColor: 'var(--safe-fg)',
                          }}
                        />
                      </div>
                      <span
                        className="font-mono text-[11px] text-right tabular-nums"
                        style={{ color: 'var(--safe-fg)' }}
                      >
                        -{Math.abs(f.weight).toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* INTERACTIVE DATASET SAMPLE EXPLORER */}
      <section className="panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[13.5px] font-semibold">
              Etkileşimli Veri Seti Örnek Gezgini
            </h2>
            <p className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
              Gerçek veri setinden herhangi bir mesajı filtreleyin ve tek tıkla Canlı Simülatör
              üzerinde test edin ({formatNumberTr(samplesTotal)} eşleşen kayıt).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Search input */}
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5"
                style={{ color: 'var(--ink-muted)' }}
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Metin veya gönderici ara..."
                className="rounded-[4px] border pl-8 pr-2.5 py-1.5 text-[12px] outline-none w-52"
                style={{
                  backgroundColor: 'var(--bg-inset)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-primary)',
                }}
              />
            </div>

            {/* Source filter */}
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="rounded-[4px] border px-2.5 py-1.5 text-[12px] outline-none"
              style={{
                backgroundColor: 'var(--bg-inset)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-primary)',
              }}
            >
              <option value="">Tüm Kaynaklar</option>
              {manifest?.sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>

            {/* Label filter */}
            <div
              className="inline-flex rounded-[4px] border p-0.5 text-[11.5px]"
              style={{
                backgroundColor: 'var(--bg-inset)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              {[
                { val: '', label: 'Tümü' },
                { val: '1', label: 'Riskli' },
                { val: '0', label: 'Güvenli' },
              ].map((opt) => (
                <button
                  key={opt.val}
                  type="button"
                  onClick={() => setLabelFilter(opt.val)}
                  className="rounded-[3px] px-2.5 py-1 font-medium cursor-pointer"
                  style={{
                    backgroundColor: labelFilter === opt.val ? 'var(--ink-primary)' : 'transparent',
                    color: labelFilter === opt.val ? 'var(--bg-surface)' : 'var(--ink-secondary)',
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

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
                <th className="px-3 py-2 font-semibold">Etiket</th>
                <th className="px-3 py-2 font-semibold">Kaynak / Kanal</th>
                <th className="px-3 py-2 font-semibold">Mesaj İçeriği</th>
                <th className="px-3 py-2 font-semibold text-right">Aksiyon</th>
              </tr>
            </thead>
            <tbody>
              {samplesLoading ? (
                <tr>
                  <td colSpan={4} className="px-3 py-6 text-center" style={{ color: 'var(--ink-muted)' }}>
                    Örnekler yükleniyor...
                  </td>
                </tr>
              ) : samples.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3 py-6 text-center" style={{ color: 'var(--ink-muted)' }}>
                    Filtreye uygun veri seti kaydı bulunamadı.
                  </td>
                </tr>
              ) : (
                samples.map((s) => {
                  const isRisky = s.label === 1;
                  return (
                    <tr
                      key={s.id}
                      className="border-b last:border-b-0"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <td className="px-3 py-2.5 align-top whitespace-nowrap">
                        <span
                          className="inline-block rounded-[3px] border px-1.5 py-0.5 text-[10.5px] font-semibold"
                          style={{
                            backgroundColor: isRisky ? 'var(--risk-bg)' : 'var(--safe-bg)',
                            borderColor: isRisky ? 'var(--risk-border)' : 'var(--safe-border)',
                            color: isRisky ? 'var(--risk-fg)' : 'var(--safe-fg)',
                          }}
                        >
                          {isRisky ? 'Riskli' : 'Güvenli'}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 align-top whitespace-nowrap">
                        <div className="font-medium text-[11.5px]">{s.source_name}</div>
                        <div className="font-mono text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {CHANNELS[s.channel]?.shortLabel ?? s.channel} · {s.language.toUpperCase()}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 align-top max-w-[560px]">
                        <div className="font-mono text-[10.5px] mb-0.5" style={{ color: 'var(--ink-secondary)' }}>
                          {s.sender}
                          {s.category ? ` · ${s.category}` : ''}
                        </div>
                        <p className="text-[12px] leading-relaxed line-clamp-2">{s.text}</p>
                      </td>
                      <td className="px-3 py-2.5 align-top text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onTestInSimulator(s)}
                          className="inline-flex items-center gap-1 rounded-[4px] border px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer"
                          style={{
                            backgroundColor: 'var(--bg-inset)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--ink-primary)',
                          }}
                        >
                          <Play className="h-3 w-3 fill-current" />
                          <span>Simülatörde Test Et</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub: string;
  accent?: 'safe';
}) {
  return (
    <div className="panel px-3.5 py-3">
      <div
        className="text-[10.5px] font-medium uppercase tracking-[0.04em]"
        style={{ color: 'var(--ink-muted)' }}
      >
        {label}
      </div>
      <div
        className="mt-1 font-mono text-[17px] font-semibold tabular-nums tracking-[-0.02em]"
        style={{ color: accent === 'safe' ? 'var(--safe-fg)' : 'var(--ink-primary)' }}
      >
        {value}
      </div>
      <div className="mt-0.5 text-[11px] truncate" style={{ color: 'var(--ink-secondary)' }}>
        {sub}
      </div>
    </div>
  );
}
