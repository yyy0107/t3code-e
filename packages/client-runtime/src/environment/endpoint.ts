export * from "@t3tools/shared/advertisedEndpoint";

function normalizedBasePath(url: URL): string {
  const trimmed = url.pathname.replace(/\/+$/u, "");
  return trimmed === "/" ? "" : trimmed;
}

export const environmentEndpointUrl = (httpBaseUrl: string, pathname: string): string => {
  const url = new URL(httpBaseUrl);
  const basePath = normalizedBasePath(url);
  const suffix = pathname.startsWith("/") ? pathname : `/${pathname}`;
  url.pathname =
    basePath.length > 0 && !suffix.startsWith(`${basePath}/`) ? `${basePath}${suffix}` : suffix;
  url.search = "";
  url.hash = "";
  return url.toString();
};

export const resolveEnvironmentRelativeUrl = (httpBaseUrl: string, relativeUrl: string): string => {
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:\/\//u.test(relativeUrl)) {
    return new URL(relativeUrl).toString();
  }
  const base = new URL(httpBaseUrl);
  const basePath = normalizedBasePath(base);
  if (basePath.length === 0) {
    return new URL(relativeUrl, base).toString();
  }
  const resolved = new URL(relativeUrl, `${base.origin}/`);
  if (!resolved.pathname.startsWith(`${basePath}/`) && resolved.pathname !== basePath) {
    resolved.pathname = `${basePath}${resolved.pathname.startsWith("/") ? resolved.pathname : `/${resolved.pathname}`}`;
  }
  return resolved.toString();
};
