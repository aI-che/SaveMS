import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnalyzeResponse,
  Channel,
  DatasetSample,
  SettingsPayload,
} from '../../types/api';
import { analyzeFull, getDatasetSamples, markFeedbackSafe } from '../../lib/api';
import {
  AndroidPhoneSimulator,
  type PhoneMessage,
} from '../simulator/AndroidPhoneSimulator';
import { MessageComposer, type QuickScenarioItem } from '../simulator/MessageComposer';
import { ForensicInspector } from '../simulator/ForensicInspector';

interface LiveWorkbenchProps {
  theme: 'light' | 'dark';
  settings: SettingsPayload | null;
  pendingSample: DatasetSample | null;
  onConsumePendingSample: () => void;
  onScanCompleted?: () => void;
}

function pickDiverseQuickScenarios(samples: DatasetSample[]): QuickScenarioItem[] {
  if (samples.length === 0) return [];

  const chosen: QuickScenarioItem[] = [];
  const usedIds = new Set<string>();

  const matchers: { label: string; pred: (s: DatasetSample) => boolean }[] = [
    {
      label: 'Sahte PTT Kargo',
      pred: (s) =>
        s.label === 1 &&
        /(ptt|kargo|gönderi|teslimat|adres)/i.test(`${s.category} ${s.text} ${s.sender}`),
    },
    {
      label: 'e-Devlet / İcra',
      pred: (s) =>
        s.label === 1 &&
        /(icra|edevlet|e-devlet|uyap|hukuk|dava|ceza)/i.test(`${s.category} ${s.text} ${s.sender}`),
    },
    {
      label: 'Linksiz WhatsApp OTP',
      pred: (s) =>
        s.label === 1 &&
        /(otp|doğrulama|kod|kodu)/i.test(`${s.category} ${s.text}`) &&
        !/https?:\/\//i.test(s.text),
    },
    {
      label: 'Instagram Telif',
      pred: (s) =>
        s.label === 1 &&
        (s.channel === 'instagram' || /(instagram|telif|mavi tik|copyright)/i.test(`${s.category} ${s.text}`)),
    },
    {
      label: 'Normal Mesaj',
      pred: (s) => s.label === 0 && s.language === 'tr',
    },
    {
      label: 'EN Smishing',
      pred: (s) => s.label === 1 && s.language === 'en',
    },
  ];

  for (const m of matchers) {
    const found = samples.find((s) => !usedIds.has(s.id) && m.pred(s));
    if (found) {
      usedIds.add(found.id);
      chosen.push({ id: found.id, label: m.label, sample: found });
    }
  }

  // Fallback fill up to 6 if some categories didn't match exact keywords
  for (const s of samples) {
    if (chosen.length >= 6) break;
    if (usedIds.has(s.id)) continue;
    usedIds.add(s.id);
    const shortCat = s.category
      ? s.category.replace(/_/g, ' ').slice(0, 22)
      : s.label === 1
        ? 'Riskli Örnek'
        : 'Normal Örnek';
    chosen.push({ id: s.id, label: shortCat, sample: s });
  }

  return chosen;
}

