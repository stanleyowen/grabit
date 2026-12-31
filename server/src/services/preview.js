import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { AppError } from "../lib/errors.js";
import { extractFrame } from "../lib/ffmpeg.js";
import { log } from "../lib/logger.js";
import { Semaphore } from "../lib/semaphore.js";
import { TtlCache } from "../lib/ttlCache.js";
import { runYtDlp } from "../lib/ytdlp.js";
import { getInfo, resolveTarget } from "./info.js";

/*
 * Preview images for media without a thumbnail (e.g. bare .m3u8 links).
 *
 * yt-dlp downloads a small piece through the egress proxy like any other
 * download, is stopped as soon as there's enough, and ffmpeg turns that local
 * file into one JPEG. ffmpeg never touches the network.
 *
 * Videos often open on black or a logo, so HLS previews start further in. To
 * do that we fake an interrupted download: a .ytdl state file saying N
 * fragments are done, next to a .part holding one empty MPEG-TS packet. That
 * state format is internal to yt-dlp; if it ever changes, or the stream is
 * fMP4 (undecodable without its first fragment), we retry from the start.
 */

const ENOUGH_BYTES = { stream: 300 * 1024, file: 8 * 1024 * 1024 };
const NULL_TS_PACKET = Buffer.concat([Buffer.from([0x47, 0x1f, 0xff, 0x10]), Buffer.alloc(184, 0xff)]);

const cache = new TtlCache({ max: 200, ttlMs: config.info.cacheTtlMs });
const inflight = new Map();
const limiter = new Semaphore(config.previews.concurrency, config.previews.maxQueue);

const noPreview = () => new AppError(404, "no_preview", "No preview is available for this link.");

/** JPEG data URL for a link whose info has `preview` set. Failures are cached too. */
export async function getPreview(rawUrl, rawReferer, limits) {
  const target = await resolveTarget(rawUrl, rawReferer);
  const { key } = target;

  let image = cache.get(key);
  if (image === undefined) {
    let pending = inflight.get(key);
    if (!pending) {
      pending = createPreview(target, limits)
        .then((result) => {
          cache.set(key, result);
          return result;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    image = await pending;
  }
  if (!image) throw noPreview();
  return image;
}

async function createPreview(target, limits) {
  const info = await getInfo(target.url, target.referer, limits); // normally cached by the lookup before
  if (!info.preview) return null;

  return limiter.run(async () => {
    const deadline = Date.now() + config.previews.timeoutMs;
    // Segments are rarely longer than 10 s, so this lands at or before 20%.
    const skip = info.preview === "stream" ? Math.floor(((info.duration || 0) * 0.2) / 10) : 0;
    for (const skipFragments of skip > 0 ? [skip, 0] : [0]) {
      const timeoutMs = deadline - Date.now();
      if (timeoutMs < 1000) break;
      const image = await grabFrame(target, info.preview, skipFragments, timeoutMs);
      if (image) return `data:image/jpeg;base64,${image.toString("base64")}`;
    }
    return null;
  });
}

async function grabFrame(target, kind, skipFragments, timeoutMs) {
  // UUID-named, so initJobs() also removes leftovers after a crash.
  const dir = path.join(config.downloadsDir, randomUUID());
  const file = path.join(dir, "source.bin");
  const part = `${file}.part`;
  const base = skipFragments > 0 ? NULL_TS_PACKET.length : 0;
  const controller = new AbortController();

  try {
    await fsp.mkdir(dir, { recursive: true, mode: 0o750 });
    if (skipFragments > 0) {
      await fsp.writeFile(part, NULL_TS_PACKET);
      await fsp.writeFile(`${file}.ytdl`, JSON.stringify({ downloader: { current_fragment: { index: skipFragments } } }));
    }

    const protocol = kind === "stream" ? "[protocol^=m3u8]" : "[protocol^=http][protocol!*=dash]";
    const args = [
      "--no-playlist",
      "--newline",
      "--progress",
      "--progress-template", "download:PROG",
      "--fixup", "never",
      "--concurrent-fragments", "1",
      "--downloader", "m3u8:native",
      "-f", `bv*${protocol}/b${protocol}`,
      "-S", "res:480",
      "-P", dir,
      "-o", "source.bin",
      "--", target.url,
    ];
    await runYtDlp(args, {
      timeoutMs,
      signal: controller.signal,
      referer: target.referer,
      onLine: () => {
        // Fragments are appended whole, so any growth of the .part is usable.
        const size = fs.statSync(part, { throwIfNoEntry: false })?.size ?? 0;
        if (size - base >= ENOUGH_BYTES[kind]) controller.abort();
      },
    }).catch((error) => {
      if (!error.aborted) throw error;
    });

    const source = fs.existsSync(file) ? file : part;
    return await extractFrame(source);
  } catch (error) {
    log.info("preview attempt failed", { skipFragments, error: error.message });
    return null;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
