const palette = ["blue", "violet", "grape", "pink", "indigo", "cyan", "teal", "green"] as const;

export function avatarColor(userId: string) {
  let hash = 0;
  for (const character of userId) {
    hash = Math.imul(hash, 31) + (character.codePointAt(0) ?? 0);
  }
  return palette[(hash >>> 0) % palette.length] ?? palette[0];
}
