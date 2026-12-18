import { spawn } from "node:child_process";
import { config } from "../config.js";

// Plain media containers only: no hls/concat/etc. demuxers that a crafted
// "video" could use to read other local files or reach the network.
export const SAFE_DEMUXERS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,aac,ogg,flac,wav,mpegts,flv,avi,asf";

const MAX_IMAGE_BYTES = 512 * 1024;

/**
 * Decode the start of a local (possibly incomplete) media file and return its
 * most representative frame as a small JPEG Buffer, or null if it can't be
 * decoded. The file is untrusted: ffmpeg gets no network, a bare env, and
 * bounds on time, frame size and output.
 */
export function extractFrame(file, { timeoutMs = 15_000 } = {}) {
  const args = [
    "-hide_banner", "-nostdin", "-loglevel", "error",
    "-protocol_whitelist", "file",
    "-format_whitelist", SAFE_DEMUXERS,
    "-max_pixels", "40000000", // a bit over 8K
    "-threads", "1",
    "-t", "15",
    "-i", `file:${file}`,
    "-map", "0:v:0",
    // Shrink before "thumbnail", which buffers frames to pick one that isn't black.
    "-vf", "scale='min(640,iw)':-2,thumbnail=60",
    "-frames:v", "1",
    "-c:v", "mjpeg", "-q:v", "5",
    "-f", "image2pipe", "pipe:1",
  ];
  return new Promise((resolve) => {
    const child = spawn(config.ffmpegBin, args, {
      stdio: ["ignore", "pipe", "ignore"],
      env: { PATH: process.env.PATH },
      timeout: timeoutMs,
      killSignal: "SIGKILL",
    });
    const chunks = [];
    let bytes = 0;
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_IMAGE_BYTES) child.kill("SIGKILL");
      else chunks.push(chunk);
    });
    child.on("error", () => resolve(null));
    child.on("close", (code) => {
      const image = Buffer.concat(chunks);
      const isJpeg = image[0] === 0xff && image[1] === 0xd8;
      resolve(code === 0 && isJpeg ? image : null);
    });
  });
}
