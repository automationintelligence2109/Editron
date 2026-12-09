import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { projectSnapshotSchema, updateProjectSchema } from "@/lib/project-state";
import { createR2ReadUrl, getR2Client, getUserR2Prefix } from "@/lib/r2";
import { getAuthenticatedUserId } from "@/lib/server-auth";
import { projectStorageConfigurationError } from "@/lib/project-storage";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: RouteContext) {
  try {
    const userId = await getAuthenticatedUserId();
    if (!userId) {
      return NextResponse.json({ error: "Sign in to open this project." }, { status: 401 });
    }
    const configurationError = projectStorageConfigurationError();
    if (configurationError) return configurationError;

    const { id } = await params;
    const project = await db.project.findFirst({ where: { id, userId } });
    if (!project) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    let rawState: unknown;
    try {
      rawState = JSON.parse(project.state);
    } catch {
      return NextResponse.json({ error: "This project's saved data is invalid." }, { status: 500 });
    }

    const snapshot = projectSnapshotSchema.safeParse(rawState);
    if (!snapshot.success) {
      return NextResponse.json({ error: "This project's saved data is incompatible." }, { status: 500 });
    }

    const sourcePrefix = `${getUserR2Prefix(userId)}source/`;
    if (snapshot.data.originalSourceKey &&
      (!snapshot.data.originalSourceKey.startsWith(sourcePrefix) ||
        snapshot.data.originalSourceKey.includes(".."))) {
      return NextResponse.json({ error: "Saved original media does not belong to this account." }, { status: 500 });
    }

    const brollPrefix = `${getUserR2Prefix(userId)}broll/`;
    const brolls = await Promise.all(snapshot.data.brolls.map(async (clip) => {
      if (!clip.sourceKey) return clip;
      if (!clip.sourceKey.startsWith(brollPrefix) || clip.sourceKey.includes("..")) {
        throw new Error("Saved B-roll media does not belong to this account.");
      }
      if (clip.thumbnailKey &&
        (!clip.thumbnailKey.startsWith(brollPrefix) || clip.thumbnailKey.includes(".."))) {
        throw new Error("Saved B-roll thumbnail does not belong to this account.");
      }
      return {
        ...clip,
        previewUrl: await createR2ReadUrl(clip.sourceKey),
        thumbnail: clip.thumbnailKey
          ? await createR2ReadUrl(clip.thumbnailKey)
          : await createR2ReadUrl(clip.sourceKey),
      };
    }));

    return NextResponse.json({
      project: {
        id: project.id,
        name: project.name,
        createdAt: project.createdAt.getTime(),
        updatedAt: project.updatedAt.getTime(),
        sourceKey: project.sourceKey,
        snapshot: { ...snapshot.data, brolls },
      },
      videoUrl: await createR2ReadUrl(project.sourceKey),
      ...(snapshot.data.originalSourceKey
        ? { originalVideoUrl: await createR2ReadUrl(snapshot.data.originalSourceKey) }
        : {}),
    });
  } catch (error) {
    console.error("[Projects] Could not open project:", error);
    return NextResponse.json({ error: "Could not open this project." }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  try {
    const userId = await getAuthenticatedUserId();
    if (!userId) {
      return NextResponse.json({ error: "Sign in to save your project." }, { status: 401 });
    }
    const configurationError = projectStorageConfigurationError();
    if (configurationError) return configurationError;

    const { id } = await params;
    const payload = updateProjectSchema.safeParse(await request.json());
    if (!payload.success) {
      return NextResponse.json({ error: "Project data is invalid." }, { status: 400 });
    }

    const brollPrefix = `${getUserR2Prefix(userId)}broll/`;
    const brollKeys = payload.data.snapshot.brolls.flatMap((clip) =>
      [clip.sourceKey, clip.thumbnailKey].filter((key): key is string => Boolean(key)),
    );
    if (brollKeys.some((key) => !key.startsWith(brollPrefix) || key.includes(".."))) {
      return NextResponse.json({ error: "A B-roll file does not belong to this account." }, { status: 403 });
    }
    const sourcePrefix = `${getUserR2Prefix(userId)}source/`;
    if (payload.data.snapshot.originalSourceKey &&
      (!payload.data.snapshot.originalSourceKey.startsWith(sourcePrefix) ||
        payload.data.snapshot.originalSourceKey.includes(".."))) {
      return NextResponse.json({ error: "The original project media does not belong to this account." }, { status: 403 });
    }

    const project = await db.project.updateMany({
      where: { id, userId },
      data: {
        name: payload.data.name,
        state: JSON.stringify(payload.data.snapshot),
      },
    });
    if (project.count === 0) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[Projects] Could not update project:", error);
    return NextResponse.json({ error: "Could not save this project." }, { status: 500 });
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteContext) {
  try {
    const userId = await getAuthenticatedUserId();
    if (!userId) {
      return NextResponse.json({ error: "Sign in to delete this project." }, { status: 401 });
    }
    const configurationError = projectStorageConfigurationError();
    if (configurationError) return configurationError;

    const { id } = await params;
    const project = await db.project.findFirst({
      where: { id, userId },
      select: { id: true, sourceKey: true, state: true },
    });
    if (!project) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    const deleted = await db.project.deleteMany({ where: { id, userId } });
    if (deleted.count === 0) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    const userPrefix = getUserR2Prefix(userId);
    const canDeleteKey = (key: string) => key.startsWith(userPrefix) && !key.includes("..");
    const keysToDelete = new Set<string>();

    if (canDeleteKey(project.sourceKey)) {
      try {
        const [projectReferences, activeExports] = await Promise.all([
          db.project.count({ where: { id: { not: id }, userId, sourceKey: project.sourceKey } }),
          db.exportJob.count({
            where: {
              userId,
              sourceKey: project.sourceKey,
              status: { in: ["QUEUED", "PROCESSING"] },
            },
          }),
        ]);
        if (projectReferences === 0 && activeExports === 0) {
          keysToDelete.add(project.sourceKey);
        }
      } catch (error) {
        console.error("[Projects] Could not check source media references before cleanup:", error);
      }
    }

    try {
      const state: unknown = JSON.parse(project.state);
      const snapshot = projectSnapshotSchema.safeParse(state);
      if (snapshot.success) {
        const brollKeys = snapshot.data.brolls
          .filter((clip) => clip.source === "user")
          .flatMap((clip) => [clip.sourceKey, clip.thumbnailKey])
          .filter((key): key is string => typeof key === "string" && canDeleteKey(key));

        for (const key of new Set(brollKeys)) {
          try {
            const references = await db.project.count({
              where: { userId, state: { contains: key } },
            });
            if (references === 0) keysToDelete.add(key);
          } catch (error) {
            console.error("[Projects] Could not check B-roll references before cleanup:", error);
          }
        }

        const originalSourceKey = snapshot.data.originalSourceKey;
        if (originalSourceKey && canDeleteKey(originalSourceKey)) {
          try {
            const [projectReferences, activeExports] = await Promise.all([
              db.project.count({
                where: {
                  id: { not: id },
                  userId,
                  OR: [
                    { sourceKey: originalSourceKey },
                    { state: { contains: originalSourceKey } },
                  ],
                },
              }),
              db.exportJob.count({
                where: {
                  userId,
                  sourceKey: originalSourceKey,
                  status: { in: ["QUEUED", "PROCESSING"] },
                },
              }),
            ]);
            if (projectReferences === 0 && activeExports === 0) {
              keysToDelete.add(originalSourceKey);
            }
          } catch (error) {
            console.error("[Projects] Could not check original media references before cleanup:", error);
          }
        }
      }
    } catch (error) {
      console.error("[Projects] Could not parse project state for B-roll cleanup:", error);
    }

    for (const key of keysToDelete) {
      try {
        const r2 = getR2Client();
        await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
      } catch (error) {
        console.error("[Projects] Could not clean up project media:", error);
      }
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[Projects] Could not delete project:", error);
    return NextResponse.json({ error: "Could not delete this project." }, { status: 500 });
  }
}
