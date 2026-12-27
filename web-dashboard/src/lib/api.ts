import type {
  AllowlistEntry,
  AnalyzeRequest,
  AnalyzeResponse,
  DatasetManifest,
  DatasetSamplesResponse,
  FeedbackSafeRequest,
  FeedbackSafeResponse,
  HealthResponse,
  HistoryListResponse,
  ModelMetrics,
  PrivacyViolationTestResult,
  SettingsPayload,
} from '../types/api';

const BASE = '/api';

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      detail = typeof data?.detail === 'string' ? data.detail : JSON.stringify(data);
    } catch {
      // ignore non-json error body
    }
    throw new Error(detail);
  }

  return (await res.json()) as T;
}

export function getHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/health');
}

export function analyzeFull(payload: AnalyzeRequest): Promise<AnalyzeResponse> {
  return requestJson<AnalyzeResponse>('/analyze/full', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function runPrivacyViolationTest(
  text: string,
  sender: string,
  domains: string[],
): Promise<PrivacyViolationTestResult> {
  const sentPayload = {
    text: text || 'Acil dogrulama kodu paylasin',
    sender: sender || 'DEMO-SENDER',
    domains: domains.length > 0 ? domains : ['ptt-odeme.xyz'],
    urls: [],
    live_lookup: false,
  };
  const started = performance.now();
  const res = await fetch(`${BASE}/reputation/domain`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(sentPayload),
  });
  const durationMs = Math.round((performance.now() - started) * 10) / 10;
  let responseBody: unknown;
  try {
    responseBody = await res.json();
  } catch {
    responseBody = await res.text();
  }
  return {
    status: res.status,
    ok: res.ok,
    sentPayload,
    responseBody,
    durationMs,
  };
}

export function getDatasetManifest(): Promise<DatasetManifest> {
  return requestJson<DatasetManifest>('/datasets/manifest');
}

export function getDatasetSamples(params?: {
  source?: string;
  category?: string;
  label?: string;
  q?: string;
  limit?: number;
}): Promise<DatasetSamplesResponse> {
  const qs = new URLSearchParams();
  if (params?.source) qs.set('source', params.source);
  if (params?.category) qs.set('category', params.category);
  if (params?.label !== undefined && params.label !== '') qs.set('label', params.label);
  if (params?.q) qs.set('q', params.q);
  if (params?.limit) qs.set('limit', String(params.limit));
  const query = qs.toString();
  return requestJson<DatasetSamplesResponse>(`/datasets/samples${query ? `?${query}` : ''}`);
}

export function getModelMetrics(): Promise<ModelMetrics> {
  return requestJson<ModelMetrics>('/model/metrics');
}

export function getHistory(params?: {
  limit?: number;
  risk_level?: string;
  channel?: string;
}): Promise<HistoryListResponse> {
  const qs = new URLSearchParams();
  if (params?.limit) qs.set('limit', String(params.limit));
  if (params?.risk_level) qs.set('risk_level', params.risk_level);
  if (params?.channel) qs.set('channel', params.channel);
  const query = qs.toString();
  return requestJson<HistoryListResponse>(`/history${query ? `?${query}` : ''}`);
}

export function getHistoryDetail(scanId: number): Promise<AnalyzeResponse> {
  return requestJson<AnalyzeResponse>(`/history/${scanId}`);
}

export function markFeedbackSafe(payload: FeedbackSafeRequest): Promise<FeedbackSafeResponse> {
  return requestJson<FeedbackSafeResponse>('/feedback/safe', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function getAllowlist(): Promise<AllowlistEntry[]> {
  const data = await requestJson<AllowlistEntry[] | { items: AllowlistEntry[] }>('/allowlist');
  return Array.isArray(data) ? data : data.items ?? [];
}

export function deleteAllowlistEntry(entryId: number): Promise<{ status: string }> {
  return requestJson<{ status: string }>(`/allowlist/${entryId}`, {
    method: 'DELETE',
  });
}

export function getSettings(): Promise<SettingsPayload> {
  return requestJson<SettingsPayload>('/settings');
}

export function updateSettings(payload: SettingsPayload): Promise<SettingsPayload> {
  return requestJson<SettingsPayload>('/settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}
