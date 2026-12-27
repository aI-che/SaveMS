import { useCallback, useEffect, useState } from 'react';
import type { DatasetSample, HealthResponse, SettingsPayload } from './types/api';
import { getHealth, getSettings } from './lib/api';
import { TopNav, type NavTab } from './components/TopNav';
import { LiveWorkbench } from './components/views/LiveWorkbench';
import { DatasetBenchmarkView } from './components/views/DatasetBenchmarkView';
import { HistoryCalibrationView } from './components/views/HistoryCalibrationView';
import { AndroidArchitectureView } from './components/views/AndroidArchitectureView';

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('simulator');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('savems-theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState(false);
  const [settings, setSettings] = useState<SettingsPayload | null>(null);

  const [pendingSample, setPendingSample] = useState<DatasetSample | null>(null);
  const [historyRefreshSignal, setHistoryRefreshSignal] = useState(0);

  // Sync theme attribute to <html>
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('savems-theme', theme);
    } catch {
      // ignore storage failure
    }
  }, [theme]);

  // Poll /api/health periodically + fetch /api/settings on mount
  const fetchHealth = useCallback(async () => {
    try {
      const h = await getHealth();
      setHealth(h);
      setHealthError(false);
    } catch {
      setHealthError(true);
    }
  }, []);

  useEffect(() => {
    void fetchHealth();
    getSettings()
      .then((s) => setSettings(s))
      .catch(() => {
        // Settings will fall back cleanly if backend is offline
      });

    const id = setInterval(() => {
      void fetchHealth();
    }, 15000);
    return () => clearInterval(id);
  }, [fetchHealth]);

  const handleTestInSimulator = useCallback((sample: DatasetSample) => {
    setPendingSample(sample);
    setActiveTab('simulator');
  }, []);

  const handleConsumePendingSample = useCallback(() => {
    setPendingSample(null);
  }, []);

  const handleScanCompleted = useCallback(() => {
    setHistoryRefreshSignal((n) => n + 1);
  }, []);

  return (
    <div className="min-h-screen flex flex-col">
      <TopNav
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        health={health}
        healthError={healthError}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
      />

      <main className="mx-auto w-full max-w-[1560px] flex-1 px-4 py-5 lg:px-6">
        <div className={activeTab === 'simulator' ? 'block' : 'hidden'}>
          <LiveWorkbench
            theme={theme}
            settings={settings}
            pendingSample={pendingSample}
            onConsumePendingSample={handleConsumePendingSample}
            onScanCompleted={handleScanCompleted}
          />
        </div>

        {activeTab === 'datasets' && (
          <DatasetBenchmarkView onTestInSimulator={handleTestInSimulator} />
        )}

        {activeTab === 'history' && (
          <HistoryCalibrationView
            settings={settings}
            onSettingsUpdated={setSettings}
            onOpenInSimulator={handleTestInSimulator}
            refreshSignal={historyRefreshSignal}
          />
        )}

        {activeTab === 'android' && <AndroidArchitectureView />}
      </main>
    </div>
  );
}

export default App;
