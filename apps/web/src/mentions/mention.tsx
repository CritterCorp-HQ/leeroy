/** A mention as it is shown: the member's current name; yourself stands out (ADR 0116). */
import { Tooltip } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { meQuery } from "../session.ts";
import { useMembers } from "../structure/shared.tsx";
import classes from "./mention.module.css";

export interface Member {
  userId: string;
  name: string;
  image?: string | null | undefined;
}

export interface MentionLook {
  text: string;
  className: string;
  /** Why it is muted. */
  title: string | undefined;
}

/**
 * How a mention looks. `members` is undefined while they are loading: then the stored name shows,
 * not yet judged.
 */
export function mentionLook(
  userId: string,
  label: string,
  members: readonly Member[] | undefined,
  myId: string | undefined,
  notAMember: string,
): MentionLook {
  const member = members?.find((m) => m.userId === userId);
  const unknown = !!members && !member;
  const state = unknown ? classes.unknown : userId === myId ? classes.own : undefined;
  return {
    text: member ? `@${member.name}` : label,
    className: [classes.mention, state].filter(Boolean).join(" "),
    title: unknown ? notAMember : undefined,
  };
}

export function useMyId(): string | undefined {
  return useQuery(meQuery).data?.user.id;
}

/** For signed-in members of the workspace. */
export function Mention({ userId, label }: { userId: string; label: string }) {
  const { t } = useTranslation();
  const members = useMembers();
  const look = mentionLook(userId, label, members.data, useMyId(), t("mentions.notAMember"));
  const text = <span className={look.className}>{look.text}</span>;
  return look.title ? <Tooltip label={look.title}>{text}</Tooltip> : text;
}

/** Where nobody is signed in: that somebody is meant, not who. */
export function AnonymousMention() {
  const { t } = useTranslation();
  return <span className={classes.mention}>{t("mentions.anonymous")}</span>;
}
