import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const fake = path.join(here, "fixtures", "fake-ytdlp.mjs");
fs.chmodSync(fake, 0o755);
const fakeFfmpeg = path.join(here, "fixtures", "fake-ffmpeg.mjs");
fs.chmodSync(fakeFfmpeg, 0o755);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ytdl-test-"));
// Mirror production (~/.local/share/...): a dot-directory in the path must not
// stop files from being served.
const downloads = path.join(tmp, ".local", "share", "downloads");

Object.assign(process.env, {
  YTDLP_PATH: fake,
  FFMPEG_PATH: fakeFfmpeg,
  DOWNLOADS_DIR: downloads,
  MAX_CONCURRENT_DOWNLOADS: "1",
  MAX_ACTIVE_JOBS_PER_CLIENT: "3",
  MIN_FREE_DISK_MB: "0",
  MAX_FILESIZE: "2M",
  CORS_ORIGINS: "https://app.example.com",
  CLIENT_IP_HEADER: "cf-connecting-ip",
});

const ADMIN_KEY = "grabit_test-key";
process.env.ADMIN_KEY_SHA256 = createHash("sha256").update(ADMIN_KEY).digest("hex");
process.env.ADMIN_MAX_ACTIVE_JOBS = "4";
process.env.ADMIN_MAX_FILESIZE = "900M";
process.env.ADMIN_PLAYLIST_LIMIT = "300";

const { createApp } = await import("../src/app.js");
const { initJobs, shutdownJobs } = await import("../src/services/jobs.js");
const { limiters } = await import("../src/routes/api.js");
const { startEgressProxy } = await import("../src/lib/egressProxy.js");
const { setEgressProxy } = await import("../src/lib/ytdlp.js");

