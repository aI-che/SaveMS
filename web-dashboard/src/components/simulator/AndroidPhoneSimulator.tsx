import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BatteryMedium,
  CheckCheck,
  Phone,
  RotateCcw,
  Send,
  Shield,
  Signal,
  UserCheck,
  Wifi,
} from 'lucide-react';
import type { AnalyzeResponse, Channel } from '../../types/api';
import { CHANNEL_LIST, CHANNELS, formatTimeShort, riskStyles } from '../../lib/format';
import { MiniPopupOverlay } from './MiniPopupOverlay';

export interface PhoneMessage {
  id: string;
  direction: 'in' | 'out';
  sender: string;
  text: string;
  timestamp: string;
  channel: Channel;
  analysis?: AnalyzeResponse;
}

interface AndroidPhoneSimulatorProps {
  channel: Channel;
  onChangeChannel: (ch: Channel) => void;
  sender: string;
  isKnownContact: boolean;
  messages: PhoneMessage[];
  onSendQuickReply: (text: string) => void;
  activeResult: AnalyzeResponse | null;
  popupVisible: boolean;
  onDismissPopup: () => void;
  onReopenPopup: () => void;
  onMarkSafe: (result: AnalyzeResponse) => Promise<void>;
  markingSafe: boolean;
  markedSafeSuccess: boolean;
  theme: 'light' | 'dark';
  autoDismissMs?: number;
}

