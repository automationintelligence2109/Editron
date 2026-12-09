import { NextRequest, NextResponse } from "next/server";
import { isAllowedExternalBrollUrl } from "@/lib/export/types";
import { shouldUseLocalExport } from "@/lib/export/development-mode";
import { validateServerEnv } from "@/lib/env";
import { getAuthenticatedUserId } from "@/lib/server-auth";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const env = validateServerEnv();
  if (!shouldUseLocalExport(env)) {
    return NextResponse.json({ error: "Local export is unavailable." }, { status: 404 });
  }
  if (!await getAuthenticatedUserId()) {
    return NextResponse.json({ error: "Sign in before exporting a video." }, { status: 401 });
  }

  const urlValue = request.nextUrl.searchParams.get("url");
  if (!urlValue || urlValue.length > 2_000 || !isAllowedExternalBrollUrl(urlValue)) {
    return NextResponse.json({ error: "This B-roll URL is not supported." }, { status: 400 });
  }
  const range = request.headers.get("range");
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
    return NextResponse.json({ error: "Invalid byte range." }, { status: 416 });
  }

  try {
    let target = new URL(urlValue);
    let upstream: Response | null = null;
    for (let redirects = 0; redirects <= 3; redirects += 1) {
      upstream = await fetch(target, {
        headers: range ? { Range: range } : undefined,
        redirect: "manual",
        signal: request.signal,
      });
      if (![301, 302, 303, 307, 308].includes(upstream.status)) break;
      const location = upstream.headers.get("location");
      if (!location || redirects === 3) {
        return NextResponse.json({ error: "B-roll could not be loaded." }, { status: 502 });
      }
      target = new URL(location, target);
      if (!isAllowedExternalBrollUrl(target.href)) {
        return NextResponse.json({ error: "This B-roll redirect is not supported." }, { status: 400 });
      }
    }
    if (!upstream?.ok && upstream?.status !== 206) {
      return NextResponse.json({ error: "B-roll could not be loaded." }, { status: 502 });
    }
    if (!upstream.body) {
      return NextResponse.json({ error: "B-roll returned no media." }, { status: 502 });
    }

    const contentType = upstream.headers.get("content-type") ?? "application/octet-stream";
    const headers = new Headers({
      "Content-Type": /^(video|image)\//i.test(contentType) ? contentType : "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    const contentLength = upstream.headers.get("content-length");
    const contentRange = upstream.headers.get("content-range");
    if (contentLength) headers.set("Content-Length", contentLength);
    if (contentRange) headers.set("Content-Range", contentRange);
    return new Response(upstream.body, {
      status: upstream.status === 206 ? 206 : 200,
      headers,
    });
  } catch (error) {
    console.error("[Export] Could not proxy local B-roll:", error);
    return NextResponse.json({ error: "Could not load B-roll for the local export." }, { status: 502 });
  }
}
