export const DEFAULT_AUTH_MAX_FAILURES = 5;
export const DEFAULT_AUTH_LOCKOUT_SECONDS = 1800;

function parsePositiveInt(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const trimmed = String(value).trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return parsed;
}

export function resolveAuthLockoutConfig(options = {}, env = process.env) {
  return {
    maxFailures: parsePositiveInt(
      options.authMaxFailures ?? env?.AUTH_MAX_FAILURES,
      DEFAULT_AUTH_MAX_FAILURES,
    ),
    lockoutSeconds: parsePositiveInt(
      options.authLockoutSeconds ?? env?.AUTH_LOCKOUT_SECONDS,
      DEFAULT_AUTH_LOCKOUT_SECONDS,
    ),
  };
}

export function formatLockoutMessage(retryAfterSeconds) {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Too many failed attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

export function createAuthLockoutGuard({
  store,
  maxFailures = DEFAULT_AUTH_MAX_FAILURES,
  lockoutSeconds = DEFAULT_AUTH_LOCKOUT_SECONDS,
  recordAudit,
  sendJson,
}) {
  function sendLockoutResponse(res, status) {
    sendJson(
      res,
      429,
      {
        code: "too_many_attempts",
        message: formatLockoutMessage(status.retryAfterSeconds),
        retryAfterSeconds: status.retryAfterSeconds,
        lockedUntil: status.lockedUntil,
      },
      { "Retry-After": String(status.retryAfterSeconds) },
    );
  }

  return {
    maxFailures,
    lockoutSeconds,

    rejectIfLocked(res, { ip, target = null }) {
      const status = store.getAuthLockout(ip);
      if (!status.locked) return false;
      recordAudit({
        category: "auth",
        event: "lockout",
        outcome: "fail",
        ip,
        target,
        detail: `locked_retry_after=${status.retryAfterSeconds}s`,
      });
      sendLockoutResponse(res, status);
      return true;
    },

    handleFailure(res, { ip, event, target = null, detail, message }) {
      const result = store.recordAuthFailure(ip, { maxFailures, lockoutSeconds });
      if (result.locked) {
        recordAudit({
          category: "auth",
          event: "lockout",
          outcome: "fail",
          ip,
          target,
          detail: `${detail} locked_retry_after=${result.retryAfterSeconds}s`,
        });
        sendLockoutResponse(res, result);
        return result;
      }
      recordAudit({
        category: "auth",
        event,
        outcome: "fail",
        ip,
        target,
        detail,
      });
      sendJson(res, 401, {
        code: "invalid_token",
        message,
        remainingAttempts: result.remainingAttempts,
      });
      return result;
    },

    clear(ip) {
      store.clearAuthLockout(ip);
    },
  };
}
