import { createHash, randomBytes } from "node:crypto";

/** A link token: 32 random bytes (256 bits) as base64url. It says nothing about its intake. */
export const newIntakeToken = () => randomBytes(32).toString("base64url");

/** What is stored for the lookup; the token itself is only kept sealed. */
export const hashIntakeToken = (token: string) => createHash("sha256").update(token).digest("hex");
