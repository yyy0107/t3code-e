import type { SourceControlMediaRequest } from "@t3tools/source-control-core/server/driver";
import { normalizeHost } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { isGiteeHost } from "../shared/giteeMedia.ts";
import * as GiteeApi from "./GiteeApi.ts";
import * as Credentials from "./GiteeCredentials.ts";

const MAX_REDIRECTS = 3;
const MANUAL_REDIRECT: RequestInit = { redirect: "manual" };
const RAW_FILE_PATH = /^\/([^/]+)\/([^/]+)\/raw\/([^/]+)\/(.+)$/u;

const ContentResponse = Schema.Struct({
  encoding: Schema.optional(Schema.NullOr(Schema.String)),
  content: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeContent = Schema.decodeUnknownOption(Schema.fromJsonString(ContentResponse));

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  pdf: "application/pdf",
};

function inferContentType(pathname: string): string {
  const ext = pathname.split(".").pop()?.toLowerCase() ?? "";
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

function giteeMediaHost(url: URL, configuredHosts: ReadonlyArray<string>): string | null {
  if (url.protocol !== "https:" || url.port !== "") return null;
  const host = normalizeHost(url.hostname);
  if (isGiteeHost(host)) return host;
  return configuredHosts.some((entry) => {
    const hostname = URL.parse(`https://${entry}`)?.hostname.toLowerCase();
    return entry === host || hostname === host;
  })
    ? host
    : null;
}

export const make = Effect.gen(function* () {
  const credentials = yield* Credentials.GiteeCredentials;
  const httpClient = HttpClient.withScope(yield* HttpClient.HttpClient);

  return Effect.fn("GiteeMediaFetch.fetchMedia")(function* (request: SourceControlMediaRequest) {
    const configuredHosts = yield* credentials.configuredHosts;
    let target = URL.parse(request.url);
    const originalTarget = target;
    let matchedHost: string | null = null;
    for (let hop = 0; target !== null && !target.username && !target.password; hop += 1) {
      const host = giteeMediaHost(target, configuredHosts);
      if (hop === 0) matchedHost = host;
      const credential =
        host === null ? null : yield* credentials.get(host).pipe(Effect.orElseSucceed(() => null));
      const response: HttpClientResponse.HttpClientResponse = yield* httpClient
        .execute(
          HttpClientRequest.get(target.toString()).pipe(
            HttpClientRequest.setHeaders({
              ...request.headers,
              "accept-encoding": "identity",
              "user-agent": "t3code",
            }),
            credential === null
              ? (built) => built
              : HttpClientRequest.bearerToken(Redacted.value(credential.token)),
          ),
        )
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, MANUAL_REDIRECT),
          Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        );
      if (response.status === 401 && host !== null) {
        yield* credentials.invalidate(host);
      }
      const isHtml = (response.headers["content-type"] ?? "").toLowerCase().includes("text/html");
      // Private repo raw URLs often redirect to login HTML or return 401/403/404; fall back to API v5 contents.
      if (
        hop === 0 &&
        originalTarget !== null &&
        matchedHost !== null &&
        credential !== null &&
        (response.status === 401 ||
          response.status === 403 ||
          response.status === 404 ||
          (response.status >= 300 && response.status < 400) ||
          isHtml)
      ) {
        const match = RAW_FILE_PATH.exec(originalTarget.pathname);
        const [, owner, repo, ref, filePath] = match ?? [];
        if (owner && repo && ref && filePath) {
          const encodedPath = filePath
            .split("/")
            .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
            .join("/");
          const apiUrl = `${GiteeApi.giteeOrigin(matchedHost)}/api/v5/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`;
          const apiResponse = yield* httpClient
            .execute(
              HttpClientRequest.get(apiUrl).pipe(
                HttpClientRequest.bearerToken(Redacted.value(credential.token)),
                HttpClientRequest.setHeaders({
                  accept: "application/json",
                  "user-agent": "t3code",
                }),
              ),
            )
            .pipe(
              Effect.provideService(FetchHttpClient.RequestInit, MANUAL_REDIRECT),
              Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
            );
          if (apiResponse.status >= 200 && apiResponse.status < 300) {
            const text = yield* apiResponse.text;
            const decoded = decodeContent(text);
            if (
              decoded._tag === "Some" &&
              decoded.value.encoding === "base64" &&
              typeof decoded.value.content === "string"
            ) {
              const bytes = Buffer.from(decoded.value.content.replace(/\s+/gu, ""), "base64");
              return HttpClientResponse.fromWeb(
                HttpClientRequest.get(originalTarget.toString()),
                new Response(bytes, {
                  status: 200,
                  headers: { "content-type": inferContentType(originalTarget.pathname) },
                }),
              );
            }
          }
        }
      }
      if (response.status === 304 || response.status < 300 || response.status >= 400) {
        return response;
      }
      const location = response.headers.location;
      if (!location || hop >= MAX_REDIRECTS) return null;
      target = URL.parse(location, target.href);
      if (target?.protocol !== "https:") return null;
    }
    return null;
  });
});
