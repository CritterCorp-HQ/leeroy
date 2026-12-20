import { useState } from "react";

/** Follow the query value until the user edits, then keep the draft until it is saved. */
export function useFieldDraft(value: string) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === value) setDraft(null);
  return [draft ?? value, setDraft] as const;
}
