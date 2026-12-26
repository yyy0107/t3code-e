export type UserRole = "admin" | "user";

export interface AuthUser {
  id: string;
  username: string;
  displayName: string | null;
  role: UserRole;
}

export interface StoredSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: string | number;
  user: AuthUser;
}

export interface OverviewCounts {
  users: number;
  activeUsers: number;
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
  user: AuthUser;
  issuer: string;
  counts: OverviewCounts;
}

export interface EnvironmentItem {
  environmentId: string;
  userId: string;
  username: string;
  label: string;
  httpBaseUrl: string;
  wsBaseUrl: string;
  providerKind: string;
  linkedAt: string | number | null;
  updatedAt: string | number | null;
  holdWebhooksWhileOffline: boolean;
  liveActivitiesEnabled: boolean;
}

export interface ProbeResult {
  environmentId: string;
  status: "online" | "offline";
  latencyMs: number | null;
  checkedAt: string | number;
  error?: string | null;
  endpointFailure?: string | null;
}

export interface DeviceItem {
  deviceId: string;
  userId: string;
  username: string;
  label: string;
  platform: string;
  iosMajorVersion?: number | null;
  androidApiLevel?: number | null;
  appVersion?: string | null;
  updatedAt: string | number | null;
}

export interface SessionItem {
  id: string;
  userId: string;
  username: string;
  displayName: string | null;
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
  userId: string | null;
  username: string | null;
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

export interface AdminUserItem {
  id: string;
  username: string;
  displayName: string | null;
  role: UserRole;
  disabled: boolean;
  createdAt: string | number | null;
  updatedAt: string | number | null;
  environmentCount: number;
  deviceCount: number;
  activeSessionCount: number;
}

export type ReleasePlatform = "android" | "macos" | "windows" | "other";

export interface ReleaseItem {
  fileName: string;
  platform: ReleasePlatform;
  sizeBytes: number;
  updatedAt: string | number | null;
  downloadUrl: string;
  isLatest: boolean;
  protected: boolean;
  downloadCount: number;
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

export type NavTab = "overview" | "devices" | "logs" | "releases" | "accounts";
