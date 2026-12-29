/** A chosen file as a square 256 px WebP, base64 without the data URL prefix. */
export async function encodePicture(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    const side = Math.min(bitmap.width, bitmap.height);
    context.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      256,
      256,
    );
    const data = canvas.toDataURL("image/webp", 0.88);
    const prefix = "data:image/webp;base64,";
    if (!data.startsWith(prefix)) throw new Error("WebP encoding unavailable");
    return data.slice(prefix.length);
  } finally {
    bitmap.close();
  }
}
