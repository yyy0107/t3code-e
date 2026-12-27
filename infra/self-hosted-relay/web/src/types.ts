export interface AuthUser {
  id: string;
  username: string;
  displayName: string | null;
}

export interface StoredSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: string | number;
  user: AuthUser;
}

export interface OverviewCounts {
  environments: number;
  devices: number;
  activeSessions: number;
  authFailures24h: number;
  connections24h: number;
  downloadsTotal: number;
  downloads24h: number;
  releasesCount: number;
}

export interface OverviewResponse {
  issuer: string;
  workspaceId: string;
  counts: OverviewCounts;
}

export interface HostMetrics {
  sampledAt: string;
  cpuPercent: number | null;
  cpuTemperatureC?: number | null;
  memoryUsedBytes: number | null;
  memoryTotalBytes: number | null;
  diskUsedBytes?: number | null;
  diskTotalBytes?: number | null;
}

export interface EnvironmentItem {
  environmentId: string;
  label: string;
  httpBaseUrl: string;
  wsBaseUrl: string;
  providerKind: string;
  linkedAt: string | number | null;
  updatedAt: string | number | null;
  lastSeenAt?: string | null;
  onlineSince?: string | null;
  offlineSince?: string | null;
  tunnelConnected?: boolean;
  latencyMs?: number | null;
  metrics?: HostMetrics | null;
  holdWebhooksWhileOffline: boolean;
  liveActivitiesEnabled: boolean;
}

export interface ProbeResult {
  environmentId: string;
  status: "online" | "offline";
  latencyMs: number | null;
  checkedAt: string | number;
  metrics?: HostMetrics | null;
  error?: string | null;
  endpointFailure?: string | null;
}

export interface DeviceItem {
  deviceId: string;
  label: string;
  platform: string;
  iosMajorVersion?: number | null;
  androidApiLevel?: number | null;
  appVersion?: string | null;
  updatedAt: string | number | null;
}

export interface SessionItem {
  id: string;
  deviceLabel: string | null;
  createdAt: string | number | null;
  expiresAt: string | number | null;
}

export type LogCategory =
  | "all"
  | "auth"
  | "connect"
  | "update"
  | "download"
  | "release"
  | "env"
  | "device";

export type LogOutcome = "all" | "ok" | "fail";

export interface AuditLogEntry {
  id: string | number;
  createdAt: string | number;
  category: string;
  event: string;
  outcome: "ok" | "fail" | string;
  ip: string | null;
  target: string | null;
  detail: unknown;
}

export interface LogsResponse {
  total: number;
  limit: number;
  offset: number;
  logs: AuditLogEntry[];
}

export type ReleasePlatform = "android" | "macos" | "windows" | "other";

export interface ReleaseItem {
  fileName: string;
  platform: ReleasePlatform;
  sizeBytes: number;
  totalSizeBytes?: number;
  updatedAt: string | number | null;
  downloadUrl: string;
  isLatest: boolean;
  protected: boolean;
  downloads: number;
  lastDownloadedAt: string | number | null;
  companions: string[];
}

export interface FeedItem {
  fileName: string;
  sizeBytes: number;
  updatedAt: string | number | null;
  downloadUrl: string;
}

export interface ReleasesResponse {
  enabled: boolean;
  canDelete: boolean;
  totalSizeBytes: number;
  releases: ReleaseItem[];
  feeds: FeedItem[];
}

export type NavTab = "overview" | "devices" | "logs" | "releases";
