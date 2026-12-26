import {
  IssueTrackerKind,
  type IssueCapabilities,
  type IssueLinkedPullRequest,
  type IssueTemplate,
} from "@t3tools/contracts/issue";
import {
  IssueTrackerError,
  type IssueScopeTarget,
  type IssueTrackerApi,
  type TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";
import { toIsoUtc } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { parse as parseYaml } from "yaml";

import { definition } from "../shared/definition.ts";
import * as GiteeApi from "./GiteeApi.ts";
import * as Json from "./giteeJson.ts";

const KIND = IssueTrackerKind.make(definition.kind);
const PAGE_SIZE = 50;
const COMMENT_PAGE_SIZE = 100;
const REPOSITORY_PATH = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const ISSUE_KEY = /^[A-Za-z0-9]{1,32}$/u;

const CAPABILITIES: IssueCapabilities = {
  create: true,
  edit: true,
  comment: true,
  labels: true,
  assignees: true,
  reactions: false,
  templates: true,
  linkedPullRequests: true,
  events: false,
  search: true,
};

function parseRepo(operation: string, scope: string) {
  const cleaned = scope
    .trim()
    .replace(/^\/+|\/+$/gu, "")
    .replace(/\.git$/iu, "");
  if (!REPOSITORY_PATH.test(cleaned)) {
    return Effect.fail(
      new IssueTrackerError({
        tracker: KIND,
        operation,
        reason: "failed",
        detail: "Gitee issues live in owner/repo repositories.",
      }),
    );
  }
  const [owner = "", repo = ""] = cleaned.split("/");
  if (!owner || !repo || [owner, repo].some((s) => s === "." || s === "..")) {
    return Effect.fail(
      new IssueTrackerError({
        tracker: KIND,
        operation,
        reason: "failed",
        detail: "Gitee issues live in owner/repo repositories.",
      }),
    );
  }
  return Effect.succeed({
    owner,
    repo,
    path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    ownerPath: `/repos/${encodeURIComponent(owner)}`,
  });
}

function validateIssueKey(operation: string, key: string) {
  const trimmed = key.trim();
  if (!ISSUE_KEY.test(trimmed)) {
    return Effect.fail(
      new IssueTrackerError({
        tracker: KIND,
        operation,
        reason: "not-found",
        detail: "Invalid Gitee issue key.",
      }),
    );
  }
  return Effect.succeed(/^\d+$/u.test(trimmed) ? trimmed : trimmed.toUpperCase());
}

function toIssueError(operation: string) {
  return (error: GiteeApi.GiteeApiError) =>
    new IssueTrackerError({
      tracker: KIND,
      operation,
      reason: error.reason === "forbidden" ? "failed" : error.reason,
      detail: error.detail,
      ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
      cause: error,
    });
}

function toSummary(issue: Json.GiteeIssue): TrackerIssueSummary {
  const assignees = [
    ...(issue.assignee ? [issue.assignee] : []),
    ...(issue.collaborators ?? []),
  ].flatMap((user) => {
    const actor = Json.toIssueActor(user);
    return actor ? [actor] : [];
  });
  return {
    key: issue.number,
    displayKey: `#${issue.number}`,
    title: issue.title.trim() || `#${issue.number}`,
    url: issue.html_url,
    author: Json.toIssueActor(issue.user),
    state: Json.toGiteeIssueStateName(issue.state),
    createdAt: toIsoUtc(issue.created_at),
    updatedAt: toIsoUtc(issue.updated_at),
    closedAt: issue.finished_at ? toIsoUtc(issue.finished_at) : null,
    assignees,
    labels: (issue.labels ?? []).map(Json.toLabel),
    commentCount: issue.comments ?? 0,
  };
}

const GiteeDirectoryEntry = Schema.Struct({
  type: Schema.String,
  name: Schema.String,
  path: Schema.String,
});

const YamlForm = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  labels: Schema.optional(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  assignees: Schema.optional(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  body: Schema.optional(
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        attributes: Schema.optional(
          Schema.Struct({
            label: Schema.optional(Schema.String),
            description: Schema.optional(Schema.String),
            value: Schema.optional(Schema.Union([Schema.String, Schema.Finite, Schema.Boolean])),
          }),
        ),
      }),
    ),
  ),
});
const decodeYamlForm = Schema.decodeUnknownOption(YamlForm);
const decodeConfig = Schema.decodeUnknownOption(
  Schema.Struct({ blank_issues_enabled: Schema.optional(Schema.Boolean) }),
);

