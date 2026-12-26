const IPV4_HOSTNAME_PATTERN =
  /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/u;

function isSelfHostedHttpHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  if (normalized === "localhost") return true;
  if (IPV4_HOSTNAME_PATTERN.test(normalized)) return true;
  return normalized.startsWith("[") && normalized.endsWith("]");
}

export function normalizeSecureRelayUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    const protocolAllowed =
      url.protocol === "https:" ||
      (url.protocol === "http:" && isSelfHostedHttpHostname(url.hostname));
    if (
      !protocolAllowed ||
      url.username.length > 0 ||
      url.password.length > 0 ||
      url.search.length > 0 ||
      url.hash.length > 0 ||
      !/^\/+$/u.test(url.pathname)
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function isSecureRelayUrl(value: string): boolean {
  return normalizeSecureRelayUrl(value) !== null;
}
