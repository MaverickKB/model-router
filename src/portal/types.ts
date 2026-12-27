import type {
  AccountUsage,
  KeyUsageEntry,
  ModelUsageEntry,
  TokenBudget,
  UsageCharge,
  UsageRanges,
} from "../types";

export interface PortalStatus {
  enabled: boolean;
  device_registration_enabled: boolean;
  signed_in: boolean;
}
export interface PortalAccount {
  id: string;
  username: string;
  name: string;
  status: "pending" | "active" | "suspended";
  created: number;
  activated_at: number | null;
  last_login: number | null;
}
export interface PortalRoute {
  name: string;
  purpose: string;
  ready: boolean;
  operations?: string[];
}
export interface PortalLevel {
  id: string;
  name: string;
  description: string;
  price_percent?: number;
  access_type?: "standard" | "vip" | "paid";
  routes: PortalRoute[];
  model_patterns: string[];
  allow_cloud: boolean;
  allow_direct_models: boolean;
  token_budget: TokenBudget | null;
  max_concurrency: number | null;
}
export type PortalUsage = AccountUsage;
export interface PortalUsageHistory {
  generated_at: number;
  ranges: UsageRanges;
  models: ModelUsageEntry[];
  charge: UsageCharge;
  budget: TokenBudget | null;
  live: PortalUsage | null;
  keys: KeyUsageEntry[];
  currency: string;
}
export interface PortalKey {
  id: string;
  name: string;
  created: number;
  last_used: number | null;
}
export interface ObservedDevice {
  source_address: string;
  software: string;
  reported_name: string;
  last_seen: number;
  last_path: string;
  via: "key" | "device" | "portal";
  credential_name: string;
}
export interface RegisteredDevice {
  id: string;
  address: string;
  name: string;
  enabled: boolean;
  created: number;
  last_matched: number | null;
  shadowed: boolean;
}
export interface PortalMe {
  billing?: import("../Billing").Balance;
  authenticator_enabled?: boolean;
  account: PortalAccount;
  level: PortalLevel | null;
  usage: PortalUsage | null;
  keys: PortalKey[];
  devices: {
    observed: ObservedDevice[];
    // A list only while device pre-registration is on; null hides the surface.
    registered: RegisteredDevice[] | null;
  };
  source_address: string;
  base_url: string;
}
