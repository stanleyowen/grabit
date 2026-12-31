import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "scripts", "admin-key.js");
const run = (...args) => execFileSync(process.execPath, [script, ...args], { encoding: "utf8" });

test("admin-key.js stores only the hash and leaves other settings alone", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-key-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, "PORT=3003\n# note\nMAX_FILESIZE=2G\n", { mode: 0o644 });

  const keyOf = (out) => /grabit_[\w-]{43}/.exec(out)[0];
  const first = keyOf(run(file));
  const second = keyOf(run(file));
  assert.notEqual(first, second);

  const text = fs.readFileSync(file, "utf8");
  const hash = createHash("sha256").update(second).digest("hex");
  assert.equal(text, `PORT=3003\n# note\nMAX_FILESIZE=2G\nADMIN_KEY_SHA256=${hash}\n`);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  run(file, "--remove");
  assert.equal(fs.readFileSync(file, "utf8"), "PORT=3003\n# note\nMAX_FILESIZE=2G\n");
  assert.deepEqual(fs.readdirSync(dir), [".env"], "no temporary files left");
});

test("a malformed hash stops the server without printing it", () => {
  const res = spawnSync(process.execPath, ["-e", "import('./src/config.js')"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ADMIN_KEY_SHA256: "grabit_pasted-key" },
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /Invalid ADMIN_KEY_SHA256/);
  assert.doesNotMatch(res.stderr, /pasted-key/);
});
