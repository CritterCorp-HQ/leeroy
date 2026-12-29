/** Uploaded pictures (profile pictures, token identities): what is accepted. */
export const MAX_PICTURE_BYTES = 256 * 1024;

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** The content type by the file's signature, or `null` if it isn't a PNG, JPEG or WebP. */
export function imageType(bytes: Buffer) {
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
