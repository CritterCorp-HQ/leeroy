/** The picture of a token's identity (ADR 0118): an upload, a built-in icon, or initials. */
import { Avatar } from "@mantine/core";
import { IconRobot } from "@tabler/icons-react";
import { MemberAvatar } from "./member-avatar.tsx";

export interface Identity {
  name: string;
  icon: string | null;
  image?: string | null | undefined;
}

export function IdentityAvatar({ identity, size = 24 }: { identity: Identity; size?: number }) {
  const image = identity.image?.startsWith("/api/token-pictures/") ? identity.image : undefined;
  if (image)
    return <Avatar size={size} radius="xl" src={image} title={identity.name} alt={identity.name} />;
  if (identity.icon === "robot")
    return (
      <Avatar size={size} radius="xl" variant="light" title={identity.name}>
        <IconRobot size={size * 0.6} />
      </Avatar>
    );
  return <MemberAvatar member={{ name: identity.name }} size={size} />;
}
