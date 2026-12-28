/** The list offered at the cursor while typing; the keyboard is handled where the text is. */
import { Paper, UnstyledButton } from "@mantine/core";
import type { ReactNode } from "react";
import classes from "./editor.module.css";

export function SuggestionList<T extends { id: string }>({
  id,
  label,
  items,
  active,
  position,
  onPick,
  children,
}: {
  id: string;
  label: string;
  items: T[];
  active: number;
  position: { top: number | string; left: number };
  onPick: (item: T) => void;
  children: (item: T) => ReactNode;
}) {
  return (
    <Paper
      id={id}
      withBorder
      shadow="sm"
      p={4}
      role="listbox"
      aria-label={label}
      className={classes.suggestions}
      style={position}
      // The focus stays in the text, also on touch.
      onMouseDown={(event) => event.preventDefault()}
    >
      {items.map((item, index) => (
        <UnstyledButton
          key={item.id}
          id={`${id}-${index}`}
          role="option"
          aria-selected={index === active}
          tabIndex={-1}
          className={classes.suggestion}
          onClick={() => onPick(item)}
          ref={(element) => {
            if (index === active) element?.scrollIntoView?.({ block: "nearest" });
          }}
        >
          {children(item)}
        </UnstyledButton>
      ))}
    </Paper>
  );
}
