#!/usr/bin/env node
// Creates a new admin key and stores only its SHA-256 in an env file.
//
//   node scripts/admin-key.js .env            create or replace the key
//   node scripts/admin-key.js .env --remove   turn the admin key off
//
// Restart the server afterwards (Docker: `docker compose up -d`).
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";

const [file, flag, ...extra] = process.argv.slice(2);
if (!file || file.startsWith("-") || extra.length || (flag !== undefined && flag !== "--remove")) {
  console.error("Usage: node scripts/admin-key.js <env file> [--remove]");
  process.exit(2);
}

const key = flag ? "" : `grabit_${randomBytes(32).toString("base64url")}`;
const hash = key && createHash("sha256").update(key).digest("hex");

const exists = fs.existsSync(file);
const lines = exists ? fs.readFileSync(file, "utf8").replace(/\n$/, "").split("\n") : [];
const kept = lines.filter((line) => !/^\s*(export\s+)?ADMIN_KEY_SHA256\s*=/.test(line));
if (hash) kept.push(`ADMIN_KEY_SHA256=${hash}`);

// Write a private temporary file first, so a crash can't leave a half-written env file.
const target = exists ? fs.realpathSync(file) : file;
const tmp = `${target}.tmp-${process.pid}`;
fs.writeFileSync(tmp, `${kept.join("\n")}\n`, { mode: 0o600, flag: "wx" });
fs.renameSync(tmp, target);

if (key) {
  console.log(`Your admin key (shown only once, keep it in a password manager):\n\n  ${key}\n`);
  console.log(`Saved its hash to ${file}. Restart the server to use it.`);
} else {
  console.log(`Removed the admin key from ${file}. Restart the server to apply it.`);
}
