/** The member list for the Markdown source: it inserts the stored syntax (ADR 0116). */
import { isInCode, mentionMarkdown, nameMatches } from "@leeroy/core";
import { Box, Textarea, type TextareaProps } from "@mantine/core";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MemberOption } from "../mentions/member-option.tsx";
import { useMembers } from "../structure/shared.tsx";
import { SuggestionList } from "./suggestion-list.tsx";
import { findMentionTrigger, type Trigger } from "./triggers.ts";

interface Open extends Trigger {
  end: number;
}

function triggerAt(text: string, cursor: number): Open | null {
  const line = text.slice(0, cursor).lastIndexOf("\n") + 1;
  const found = findMentionTrigger(text.slice(line, cursor));
  if (!found || isInCode(text, cursor)) return null;
  return { start: line + found.start, query: found.query, end: cursor };
}

export function SourceWithMentions({
  value,
  onChange,
  ...props
}: Omit<TextareaProps, "value" | "onChange"> & {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const members = useMembers();
  const field = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [active, setActive] = useState(0);
  // Where the list was closed for good: by Escape or by picking.
  const dismissed = useRef<number | null>(null);
  // Where the cursor goes once an inserted mention is in the field.
  const cursor = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (cursor.current === null) return;
    field.current?.setSelectionRange(cursor.current, cursor.current);
    cursor.current = null;
  });

  const items = open
    ? (members.data ?? [])
        .filter((m) => nameMatches(m.name, open.query))
        .map((m) => ({ ...m, id: m.userId }))
    : [];
  const listed = items.length > 0;
  const index = Math.min(active, items.length - 1);

  /** `typed` opens the list; moving the cursor only follows or closes it. */
  const look = (element: HTMLTextAreaElement, typed: boolean) => {
    const at = element.selectionStart;
    const found = at === element.selectionEnd ? triggerAt(element.value, at) : null;
    if (!found) dismissed.current = null;
    else if (found.start === dismissed.current) return;
    setOpen((old) => (found && (typed || old?.start === found.start) ? found : null));
    if (typed) setActive(0);
  };
  const close = () => {
    dismissed.current = open?.start ?? null;
    setOpen(null);
  };
  const pick = (member: { userId: string; name: string }) => {
    if (!open) return;
    const mention = mentionMarkdown(member.name, member.userId);
    cursor.current = open.start + mention.length;
    close();
    onChange(value.slice(0, open.start) + mention + value.slice(open.end));
    field.current?.focus();
  };

  return (
    <Box pos="relative">
      <Textarea
        {...props}
        ref={field}
        value={value}
        {...(listed && {
          "aria-controls": listId,
          "aria-activedescendant": `${listId}-${index}`,
          // Escape closes the list, not a surrounding dialog.
          "data-mantine-stop-propagation": true,
        })}
        onChange={(event) => {
          onChange(event.currentTarget.value);
          look(event.currentTarget, true);
        }}
        onSelect={(event) => look(event.currentTarget, false)}
        onBlur={() => setOpen(null)}
        onKeyDown={(event) => {
          if (!listed || event.metaKey || event.ctrlKey || event.altKey) return;
          if (event.nativeEvent.isComposing) return;
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          const item = items[index];
          if (step) setActive((index + step + items.length) % items.length);
          else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && item)
            pick(item);
          else if (event.key === "Escape") close();
          else return;
          event.preventDefault();
          event.stopPropagation();
        }}
      />
      {listed && (
        <SuggestionList
          id={listId}
          label={t("mentions.suggestions")}
          items={items}
          active={index}
          position={{ top: "100%", left: 0 }}
          onPick={pick}
        >
          {(member) => <MemberOption member={member} />}
        </SuggestionList>
      )}
    </Box>
  );
}
