import {
  defineSourceControlDriver,
  withOwnServices,
} from "@t3tools/source-control-core/server/driver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";

import { definition } from "../shared/definition.ts";
import * as GiteeApi from "./GiteeApi.ts";
import * as GiteeCredentials from "./GiteeCredentials.ts";
import * as GiteeIssueTracker from "./GiteeIssueTracker.ts";
import * as giteeMediaFetch from "./giteeMediaFetch.ts";
import * as GiteePullRequestProvider from "./GiteePullRequestProvider.ts";
import * as GiteeSourceControlProvider from "./GiteeSourceControlProvider.ts";

const services = GiteeApi.layer.pipe(Layer.provideMerge(GiteeCredentials.layer));

const starredPath = (repository: string) => {
  const segments = repository.split("/");
  return segments.length === 2 && segments.every((segment) => !["", ".", ".."].includes(segment))
    ? `/user/starred/${segments.map(encodeURIComponent).join("/")}`
    : undefined;
};

const makeIsRepositoryStarred = Effect.gen(function* () {
  const api = yield* GiteeApi.GiteeApi;
  return Effect.fn("GiteeDriver.isRepositoryStarred")(
    function* (host: string, repository: string) {
      const path = starredPath(repository);
      if (path === undefined) return false;
      const response = yield* api.request({
        host,
        operation: "isRepositoryStarred",
        path,
      });
      return response.status === 204;
    },
    Effect.orElseSucceed(() => false),
  );
});

const makeStarRepository = Effect.gen(function* () {
  const api = yield* GiteeApi.GiteeApi;
  return Effect.fn("GiteeDriver.starRepository")(
    function* (host: string, repository: string) {
      const path = starredPath(repository);
      if (path === undefined) return false;
      const response = yield* api.request({
        host,
        operation: "starRepository",
        method: "PUT",
        path,
      });
      return response.status === 204;
    },
    Effect.orElseSucceed(() => false),
  );
});

const makeInstance = Effect.gen(function* () {
  const mediaHttpClient = yield* HttpClient.HttpClient;
  return yield* withOwnServices(
    Effect.all({
      sourceControl: GiteeSourceControlProvider.make,
      discovery: GiteeSourceControlProvider.makeDiscovery,
      pullRequests: GiteePullRequestProvider.make,
      issues: GiteeIssueTracker.make,
      fetchMedia: giteeMediaFetch.make.pipe(
        Effect.provideService(HttpClient.HttpClient, mediaHttpClient),
      ),
      isRepositoryStarred: makeIsRepositoryStarred,
      starRepository: makeStarRepository,
    }),
    services,
  );
});

export const driver = defineSourceControlDriver({
  kind: definition.kind,
  definition,
  make: makeInstance,
});
