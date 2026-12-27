export type Kind = "local" | "cloud";
export interface Model {
  enabled?: boolean;
  id: string;
  capabilities: string[];
  context_length: number | null;
}
export interface ModelSettings {
  capabilities: string[];
  context_length: number | null;
}
export interface Engine {
  id: string;
  name: string;
  base_url: string;
  aliases: string[];
  kind: Kind;
  protocol: "openai";
  catalog_protocol: string;
  name_source: "operator" | "discovered";
  enabled: boolean;
  draining: boolean;
  source: string;
  tags: string[];
  members: string[];
  capabilities: string[];
  model_settings: Record<string, ModelSettings>;
  model_patterns: string[];
  unsupported_parameters: string[];
  value_mappings: Record<string, Record<string, string>>;
  timeout_seconds: number;
  max_inflight: number;
  max_response_bytes: number;
  failure_cooldown_seconds: number;
  rate_limit_cooldown_seconds: number;
  resale_agreement?: string;
  resale_models?: string[];
  fixed_catalog?: boolean;
  credential_type: "static" | "xai_oauth" | "codex_oauth";
}
export interface EngineView extends Engine {
  models: Model[];
  has_credential: boolean;
  status: string;
  checked_at: number;
  observed_at: number;
  latency_ms: number | null;
  error: string;
  inflight: number;
  last_success: number | null;
}
export interface Selector {
  kind: Kind | "any";
  engine_ids: string[];
  model_patterns: string[];
  tags: string[];
}
export interface Route {
  id: string;
  name: string;
  purpose: string;
  enabled: boolean;
  primary: Selector;
  fallback: Selector | null;
  strategy: "ordered" | "least_busy" | "task_load";
  internal_free_only?: boolean;
  require_caller_key: boolean;
  hide_served_model?: boolean;
  defaults: Record<string, unknown>;
}
export interface Client {
  id: string;
  name: string;
  kind?: "shared" | "agent" | "machine" | "person" | "service" | null;
  enabled: boolean;
  route_names: string[];
  engine_ids: string[];
  model_patterns: string[];
  allow_cloud: boolean;
  allow_direct_models: boolean;
  allow_network_auth: boolean;
  source_networks: string[];
  has_key?: boolean;
}
export interface Discovery {
  enabled: boolean;
  targets: string[];
  port_range: string;
  scanner: "connect" | "nmap";
  inspect_all_open_ports: boolean;
  http_ports: number[];
  include_loopback: boolean;
  max_addresses: number;
  network_interval_seconds: number;
  packets_per_second: number;
  interval_seconds: number;
  refresh_seconds: number;
  stale_seconds: number;
  auto_register: boolean;
  mdns: boolean;
  caller_retention_days: number;
  caller_row_limit: number;
  ignored_urls: string[];
}
export interface Security {
  operator_auth_enabled: boolean;
  client_auth_enabled: boolean;
  operator_networks: string[];
  anonymous_client_id: string | null;
  session_hours: number;
}
export interface TokenBudget {
  max_tokens: number;
  window_seconds: number;
}
export interface AccountLevel {
  closed_to_new?: boolean;
  access_type?: "standard" | "vip" | "paid";
  price_percent?: number;
  id: string;
  name: string;
  description: string;
  route_names: string[];
  engine_ids: string[];
  model_patterns: string[];
  allow_cloud: boolean;
  allow_direct_models: boolean;
  token_budget: TokenBudget | null;
  max_concurrency: number | null;
}
export interface AccountsSettings {
  enabled: boolean;
  device_registration_enabled: boolean;
  session_hours: number;
}
export interface ModelPrice {
  media_fees?: Record<string, number>;
  media_tokens?: Record<string, number>;
  model_pattern: string;
  prompt_per_million: number;
  completion_per_million: number;
  currency: string;
}
export interface UpdatesSettings {
  check_enabled: boolean;
  repository: string;
}
export interface ReleaseStatus {
  current: string;
  check_enabled: boolean;
  repository: string;
  available: boolean;
  latest: string | null;
  notes: string;
  html_url: string;
  error: string;
}
export interface Config {
  schema_version: 5;
  upgraded_from_schema?: number | null;
  security: Security;
  revision: number;
  engines: Engine[];
  routes: Route[];
  clients: Client[];
  discovery: Discovery;
  accounts: AccountsSettings;
  account_levels: AccountLevel[];
  pricing: ModelPrice[];
  updates: UpdatesSettings;
}
export interface Candidate {
  engine_id: string;
  engine: string;
  model: string;
  kind: Kind;
  tier: string;
  reason: string;
  skipped_defaults?: string[];
  status?: string;
  http_status?: number;
  queue_ms?: number;
  error?: string;
}
export interface Decision {
  route?: string;
  client?: string;
  candidates: Candidate[];
  rejections: {
    engine_id: string;
    engine: string;
    model: string | null;
    tier: string;
    reason: string;
  }[];
  error?: string;
  required_capabilities?: string[];
}
export interface CallerWorkload {
  profile?: string;
  platform?: string;
  session_id?: string;
  conversation_id?: string;
  job_id?: string;
  job_name?: string;
  pid?: string;
  service?: string;
  process?: string;
  observed_pid?: string;
}
export interface ObservedCaller {
  workload?: CallerWorkload;
  id: string;
  policy_id: string | null;
  account_id?: string | null;
  key_id?: string | null;
  device_id?: string | null;
  name: string;
  source_key?: string;
  source_label?: string;
  source_label_source?:
    | "operator"
    | "reported_hostname"
    | "discovered_hostname"
    | "address";
  source_hostname?: string;
  source_identity_quality?: "network_hardware" | "reported_device" | "address";
  source_address: string;
  source_port?: number | null;
  software: string;
  reported_name: string;
  reported_name_source?: string;
  identity_quality?:
    "policy_key" | "self_reported" | "runtime_hints" | "transport_only";
  client_family?: string;
  client_version?: string;
  client_runtime?: string;
  client_os?: string;
  client_arch?: string;
  identity_hints?: Record<string, string>;
  identity_basis:
    | "api_key"
    | "account_key"
    | "registered_device"
    | "source_network"
    | "shared_access"
    | "unassigned"
    | "operator_test";
  first_seen?: number;
  request_count?: number;
  last_seen: number;
  last_method?: string;
  last_path: string;
  recent_source_ports?: number[];
  recent_source_addresses?: string[];
}
export interface Job {
  attempt_count?: number;
  // Native jobs report their own outcome without a routing policy or attempts.
  protocol?: string;
  native_job_state?: string;
  previous_status?: string;
  orphaned_at?: number;
  code?: string;
  caller?: ObservedCaller | null;
  id: string;
  ts: number;
  client_id?: string;
  client?: string;
  requested?: string;
  status: string;
  attempts?: Candidate[];
  decision?: Decision;
  engine_id?: string;
  engine?: string;
  model?: string;
  tier?: string;
  elapsed_ms?: number;
  http_status?: number;
  stream?: boolean;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    estimated: boolean;
  };
  limit?: { code: string; retry_after: number | null };
  performance?: RequestPerformance;
}
/** Timing of the attempt that served a completed request. */
export interface RequestPerformance {
  stream: boolean;
  upstream_ms: number;
  first_chunk_ms: number | null;
  generation_ms: number | null;
  completion_tokens: number;
  tokens_estimated: boolean;
  tokens_per_second: number | null;
  queue_ms?: number;
}
/** One engine and model from GET /api/v1/performance. */
export interface PerformanceRow {
  engine_id: string;
  engine: string;
  model: string;
  in_catalog: boolean | null;
  served: number;
  failed: number;
  watchdog?: number;
  failure_rate: number | null;
  first_seen: number;
  last_seen: number;
  stream: {
    samples: number;
    first_chunk_ms_p50: number | null;
    first_chunk_ms_p95: number | null;
    tokens_per_second_p50: number | null;
    estimated_samples: number;
    queue_ms_p50?: number | null;
    queue_ms_p95?: number | null;
  };
  non_stream: {
    samples: number;
    upstream_ms_p50: number | null;
    upstream_ms_p95: number | null;
    queue_ms_p50?: number | null;
    queue_ms_p95?: number | null;
  };
}
export interface PerformanceSummary {
  window_hours: number;
  since: number;
  generated_at: number;
  rows: PerformanceRow[];
}
export interface State {
  setup_required: boolean;
  app_verified?: boolean;
  observed_callers?: ObservedCaller[];
  route_map?: RouteMap;
  warnings?: string[];
  account_levels_in_use?: Record<string, number>;
  network: import("./network/types").NetworkReport;
  environment_label: string;
  operator_url?: string | null;
  base_url: string;
  config: Config;
  engines: EngineView[];
  engine_merge_suggestions?: EngineMergeSuggestion[];
  clients: Client[];
  events: Job[];
  caller_usage?: CallerUsageReport;
  discovery: {
    scanning: boolean;
    last_scan: number;
    error: string;
    pending: {
      capabilities: string[];
      catalog_protocol: Engine["catalog_protocol"];
      name: string;
      base_url: string;
      models: Model[];
      seen_at: number;
    }[];
  };
  server_time: number;
}
export interface EngineMergeSuggestion {
  source_id: string;
  target_id: string;
  source_name: string;
  target_name: string;
  reasons: string[];
}
export interface ReadyPath {
  engine_id: string;
  tier: "primary" | "fallback";
}
export interface CallerRoute {
  caller_id: string;
  policy_id?: string | null;
  route_id: string;
  ready_engines: string[];
  ready_paths?: ReadyPath[];
  reason: string;
}
export interface PolicyRoute {
  policy_id: string;
  route_id: string;
  ready_engines: string[];
  ready_paths?: ReadyPath[];
  reason: string;
}
export interface RouteMap {
  policies?: {
    policy_id: string;
    observed_callers: ObservedCaller[];
  }[];
  account_callers?: {
    account_id: string;
    name: string;
    level_id: string | null;
    observed_callers: ObservedCaller[];
  }[];
  caller_routes: CallerRoute[];
  policy_routes?: PolicyRoute[];
  route_engines: {
    route_id: string;
    engine_id: string;
    tier: "primary" | "fallback";
    dynamic: boolean;
    models: string[];
    ready: boolean;
  }[];
}
export interface AccountUsage {
  window_start: number;
  window_seconds: number;
  max_tokens: number | null;
  used: number;
  reserved: number;
  active_requests: number;
  max_concurrency: number | null;
  resets_at: number;
}
export interface AccountSummary {
  email?: string;
  authenticator_enabled?: boolean;
  id: string;
  username: string;
  name: string;
  level_id: string;
  status: "pending" | "active" | "suspended";
  created: number;
  activated_at: number | null;
  last_login: number | null;
  activation_pending: boolean;
  activation_expires: number | null;
  key_count: number;
  device_count: number;
  usage: AccountUsage | null;
}
export interface AccountKey {
  id: string;
  name: string;
  created: number;
  last_used: number | null;
}
export interface RegisteredDevice {
  id: string;
  account_id: string;
  address: string;
  name: string;
  enabled: boolean;
  created: number;
  last_matched: number | null;
  account_name?: string;
  shadows?: { client_id: string; client_name: string; network: string }[];
}
export interface UsageWindow {
  window_start: number;
  window_seconds: number;
  prompt_tokens: number;
  completion_tokens: number;
  estimated_tokens: number;
  requests: number;
}
export interface CallerUsageTotals {
  prompt_tokens: number;
  completion_tokens: number;
  estimated_tokens: number;
  requests: number;
  total_tokens: number;
}