let server;
let base;
let egress;
before(async () => {
  egress = await startEgressProxy(); // wired exactly like src/index.js
  setEgressProxy(egress.url);
  await initJobs();
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  Object.values(limiters).forEach((l) => l.close());
  await shutdownJobs();
  await egress.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const post = (p, body) => fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const VIDEO = "https://youtu.be/jNQXAC9IVRw";

async function waitFor(id, status) {
  for (let i = 0; i < 100; i++) {
    const s = await (await fetch(`${base}/api/jobs/${id}`)).json();
    if (s.status === status) return s;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timeout waiting for ${status}`);
}

test("info returns trimmed metadata with h264-preferred formats", async () => {
  const res = await post("/api/info", { url: VIDEO });
  assert.equal(res.status, 200);
  const info = await res.json();
  assert.equal(info.type, "video");
  assert.equal(info.url, "https://www.youtube.com/watch?v=jNQXAC9IVRw");
  assert.deepEqual(info.formats.map((f) => f.id), ["360p", "240p", "m4a", "mp3"]);
  assert.equal(info.formats[0].size, 1_300_000, "h264 360p + m4a audio");
  assert.equal(info.thumbnail, "https://i.ytimg.com/b.jpg");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-powered-by"), null);
});

test("playlist info marks unavailable entries", async () => {
  const info = await (await post("/api/info", { url: "https://www.youtube.com/playlist?list=PLplaylist" })).json();
  assert.equal(info.type, "playlist");
  assert.deepEqual(info.entries.map((e) => e.available), [true, false]);
});

test("errors are sanitised", async () => {
  const res = await post("/api/info", { url: "https://www.youtube.com/watch?v=unavailable" });
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.error.code, "unavailable");
  assert.doesNotMatch(JSON.stringify(body), /secret|ERROR/);
});

test("rejects bad input", async () => {
  assert.equal((await post("/api/info", { url: "http://127.0.0.1:22" })).status, 400);
  assert.equal((await post("/api/jobs", { url: VIDEO, quality: "--exec" })).status, 400);
  const big = await fetch(base + "/api/info", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: "x".repeat(20_000) }) });
  assert.equal(big.status, 413);
  assert.equal((await fetch(`${base}/api/jobs/../../etc/passwd`)).status, 404);
  assert.equal((await fetch(`${base}/api/jobs/not-a-uuid/file`)).status, 404);
});

test("job lifecycle: queue -> ready -> file, de-duplicated across clients", async () => {
  const a = await (await post("/api/jobs", { url: VIDEO, quality: "360p" })).json();
  const b = await (await post("/api/jobs", { url: "https://www.youtube.com/watch?v=jNQXAC9IVRw&t=5", quality: "360p" })).json();
  assert.notEqual(a.id, b.id, "each client gets its own ticket");

  const ready = await waitFor(a.id, "ready");
  assert.equal(ready.fileName, "Me at the zoo.mp4");
  assert.equal(ready.progress, 100);
  assert.equal((await waitFor(b.id, "ready")).fileName, "Me at the zoo.mp4");

  const batch = await (await fetch(`${base}/api/jobs?ids=${a.id},${b.id},bogus`)).json();
  assert.deepEqual(Object.keys(batch.jobs), [a.id, b.id]);

  const file = await fetch(`${base}/api/jobs/${a.id}/file`);
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-disposition"), /attachment; filename="Me at the zoo.mp4"/);
  assert.equal((await file.arrayBuffer()).byteLength, 1000);

  // Only one task directory exists on disk for both tickets.
  assert.equal(fs.readdirSync(downloads).length, 1);
});

test("file errors return JSON, never a fake attachment", async () => {
  const j = await (await post("/api/jobs", { url: VIDEO, quality: "m4a" })).json();
  const ready = await waitFor(j.id, "ready");
  for (const d of fs.readdirSync(downloads)) {
    const f = path.join(downloads, d, ready.fileName);
    if (fs.existsSync(f)) fs.rmSync(f);
  }
  const res = await fetch(`${base}/api/jobs/${j.id}/file`);
  assert.equal(res.status, 404);
  assert.match(res.headers.get("content-type"), /application\/json/);
  assert.equal(res.headers.get("content-disposition"), null);
});

test("yt-dlp runs behind the egress proxy with the generic extractor enabled", async () => {
  process.env.NO_PROXY = "*"; // must never reach the child
  const info = await (await post("/api/info", { url: "https://93.184.215.14/envcheck.mp4" })).json();
  delete process.env.NO_PROXY;
  assert.equal(info.title, "proxy=true generic=true noproxy=unset");
  // No resolution/codec info (direct link): a "Best" video option is offered.
  assert.deepEqual(info.formats.map((f) => f.id), ["best", "m4a", "mp3"]);
  const job = await post("/api/jobs", { url: "https://93.184.215.14/envcheck.mp4", quality: "best" });
  assert.equal(job.status, 201);
  await fetch(`${base}/api/jobs/${(await job.json()).id}`, { method: "DELETE" });
});

test("source page becomes fixed Referer/Origin headers, origin only", async () => {
  const url = "https://93.184.215.14/argcheck.m3u8";
  const info = async (referer, extra) => (await post("/api/info", { url, referer, ...extra })).json();

  const withReferer = await info("https://site.example/watch/1?token=secret", { headers: { Cookie: "a=b" }, args: ["--exec", "id"] });
  assert.equal(withReferer.referer, "https://site.example");
  assert.deepEqual(JSON.parse(withReferer.title), {
    headers: ["Referer:https://site.example/", "Origin:https://site.example"],
    impersonate: "chrome",
  });

  // Cached separately: one caller's referer never affects another's result.
  const without = await info();
  assert.equal(without.referer, null);
  assert.deepEqual(JSON.parse(without.title), { headers: [], impersonate: null });

  const bad = await post("/api/info", { url, referer: "x\r\nCookie: a=b" });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, "invalid_referer");
  assert.equal((await post("/api/jobs", { url, quality: "best", referer: "http://127.0.0.1/" })).status, 400);
});

test("hotlink-protected media downloads only with its source page", async () => {
  const url = "https://93.184.215.14/hotlink.m3u8";
  const denied = await post("/api/info", { url });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.code, "forbidden");

  const a = await (await post("/api/jobs", { url, quality: "best" })).json();
  const b = await (await post("/api/jobs", { url, quality: "best", referer: "https://site.example/page" })).json();
  assert.equal((await waitFor(a.id, "error")).error.code, "forbidden");
  await waitFor(b.id, "ready");
});

test("preview grabs a frame from inside a stream and cleans up", async () => {
  const decode = (image) => Buffer.from(image.replace("data:image/jpeg;base64,", ""), "base64").toString("latin1").slice(2);
  const preview = async (name) => {
    const res = await post("/api/preview", { url: `https://93.184.215.14/${name}.m3u8`, referer: "https://site.example" });
    return { status: res.status, body: await res.json() };
  };
  const before = fs.readdirSync(downloads).length;

  assert.equal((await (await post("/api/info", { url: "https://93.184.215.14/stream.m3u8" })).json()).preview, "stream");
  assert.equal(decode((await preview("stream")).body.image), "middle locked=true");
  assert.equal(decode((await preview("stream-fmp4")).body.image), "start locked=true", "falls back to the start");

  for (const name of ["stream-nopreview", "stream-live"]) {
    const none = await preview(name);
    assert.equal(none.status, 404);
    assert.equal(none.body.error.code, "no_preview");
  }
  assert.equal((await post("/api/preview", { url: VIDEO })).status, 404, "has a real thumbnail");
  assert.equal((await post("/api/preview", { url: "http://127.0.0.1/a.m3u8" })).status, 400);
  assert.equal(fs.readdirSync(downloads).length, before, "no leftovers");
});

test("cancel kills a queued/running job", async () => {
  const j = await (await post("/api/jobs", { url: "https://www.youtube.com/watch?v=slowslowslo", quality: "mp3" })).json();
  const del = await fetch(`${base}/api/jobs/${j.id}`, { method: "DELETE" });
  assert.equal(del.status, 204);
  assert.equal((await fetch(`${base}/api/jobs/${j.id}`)).status, 404);
});

test("a request right after a cancel gets a fresh download", async () => {
  const body = { url: "https://example.com/slow-rejoin", quality: "360p" };
  const first = await (await post("/api/jobs", body)).json();
  await waitFor(first.id, "running");
  await fetch(`${base}/api/jobs/${first.id}`, { method: "DELETE" });
  const second = await (await post("/api/jobs", body)).json(); // the old process is still exiting
  await waitFor(second.id, "ready");
});

test("size cap stops streams of unknown length", async () => {
  const job = await (await post("/api/jobs", { url: "https://example.com/endless", quality: "360p" })).json();
  const s = await waitFor(job.id, "error");
  assert.equal(s.error.code, "too_large");
});

test("per-client active job cap", async () => {
  const ids = ["slowAAAAAAA", "slowBBBBBBB", "slowCCCCCCC", "slowDDDDDDD"];
  const results = [];
  for (const id of ids) results.push(await post("/api/jobs", { url: `https://www.youtube.com/watch?v=${id}`, quality: "720p" }));
  assert.deepEqual(results.map((r) => r.status), [201, 201, 201, 429]);
  assert.ok(results[3].headers.get("retry-after"));

  // A different real client behind the tunnel (CF-Connecting-IP from loopback) has its own cap.
  const other = await fetch(base + "/api/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
    body: JSON.stringify({ url: "https://www.youtube.com/watch?v=slowEEEEEEE", quality: "720p" }),
  });
  assert.equal(other.status, 201);
  // Garbage in the header is ignored (falls back to the socket IP, which is capped).
  const spoof = await fetch(base + "/api/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "not-an-ip" },
    body: JSON.stringify({ url: "https://www.youtube.com/watch?v=slowFFFFFFF", quality: "720p" }),
  });
  assert.equal(spoof.status, 429);

  for (const r of [...results.slice(0, 3), other]) await fetch(`${base}/api/jobs/${(await r.json()).id}`, { method: "DELETE" });
});

