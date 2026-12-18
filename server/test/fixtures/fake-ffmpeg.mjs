#!/usr/bin/env node
// Stand-in for ffmpeg: "decodes" what fake-ytdlp.mjs wrote into a tiny JPEG.
import fs from "node:fs";

const args = process.argv.slice(2);
const input = args[args.indexOf("-i") + 1].replace(/^file:/, "");
const media = fs.readFileSync(input, "latin1");
if (media.includes("undecodable")) process.exit(1);
// Report what we were given, after a JPEG signature.
const locked = args[args.indexOf("-protocol_whitelist") + 1] === "file" && !Object.keys(process.env).some((k) => /proxy/i.test(k));
process.stdout.write(Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from(`${media.includes("from-middle") ? "middle" : "start"} locked=${locked}`)]));
