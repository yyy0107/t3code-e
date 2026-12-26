import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { SettingsSecretUnresolvedError } from "@t3tools/contracts/settingsSecretValue";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as GiteeCredentials from "./GiteeCredentials.ts";

function makeLayer(
  settings: ServerSettings = DEFAULT_SERVER_SETTINGS,
  env: NodeJS.ProcessEnv = {},
) {
  return GiteeCredentials.layer.pipe(
    Layer.provideMerge(TestSourceControlHost.layer({ settings })),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provide(Layer.succeed(HostProcess.Environment, env)),
  );
}

it.effect("prefers saved settings token over env token and respects disabled hosts", () =>
  Effect.gen(function* () {
    const credentials = yield* GiteeCredentials.GiteeCredentials;
    const saved = yield* credentials.get("gitee.com");
    assert.strictEqual(saved.source, "settings");
    assert.strictEqual(Redacted.value(saved.token), "saved-token");
    assert.isAbove(saved.fingerprint.length, 0);

    const disabled = yield* Effect.flip(credentials.get("gitee.disabled.test"));
    assert.strictEqual(disabled._tag, "GiteeHostDisabledError");
  }).pipe(
    Effect.provide(
      makeLayer(
        {
          ...DEFAULT_SERVER_SETTINGS,
          sourceControlHosts: {
            gitee: {
              tokens: {
                "gitee.com": "saved-token",
                "gitee.disabled.test": "disabled-token",
              },
              hosts: {
                "gitee.disabled.test": { enabled: false },
              },
            },
          },
        },
        { GITEE_TOKEN: "env-token" },
      ),
    ),
  ),
);

it.effect(
  "resolves GITEE_TOKEN and GITEE_ENTERPRISE_TOKEN + GITEE_HOST and lists configured hosts",
  () =>
    Effect.gen(function* () {
      const credentials = yield* GiteeCredentials.GiteeCredentials;
      const publicCred = yield* credentials.get("gitee.com");
      assert.strictEqual(publicCred.source, "env");
      assert.strictEqual(Redacted.value(publicCred.token), "public-env-token");

      const enterpriseCred = yield* credentials.get("git.corp.test");
      assert.strictEqual(enterpriseCred.source, "env");
      assert.strictEqual(Redacted.value(enterpriseCred.token), "enterprise-env-token");

      const missing = yield* Effect.flip(credentials.get("other.corp.test"));
      assert.strictEqual(missing._tag, "GiteeNotSignedInError");

      const hosts = yield* credentials.configuredHosts;
      assert.deepStrictEqual([...hosts].sort(), ["git.corp.test", "gitee.com"]);
    }).pipe(
      Effect.provide(
        makeLayer(DEFAULT_SERVER_SETTINGS, {
          GITEE_TOKEN: "public-env-token",
          GITEE_HOST: "https://git.corp.test",
          GITEE_ENTERPRISE_TOKEN: "enterprise-env-token",
        }),
      ),
    ),
);

const isSettingsSecretUnresolvedError = Schema.is(SettingsSecretUnresolvedError);

it.effect("fails with SettingsSecretUnresolvedError for unresolved secret references", () =>
  Effect.gen(function* () {
    const credentials = yield* GiteeCredentials.GiteeCredentials;
    const error = yield* Effect.flip(credentials.get("gitee.com"));
    assert.isTrue(isSettingsSecretUnresolvedError(error));
  }).pipe(
    Effect.provide(
      makeLayer({
        ...DEFAULT_SERVER_SETTINGS,
        sourceControlHosts: {
          gitee: {
            tokens: {
              "gitee.com": {
                provider: SecretProviderId.make("onepassword"),
                reference: "op://vault/gitee/token",
              },
            },
          },
        },
      }),
    ),
  ),
);
