export type Channel = 'whatsapp' | 'sms' | 'telegram' | 'instagram';
export type RiskLevel = 'high' | 'suspicious' | 'safe';
export type SignalSeverity = 'high' | 'medium' | 'low';
export type SignalCategory =
  | 'url'
  | 'urgency'
  | 'otp'
  | 'financial'
  | 'social_engineering'
  | 'credential'
  | string;

export interface HealthResponse {
  status: string;
  model_loaded: boolean;
  threat_domains_loaded: number;
  db_ready: boolean;
}

export interface AnalyzeRequest {
  channel: Channel;
  sender: string;
  text: string;
  is_known_contact: boolean;
  enable_live_reputation: boolean;
  save_to_history?: boolean;
}

export interface RuleSignal {
  code: string;
  category: SignalCategory;
  severity: SignalSeverity;
  weight: number;
  label: string;
  detail: string;
  matched_text?: string | null;
}

export interface HighlightedSpan {
  start: number;
  end: number;
  text: string;
  category: SignalCategory;
  severity: SignalSeverity;
  label: string;
}

export interface NlpContributor {
  token: string;
  weight: number;
  direction: 'risk' | 'safe';
}

export interface DomainReputationResult {
  domain: string;
  original_url: string;
  final_url: string;
  redirect_chain: string[];
  domain_age_days: number | null;
  whois_source: 'rdap' | 'whois' | 'cache' | 'threat_feed' | 'offline_heuristic' | string;
  registrar: string | null;
  threat_intel_hit: boolean;
  threat_intel_source: string | null;
  risk_score: number;
  reasons: string[];
}

export interface PopupSpec {
  visible: boolean;
  severity: RiskLevel;
  title: string;
  subtitle: string;
  auto_dismiss_ms: number;
}

export interface PrivacyAudit {
  message_text_transmitted: boolean;
  sender_transmitted: boolean;
  outbound_bytes: number;
  outbound_endpoint: string | null;
  outbound_payload: {
    domains?: string[];
    urls?: string[];
    [key: string]: unknown;
  } | null;
  local_only_fields: string[];
}

export interface AnalyzeResponse {
  scan_id: number | null;
  timestamp: string;
  channel: Channel;
  sender: string;
  text: string;
  is_known_contact: boolean;
  final_score: number;
  risk_level: RiskLevel;
  action: 'popup_high' | 'popup_suspicious' | 'silent' | string;
  summary_reasons: string[];
  allowlisted: boolean;
  otp_exception_triggered: boolean;
  contact_offset_applied: number;
  total_latency_ms: number;
  on_device_latency_ms: number;
  popup: PopupSpec;
  layers: {
    rule_engine: {
      score: number;
      latency_ms: number;
      signals: RuleSignal[];
      extracted_urls: string[];
      extracted_domains: string[];
      highlighted_spans: HighlightedSpan[];
      is_otp_request: boolean;
    };
    nlp_classifier: {
      score: number;
      probability: number;
      latency_ms: number;
      model_version: string;
      top_contributors: NlpContributor[];
    };
    reputation: {
      invoked: boolean;
      latency_ms: number;
      score: number;
      domains_checked: DomainReputationResult[];
    };
  };
  privacy_audit: PrivacyAudit;
}

export interface DatasetSource {
  id: string;
  name: string;
  language: string;
  origin_url: string;
  description: string;
  total: number;
  risky: number;
  safe: number;
  category: string;
}

export interface DatasetSample {
  id: string;
  source_id: string;
  source_name: string;
  language: string;
  channel: Channel;
  sender: string;
  text: string;
  label: number;
  category: string;
  is_known_contact: boolean;
}

export interface DatasetManifest {
  generated_at: string;
  total_records: number;
  total_phishing_spam: number;
  total_ham: number;
  threat_domains_count: number;
  sources: DatasetSource[];
  samples?: DatasetSample[];
}

export interface DatasetSamplesResponse {
  total: number;
  samples: DatasetSample[];
}

export interface PerSourceMetric {
  source_id: string;
  source_name: string;
  test_count: number;
  accuracy: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface ConfusionMatrix {
  tn: number;
  fp: number;
  fn: number;
  tp: number;
}

export interface FeatureWeight {
  feature: string;
  weight: number;
}

export interface ModelComparisonRow {
  name: string;
  f1: number;
  roc_auc: number;
  avg_inference_ms: number;
  accuracy?: number;
  precision?: number;
  recall?: number;
}

export interface ModelMetrics {
  model_name: string;
  trained_at: string;
  dataset_total: number;
  train_size: number;
  val_size: number;
  test_size: number;
  avg_inference_ms: number;
  metrics: {
    accuracy: number;
    precision: number;
    recall: number;
    f1: number;
    roc_auc: number;
    false_positive_rate: number;
  };
  per_source_metrics?: PerSourceMetric[];
  confusion_matrix: ConfusionMatrix;
  top_risk_features: FeatureWeight[];
  top_safe_features: FeatureWeight[];
  model_comparison: ModelComparisonRow[];
}

export interface HistorySummaryItem {
  scan_id: number;
  id?: number;
  timestamp: string;
  channel: Channel;
  sender: string;
  text: string;
  final_score: number;
  risk_level: RiskLevel;
  action: string;
  summary_reasons?: string[];
  total_latency_ms?: number;
  on_device_latency_ms?: number;
  allowlisted?: boolean;
  is_known_contact?: boolean;
}

export interface HistoryListResponse {
  total: number;
  items: HistorySummaryItem[];
}

export interface AllowlistEntry {
  id: number;
  entry_type: 'sender' | 'domain';
  value: string;
  note?: string | null;
  created_at: string;
}

export interface FeedbackSafeRequest {
  scan_id?: number | null;
  sender: string;
  domain?: string | null;
  note?: string;
}

export interface FeedbackSafeResponse {
  status: string;
  allowlist_entry?: AllowlistEntry;
}

export interface SettingsPayload {
  suspicious_threshold: number;
  high_threshold: number;
  contact_trust_offset: number;
  enable_live_reputation: boolean;
  auto_dismiss_ms: number;
}

export interface PrivacyViolationTestResult {
  status: number;
  ok: boolean;
  sentPayload: Record<string, unknown>;
  responseBody: unknown;
  durationMs: number;
}
