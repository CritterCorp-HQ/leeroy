/**
 * How a token's identity is shown (ADR 0118): the name is the snapshot of the entry, the picture
 * is the token's current one.
 */
import { eq, inArray } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { apiTokenPictures, apiTokens } from "../db/schema.ts";

export interface PresentedIdentity {
  name: string;
  /** A built-in picture. */
  icon: string | null;
  /** An uploaded picture; only for signed-in people. */
  image?: string;
}

export const identityPictureUrl = (tokenId: string, updatedAt: Date) =>
  `/api/token-pictures/${tokenId}?v=${updatedAt.getTime()}`;

export async function identityResolver(
  db: Pick<Database, "select">,
  rows: readonly { apiTokenId: string | null; identityName: string | null }[],
  withImages: boolean,
) {
  const ids = [
    ...new Set(rows.flatMap((r) => (r.identityName && r.apiTokenId ? [r.apiTokenId] : []))),
  ];
  const found = ids.length
    ? await db
        .select({
          id: apiTokens.id,
          icon: apiTokens.identityIcon,
          pictureAt: apiTokenPictures.updatedAt,
        })
        .from(apiTokens)
        .leftJoin(apiTokenPictures, eq(apiTokenPictures.tokenId, apiTokens.id))
        .where(inArray(apiTokens.id, ids))
    : [];
  const tokens = new Map(found.map((t) => [t.id, t]));
  return (row: {
    apiTokenId: string | null;
    identityName: string | null;
  }): PresentedIdentity | null => {
    if (!row.identityName) return null;
    const token = row.apiTokenId ? tokens.get(row.apiTokenId) : undefined;
    return {
      name: row.identityName,
      icon: token?.icon ?? null,
      ...(withImages &&
        token?.pictureAt && { image: identityPictureUrl(token.id, token.pictureAt) }),
    };
  };
}
