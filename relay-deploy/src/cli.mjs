#!/usr/bin/env node
import * as NodePath from "node:path";
import { RelayStore } from "./store.mjs";

const dbPath = process.env.DB_PATH || NodePath.resolve(process.cwd(), "data/relay.sqlite");
const [, , group, action, ...args] = process.argv;

function usage() {
  console.log(`Usage:
  node src/cli.mjs user add <username> <password> [displayName]
  node src/cli.mjs user passwd <username> <newPassword>
  node src/cli.mjs user role <username> <admin|user>
  node src/cli.mjs user rm <username>
  node src/cli.mjs user list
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
            row.username || "-",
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
  } else if (group === "user" && action === "add") {
    const [username, password, displayName] = args;
    const created = store.createUser({ username, password, displayName });
    console.log(`Created user: ${created.username} (${created.id})`);
  } else if (group === "user" && action === "passwd") {
    const [username, password] = args;
    store.updatePassword(username, password);
    console.log(`Updated password for ${username} and revoked old refresh tokens.`);
  } else if (group === "user" && action === "role") {
    const [username, role] = args;
    if (!username || !role) {
      usage();
      process.exit(1);
    }
    const updated = store.updateUserRole(username, role);
    console.log(`Updated role for ${updated.username} -> ${updated.role}`);
  } else if (group === "user" && action === "rm") {
    const [username] = args;
    const removed = store.deleteUser(username);
    console.log(removed ? `Removed user: ${username}` : `User not found: ${username}`);
  } else if (group === "user" && action === "list") {
    const users = store.listUsers();
    if (users.length === 0) {
      console.log("(no users)");
    } else {
      for (const u of users) {
        console.log(
          `${u.username}\t${u.role}\t${u.disabled ? "disabled" : "active"}\t${u.displayName}\t${u.id}\t${u.createdAt}`,
        );
      }
    }
  } else if (group === "env" && action === "list") {
    const envs = store.listAllEnvironments();
    if (envs.length === 0) {
      console.log("(no linked environments)");
    } else {
      for (const e of envs) {
        console.log(`${e.username}\t${e.label}\t${e.http_base_url}\t${e.environment_id}`);
      }
    }
  } else {
    usage();
    process.exit(1);
  }
} finally {
  store.close();
}
