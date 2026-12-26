import * as Option from "effect/Option";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

export const SELF_HOSTED_TUNNEL_SECRET_HEADER = "x-t3-tunnel-secret";
export const SELF_HOSTED_FORWARDED_PREFIX_HEADER = "x-t3-forwarded-prefix";
export const SELF_HOSTED_TUNNEL_SECRET = Array.from(
  crypto.getRandomValues(new Uint8Array(24)),
  (byte) => byte.toString(16).padStart(2, "0"),
).join("");

/**
 * `HttpServerRequest.toURL` that honors `X-Forwarded-Proto: https`. Effect 4.1
 * stopped reading it, but TLS-terminating proxies in front of the server
 * (Tailscale Serve, tunnels) rely on it for OAuth, DPoP and pairing URLs.
 */
export const requestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> =>
  HttpServerRequest.toURL(
    request.headers["x-forwarded-proto"] === "https" && request.protocol !== "https"
      ? request.modify({ protocol: "https" })
      : request,
  );

/**
 * External URL used for DPoP `htu` verification. When a request enters through
 * our in-process self-hosted relay tunnel, prepend the verified path prefix so
 * DPoP proofs signed for `/v1/t/<environmentId>/...` verify cleanly.
 */
export const dpopRequestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> =>
  Option.map(requestUrl(request), (url) => {
    const secret = request.headers[SELF_HOSTED_TUNNEL_SECRET_HEADER];
    const prefix = request.headers[SELF_HOSTED_FORWARDED_PREFIX_HEADER];
    if (
      secret === SELF_HOSTED_TUNNEL_SECRET &&
      typeof prefix === "string" &&
      prefix.startsWith("/") &&
      !prefix.includes("..") &&
      !prefix.includes("?") &&
      !prefix.includes("#")
    ) {
      const normalizedPrefix = prefix.replace(/\/+$/u, "");
      if (normalizedPrefix.length > 0 && !url.pathname.startsWith(`${normalizedPrefix}/`)) {
        const next = new URL(url.href);
        next.pathname = `${normalizedPrefix}${url.pathname.startsWith("/") ? url.pathname : `/${url.pathname}`}`;
        return next;
      }
    }
    return url;
  });
