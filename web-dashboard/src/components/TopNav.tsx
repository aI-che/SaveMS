import { Activity, Database, History, Moon, Shield, Smartphone, Sun } from 'lucide-react';
import type { HealthResponse } from '../types/api';
import { formatNumberTr } from '../lib/format';

export type NavTab = 'simulator' | 'datasets' | 'history' | 'android';

interface TopNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  health: HealthResponse | null;
  healthError: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

const NAV_ITEMS: { id: NavTab; label: string; icon: typeof Shield }[] = [
  { id: 'simulator', label: 'Canlı Simülatör', icon: Activity },
  { id: 'datasets', label: 'Veri Setleri & Model', icon: Database },
  { id: 'history', label: 'Tarama Geçmişi & Kalibrasyon', icon: History },
  { id: 'android', label: 'Android Mimarisi', icon: Smartphone },
];

export function TopNav({
  activeTab,
  onSelectTab,
  health,
  healthError,
  theme,
  onToggleTheme,
}: TopNavProps) {
  const connected = Boolean(health && health.status === 'ok' && !healthError);

  return (
    <header
      className="sticky top-0 z-40 border-b"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      <div className="mx-auto flex h-[54px] max-w-[1560px] items-center justify-between gap-4 px-4 lg:px-6">
        {/* Brand mark */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div
            className="flex h-7 w-7 items-center justify-center rounded-[5px] border"
            style={{
              backgroundColor: 'var(--ink-primary)',
              color: 'var(--bg-surface)',
              borderColor: 'var(--ink-primary)',
            }}
          >
            <Shield className="h-4 w-4" strokeWidth={1.75} />
          </div>
          <div className="leading-none">
            <div className="flex items-center gap-1.5">
              <span className="text-[14px] font-semibold tracking-[-0.02em]">SaveMS</span>
              <span
                className="font-mono text-[10px] font-medium px-1.5 py-0.5 rounded-[3px] border"
                style={{
                  color: 'var(--ink-secondary)',
                  backgroundColor: 'var(--bg-inset)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                v1.0
              </span>
            </div>
            <p className="text-[10.5px] mt-0.5 hidden sm:block" style={{ color: 'var(--ink-muted)' }}>
              Smishing &amp; Sosyal Mühendislik Analiz Konsolu
            </p>
          </div>
        </div>

        {/* Center Navigation */}
        <nav className="flex h-full items-center gap-1 overflow-x-auto no-scrollbar">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className="relative flex h-full items-center gap-1.5 px-3 text-[12.5px] font-medium whitespace-nowrap transition-colors cursor-pointer"
                style={{
                  color: isActive ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                }}
              >
                <Icon className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>{item.label}</span>
                {isActive && (
                  <span
                    className="absolute inset-x-2 bottom-0 h-[2px]"
                    style={{ backgroundColor: 'var(--ink-primary)' }}
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Live Backend Status + Theme Toggle */}
        <div className="flex items-center gap-2 shrink-0">
          <div
            className="hidden md:flex items-center gap-2 rounded-[4px] border px-2.5 py-1 text-[11px] font-mono tabular-nums"
            style={{
              backgroundColor: 'var(--bg-inset)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)',
            }}
            title={
              connected
                ? `FastAPI bağlı · Model: ${health?.model_loaded ? 'Yüklü' : 'Bekliyor'} · SQLite: ${health?.db_ready ? 'Hazır' : 'Yok'}`
                : 'Backend API (127.0.0.1:8000) yanıt vermiyor'
            }
          >
            <span
              className="h-2 w-2 rounded-full shrink-0"
              style={{
                backgroundColor: connected ? 'var(--safe-fg)' : 'var(--risk-fg)',
              }}
            />
            <span style={{ color: 'var(--ink-primary)' }}>
              {connected ? 'API Bağlı' : 'API Çevrimdışı'}
            </span>
            {connected && health && (
              <>
                <span style={{ color: 'var(--border-strong)' }}>|</span>
                <span>{health.model_loaded ? 'NLP Hazır' : 'NLP Yok'}</span>
                <span style={{ color: 'var(--border-strong)' }}>|</span>
                <span>{formatNumberTr(health.threat_domains_loaded)} domain</span>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            className="flex h-8 w-8 items-center justify-center rounded-[5px] border transition-colors cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-inset)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-primary)',
            }}
            aria-label={theme === 'light' ? 'Koyu Mürekkep Teması' : 'Açık Editoryal Tema'}
            title={theme === 'light' ? 'Koyu Mürekkep Teması' : 'Açık Editoryal Tema'}
          >
            {theme === 'light' ? (
              <Moon className="h-3.5 w-3.5" strokeWidth={1.6} />
            ) : (
              <Sun className="h-3.5 w-3.5" strokeWidth={1.6} />
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
