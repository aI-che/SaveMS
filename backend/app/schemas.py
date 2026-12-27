"""Pydantic v2 request and response schemas conforming to the dashboard schema."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


ChannelType = Literal["whatsapp", "sms", "telegram", "instagram"]
RiskLevelType = Literal["high", "suspicious", "safe"]
ActionType = Literal["popup_high", "popup_suspicious", "silent"]
SignalCategoryType = Literal[
    "url", "urgency", "otp", "financial", "social_engineering", "credential"
]
SeverityType = Literal["high", "medium", "low"]
WhoisSourceType = Literal["rdap", "whois", "cache", "threat_feed", "offline_heuristic"]


class AnalyzeFullRequest(BaseModel):
    channel: ChannelType = "sms"
    sender: str = Field(default="", max_length=256)
    text: str = Field(..., min_length=1, max_length=10000)
    is_known_contact: bool = False
    enable_live_reputation: bool = True
    save_to_history: bool = True


class ReputationDomainRequest(BaseModel):
    """Strict privacy-by-architecture schema: forbids message text, sender, or any extra field."""

    model_config = ConfigDict(extra="forbid")

    domains: list[str] = Field(default_factory=list, max_length=50)
    urls: list[str] = Field(default_factory=list, max_length=50)
    live_lookup: bool = True


class SignalSchema(BaseModel):
    code: str
    category: SignalCategoryType
    severity: SeverityType
    weight: int
    label: str
    detail: str
    matched_text: str


class HighlightedSpanSchema(BaseModel):
    start: int
    end: int
    text: str
    category: SignalCategoryType
    severity: SeverityType
    label: str


class RuleEngineLayerSchema(BaseModel):
    score: int
    latency_ms: float
    signals: list[SignalSchema]
    extracted_urls: list[str]
    extracted_domains: list[str]
    highlighted_spans: list[HighlightedSpanSchema]
    is_otp_request: bool


class NlpContributorSchema(BaseModel):
    token: str
    weight: float
    direction: Literal["risk", "safe"]


class NlpClassifierLayerSchema(BaseModel):
    score: int
    probability: float
    latency_ms: float
    model_version: str
    top_contributors: list[NlpContributorSchema]


class DomainReputationSchema(BaseModel):
    domain: str
    original_url: str
    final_url: str
    redirect_chain: list[str]
    domain_age_days: int | None = None
    whois_source: WhoisSourceType
    registrar: str | None = None
    threat_intel_hit: bool = False
    threat_intel_source: str | None = None
    risk_score: int = 0
    reasons: list[str] = Field(default_factory=list)


class ReputationLayerSchema(BaseModel):
    invoked: bool
    latency_ms: float
    score: int
    domains_checked: list[DomainReputationSchema]


class LayersSchema(BaseModel):
    rule_engine: RuleEngineLayerSchema
    nlp_classifier: NlpClassifierLayerSchema
    reputation: ReputationLayerSchema


class PopupSchema(BaseModel):
    visible: bool
    severity: RiskLevelType
    title: str
    subtitle: str
    auto_dismiss_ms: int


class PrivacyAuditSchema(BaseModel):
    message_text_transmitted: bool = False
    sender_transmitted: bool = False
    outbound_bytes: int = 0
    outbound_endpoint: str | None = None
    outbound_payload: dict[str, Any] | None = None
    local_only_fields: list[str] = Field(
        default_factory=lambda: ["text", "sender", "channel", "is_known_contact"]
    )


class AnalyzeFullResponse(BaseModel):
    scan_id: int | None
    timestamp: str
    channel: ChannelType
    sender: str
    text: str
    is_known_contact: bool
    final_score: int
    risk_level: RiskLevelType
    action: ActionType
    summary_reasons: list[str]
    allowlisted: bool
    otp_exception_triggered: bool
    contact_offset_applied: int
    total_latency_ms: float
    on_device_latency_ms: float
    popup: PopupSchema
    layers: LayersSchema
    privacy_audit: PrivacyAuditSchema


class FeedbackSafeRequest(BaseModel):
    scan_id: int | None = None
    sender: str | None = None
    domain: str | None = None
    note: str = Field(default="Yanlış alarm", max_length=500)


class AllowlistEntrySchema(BaseModel):
    id: int
    entry_type: Literal["sender", "domain"]
    value: str
    note: str
    created_at: str


class SettingsSchema(BaseModel):
    suspicious_threshold: int = Field(default=40, ge=10, le=90)
    high_threshold: int = Field(default=70, ge=20, le=99)
    contact_trust_offset: int = Field(default=18, ge=0, le=50)
    enable_live_reputation: bool = True
    auto_dismiss_ms: int = Field(default=7000, ge=1000, le=30000)


class SettingsUpdateRequest(BaseModel):
    suspicious_threshold: int | None = Field(default=None, ge=10, le=90)
    high_threshold: int | None = Field(default=None, ge=20, le=99)
    contact_trust_offset: int | None = Field(default=None, ge=0, le=50)
    enable_live_reputation: bool | None = None
    auto_dismiss_ms: int | None = Field(default=None, ge=1000, le=30000)
