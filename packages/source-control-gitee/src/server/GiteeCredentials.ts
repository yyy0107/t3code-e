import {
  requireSettingsSecretLiteral,
  type SettingsSecretUnresolvedError,
} from "@t3tools/contracts/settingsSecretValue";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeHost } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import { readSourceControlHostSettings } from "@t3tools/source-control-core/shared/definition";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as GiteeClient from "../shared/definition.ts";

const TOKEN_TTL = Duration.minutes(5);
const MISSING_TTL = Duration.seconds(10);

export const GiteeCredentialSource = Schema.Literals(["settings", "env"]);
export type GiteeCredentialSource = typeof GiteeCredentialSource.Type;

export interface GiteeCredential {
  readonly host: string;
  readonly token: Redacted.Redacted<string>;
  readonly source: GiteeCredentialSource;
  readonly fingerprint: string;
}

export class GiteeNotSignedInError extends Schema.TaggedError<GiteeNotSignedInError>()(
  "GiteeNotSignedInError",
  { host: Schema.String },
) {
  override get message(): string {
    return this.host === GiteeClient.GITEE_HOST
      ? "No Gitee token configured: save one in Settings → Source control & issues, or set GITEE_TOKEN."
      : `No Gitee token configured for ${this.host}: save one in Settings → Source control & issues, or set GITEE_ENTERPRISE_TOKEN and GITEE_HOST.`;
  }
}

export class GiteeHostDisabledError extends Schema.TaggedError<GiteeHostDisabledError>()(
  "GiteeHostDisabledError",
  { host: Schema.String },
) {
  override get message(): string {
    return `Gitee host ${this.host} is turned off in Settings → Source control & issues.`;
  }
}

export type GiteeCredentialUnavailableError =
  | GiteeNotSignedInError
  | GiteeHostDisabledError
  | SettingsSecretUnresolvedError;

export class GiteeCredentials extends Context.Service<
  GiteeCredentials,
  {
    readonly get: (host: string) => Effect.Effect<GiteeCredential, GiteeCredentialUnavailableError>;
    readonly invalidate: (host: string) => Effect.Effect<void>;
    readonly configuredHosts: Effect.Effect<ReadonlyArray<string>>;
  }
>()("@t3tools/source-control-gitee/server/GiteeCredentials") {}

function configuredEnterpriseHost(
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  const raw = env.GITEE_HOST?.trim();
  if (!raw) return null;
  const parsed = URL.parse(raw.includes("://") ? raw : `https://${raw}`);
  return parsed ? normalizeHost(parsed.host) : null;
}

export function environmentToken(
  host: string,
  env: Readonly<Record<string, string | undefined>>,
): { readonly token: string; readonly variable: string } | null {
  const target = normalizeHost(host);
  if (target === GiteeClient.GITEE_HOST) {
    const token = env.GITEE_TOKEN?.trim();
    if (token) return { token, variable: "GITEE_TOKEN" };
    const fallback = env.T3CODE_GITEE_TOKEN?.trim();
    return fallback ? { token: fallback, variable: "T3CODE_GITEE_TOKEN" } : null;
  }
  const enterpriseHost = configuredEnterpriseHost(env);
  if (enterpriseHost === null) return null;
  const enterpriseHostname = URL.parse(`https://${enterpriseHost}`)?.hostname.toLowerCase();
  const targetHostname = URL.parse(`https://${target}`)?.hostname.toLowerCase();
  if (enterpriseHost !== target && enterpriseHostname !== targetHostname) return null;
  const token = env.GITEE_ENTERPRISE_TOKEN?.trim();
  return token ? { token, variable: "GITEE_ENTERPRISE_TOKEN" } : null;
}

const textEncoder = new TextEncoder();

const make = Effect.gen(function* () {
  const sourceControlHost = yield* SourceControlHost.SourceControlHost;
  const digest = yield* Digest.Digest;
  const environment = yield* HostProcess.Environment;

  const fingerprintOf = (token: string) =>
    digest.digest(Digest.sha256, textEncoder.encode(token)).pipe(
      Effect.map((bytes) => Hex.encode(bytes)),
      Effect.orDie,
    );

  const resolve = Effect.fn("GiteeCredentials.resolve")(function* (rawHost: string) {
    const host = normalizeHost(rawHost);
    const current = yield* sourceControlHost.settings
      .getWithSecrets(GiteeClient.definition.kind)
      .pipe(Effect.orElseSucceed(() => undefined));
    const settings = readSourceControlHostSettings(
      GiteeClient.settings,
      current?.sourceControlHosts[GiteeClient.definition.kind],
    );
    if (settings.hosts[host]?.enabled === false) {
      return yield* new GiteeHostDisabledError({ host });
    }
    const saved = settings.tokens[host];
    if (saved !== undefined) {
      const literal = yield* requireSettingsSecretLiteral(saved, current?.secretProviders ?? {});
      const token = literal.trim();
      if (token.length > 0) {
        return {
          host,
          token: Redacted.make(token),
          source: "settings" as const,
          fingerprint: yield* fingerprintOf(token),
        } satisfies GiteeCredential;
      }
    }
    const fromEnv = environmentToken(host, environment);
    if (fromEnv !== null) {
      return {
        host,
        token: Redacted.make(fromEnv.token),
        source: "env" as const,
        fingerprint: yield* fingerprintOf(fromEnv.token),
      } satisfies GiteeCredential;
    }
    return yield* new GiteeNotSignedInError({ host });
  });

  const cache = yield* Cache.makeWith(resolve, {
    capacity: 32,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? TOKEN_TTL : MISSING_TTL),
  });

  const configuredHosts: GiteeCredentials["Service"]["configuredHosts"] = Effect.gen(function* () {
    const current = yield* sourceControlHost.settings.get.pipe(
      Effect.orElseSucceed(() => undefined),
    );
    const settings = readSourceControlHostSettings(
      GiteeClient.settings,
      current?.sourceControlHosts[GiteeClient.definition.kind],
    );
    const hosts = new Set<string>();
    for (const [host, token] of Object.entries(settings.tokens)) {
      const hasValue = typeof token === "string" ? token.trim().length > 0 : token !== undefined;
      if (hasValue && settings.hosts[normalizeHost(host)]?.enabled !== false) {
        hosts.add(normalizeHost(host));
      }
    }
    if (environmentToken(GiteeClient.GITEE_HOST, environment) !== null) {
      hosts.add(GiteeClient.GITEE_HOST);
    }
    const enterpriseHost = configuredEnterpriseHost(environment);
    if (
      enterpriseHost !== null &&
      environment.GITEE_ENTERPRISE_TOKEN?.trim() &&
      settings.hosts[enterpriseHost]?.enabled !== false
    ) {
      hosts.add(enterpriseHost);
    }
    return [...hosts];
  });

  return GiteeCredentials.of({
    get: Effect.fn("GiteeCredentials.get")((host) => Cache.get(cache, normalizeHost(host))),
    invalidate: Effect.fn("GiteeCredentials.invalidate")((host) =>
      Cache.invalidate(cache, normalizeHost(host)),
    ),
    configuredHosts,
  });
});

export const layer = Layer.effect(GiteeCredentials, make);