test("CORS only for allow-listed origins", async () => {
  const ok = await fetch(base + "/api/health", { headers: { Origin: "https://app.example.com" } });
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://app.example.com");
  const bad = await fetch(base + "/api/health", { headers: { Origin: "https://evil.example" } });
  assert.equal(bad.headers.get("access-control-allow-origin"), null);
});

const asClient = (ip, { key, body, path = "/api/jobs" } = {}) =>
  fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { "CF-Connecting-IP": ip, ...(body && { "Content-Type": "application/json" }), ...(key && { Authorization: `Bearer ${key}` }) },
    body: body && JSON.stringify(body),
  });

test("admin key unlocks its own limits; no key means public limits", async () => {
  const ok = await asClient("203.0.113.20", { key: ADMIN_KEY, path: "/api/token" });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { limits: { maxFileBytes: 900 * 1024 ** 2, playlistLimit: 300, maxActiveJobs: 4 } });
  assert.equal((await asClient("203.0.113.20", { path: "/api/token" })).status, 401);
});

test("admin job cap is higher, shared across addresses and separate from the public one", async () => {
  const job = (n) => ({ url: `https://www.youtube.com/watch?v=slowadmin${String(n).padStart(2, "0")}`, quality: "720p" });
  const made = [];
  for (let i = 0; i < 4; i++) made.push(await asClient(`203.0.113.${30 + i}`, { key: ADMIN_KEY, body: job(i) }));
  assert.deepEqual(made.map((r) => r.status), [201, 201, 201, 201]);
  assert.equal((await asClient("203.0.113.40", { key: ADMIN_KEY, body: job(5) })).status, 429);
  const visitor = await asClient("203.0.113.30", { body: job(6) });
  assert.equal(visitor.status, 201, "the admin's downloads don't use up a visitor's allowance");
  for (const r of [...made, visitor]) await fetch(`${base}/api/jobs/${(await r.json()).id}`, { method: "DELETE" });
});

