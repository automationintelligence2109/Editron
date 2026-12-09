import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { NextRequest, NextResponse } from "next/server";
import { shouldUseLocalExport } from "@/lib/export/development-mode";
import { getUserR2Prefix } from "@/lib/r2";
import { validateServerEnv } from "@/lib/env";
import { getAuthenticatedUserId } from "@/lib/server-auth";

export const runtime = "nodejs";

const MAX_WEBM_BYTES = 1_500 * 1024 * 1024;

function transcodeToMp4(ffmpeg: string, inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const process = spawn(ffmpeg, [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      inputPath,
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      outputPath,
    ], { stdio: ["ignore", "ignore", "pipe"] });

    let stderr = "";
    process.stderr.setEncoding("utf8");
    process.stderr.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4_000);
    });
    process.once("error", reject);
    process.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg exited with code ${code}: ${stderr.trim()}`));
    });
  });
}

export async function POST(request: NextRequest) {
  const env = validateServerEnv();
  if (!shouldUseLocalExport(env)) {
    return NextResponse.json({ error: "Local export is unavailable." }, { status: 404 });
  }

  const userId = await getAuthenticatedUserId();
  if (!userId) return NextResponse.json({ error: "Sign in before exporting a video." }, { status: 401 });

  const sourceKey = request.headers.get("x-export-source-key");
  const sourcePrefix = `${getUserR2Prefix(userId)}source/`;
  if (!sourceKey || sourceKey.length > 1_000 || sourceKey.includes("..") ||
    !sourceKey.startsWith(sourcePrefix)) {
    return NextResponse.json({ error: "The video does not belong to this account." }, { status: 403 });
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_WEBM_BYTES) {
    return NextResponse.json({ error: "The rendered video is too large to finalize locally." }, { status: 413 });
  }
  if (!request.body) return NextResponse.json({ error: "The rendered video is empty." }, { status: 400 });

  const directory = await mkdtemp(join(tmpdir(), "editron-local-export-"));
  const inputPath = join(directory, "render.webm");
  const outputPath = join(directory, "export.mp4");
  let bytesWritten = 0;
  const sizeLimit = new Transform({
    transform(chunk: Buffer | string, _encoding, callback) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytesWritten += buffer.length;
      if (bytesWritten > MAX_WEBM_BYTES) {
        callback(new Error("The rendered video is too large to finalize locally."));
        return;
      }
      callback(null, buffer);
    },
  });

  try {
    const requestReader = request.body.getReader();
    await pipeline(
      Readable.from((async function* () {
        try {
          while (true) {
            const chunk = await requestReader.read();
            if (chunk.done) return;
            yield Buffer.from(chunk.value);
          }
        } finally {
          requestReader.releaseLock();
        }
      })()),
      sizeLimit,
      createWriteStream(inputPath, { flags: "wx" }),
    );
    if (bytesWritten === 0) {
      await rm(directory, { recursive: true, force: true });
      return NextResponse.json({ error: "The rendered video is empty." }, { status: 400 });
    }

    await transcodeToMp4(env.FFMPEG_PATH || "ffmpeg", inputPath, outputPath);
    const outputSize = (await stat(outputPath)).size;
    const output = createReadStream(outputPath);
    output.once("error", (error) => console.error("[Export] Could not stream local MP4:", error));
    output.once("close", () => {
      void rm(directory, { recursive: true, force: true }).catch((error) => {
        console.error("[Export] Could not clean local export files:", error);
      });
    });
    const responseBody = new ReadableStream<Uint8Array>({
      start(controller) {
        output.on("data", (chunk: Buffer | string) => {
          controller.enqueue(new Uint8Array(Buffer.from(chunk)));
        });
        output.once("end", () => controller.close());
        output.once("error", (error) => controller.error(error));
      },
      cancel() {
        output.destroy();
      },
    });
    return new Response(responseBody, {
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(outputSize),
        "Content-Disposition": 'attachment; filename="editron-captioned-video.mp4"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch((cleanupError) => {
      console.error("[Export] Could not clean local export files:", cleanupError);
    });
    if (error instanceof Error && error.message === "The rendered video is too large to finalize locally.") {
      return NextResponse.json({ error: error.message }, { status: 413 });
    }
    console.error("[Export] Could not finalize local video:", error);
    return NextResponse.json({ error: "Could not finalize the local export. Check that FFmpeg is installed." }, { status: 500 });
  }
}
