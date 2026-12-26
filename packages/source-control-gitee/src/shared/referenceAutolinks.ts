import type { ReferenceAutolink } from "@t3tools/source-control-core/shared/definition";

// Gitee autolinks: PR `!12`, issue `#I8ABCD` or `#12`, commit SHAs (7-40 hex chars with at
// least one [a-f] letter), and `@user` mentions, optionally qualified with `repo` or `owner/repo`.
const REFERENCE =
  /(?<![\w./\\-])(?:([\w.-]+\/[\w.-]+|[\w-]+)?!([1-9]\d*)|([\w.-]+\/[\w.-]+|[\w-]+)?#([A-Za-z][A-Za-z0-9]{3,11}|[1-9]\d*)|(?:([\w.-]+\/[\w.-]+|[\w-]+)@)?([a-f\d]{7,40})(?![\w/\\@-]|\.{1,3}\w)|@([a-z\d](?:[a-z\d_-]*[a-z\d])?))(?![\w])/giu;
giteeReferenceAutolinks.candidate = /!\d|#[A-Za-z0-9]|@|[a-f\d]{7}/iu;
const SHORT_SHA_LENGTH = 7;

export function giteeReferenceAutolinks(
  text: string,
  repositoryUrl: string,
): ReadonlyArray<ReferenceAutolink> {
  if (!giteeReferenceAutolinks.candidate.test(text)) return [];
  let url: URL;
  try {
    url = new URL(repositoryUrl);
  } catch {
    return [];
  }
  const [owner, repo] = url.pathname.split("/").filter(Boolean);
  if (!owner || !repo || !/^https?:$/u.test(url.protocol)) return [];
  const repository = (qualifier: string | undefined) =>
    qualifier?.includes("/") ? qualifier : qualifier ? `${qualifier}/${repo}` : `${owner}/${repo}`;
  const links: ReferenceAutolink[] = [];
  for (const match of text.matchAll(REFERENCE)) {
    const [matched, pullRepo, pullNumber, issueRepo, issueKey, commitRepo, sha, mention] = match;
    if (pullNumber) {
      links.push({
        index: match.index,
        text: matched,
        label: matched,
        url: `${url.origin}/${repository(pullRepo)}/pulls/${pullNumber}`,
        kind: "reference",
      });
    } else if (issueKey) {
      const normalizedKey = /^[0-9]+$/u.test(issueKey) ? issueKey : issueKey.toUpperCase();
      links.push({
        index: match.index,
        text: matched,
        label: matched,
        url: `${url.origin}/${repository(issueRepo)}/issues/${normalizedKey}`,
        kind: "reference",
      });
    } else if (sha) {
      // A run of digits is a number far more often than a SHA.
      if (!/[a-f]/iu.test(sha)) continue;
      links.push({
        index: match.index,
        text: matched,
        label: `${commitRepo ? `${commitRepo}@` : ""}${sha.slice(0, SHORT_SHA_LENGTH)}`,
        url: `${url.origin}/${repository(commitRepo)}/commit/${sha}`,
        kind: "commit",
      });
    } else if (mention) {
      links.push({
        index: match.index,
        text: matched,
        label: matched,
        url: `${url.origin}/${mention}`,
        kind: "mention",
      });
    }
  }
  return links;
}
