import { normalizeHost } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { definition } from "../shared/definition.ts";
import * as Credentials from "./GiteeCredentials.ts";

const NO_REDIRECT: RequestInit = { redirect: "manual" };
const MAX_REDIRECTS = 3;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const TIMEOUT = Duration.seconds(30);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const METHOD_PRESERVING = new Set([307, 308]);

export const GiteeApiFailure = Schema.Literals([
  "unauthenticated",
  "forbidden",
  "rate-limited",
  "not-found",
  "failed",
]);

export class GiteeApiError extends Schema.TaggedError<GiteeApiError>()("GiteeApiError", {
  host: Schema.String,
  operation: Schema.String,
  status: Schema.NullOr(Schema.Int),
  reason: GiteeApiFailure,
  detail: Schema.String,
  retryAt: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Gitee ${this.operation} failed on ${this.host}: ${this.detail}`;
  }
}

const isGiteeApiError = Schema.is(GiteeApiError);

export interface GiteeApiRequest {
  readonly host: string;
  readonly operation: string;
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Below `/api/v5`, starting with `/`. */
  readonly path: string;
  readonly body?: unknown;
  readonly accept?: string;
}

export interface GiteeApiResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
}

export class GiteeApi extends Context.Service<
  GiteeApi,
  {
    readonly request: (input: GiteeApiRequest) => Effect.Effect<GiteeApiResponse, GiteeApiError>;
    readonly requestText: (input: GiteeApiRequest) => Effect.Effect<string, GiteeApiError>;
    readonly requestJson: <S extends Schema.Codec<unknown, unknown, never, never>>(
      input: GiteeApiRequest,
      schema: S,
    ) => Effect.Effect<S["Type"], GiteeApiError>;
    readonly originFor: (host: string) => string;
  }
>()("@t3tools/source-control-gitee/server/GiteeApi") {}

const decodeProblem = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      message: Schema.optional(Schema.String),
      error: Schema.optional(Schema.String),
    }),
  ),
);

const MAX_PROBLEM_TEXT = 300;
function boundedProblemText(text: string | undefined): string | undefined {
  const line = text?.replace(/\s+/gu, " ").trim();
  if (!line) return undefined;
  return line.length > MAX_PROBLEM_TEXT ? `${line.slice(0, MAX_PROBLEM_TEXT)}…` : line;
}

function reasonForStatus(status: number): typeof GiteeApiFailure.Type {
  if (status === 401) return "unauthenticated";
  if (status === 403) return "forbidden";
  if (status === 429) return "rate-limited";
  if (status === 404) return "not-found";
  return "failed";
}

function credentialFailure(
  _error: Credentials.GiteeCredentialUnavailableError,
): typeof GiteeApiFailure.Type {
  return "unauthenticated";
}

function redirectTarget(
  method: string,
  origin: string,
  from: string,
  response: { readonly status: number; readonly location: string | undefined },
): string | null {
  if (!REDIRECTS.has(response.status) || response.location === undefined) return null;
  if (method !== "GET" && !METHOD_PRESERVING.has(response.status)) return null;
  const target = URL.parse(response.location, from);
  return target !== null &&
    target.origin === origin &&
    target.username === "" &&
    target.password === "" &&
    target.pathname.startsWith("/api/v5/")
    ? target.href
    : null;
}

export function giteeOrigin(rawHost: string): string {
  const trimmed = rawHost.trim();
  if (/^https?:\/\//iu.test(trimmed)) {
    const parsed = URL.parse(trimmed);
    if (parsed) return parsed.origin;
  }
  return `https://${normalizeHost(trimmed)}`;
}

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const credentials = yield* Credentials.GiteeCredentials;
  const rateLimit = yield* SourceControlRateLimit.SourceControlRateLimit;

  const request = Effect.fn("GiteeApi.request")(function* (input: GiteeApiRequest) {
    const host = normalizeHost(input.host);
    const fail = (
      fields: Pick<GiteeApiError, "status" | "reason" | "detail"> & {
        readonly cause?: unknown;
        readonly retryAt?: number | undefined;
      },
    ) =>
      new GiteeApiError({
        host,
        operation: input.operation,
        status: fields.status,
        reason: fields.reason,
        detail: fields.detail,
        ...(fields.retryAt === undefined ? {} : { retryAt: fields.retryAt }),
        ...(fields.cause === undefined ? {} : { cause: fields.cause }),
      });

    const method = input.method ?? "GET";
    yield* Effect.annotateCurrentSpan({
      "gitee.host": host,
      "gitee.operation": input.operation,
      "http.request.method": method,
    });

    const credential = yield* credentials
      .get(host)
      .pipe(
        Effect.mapError((cause) =>
          fail({ status: null, reason: credentialFailure(cause), detail: cause.message, cause }),
        ),
      );

    const interactive = yield* SourceControlRateLimit.Interactive;
    const rateLimitKey = { provider: definition.kind, host };
    const lease = yield* rateLimit.check(rateLimitKey, { allowPaused: interactive }).pipe(
      Effect.provideService(SourceControlRateLimit.CredentialScope, credential.fingerprint),
      Effect.mapError((cause) =>
        fail({
          status: 429,
          reason: "rate-limited",
          detail: cause.detail,
          retryAt: cause.retryAt,
          cause,
        }),
      ),
    );

    const origin = giteeOrigin(host);
    const send = (url: string) => {
      const base = HttpClientRequest.make(method)(url).pipe(
        // Always send tokens in the Authorization header so they never appear in URLs or traces.
        HttpClientRequest.bearerToken(Redacted.value(credential.token)),
        HttpClientRequest.setHeaders({
          accept: input.accept ?? "application/json",
          "user-agent": "t3code",
        }),
      );
      return Effect.gen(function* () {
        const reply = yield* httpClient
          .execute(
            input.body === undefined
              ? base
              : base.pipe(HttpClientRequest.bodyJsonUnsafe(input.body)),
          )
          .pipe(
            Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
            Effect.provideService(FetchHttpClient.RequestInit, NO_REDIRECT),
          );
        const text = yield* reply.text;
        if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
          return yield* fail({
            status: reply.status,
            reason: "failed",
            detail: "Gitee response exceeded the size limit.",
          });
        }
        return { status: reply.status, headers: reply.headers, text };
      }).pipe(
        Effect.timeout(TIMEOUT),
        Effect.mapError((cause) =>
          isGiteeApiError(cause)
            ? cause
            : fail({
                status: null,
                reason: "failed",
                detail: "Could not reach Gitee.",
                cause,
              }),
        ),
      );
    };

    let url = `${origin}/api/v5${input.path}`;
    let reply = yield* send(url);
    for (let hop = 0; hop < MAX_REDIRECTS; hop += 1) {
      const next = redirectTarget(method, origin, url, {
        status: reply.status,
        location: reply.headers.location,
      });
      if (next === null) break;
      url = next;
      reply = yield* send(url);
    }

    yield* Effect.annotateCurrentSpan({ "http.response.status_code": reply.status });
    if (reply.status >= 200 && reply.status < 300) {
      yield* rateLimit
        .recordSuccess({ ...rateLimitKey, lease })
        .pipe(
          Effect.provideService(SourceControlRateLimit.CredentialScope, credential.fingerprint),
        );
      return reply;
    }

    if (reply.status === 401) {
      yield* credentials.invalidate(host);
    }
    const now = yield* Clock.currentTimeMillis;
    const retryAt =
      reply.status === 429
        ? SourceControlRateLimit.retryAtFromHeader(reply.headers["retry-after"], now)
        : undefined;
    if (reply.status === 429) {
      yield* rateLimit
        .recordRateLimit({ ...rateLimitKey, lease, retryAt })
        .pipe(
          Effect.provideService(SourceControlRateLimit.CredentialScope, credential.fingerprint),
        );
    }
    const problem = Option.getOrUndefined(decodeProblem(reply.text));
    return yield* fail({
      status: reply.status,
      reason: reasonForStatus(reply.status),
      detail:
        boundedProblemText(problem?.message ?? problem?.error) ??
        `Gitee returned HTTP ${reply.status}.`,
      ...(retryAt === undefined ? {} : { retryAt }),
    });
  });

  const requestText: GiteeApi["Service"]["requestText"] = Effect.fn("GiteeApi.requestText")(
    function* (input) {
      return (yield* request(input)).text;
    },
  );

  const requestJson: GiteeApi["Service"]["requestJson"] = Effect.fn("GiteeApi.requestJson")(
    function* (input, schema) {
      const text = yield* requestText(input);
      return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
        Effect.mapError(
          (cause) =>
            new GiteeApiError({
              host: normalizeHost(input.host),
              operation: input.operation,
              status: null,
              reason: "failed",
              detail: "Gitee returned an unreadable response.",
              cause,
            }),
        ),
      );
    },
  );

  return GiteeApi.of({ request, requestText, requestJson, originFor: giteeOrigin });
});

export const layer = Layer.effect(GiteeApi, make);