test("size caps stay separate even for the same video", async () => {
  const body = { url: "https://example.com/endless-admin", quality: "360p" };
  const admin = await (await asClient("203.0.113.50", { key: ADMIN_KEY, body })).json();
  const visitor = await (await asClient("203.0.113.51", { body })).json();
  // Runs after the admin's download (one at a time here), under the 2M public cap.
  await fetch(`${base}/api/jobs/${admin.id}`, { method: "DELETE" });
  assert.equal((await waitFor(visitor.id, "error")).error.code, "too_large");
});

test("wrong admin keys are refused, then blocked, without affecting others", async () => {
  const guess = (ip, key) => asClient(ip, { key, body: { url: VIDEO, quality: "360p" } });
  for (let i = 0; i < 5; i++) {
    const res = await guess("203.0.113.60", `wrong-${i}`);
    assert.equal(res.status, 401);
    const { error } = await res.json();
    assert.equal(error.code, "invalid_token");
    assert.equal(error.message, "This token key is invalid.");
    assert.doesNotMatch(JSON.stringify(error), /admin/i, "don't reveal what the token is for");
  }
  const blocked = await guess("203.0.113.60", ADMIN_KEY);
  assert.equal(blocked.status, 429, "even a correct guess is refused while blocked");
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
  assert.equal((await asClient("203.0.113.60", { path: "/api/health" })).status, 200, "normal use still works");
  assert.equal((await asClient("203.0.113.61", { key: ADMIN_KEY, path: "/api/token" })).status, 200);
});

test("browsers may send the admin key from allow-listed origins only", async () => {
  const preflight = (origin) =>
    fetch(base + "/api/jobs", { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization" } });
  assert.match((await preflight("https://app.example.com")).headers.get("access-control-allow-headers"), /Authorization/);
  assert.equal((await preflight("https://evil.example")).headers.get("access-control-allow-headers"), null);
});