function splitNames(value: string | ReadonlyArray<string> | undefined): ReadonlyArray<string> {
  if (value === undefined) return [];
  return (typeof value === "string" ? value.split(",") : value)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parseMarkdownTemplate(name: string, content: string): IssueTemplate | null {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u.exec(content);
  if (!frontmatter) {
    return {
      key: name,
      name: name.replace(/\.md$/iu, ""),
      about: "",
      title: "",
      body: content.trim(),
      labels: [],
      assignees: [],
    };
  }
  try {
    const meta = parseYaml(frontmatter[1]!) as Record<string, unknown> | null;
    const body = (frontmatter[2] ?? "").trim();
    const title = typeof meta?.name === "string" && meta.name.trim() ? meta.name.trim() : name;
    return {
      key: name,
      name: title,
      about: typeof meta?.about === "string" ? meta.about : "",
      title: typeof meta?.title === "string" ? meta.title : "",
      body,
      labels: splitNames(
        typeof meta?.labels === "string" || Array.isArray(meta?.labels)
          ? (meta.labels as string | ReadonlyArray<string>)
          : undefined,
      ),
      assignees: splitNames(
        typeof meta?.assignees === "string" || Array.isArray(meta?.assignees)
          ? (meta.assignees as string | ReadonlyArray<string>)
          : undefined,
      ),
    };
  } catch {
    return null;
  }
}

function parseTemplateConfig(text: string): boolean | undefined {
  try {
    const parsed = decodeConfig(parseYaml(text));
    return parsed._tag === "Some" ? parsed.value.blank_issues_enabled : undefined;
  } catch {
    return undefined;
  }
}

function parseYamlIssueForm(name: string, text: string): IssueTemplate | null {
  try {
    const parsed = decodeYamlForm(parseYaml(text));
    if (parsed._tag !== "Some" || !parsed.value.name.trim()) return null;
    const form = parsed.value;
    const body = (form.body ?? [])
      .map((field) => {
        const attrs = field.attributes;
        if (field.type === "markdown") return String(attrs?.value ?? "");
        const lines = [`### ${attrs?.label ?? field.type}`];
        if (attrs?.description) lines.push(attrs.description);
        if (attrs?.value !== undefined) lines.push(String(attrs.value));
        return lines.join("\n\n");
      })
      .filter(Boolean)
      .join("\n\n");
    return {
      key: name,
      name: form.name.trim(),
      about: form.description ?? "",
      title: form.title ?? "",
      body,
      labels: splitNames(form.labels),
      assignees: splitNames(form.assignees),
    };
  } catch {
    return null;
  }
}

export const make = Effect.gen(function* () {
  const api = yield* GiteeApi.GiteeApi;

  const readJson = <S extends Schema.Codec<unknown, unknown, never, never>>(
    operation: string,
    host: string,
    path: string,
    schema: S,
  ) =>
    api
      .requestJson({ host, operation, path }, schema)
      .pipe(Effect.mapError(toIssueError(operation)));

  const readLinkedPullRequests = (
    host: string,
    basePath: string,
    key: string,
    scope: string,
  ): Effect.Effect<ReadonlyArray<IssueLinkedPullRequest>> =>
    readJson(
      "getIssue.linkedPullRequests",
      host,
      `${basePath}/issues/${encodeURIComponent(key)}/pull_requests`,
      Schema.Array(Json.GiteePullRequest),
    ).pipe(
      Effect.map((pulls) =>
        pulls.map((pr) => ({
          repository: pr.base.repo?.full_name ?? scope,
          number: pr.number,
          title: pr.title.trim() || `#${pr.number}`,
          url: pr.html_url,
          state: Json.toPullRequestState(pr),
          isDraft: pr.draft === true,
          closesIssue: false,
        })),
      ),
      Effect.orElseSucceed(() => []),
    );

  const readTemplateDirectory = Effect.fn("GiteeIssueTracker.readTemplateDirectory")(function* (
    host: string,
    basePath: string,
    directory: string,
  ) {
    const entries = yield* readJson(
      "listTemplates",
      host,
      `${basePath}/contents/${directory}`,
      Schema.Array(GiteeDirectoryEntry),
    ).pipe(Effect.orElseSucceed(() => null));
    if (!entries) return null;
    const templates: IssueTemplate[] = [];
    let blankIssuesEnabled = true;
    for (const entry of entries) {
      if (entry.type !== "file") continue;
      if (!/\.(?:ya?ml|md)$/iu.test(entry.name)) continue;
      const encoded = entry.path.split("/").map(encodeURIComponent).join("/");
      const file = yield* readJson(
        "listTemplates.file",
        host,
        `${basePath}/contents/${encoded}`,
        Json.GiteeContentFile,
      ).pipe(Effect.orElseSucceed(() => null));
      if (!file || file.encoding !== "base64" || typeof file.content !== "string") continue;
      const text = Buffer.from(file.content.replace(/\s+/gu, ""), "base64").toString("utf8");
      if (/^config\.ya?ml$/iu.test(entry.name)) {
        const enabled = parseTemplateConfig(text);
        if (enabled !== undefined) blankIssuesEnabled = enabled;
        continue;
      }
      if (/\.ya?ml$/iu.test(entry.name)) {
        const parsed = parseYamlIssueForm(entry.name, text);
        if (parsed) templates.push(parsed);
      } else {
        const parsed = parseMarkdownTemplate(entry.name, text);
        if (parsed) templates.push(parsed);
      }
    }
    return { templates, blankIssuesEnabled };
  });

  return {
    kind: KIND,
    capabilities: CAPABILITIES,
    getViewer: (input) =>
      readJson("getViewer", input.host, "/user", Json.GiteeUser).pipe(
        Effect.map((user) => user.login),
      ),
    listIssues: Effect.fn("GiteeIssueTracker.listIssues")(function* (input) {
      const repo = yield* parseRepo("listIssues", input.scope);
      const page = input.cursor && /^\d+$/u.test(input.cursor) ? Number(input.cursor) : 1;
      const params = new URLSearchParams({
        state: input.state === "all" ? "all" : input.state,
        sort: input.sort,
        direction: "desc",
        page: String(page),
        per_page: String(Math.min(Math.max(input.limit, 1), PAGE_SIZE)),
      });
      if (input.labels && input.labels.length > 0) {
        params.set("labels", input.labels.join(","));
      }
      if (input.assignee) {
        params.set("assignee", input.assignee);
      } else if (input.involvement === "assigned") {
        params.set("assignee", input.viewer);
      }
      if (input.involvement === "authored") {
        params.set("creator", input.viewer);
      }
      const rows = yield* readJson(
        "listIssues",
        input.host,
        `${repo.path}/issues?${params}`,
        Schema.Array(Json.GiteeIssue),
      );
      const query = input.query?.trim().toLowerCase() ?? "";
      const items = rows
        .filter((issue) => {
          if (query) {
            const matchesKey = issue.number.toLowerCase().includes(query.replace(/^#/u, ""));
            const matchesTitle = issue.title.toLowerCase().includes(query);
            const matchesBody = (issue.body ?? "").toLowerCase().includes(query);
            if (!matchesKey && !matchesTitle && !matchesBody) return false;
          }
          if (input.involvement === "mentioned") {
            const needle = `@${input.viewer.toLowerCase()}`;
            return (issue.body ?? "").toLowerCase().includes(needle);
          }
          return true;
        })
        .map(toSummary);
      const limit = Math.min(Math.max(input.limit, 1), PAGE_SIZE);
      return {
        items,
        nextCursor: rows.length >= limit ? String(page + 1) : null,
      };
    }),
    getIssue: Effect.fn("GiteeIssueTracker.getIssue")(function* (input) {
      const repo = yield* parseRepo("getIssue", input.scope);
      const key = yield* validateIssueKey("getIssue", input.key);
      const [issue, comments, linkedPullRequests, repoInfo, viewer] = yield* Effect.all(
        [
          readJson(
            "getIssue",
            input.host,
            `${repo.path}/issues/${encodeURIComponent(key)}`,
            Json.GiteeIssue,
          ),
          readJson(
            "getIssue.comments",
            input.host,
            `${repo.path}/issues/${encodeURIComponent(key)}/comments?page=1&per_page=${COMMENT_PAGE_SIZE}`,
            Schema.Array(Json.GiteeIssueComment),
          ).pipe(Effect.orElseSucceed(() => null)),
          readLinkedPullRequests(input.host, repo.path, key, input.scope),
          readJson("getIssue.repo", input.host, repo.path, Json.GiteeRepo).pipe(
            Effect.orElseSucceed(() => null),
          ),
          readJson("getViewer", input.host, "/user", Json.GiteeUser).pipe(
            Effect.map((u) => u.login),
            Effect.orElseSucceed(() => null),
          ),
        ],
        { concurrency: 5 },
      );
      const canWrite = repoInfo?.permission?.admin === true || repoInfo?.permission?.push === true;
      const didAuthor = viewer !== null && issue.user?.login.toLowerCase() === viewer.toLowerCase();
      return {
        ...toSummary(issue),
        body: issue.body ?? "",
        viewer,
        viewerPermissions: {
          setState: canWrite || didAuthor,
          comment: true,
          edit: canWrite || didAuthor,
          labels: canWrite,
          assignees: canWrite,
        },
        states: Json.GITEE_ISSUE_STATES,
        comments: (comments ?? []).map(Json.toIssueComment),
        commentsCursor: comments && comments.length >= COMMENT_PAGE_SIZE ? "2" : null,
        ...(comments === null ? { commentsUnavailable: true } : {}),
        events: [],
        linkedPullRequests,
      };
    }),
    getIssueLink: Effect.fn("GiteeIssueTracker.getIssueLink")(function* (input) {
      const repo = yield* parseRepo("getIssueLink", input.scope);
      const key = yield* validateIssueKey("getIssueLink", input.key);
      const issue = yield* readJson(
        "getIssueLink",
        input.host,
        `${repo.path}/issues/${encodeURIComponent(key)}`,
        Json.GiteeIssue,
      );
      return {
        title: issue.title.trim() || `#${issue.number}`,
        url: issue.html_url,
        displayKey: `#${issue.number}`,
      };
    }),
    getComments: Effect.fn("GiteeIssueTracker.getComments")(function* (input) {
      const repo = yield* parseRepo("getComments", input.scope);
      const key = yield* validateIssueKey("getComments", input.key);
      const page = /^\d+$/u.test(input.cursor) ? Number(input.cursor) : 2;
      const rows = yield* readJson(
        "getComments",
        input.host,
        `${repo.path}/issues/${encodeURIComponent(key)}/comments?page=${page}&per_page=${COMMENT_PAGE_SIZE}`,
        Schema.Array(Json.GiteeIssueComment),
      );
      return {
        comments: rows.map(Json.toIssueComment),
        nextCursor: rows.length >= COMMENT_PAGE_SIZE ? String(page + 1) : null,
      };
    }),
    // Gitee v5 creates issues at POST /repos/{owner}/issues with `repo` in the JSON body.
    create: Effect.fn("GiteeIssueTracker.create")(function* (input) {
      const repo = yield* parseRepo("create", input.scope);
      const body: Record<string, unknown> = {
        repo: repo.repo,
        title: input.title,
        body: input.body,
      };
      if (input.labels.length > 0) body.labels = input.labels.join(",");
      if (input.assignees[0]) body.assignee = input.assignees[0];
      if (input.assignees.length > 1) body.collaborators = input.assignees.slice(1).join(",");
      const created = yield* api
        .requestJson(
          {
            host: input.host,
            operation: "create",
            method: "POST",
            path: `${repo.ownerPath}/issues`,
            body,
          },
          Json.GiteeIssue,
        )
        .pipe(Effect.mapError(toIssueError("create")));
      return {
        key: created.number,
        displayKey: `#${created.number}`,
        url: created.html_url,
      };
    }),
    comment: Effect.fn("GiteeIssueTracker.comment")(function* (input) {
      const repo = yield* parseRepo("comment", input.scope);
      const key = yield* validateIssueKey("comment", input.key);
      yield* api
        .request({
          host: input.host,
          operation: "comment",
          method: "POST",
          path: `${repo.path}/issues/${encodeURIComponent(key)}/comments`,
          body: { body: input.body },
        })
        .pipe(Effect.mapError(toIssueError("comment")));
    }),
    // Gitee v5 updates issues at PATCH /repos/{owner}/issues/{number} with `repo` in the JSON body.
    update: Effect.fn("GiteeIssueTracker.update")(function* (input) {
      const repo = yield* parseRepo("update", input.scope);
      const key = yield* validateIssueKey("update", input.key);
      const body: Record<string, unknown> = { repo: repo.repo };
      if (input.title !== undefined) body.title = input.title;
      if (input.body !== undefined) body.body = input.body;
      if (input.labels !== undefined) body.labels = input.labels.join(",");
      if (input.assignees !== undefined) {
        body.assignee = input.assignees[0] ?? "";
        body.collaborators = input.assignees.slice(1).join(",");
      }
      yield* api
        .request({
          host: input.host,
          operation: "update",
          method: "PATCH",
          path: `${repo.ownerPath}/issues/${encodeURIComponent(key)}`,
          body,
        })
        .pipe(Effect.mapError(toIssueError("update")));
    }),
    setState: Effect.fn("GiteeIssueTracker.setState")(function* (input) {
      const repo = yield* parseRepo("setState", input.scope);
      const key = yield* validateIssueKey("setState", input.key);
      const state = Json.fromIssueStateName(input.state);
      if (state === null) {
        return yield* new IssueTrackerError({
          tracker: KIND,
          operation: "setState",
          reason: "failed",
          detail: `Unsupported Gitee issue state '${input.state}'.`,
        });
      }
      yield* api
        .request({
          host: input.host,
          operation: "setState",
          method: "PATCH",
          path: `${repo.ownerPath}/issues/${encodeURIComponent(key)}`,
          body: { repo: repo.repo, state },
        })
        .pipe(Effect.mapError(toIssueError("setState")));
    }),
    listTemplates: Effect.fn("GiteeIssueTracker.listTemplates")(function* (
      input: IssueScopeTarget,
    ) {
      const repo = yield* parseRepo("listTemplates", input.scope);
      const giteeTemplates = yield* readTemplateDirectory(
        input.host,
        repo.path,
        ".gitee/ISSUE_TEMPLATE",
      );
      if (giteeTemplates !== null) return giteeTemplates;
      const githubTemplates = yield* readTemplateDirectory(
        input.host,
        repo.path,
        ".github/ISSUE_TEMPLATE",
      );
      return githubTemplates ?? { templates: [], blankIssuesEnabled: true };
    }),
    listCandidates: Effect.fn("GiteeIssueTracker.listCandidates")(function* (input) {
      const repo = yield* parseRepo("listCandidates", input.scope);
      const [labels, users] = yield* Effect.all(
        [
          readJson(
            "listCandidates.labels",
            input.host,
            `${repo.path}/labels?per_page=100`,
            Schema.Array(Json.GiteeLabel),
          ),
          readJson(
            "listCandidates.collaborators",
            input.host,
            `${repo.path}/collaborators?per_page=100`,
            Schema.Array(Json.GiteeUser),
          ),
        ],
        { concurrency: 2 },
      );
      const query = input.query?.trim().toLowerCase() ?? "";
      return {
        labels: labels.map((label) => ({
          ...Json.toLabel(label),
          description: label.description ?? null,
        })),
        assignees: users
          .filter(
            (user) =>
              !query ||
              user.login.toLowerCase().includes(query) ||
              (user.name ?? "").toLowerCase().includes(query),
          )
          .flatMap((user) => {
            const actor = Json.toIssueActor(user);
            return actor ? [{ ...actor, id: user.login }] : [];
          }),
        truncated: labels.length >= 100 || users.length >= 100,
      };
    }),
  } satisfies IssueTrackerApi;
});