export interface CallerUsageEntry {
  source_key: string;
  label: string;
  login: string;
  first_seen: number | null;
  last_seen: number | null;
  day: CallerUsageTotals;
  week: CallerUsageTotals;
  month: CallerUsageTotals;
  all_time: CallerUsageTotals;
}

export interface CallerUsageReport {
  generated_at: number;
  accounting_since: number | null;
  callers: CallerUsageEntry[];
}

export interface UsageRanges {
  day: CallerUsageTotals;
  week: CallerUsageTotals;
  month: CallerUsageTotals;
  all_time: CallerUsageTotals;
}

export interface UsageCharge {
  prompt_cost: number;
  completion_cost: number;
  estimated_cost: number;
  total_cost: number;
  currency: string;
  priced_tokens: number;
  unpriced_tokens: number;
  day: number;
  week: number;
  month: number;
  all_time: number;
}

export interface ModelUsageEntry extends UsageRanges {
  model: string;
  priced?: boolean;
}

export interface CallerUsageDetail {
  id: string;
  name: string;
  basis: "account" | "named" | "hostname" | "login" | "address" | "console";
  sources: string[];
  addresses: string[];
  logins: string[];
  day: CallerUsageTotals;
  week: CallerUsageTotals;
  month: CallerUsageTotals;
  all_time: CallerUsageTotals;
  account_ranges: UsageRanges | null;
  models: ModelUsageEntry[];
  charge: UsageCharge;
}

