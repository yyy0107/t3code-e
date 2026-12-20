import type { SourceControlMediaUrl } from "@t3tools/source-control-core/shared/definition";

const REPOSITORY_FILE_PATTERN = /^\/([^/]+)\/([^/]+)\/(?:raw|blob)\/(.*[^/])$/u;
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/u;

export function isGiteeHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "gitee.com" || host.endsWith(".gitee.com") || host.split(".").includes("gitee");
}

function fileName(fetchUrl: string): string {
  const segment = new URL(fetchUrl).pathname.split("/").pop() ?? "";
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }
  const name = decoded.replace(/[\p{Cc}\\/]/gu, "");
  return name.length > 0 ? name : "gitee-media";
}

export function giteeMediaUrl(url: URL): SourceControlMediaUrl | null {
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!isGiteeHost(host)) return null;
  const repositoryFile = REPOSITORY_FILE_PATTERN.exec(url.pathname);
  if (!repositoryFile) return null;
  const [, owner, repo, rest] = repositoryFile;
  if (!owner || !repo || !rest) return null;
  if ([owner, repo].some((segment) => segment === "." || segment === "..")) return null;
  const fetchUrl = `https://${host}/${owner}/${repo}/raw/${rest}`;
  const ref = rest.split("/")[0] ?? "";
  return {
    fetchUrl,
    fileName: fileName(fetchUrl),
    ...(COMMIT_SHA_PATTERN.test(ref) ? { immutable: true } : {}),
  };
}

export function giteeRawFileUrl(input: {
  readonly repositoryUrl: string;
  readonly sha: string;
  readonly path: string;
}): string | null {
  if (!COMMIT_SHA_PATTERN.test(input.sha)) return null;
  const path = input.path.split("/").map(encodeURIComponent).join("/");
  let url: URL;
  try {
    url = new URL(`${input.repositoryUrl}/raw/${input.sha}/${path}`);
  } catch {
    return null;
  }
  return giteeMediaUrl(url) === null ? null : url.toString();
}
