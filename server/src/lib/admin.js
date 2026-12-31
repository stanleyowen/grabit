import { createHash, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";
import { AppError } from "./errors.js";
import { log } from "./logger.js";
import { RateLimiter } from "./rateLimit.js";

/*
 * Optional admin key: raises a few per-user limits for the operator.
 *
 * Visitors only ever see it called a "token key": the web app and the API
 * responses don't say what it does.
 *
 * The server only stores the key's SHA-256 (ADMIN_KEY_SHA256). A fast hash is
 * enough because scripts/admin-key.js generates 256 random bits, which can't be
 * brute-forced; never put the hash of a human-chosen password there.
 *
 * The key travels in the Authorization header, never in a cookie or a URL, so
 * other sites can't use it (no CSRF) and it doesn't end up in access logs.
 */

// All admin requests count as one user, separate from everyone's IP addresses.
export const ADMIN_CLIENT = "admin";

export const adminFailures = new RateLimiter(config.rateLimits.adminFailure);

const sha256 = (value) => createHash("sha256").update(value).digest();

function isAdminKey(key) {
  return config.admin.keyHash !== null && timingSafeEqual(sha256(key), config.admin.keyHash);
}

/** Sets req.admin and req.limits. A wrong key is an error, never a silent downgrade. */
export function identify(req, _res, next) {
  req.admin = false;
  req.limits = config.limits.public;

  const header = req.headers.authorization;
  if (header === undefined) return next();

  const client = req.clientIp ?? req.ip;
  // Checked before comparing, so a blocked client can't keep guessing.
  const blocked = adminFailures.retryAfter(client);
  if (blocked) return next(new AppError(429, "rate_limited", "Too many invalid token keys. Try again later.", { retryAfter: blocked }));

  const key = /^Bearer ([\w-]{1,128})$/i.exec(header)?.[1];
  if (!key || !isAdminKey(key)) {
    adminFailures.take(client);
    log.warn("admin key rejected"); // never log the key itself
    return next(new AppError(401, "invalid_token", "This token key is invalid."));
  }

  req.admin = true;
  req.limits = config.limits.admin;
  next();
}
