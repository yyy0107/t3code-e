import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { readPlainHttpUrl } from "@t3tools/shared/url";

import { environmentEndpointUrl } from "../environment/endpoint.ts";
import { makeEnvironmentHttpApiGroupClient, makeEnvironmentHttpApiUrlBuilder } from "./http.ts";

const recordingClient = (requested: Array<string>) =>
  HttpClient.make((request, url) => {
    requested.push(url.toString());
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 })));
  });

const metadataClient = (httpClient: HttpClient.HttpClient, httpBaseUrl: string) =>
  makeEnvironmentHttpApiGroupClient(httpBaseUrl, "metadata").pipe(
    Effect.provideService(HttpClient.HttpClient, httpClient),
  );

describe("environment HTTP API clients", () => {
  it.effect("are reused per HTTP client and base path, and preserve relay tunnel prefixes", () =>
    Effect.gen(function* () {
      const toFirst: Array<string> = [];
      const toSecond: Array<string> = [];
      const first = recordingClient(toFirst);
      const second = recordingClient(toSecond);

      const rootClient = yield* metadataClient(first, "https://a.test/?x=1#y");
      expect(yield* metadataClient(first, "https://a.test/")).toBe(rootClient);

      const tunnelClientA = yield* metadataClient(first, "http://47.100.0.130/v1/t/env-a");
      expect(yield* metadataClient(first, "http://47.100.0.130/v1/t/env-a/?q=1#h")).toBe(
        tunnelClientA,
      );
      const tunnelClientB = yield* metadataClient(first, "http://47.100.0.130/v1/t/env-b");
      expect(tunnelClientB).not.toBe(tunnelClientA);

      yield* Effect.ignore((yield* metadataClient(first, "https://b.test/")).descriptor());
      yield* Effect.ignore(tunnelClientA.descriptor());
      yield* Effect.ignore(tunnelClientB.descriptor());
      yield* Effect.ignore((yield* metadataClient(second, "https://a.test/")).descriptor());
      expect(toFirst).toEqual([
        "https://b.test/.well-known/t3/environment",
        "http://47.100.0.130/v1/t/env-a/.well-known/t3/environment",
        "http://47.100.0.130/v1/t/env-b/.well-known/t3/environment",
      ]);
      expect(toSecond).toEqual(["https://a.test/.well-known/t3/environment"]);

      expect(makeEnvironmentHttpApiUrlBuilder("https://a.test/?x=1")).toBe(
        makeEnvironmentHttpApiUrlBuilder("https://a.test/"),
      );
      expect(makeEnvironmentHttpApiUrlBuilder("http://47.100.0.130/v1/t/env-a/")).toBe(
        makeEnvironmentHttpApiUrlBuilder("http://47.100.0.130/v1/t/env-a"),
      );
      expect(makeEnvironmentHttpApiUrlBuilder("http://47.100.0.130/v1/t/env-a")).not.toBe(
        makeEnvironmentHttpApiUrlBuilder("http://47.100.0.130/v1/t/env-b"),
      );
      expect(makeEnvironmentHttpApiUrlBuilder("https://b.test/").metadata.descriptor()).toBe(
        "https://b.test/.well-known/t3/environment",
      );
      expect(
        makeEnvironmentHttpApiUrlBuilder("http://47.100.0.130/v1/t/env-a").metadata.descriptor(),
      ).toBe("http://47.100.0.130/v1/t/env-a/.well-known/t3/environment");
    }),
  );

  it("reads plain addresses without URL exactly as URL does, and leaves it the rest", () => {
    const plain = [
      "http://100.64.0.7:3773",
      "http://100.64.0.7:80/path",
      "https://machine.tail-net.ts.net:443/",
      "https://machine.ts.net:80?query",
      "https://machine.ts.net:8443#@other",
      "http://localhost:65535/ trailing",
    ];
    for (const value of plain) {
      const { hostname, origin } = new URL(value);
      expect(readPlainHttpUrl(value), value).toEqual({ hostname, origin });
    }
    const special = [
      "http://127.1/",
      "http://010.0.0.1/",
      "http://256.0.0.1/",
      "http://host.0x7f/",
      "http://[::1]:3773/",
      "https://user:secret@host.test/",
      "https://host.test\\path",
      "https://HOST.test/",
      "https://xn--a.test/",
      "https://h\tost.test/",
      " https://host.test/",
      "http://host.test:65536/",
      "http://host.test:0080/",
      "ws://host.test/",
      "not a url",
    ];
    for (const value of special) expect(readPlainHttpUrl(value), value).toBeNull();
  });

  it("puts a path on an address while preserving base path prefixes", () => {
    for (const base of ["https://host.test", "http://100.64.0.7:3773/?a=1#b", "http://[::1]/"]) {
      for (const pathname of ["/oauth/token", "/.well-known/t3/environment", "/a/../b c/", "x"]) {
        const url = new URL(base);
        url.pathname = pathname;
        url.search = "";
        url.hash = "";
        expect(environmentEndpointUrl(base, pathname)).toBe(url.toString());
      }
    }
    expect(
      environmentEndpointUrl(
        "http://47.100.0.130/v1/t/cdfe514b-36ae-4f61-abd5-f0b36f2e0b6c?a=1#b",
        "/.well-known/t3/environment",
      ),
    ).toBe(
      "http://47.100.0.130/v1/t/cdfe514b-36ae-4f61-abd5-f0b36f2e0b6c/.well-known/t3/environment",
    );
    expect(environmentEndpointUrl("http://100.64.0.7:3773/base/?a=1#b", "/oauth/token")).toBe(
      "http://100.64.0.7:3773/base/oauth/token",
    );
  });
});
