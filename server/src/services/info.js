import { config } from "../config.js";
import { fromYtDlpError } from "../lib/errors.js";
import { Semaphore } from "../lib/semaphore.js";
import { TtlCache } from "../lib/ttlCache.js";
import { assertPublicHost, normalizeReferer, normalizeUrl } from "../lib/url.js";
import { runYtDlp } from "../lib/ytdlp.js";

const cache = new TtlCache({ max: config.info.cacheMaxEntries, ttlMs: config.info.cacheTtlMs });
const inflight = new Map();
const limiter = new Semaphore(config.info.concurrency, config.info.maxQueue);

export const infoStats = () => ({ cached: cache.size, inflight: inflight.size, waiting: limiter.pending });

/** Validated target. `key` identifies it in the caches; URLs never contain a space. */
export async function resolveTarget(rawUrl, rawReferer) {
  const target = normalizeUrl(rawUrl, { allowedHosts: config.ytdlp.allowedHosts });
  const given = normalizeReferer(rawReferer);
  const referer = target.kind === "unknown" ? given : null; // YouTube never needs one
  await assertPublicHost(target.host);
  return { ...target, referer, key: referer ? `${target.url} ${referer}` : target.url };
}

/** Video or playlist metadata, cached and de-duplicated across concurrent callers. */
export async function getInfo(rawUrl, rawReferer, { playlistLimit }) {
  const target = await resolveTarget(rawUrl, rawReferer);
  // Playlists are cut off at the caller's limit, so each limit is cached separately.
  const key = target.kind === "video" ? target.key : `${playlistLimit} ${target.key}`;

  let info = cache.get(key);
  if (!info) {
    let pending = inflight.get(key);
    if (!pending) {
      pending = limiter
        .run(() => fetchInfo(target, playlistLimit))
        .then((result) => {
          cache.set(key, result);
          return result;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    info = await pending;
  }

  // The playlist hint depends on the URL the user pasted, not on the cached video.
  if (info.type === "video" && target.playlistUrl) return { ...info, playlistUrl: target.playlistUrl };
  return info;
}

async function fetchInfo(target, playlistLimit) {
  const args =
    target.kind === "video"
      ? ["-J", "--no-playlist", "--", target.url]
      : ["-J", "--flat-playlist", "--playlist-items", `1:${playlistLimit}`, "--", target.url];

  let raw;
  try {
    const stdout = await runYtDlp(args, { timeoutMs: config.info.timeoutMs, captureStdout: true, referer: target.referer });
    raw = JSON.parse(stdout);
  } catch (error) {
    const mapped = fromYtDlpError(error, "Couldn't read this link.");
    if (mapped.code === "unavailable" && target.kind !== "video") {
      mapped.message = "This playlist or channel is unavailable or private.";
    }
    throw mapped;
  }

  return raw._type === "playlist" ? toPlaylist(raw, target, playlistLimit) : toVideo(raw, target);
}

// ---------------------------------------------------------------------------

const httpsOnly = (u) => (typeof u === "string" && /^https:\/\//i.test(u) ? u : null);
const num = (v) => (Number.isFinite(v) ? v : null);

function pickThumbnail(info, targetWidth) {
  const list = (info.thumbnails || []).filter((t) => httpsOnly(t.url));
  const sized = list.filter((t) => t.width).sort((a, b) => a.width - b.width);
  const pick = sized.find((t) => t.width >= targetWidth) || sized.at(-1) || list.at(-1);
  return httpsOnly(pick?.url) || httpsOnly(info.thumbnail);
}

/**
 * [primary, fallback] for large previews. yt-dlp lists YouTube's 1280x720
 * hq720 image without dimensions and without checking it exists (many videos
 * lack it), so the client falls back to a sized image that always exists.
 * 4:3 fallbacks are letterboxed 16:9 frames; the UI shows them in a 16:9 box
 * with object-cover, which crops the bars away exactly.
 */
function pickHeroThumbnails(info) {
  const safe = pickThumbnail(info, 640);
  const hd = (info.thumbnails || []).find((t) => /\/hq720\.jpg(\?|$)/.test(t.url || ""));
  const primary = httpsOnly(hd?.url) || safe;
  return [primary, primary !== safe ? safe : null];
}

/**
 * How services/preview.js can make an image when the source has no thumbnail:
 * "stream" (HLS), "file" (progressive HTTP) or null.
 */
function previewKind(info, videoFormats) {
  if (!config.previews.enabled || info.is_live) return null;
  const protocols = videoFormats.map((f) => String(f.protocol || ""));
  if (protocols.some((p) => p.startsWith("m3u8"))) return "stream";
  return protocols.some((p) => /^https?$/.test(p)) ? "file" : null;
}

const LABELS = { 4320: "8K", 2160: "4K", 1440: "1440p", 1080: "1080p", 720: "720p" };

function toVideo(info, target) {
  const formats = Array.isArray(info.formats) ? info.formats : [];
  const sizeOf = (f) => num(f.filesize) ?? num(f.filesize_approx);

  // Best m4a audio — what the default sort (acodec:m4a) will merge in.
  // Many extractors leave vcodec/acodec unset, so classify defensively.
  const isAudioOnly = (f) => f.vcodec === "none" || f.video_ext === "none" || f.resolution === "audio only";
  const hasVideo = (f) => !isAudioOnly(f) && f.ext !== "mhtml" && !/storyboard/i.test(f.format_note || "");

  const audio = formats
    .filter((f) => isAudioOnly(f) && f.acodec !== "none")
    .sort((a, b) => Number(/^mp4a/.test(b.acodec)) - Number(/^mp4a/.test(a.acodec)) || (b.abr || 0) - (a.abr || 0))[0];
  const audioSize = audio ? sizeOf(audio) : null;

  // Group video formats by resolution (smallest dimension, like yt-dlp's "res").
  const byRes = new Map();
  for (const f of formats) {
    if (!hasVideo(f) || !f.height) continue;
    const res = f.width ? Math.min(f.width, f.height) : f.height;
    const prefer = (x) => [Number(/^avc1|^h264/.test(x.vcodec || "")), x.tbr || 0];
    const current = byRes.get(res);
    if (!current) byRes.set(res, f);
    else {
      const [a1, a2] = prefer(f);
      const [b1, b2] = prefer(current);
      if (a1 > b1 || (a1 === b1 && a2 > b2)) byRes.set(res, f);
    }
  }

  const options = [...byRes.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([res, f]) => {
      const vSize = sizeOf(f);
      const merged = f.acodec === "none" || !f.acodec;
      return {
        id: `${res}p`,
        kind: "video",
        label: LABELS[res] || `${res}p`,
        detail: res >= 720 ? "HD" : null,
        fps: f.fps && f.fps > 30 ? Math.round(f.fps) : null,
        size: vSize ? vSize + (merged && audioSize ? audioSize : 0) : null,
      };
    });

  // Video without resolution info (typical for direct links): offer "Best".
  if (options.length === 0 && formats.some(hasVideo)) {
    const sizes = formats.filter(hasVideo).map(sizeOf).filter(Boolean);
    options.push({ id: "best", kind: "video", label: "Best", detail: "Original quality", fps: null, size: sizes.length ? Math.max(...sizes) : null });
  }

  const duration = num(info.duration);
  const [thumbnail, thumbnailFallback] = pickHeroThumbnails(info);
  options.push(
    { id: "m4a", kind: "audio", label: "M4A", detail: "Original quality", size: audioSize },
    { id: "mp3", kind: "audio", label: "MP3", detail: "Best compatibility", size: duration ? Math.round(duration * 40_000) : null },
  );

  return {
    type: "video",
    id: String(info.id || ""),
    url: target.kind === "video" ? target.url : httpsOnly(info.webpage_url) || target.url,
    referer: target.referer, // the client sends it back when creating the job
    title: String(info.title || "Untitled"),
    channel: info.channel || info.uploader || null,
    duration,
    viewCount: num(info.view_count),
    uploadDate: typeof info.upload_date === "string" ? info.upload_date : null,
    thumbnail,
    thumbnailFallback,
    preview: thumbnail || target.kind === "video" ? null : previewKind(info, formats.filter(hasVideo)),
    isLive: Boolean(info.is_live),
    formats: options,
  };
}

const UNAVAILABLE = /^\[(private|deleted|unavailable) video\]$/i;

function toPlaylist(info, target, playlistLimit) {
  const entries = (info.entries || [])
    .filter(Boolean)
    .map((e, index) => {
      const url = httpsOnly(e.url) || httpsOnly(e.webpage_url);
      const title = String(e.title || "Untitled");
      return {
        index: index + 1,
        id: String(e.id || index),
        url,
        title,
        channel: e.channel || e.uploader || null,
        duration: num(e.duration),
        thumbnail: pickThumbnail(e, 320),
        available: Boolean(url) && !UNAVAILABLE.test(title),
      };
    });

  if (entries.length === 0) {
    throw fromYtDlpError(new Error("empty playlist"), "This playlist is empty or private.");
  }

  return {
    type: "playlist",
    id: String(info.id || ""),
    url: target.url,
    referer: target.referer,
    title: String(info.title || "Playlist"),
    channel: info.channel || info.uploader || null,
    total: num(info.playlist_count) ?? entries.length,
    truncated: entries.length >= playlistLimit,
    entries,
  };
}
