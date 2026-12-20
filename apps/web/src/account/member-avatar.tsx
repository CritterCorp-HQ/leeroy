import { Avatar } from "@mantine/core";
import { avatarColor } from "./avatar-color.ts";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

/** An unassigned placeholder has no ring or fill anywhere: just the quiet silhouette. */
export function MemberAvatar({
  member,
  size = 24,
}: {
  member:
    | { name: string; userId?: string | null | undefined; image?: string | null | undefined }
    | undefined;
  size?: number;
}) {
  if (!member)
    return (
      <Avatar
        size={size}
        radius="xl"
        variant="default"
        styles={{ placeholder: { border: "none", background: "transparent" } }}
      />
    );
  const image = member.image;
  const prefix = `/api/users/${encodeURIComponent(member.userId ?? "")}/avatar?v=`;
  const src =
    image?.startsWith(prefix) && /^\d+$/.test(image.slice(prefix.length)) ? image : undefined;
  return (
    <Avatar
      size={size}
      radius="xl"
      src={src ?? null}
      styles={{
        placeholder: {
          background: `var(--mantine-color-${avatarColor(member.userId ?? member.name)}-2)`,
          color: "var(--cc-ink)",
        },
      }}
      title={member.name}
    >
      {initials(member.name)}
    </Avatar>
  );
}
