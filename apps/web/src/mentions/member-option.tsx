/** A member in the list of suggestions. */
import { Group, Text } from "@mantine/core";
import { MemberAvatar } from "../account/member-avatar.tsx";
import type { Member } from "./mention.tsx";

export const MemberOption = ({ member }: { member: Member }) => (
  <Group gap="xs" wrap="nowrap">
    <MemberAvatar member={member} size={20} />
    <Text size="sm" truncate style={{ flex: 1, minWidth: 0 }}>
      {member.name}
    </Text>
  </Group>
);
