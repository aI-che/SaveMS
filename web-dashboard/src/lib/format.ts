import type { Channel, RiskLevel, SignalCategory } from '../types/api';

export interface ChannelMeta {
  id: Channel;
  label: string;
  shortLabel: string;
  packageName: string;
  headerBgLight: string;
  headerBgDark: string;
  headerFg: string;
  chatBgLight: string;
  chatBgDark: string;
  incomingBgLight: string;
  incomingBgDark: string;
  outgoingBgLight: string;
  outgoingBgDark: string;
}

export const CHANNELS: Record<Channel, ChannelMeta> = {
  whatsapp: {
    id: 'whatsapp',
    label: 'WhatsApp',
    shortLabel: 'WhatsApp',
    packageName: 'com.whatsapp',
    headerBgLight: '#075E54',
    headerBgDark: '#1F2C34',
    headerFg: '#FFFFFF',
    chatBgLight: '#ECE5DD',
    chatBgDark: '#0B141A',
    incomingBgLight: '#FFFFFF',
    incomingBgDark: '#202C33',
    outgoingBgLight: '#DCF8C6',
    outgoingBgDark: '#005C4B',
  },
  sms: {
    id: 'sms',
    label: 'SMS',
    shortLabel: 'SMS',
    packageName: 'com.google.android.apps.messaging',
    headerBgLight: '#F3F2EE',
    headerBgDark: '#191C22',
    headerFg: '#141413',
    chatBgLight: '#FFFFFF',
    chatBgDark: '#101318',
    incomingBgLight: '#F1F0EC',
    incomingBgDark: '#222631',
    outgoingBgLight: '#1F2937',
    outgoingBgDark: '#334155',
  },
  telegram: {
    id: 'telegram',
    label: 'Telegram',
    shortLabel: 'Telegram',
    packageName: 'org.telegram.messenger',
    headerBgLight: '#356B91',
    headerBgDark: '#1E2A38',
    headerFg: '#FFFFFF',
    chatBgLight: '#E5EBF0',
    chatBgDark: '#0F1720',
    incomingBgLight: '#FFFFFF',
    incomingBgDark: '#1A2533',
    outgoingBgLight: '#E0F1DE',
    outgoingBgDark: '#24415A',
  },
  instagram: {
    id: 'instagram',
    label: 'Instagram DM',
    shortLabel: 'Instagram',
    packageName: 'com.instagram.android',
    headerBgLight: '#FFFFFF',
    headerBgDark: '#14171E',
    headerFg: '#141413',
    chatBgLight: '#FAFAFA',
    chatBgDark: '#0C0E12',
    incomingBgLight: '#EFEFEF',
    incomingBgDark: '#212530',
    outgoingBgLight: '#262626',
    outgoingBgDark: '#333947',
  },
};

export const CHANNEL_LIST: Channel[] = ['whatsapp', 'sms', 'telegram', 'instagram'];

export function riskLabelTr(level: RiskLevel): string {
  switch (level) {
    case 'high':
      return 'Yüksek Risk';
    case 'suspicious':
      return 'Şüpheli';
    case 'safe':
      return 'Güvenli';
  }
}

export function riskStyles(level: RiskLevel): {
  fg: string;
  bg: string;
  border: string;
} {
  switch (level) {
    case 'high':
      return {
        fg: 'var(--risk-fg)',
        bg: 'var(--risk-bg)',
        border: 'var(--risk-border)',
      };
    case 'suspicious':
      return {
        fg: 'var(--warn-fg)',
        bg: 'var(--warn-bg)',
        border: 'var(--warn-border)',
      };
    case 'safe':
      return {
        fg: 'var(--safe-fg)',
        bg: 'var(--safe-bg)',
        border: 'var(--safe-border)',
      };
  }
}

export function severityToRiskLevel(sev: 'high' | 'medium' | 'low'): RiskLevel {
  if (sev === 'high') return 'high';
  if (sev === 'medium') return 'suspicious';
  return 'safe';
}

export function categoryLabelTr(cat: SignalCategory): string {
  switch (cat) {
    case 'url':
      return 'URL / Alan Adı';
    case 'urgency':
      return 'Aciliyet / Korku';
    case 'otp':
      return 'OTP / Doğrulama Kodu';
    case 'financial':
      return 'Finansal / Ödeme';
    case 'social_engineering':
      return 'Sosyal Mühendislik';
    case 'credential':
      return 'Kimlik Bilgisi';
    default:
      return cat;
  }
}

export function formatMs(ms: number | undefined | null): string {
  if (ms === undefined || ms === null || Number.isNaN(ms)) return '—';
  if (ms < 10) return `${ms.toFixed(1)} ms`;
  return `${Math.round(ms)} ms`;
}

export function formatPct(val: number | undefined | null, digits = 1): string {
  if (val === undefined || val === null || Number.isNaN(val)) return '—';
  return `%${(val * 100).toFixed(digits)}`;
}

export function formatTimeShort(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTimeTr(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatNumberTr(n: number | undefined | null): string {
  if (n === undefined || n === null || Number.isNaN(n)) return '—';
  return n.toLocaleString('tr-TR');
}