export interface UsageSummary {
  services?: (UsageRanges & { id: string; name: string })[];
  generated_at: number;
  accounting_since: number | null;
  currency: string;
  totals: UsageRanges;
  charge: UsageCharge;
  models: ModelUsageEntry[];
  callers: CallerUsageDetail[];
}

export interface KeyUsageEntry {
  key_id: string;
  name: string;
  ranges: UsageRanges;
}

export interface AccountUsageReport {
  account_id: string;
  username: string;
  name: string;
  status: AccountSummary["status"];
  level_id: string;
  level_name: string;
  budget: TokenBudget | null;
  max_concurrency: number | null;
  live: AccountUsage | null;
  ranges: UsageRanges;
  models: ModelUsageEntry[];
  charge: UsageCharge;
  keys: KeyUsageEntry[];
}

export interface AccountDetail {
  account: AccountSummary;
  keys: AccountKey[];
  devices: RegisteredDevice[];
  usage_windows: UsageWindow[];
  usage: AccountUsageReport;
}
export interface ActivationLink {
  email?: { recipient: string; error: string };
  token: string;
  url: string;
  expires: number;
}
export interface DebugSession {
  id: string;
  started: number;
  expires: number;
  ttl_remaining: number;
  max_bytes: number;
  scope: string[];
  operator: string;
  status: string;
  stopped: number | null;
  stop_reason: string | null;
}
export interface DebugStatus {
  active: boolean;
  session: DebugSession | null;
  last_session: DebugSession | null;
  entries: number;
  bytes_used: number;
  db_bytes: number;
  sessions: number;
  path: string;
  defaults: {
    ttl_seconds: number;
    max_bytes: number;
    scope: string[];
  };
}
export interface DebugEntrySummary {
  id: number;
  session_id: string;
  ts: number;
  request_id: string | null;
  direction: string;
  headers: Record<string, string>;
  body_preview: string;
  body_bytes: number;
  truncated: number;
}
export interface DebugEntries {
  items: DebugEntrySummary[];
  total: number;
}
export interface DebugEntryDetail {
  id: number;
  session_id: string;
  ts: number;
  request_id: string | null;
  direction: string;
  headers: Record<string, string>;
  body: string;
  body_bytes: number;
  truncated: number;
}
