import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import { userAvatars, users } from "../db/schema.ts";
import { jsonBody } from "../lib/validate.ts";
import { type authMiddleware, canSeeAccountPicture, type SessionEnv } from "./middleware.ts";

const MAX_BYTES = 256 * 1024;
const uploadBody = z.object({ image: z.base64() });
const tooLarge = { error: "avatar_too_large", message: "Profile pictures must be at most 256 KB." };
const notFound = { error: "not_found" as const };
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(pngSignature)) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (
    bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WEBP" &&
    ["VP8 ", "VP8L", "VP8X"].includes(bytes.toString("latin1", 12, 16))
  )
    return "image/webp";
  return null;
}

function avatarUrl(userId: string, updatedAt: Date) {
  return `/api/users/${encodeURIComponent(userId)}/avatar?v=${updatedAt.getTime()}`;
}

export function avatarRoutes({
  db,
  requireSession,
}: {
  db: Database;
  requireSession: ReturnType<typeof authMiddleware>["requireSession"];
}) {
  return new Hono<SessionEnv>()
    .get("/users/:userId/avatar", requireSession, async (c) => {
      const userId = c.req.param("userId");
      const viewerId = c.get("user").id;
      const [avatar] = await db
        .select()
        .from(userAvatars)
        .where(
          and(
            eq(userAvatars.userId, userId),
            canSeeAccountPicture(db, userAvatars.userId, viewerId),
          ),
        );
      const version = c.req.query("v");
      c.header("Vary", "Cookie");
      if (!avatar) {
        c.header("Cache-Control", "no-store");
        return c.json(notFound, 404);
      }
      return c.body(new Uint8Array(avatar.bytes), 200, {
        "Content-Type": avatar.contentType,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control":
          version === String(avatar.updatedAt.getTime())
            ? "private, max-age=31536000, immutable"
            : "private, no-cache",
      });
    })
    .put(
      "/account/avatar",
      requireSession,
      bodyLimit({ maxSize: 400 * 1024, onError: (c) => c.json(tooLarge, 413) }),
      jsonBody(uploadBody),
      async (c) => {
        const bytes = Buffer.from(c.req.valid("json").image, "base64");
        if (bytes.length > MAX_BYTES) return c.json(tooLarge, 413);
        const contentType = imageType(bytes);
        if (!contentType) {
          return c.json(
            {
              error: "invalid_avatar",
              message: "Use a PNG, JPEG or WebP image.",
            },
            400,
          );
        }
        const userId = c.get("user").id;
        const image = await db.transaction(async (tx) => {
          // Serialize replacements and removal with the account row lock.
          const [account] = await tx
            .select({ updatedAt: users.updatedAt })
            .from(users)
            .where(eq(users.id, userId))
            .for("update");
          const [previous] = await tx
            .select({ updatedAt: userAvatars.updatedAt })
            .from(userAvatars)
            .where(eq(userAvatars.userId, userId));
          const updatedAt = new Date(
            Math.max(
              Date.now(),
              (account?.updatedAt.getTime() ?? 0) + 1,
              (previous?.updatedAt.getTime() ?? 0) + 1,
            ),
          );
          await tx
            .insert(userAvatars)
            .values({ userId, contentType, bytes, updatedAt })
            .onConflictDoUpdate({
              target: userAvatars.userId,
              set: { contentType, bytes, updatedAt },
            });
          const image = avatarUrl(userId, updatedAt);
          await tx.update(users).set({ image, updatedAt }).where(eq(users.id, userId));
          return image;
        });
        return c.json({ image });
      },
    )
    .delete("/account/avatar", requireSession, async (c) => {
      const userId = c.get("user").id;
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({
            image: null,
            updatedAt: sql`greatest(clock_timestamp(), ${users.updatedAt} + interval '1 millisecond')`,
          })
          .where(eq(users.id, userId));
        await tx.delete(userAvatars).where(eq(userAvatars.userId, userId));
      });
      return c.body(null, 204);
    });
}