export function LiveWorkbench({
  theme,
  settings,
  pendingSample,
  onConsumePendingSample,
  onScanCompleted,
}: LiveWorkbenchProps) {
  const [channel, setChannel] = useState<Channel>('whatsapp');
  const [sender, setSender] = useState('DEMO-SENDER');
  const [text, setText] = useState('');
  const [isKnownContact, setIsKnownContact] = useState(false);
  const [enableLiveReputation, setEnableLiveReputation] = useState(
    settings?.enable_live_reputation ?? true,
  );

  const [samples, setSamples] = useState<DatasetSample[]>([]);
  const [samplesLoading, setSamplesLoading] = useState(true);

  const [messages, setMessages] = useState<PhoneMessage[]>([]);
  const [activeResult, setActiveResult] = useState<AnalyzeResponse | null>(null);
  const [popupVisible, setPopupVisible] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [markingSafe, setMarkingSafe] = useState(false);
  const [markedSafeSuccess, setMarkedSafeSuccess] = useState(false);

  const initialAutoRanRef = useRef(false);

  useEffect(() => {
    if (settings) {
      setEnableLiveReputation(settings.enable_live_reputation);
    }
  }, [settings]);

  const runAnalysis = useCallback(
    async (params: {
      channel: Channel;
      sender: string;
      text: string;
      isKnownContact: boolean;
      enableLiveReputation: boolean;
    }) => {
      const trimmed = params.text.trim();
      if (!trimmed) return;

      setAnalyzing(true);
      setError(null);
      setMarkedSafeSuccess(false);

      try {
        const res = await analyzeFull({
          channel: params.channel,
          sender: params.sender.trim() || 'Bilinmeyen',
          text: trimmed,
          is_known_contact: params.isKnownContact,
          enable_live_reputation: params.enableLiveReputation,
          save_to_history: true,
        });

        setActiveResult(res);
        setPopupVisible(true);
        setMessages((prev) => [
          ...prev,
          {
            id: `in-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            direction: 'in',
            sender: res.sender,
            text: res.text,
            timestamp: res.timestamp || new Date().toISOString(),
            channel: res.channel,
            analysis: res,
          },
        ]);
        onScanCompleted?.();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Bilinmeyen analiz hatası');
      } finally {
        setAnalyzing(false);
      }
    },
    [onScanCompleted],
  );

  // Load real live samples from backend for Quick Scenario Strip
  useEffect(() => {
    let active = true;
    setSamplesLoading(true);
    getDatasetSamples({ limit: 80 })
      .then((data) => {
        if (!active) return;
        setSamples(data.samples ?? []);
      })
      .catch(() => {
        if (!active) return;
        setSamples([]);
      })
      .finally(() => {
        if (active) setSamplesLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const quickScenarios = useMemo(() => pickDiverseQuickScenarios(samples), [samples]);

  // Auto-load & run the first real scenario once on initial page load (only if no pendingSample)
  useEffect(() => {
    if (initialAutoRanRef.current || pendingSample || quickScenarios.length === 0) return;
    initialAutoRanRef.current = true;
    const first = quickScenarios[0].sample;
    const ch: Channel = (['whatsapp', 'sms', 'telegram', 'instagram'].includes(first.channel)
      ? first.channel
      : 'sms') as Channel;
    setChannel(ch);
    setSender(first.sender || 'DEMO-SENDER');
    setText(first.text);
    setIsKnownContact(Boolean(first.is_known_contact));
    void runAnalysis({
      channel: ch,
      sender: first.sender || 'DEMO-SENDER',
      text: first.text,
      isKnownContact: Boolean(first.is_known_contact),
      enableLiveReputation,
    });
  }, [quickScenarios, pendingSample, enableLiveReputation, runAnalysis]);

  // Handle cross-tab "Simülatörde Test Et" sample handoff
  useEffect(() => {
    if (!pendingSample) return;
    initialAutoRanRef.current = true;
    const ch: Channel = (['whatsapp', 'sms', 'telegram', 'instagram'].includes(pendingSample.channel)
      ? pendingSample.channel
      : 'sms') as Channel;
    const nextSender = pendingSample.sender || 'DEMO-SENDER';
    setChannel(ch);
    setSender(nextSender);
    setText(pendingSample.text);
    setIsKnownContact(Boolean(pendingSample.is_known_contact));
    onConsumePendingSample();

    void runAnalysis({
      channel: ch,
      sender: nextSender,
      text: pendingSample.text,
      isKnownContact: Boolean(pendingSample.is_known_contact),
      enableLiveReputation,
    });
  }, [pendingSample, onConsumePendingSample, runAnalysis, enableLiveReputation]);

  const handleSelectScenario = (sample: DatasetSample) => {
    const ch: Channel = (['whatsapp', 'sms', 'telegram', 'instagram'].includes(sample.channel)
      ? sample.channel
      : 'sms') as Channel;
    const nextSender = sample.sender || 'DEMO-SENDER';
    setChannel(ch);
    setSender(nextSender);
    setText(sample.text);
    setIsKnownContact(Boolean(sample.is_known_contact));
    void runAnalysis({
      channel: ch,
      sender: nextSender,
      text: sample.text,
      isKnownContact: Boolean(sample.is_known_contact),
      enableLiveReputation,
    });
  };

  const handleManualSubmit = () => {
    void runAnalysis({
      channel,
      sender,
      text,
      isKnownContact,
      enableLiveReputation,
    });
  };

  const handleSendQuickReply = (replyText: string) => {
    setMessages((prev) => [
      ...prev,
      {
        id: `out-${Date.now()}`,
        direction: 'out',
        sender: 'Ben',
        text: replyText,
        timestamp: new Date().toISOString(),
        channel,
      },
    ]);
  };

  const handleMarkSafe = async (res: AnalyzeResponse) => {
    setMarkingSafe(true);
    try {
      const firstDomain = res.layers.rule_engine.extracted_domains?.[0] ?? null;
      await markFeedbackSafe({
        scan_id: res.scan_id,
        sender: res.sender,
        domain: firstDomain,
        note: 'Mini pop-up üzerinden güvenli işaretlendi',
      });
      setMarkedSafeSuccess(true);
      setActiveResult((prev) => (prev ? { ...prev, allowlisted: true } : prev));
      onScanCompleted?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Beyaz listeye eklenemedi');
    } finally {
      setMarkingSafe(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[410px_minmax(0,1fr)] gap-5 items-start">
      {/* Left Fixed Column: Tactile Android Simulator + Composer */}
      <div className="space-y-4 lg:sticky lg:top-[70px]">
        <AndroidPhoneSimulator
          channel={channel}
          onChangeChannel={setChannel}
          sender={sender}
          isKnownContact={isKnownContact}
          messages={messages}
          onSendQuickReply={handleSendQuickReply}
          activeResult={activeResult}
          popupVisible={popupVisible}
          onDismissPopup={() => setPopupVisible(false)}
          onReopenPopup={() => setPopupVisible(true)}
          onMarkSafe={handleMarkSafe}
          markingSafe={markingSafe}
          markedSafeSuccess={markedSafeSuccess}
          theme={theme}
          autoDismissMs={settings?.auto_dismiss_ms}
        />

        <MessageComposer
          channel={channel}
          sender={sender}
          onChangeSender={setSender}
          text={text}
          onChangeText={setText}
          isKnownContact={isKnownContact}
          onToggleKnownContact={setIsKnownContact}
          enableLiveReputation={enableLiveReputation}
          onToggleLiveReputation={setEnableLiveReputation}
          onSubmit={handleManualSubmit}
          analyzing={analyzing}
          quickScenarios={quickScenarios}
          onSelectScenario={handleSelectScenario}
          samplesLoading={samplesLoading}
        />
      </div>

      {/* Right Fluid Column: 3-Layer Forensic Inspector + Live Privacy Wire Audit */}
      <div className="min-w-0">
        <ForensicInspector result={activeResult} analyzing={analyzing} error={error} />
      </div>
    </div>
  );
}