export function AndroidPhoneSimulator({
  channel,
  onChangeChannel,
  sender,
  isKnownContact,
  messages,
  onSendQuickReply,
  activeResult,
  popupVisible,
  onDismissPopup,
  onReopenPopup,
  onMarkSafe,
  markingSafe,
  markedSafeSuccess,
  theme,
  autoDismissMs,
}: AndroidPhoneSimulatorProps) {
  const [replyDraft, setReplyDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const meta = CHANNELS[channel];
  const isDark = theme === 'dark';

  const channelMessages = messages.filter((m) => m.channel === channel);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [channelMessages.length, channel, popupVisible]);

  const handleReplySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = replyDraft.trim();
    if (!trimmed) return;
    onSendQuickReply(trimmed);
    setReplyDraft('');
  };

  const headerBg = isDark ? meta.headerBgDark : meta.headerBgLight;
  const headerFg =
    !isDark && (channel === 'sms' || channel === 'instagram') ? '#141413' : '#FFFFFF';
  const chatBg = isDark ? meta.chatBgDark : meta.chatBgLight;
  const incomingBg = isDark ? meta.incomingBgDark : meta.incomingBgLight;
  const outgoingBg = isDark ? meta.outgoingBgDark : meta.outgoingBgLight;
  const outgoingFg =
    !isDark && (channel === 'sms' || channel === 'instagram') ? '#FFFFFF' : isDark ? '#ECEEF2' : '#141413';

  return (
    <div className="space-y-2.5">
      {/* Channel Switcher Segmented Bar */}
      <div
        className="grid grid-cols-4 gap-1 rounded-[6px] border p-1"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        {CHANNEL_LIST.map((ch) => {
          const active = ch === channel;
          return (
            <button
              key={ch}
              type="button"
              onClick={() => onChangeChannel(ch)}
              className="rounded-[4px] px-2 py-1.5 text-[11.5px] font-medium transition-colors cursor-pointer"
              style={{
                backgroundColor: active ? 'var(--ink-primary)' : 'transparent',
                color: active ? 'var(--bg-surface)' : 'var(--ink-secondary)',
              }}
            >
              {CHANNELS[ch].shortLabel}
            </button>
          );
        })}
      </div>

      {/* Hardware Android Device Bezel */}
      <div
        className="rounded-[26px] border p-[9px] mx-auto"
        style={{
          backgroundColor: isDark ? '#1D2028' : '#1E1F22',
          borderColor: isDark ? '#323846' : '#313236',
          boxShadow: '0 10px 30px -12px rgba(20,20,19,0.28)',
        }}
      >
        {/* Inner Phone Screen */}
        <div
          className="relative flex flex-col overflow-hidden rounded-[19px] border"
          style={{
            height: '478px',
            backgroundColor: chatBg,
            borderColor: 'rgba(255,255,255,0.08)',
          }}
        >
          {/* Android System Status Bar */}
          <div
            className="flex h-[26px] shrink-0 items-center justify-between px-4 text-[10.5px] font-mono select-none"
            style={{
              backgroundColor: headerBg,
              color: headerFg,
              opacity: 0.96,
            }}
          >
            <div className="flex items-center gap-1.5">
              <span className="font-medium tabular-nums">14:28</span>
              <span
                className="inline-flex items-center gap-0.5 rounded px-1 py-[1px] text-[9px]"
                style={{
                  backgroundColor:
                    headerFg === '#FFFFFF' ? 'rgba(255,255,255,0.16)' : 'rgba(20,20,19,0.08)',
                }}
                title="SaveMS NotificationListenerService Aktif"
              >
                <Shield className="h-2.5 w-2.5" strokeWidth={2} />
                <span>SaveMS</span>
              </span>
            </div>
            <div className="flex items-center gap-1.5 opacity-90">
              <Signal className="h-3 w-3" strokeWidth={1.8} />
              <Wifi className="h-3 w-3" strokeWidth={1.8} />
              <BatteryMedium className="h-3.5 w-3.5" strokeWidth={1.8} />
            </div>
          </div>

          {/* Messaging App Header */}
          <div
            className="flex h-[46px] shrink-0 items-center justify-between px-3 border-b"
            style={{
              backgroundColor: headerBg,
              color: headerFg,
              borderColor:
                headerFg === '#FFFFFF' ? 'rgba(255,255,255,0.1)' : 'var(--border-hairline)',
            }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <ArrowLeft className="h-4 w-4 shrink-0 opacity-85" strokeWidth={1.8} />
              <div
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold"
                style={{
                  backgroundColor:
                    headerFg === '#FFFFFF' ? 'rgba(255,255,255,0.18)' : 'var(--bg-subtle)',
                  color: headerFg,
                }}
              >
                {(sender || 'B').slice(0, 2).toUpperCase()}
              </div>
              <div className="min-w-0 leading-tight">
                <div className="flex items-center gap-1">
                  <span className="text-[12.5px] font-semibold truncate">
                    {sender || 'Bilinmeyen Gönderici'}
                  </span>
                  {isKnownContact && (
                    <UserCheck className="h-3 w-3 shrink-0 opacity-85" strokeWidth={1.8} />
                  )}
                </div>
                <p className="text-[10px] opacity-75 truncate">
                  {meta.label} · {isKnownContact ? 'Rehberde kayıtlı' : 'Kayıtlı değil'}
                </p>
              </div>
            </div>
            <Phone className="h-3.5 w-3.5 opacity-75 shrink-0" strokeWidth={1.7} />
          </div>

          {/* Interactive Chat Area (scrollable & clickable even when overlay is visible!) */}
          <div
            ref={scrollRef}
            className={`relative flex-1 overflow-y-auto px-3 pt-3 space-y-2.5 transition-[padding] duration-200 ${
              popupVisible && activeResult
                ? activeResult.risk_level === 'safe'
                  ? 'pb-14'
                  : 'pb-24'
                : 'pb-3'
            }`}
            style={{ backgroundColor: chatBg }}
          >
            {/* Date separator */}
            <div className="flex justify-center">
              <span
                className="rounded-full px-2.5 py-0.5 text-[10px] font-mono"
                style={{
                  backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(20,20,19,0.08)',
                  color: isDark ? '#CBD5E1' : '#57534E',
                }}
              >
                Bugün · {meta.packageName}
              </span>
            </div>

            {channelMessages.length === 0 ? (
              <div className="flex h-[240px] flex-col items-center justify-center text-center px-6">
                <p
                  className="text-[12px] font-medium"
                  style={{ color: isDark ? '#94A3B8' : '#57534E' }}
                >
                  {meta.label} kanalı hazır
                </p>
                <p
                  className="mt-1 text-[11px] leading-relaxed"
                  style={{ color: isDark ? '#64748B' : '#78736A' }}
                >
                  Aşağıdan bir test senaryosu seçin veya özel mesaj göndererek SaveMS overlay
                  tepkisini canlı izleyin.
                </p>
              </div>
            ) : (
              channelMessages.map((msg) => {
                const isIncoming = msg.direction === 'in';
                const risk = msg.analysis?.risk_level;
                const rStyles = risk ? riskStyles(risk) : null;

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isIncoming ? 'items-start' : 'items-end'}`}
                  >
                    <div
                      className="max-w-[86%] rounded-[10px] px-3 py-2 text-[12px] leading-[1.45] border"
                      style={{
                        backgroundColor: isIncoming ? incomingBg : outgoingBg,
                        color: isIncoming
                          ? isDark
                            ? '#ECEEF2'
                            : '#141413'
                          : outgoingFg,
                        borderColor:
                          isIncoming && rStyles && risk !== 'safe'
                            ? rStyles.border
                            : isDark
                              ? 'rgba(255,255,255,0.06)'
                              : 'rgba(20,20,19,0.08)',
                      }}
                    >
                      {isIncoming && (
                        <div className="mb-0.5 flex items-center justify-between gap-2">
                          <span
                            className="font-mono text-[10px] font-medium truncate"
                            style={{ color: isDark ? '#9CA3B2' : '#57534E' }}
                          >
                            {msg.sender}
                          </span>
                          {msg.analysis && rStyles && (
                            <span
                              className="font-mono text-[9.5px] font-semibold px-1.5 py-[1px] rounded-[3px] tabular-nums shrink-0"
                              style={{
                                backgroundColor: rStyles.bg,
                                color: rStyles.fg,
                              }}
                            >
                              {msg.analysis.final_score}/100
                            </span>
                          )}
                        </div>
                      )}
                      <p className="whitespace-pre-wrap break-words">{msg.text}</p>
                      <div className="mt-1 flex items-center justify-end gap-1 opacity-65">
                        <span className="font-mono text-[9.5px] tabular-nums">
                          {formatTimeShort(msg.timestamp)}
                        </span>
                        {!isIncoming && <CheckCheck className="h-3 w-3" />}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Chat Input Bar — Always interactive even while TYPE_APPLICATION_OVERLAY is open */}
          <form
            onSubmit={handleReplySubmit}
            className="flex items-center gap-1.5 border-t px-2.5 py-2 shrink-0"
            style={{
              backgroundColor: isDark ? '#141820' : '#F7F6F2',
              borderColor: isDark ? '#252A36' : '#E2DFD7',
            }}
          >
            <input
              type="text"
              value={replyDraft}
              onChange={(e) => setReplyDraft(e.target.value)}
              placeholder="Sohbete yanıt yaz (pop-up engellemez)..."
              className="flex-1 rounded-full border px-3 py-1.5 text-[11.5px] outline-none"
              style={{
                backgroundColor: isDark ? '#1D222D' : '#FFFFFF',
                borderColor: isDark ? '#2E3545' : '#DCD9D0',
                color: isDark ? '#ECEEF2' : '#141413',
              }}
            />
            <button
              type="submit"
              className="flex h-7 w-7 items-center justify-center rounded-full cursor-pointer"
              style={{
                backgroundColor: isDark ? '#ECEEF2' : '#141413',
                color: isDark ? '#141413' : '#FFFFFF',
              }}
              aria-label="Sohbete yanıt gönder"
            >
              <Send className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
          </form>

          {/* Android Navigation Pill */}
          <div
            className="flex h-[16px] shrink-0 items-center justify-center"
            style={{ backgroundColor: isDark ? '#141820' : '#F7F6F2' }}
          >
            <div
              className="h-[3.5px] w-20 rounded-full"
              style={{ backgroundColor: isDark ? '#3B4254' : '#C8C4BA' }}
            />
          </div>

          {/* THE STAR FEATURE: Floating Android WindowManager TYPE_APPLICATION_OVERLAY */}
          <MiniPopupOverlay
            result={activeResult}
            visible={popupVisible}
            onDismiss={onDismissPopup}
            onMarkSafe={onMarkSafe}
            markingSafe={markingSafe}
            markedSafeSuccess={markedSafeSuccess}
            autoDismissOverrideMs={autoDismissMs}
          />
        </div>
      </div>

      {/* Subtle technical caption bar beneath phone */}
      <div className="flex items-center justify-between gap-2 px-1 text-[11px]">
        <span className="font-mono" style={{ color: 'var(--ink-muted)' }}>
          Mesaj hizalı overlay · Sağa/aşağı sürükle kapat
        </span>
        {activeResult && !popupVisible && (
          <button
            type="button"
            onClick={onReopenPopup}
            className="inline-flex items-center gap-1 font-medium hover:underline cursor-pointer"
            style={{ color: 'var(--ink-primary)' }}
          >
            <RotateCcw className="h-3 w-3" />
            <span>Pop-up&apos;ı Tekrar Göster</span>
          </button>
        )}
      </div>
    </div>
  );
}
