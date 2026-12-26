#!/usr/bin/env node
import * as NodePath from "node:path";
import { RelayStore } from "./store.mjs";

const dbPath = process.env.DB_PATH || NodePath.resolve(process.cwd(), "data/relay.sqlite");
const [, , group, action, ...args] = process.argv;

function usage() {
  console.log(`Usage:
  node src/cli.mjs token set <newToken>
  node src/cli.mjs env list
  node src/cli.mjs logs [all|auth|connect|update|download|env|device|release] [limit]`);
}

if (!group) {
  usage();
  process.exit(1);
}

const store = new RelayStore(dbPath);
try {
  if (group === "logs") {
    const maybeCategory = action && !/^\d+$/u.test(action) ? action : "all";
    const maybeLimit = action && /^\d+$/u.test(action) ? Number(action) : Number(args[0] || 50);
    const logs = store.listAuditLogs({ category: maybeCategory, limit: maybeLimit });
    if (logs.length === 0) {
      console.log("(no audit logs)");
    } else {
      for (const row of logs) {
        console.log(
          [
            row.createdAt,
            `${row.category}.${row.event}`,
            row.outcome,
            row.ip || "-",
            row.target || "-",
            row.detail || "-",
          ].join("\t"),
        );
      }
    }
  } else if (!action) {
    usage();
    process.exit(1);
  } else if (group === "token" && action === "set") {
    const [newToken] = args;
    if (!newToken) {
      usage();
      process.exit(1);
    }
    store.updateRelayToken(newToken);
    console.log("Updated relay access token and revoked all active refresh tokens.");
  } else if (group === "env" && action === "list") {
    const envs = store.listAllEnvironments();
    if (envs.length === 0) {
      console.log("(no linked environments)");
    } else {
      for (const e of envs) {
        console.log(`${e.label}\t${e.http_base_url}\t${e.environment_id}`);
      }
    }
  } else {
    usage();
    process.exit(1);
  }
} finally {
  store.close();
}
