import { describe, expect, it } from "vitest";
import {
  githubTitle,
  type IssueState,
  issueStateOfGitHub,
  issueStateOfGroup,
  parseRepository,
  reconcileIssueState,
  shortenGitHubText,
} from "./github.ts";

describe("parseRepository", () => {
  it.each([
    ["acme/widgets", "acme/widgets"],
    [" https://github.com/acme/widgets.git/ ", "acme/widgets"],
    ["github.com/acme/wid.gets", "acme/wid.gets"],
  ])("reads %s", (input, expected) => expect(parseRepository(input)).toBe(expected));

  it.each(["acme", "acme/..", "https://gitlab.com/a/b", "a/b/c", "a b/c", "acme/w?x=1"])(
    "refuses %s",
    (input) => expect(parseRepository(input)).toBeNull(),
  );
});

describe("texts", () => {
  it("cuts long titles and texts", () => {
    expect([...githubTitle("😀".repeat(300))]).toHaveLength(255);
    expect(githubTitle("  a\n b ")).toBe("a b");
    expect(shortenGitHubText("x".repeat(100), "u", 20)).toBe(`${"x".repeat(12)}\n\n[…](u)`);
  });
});

describe("closing and reopening", () => {
  it("maps both sides to the same three states", () => {
    expect(issueStateOfGroup("started")).toBe("open");
    expect(issueStateOfGroup("cancelled")).toBe("not_planned");
    expect(issueStateOfGitHub("closed", "duplicate")).toBe("not_planned");
    expect(issueStateOfGitHub("closed", null)).toBe("completed");
  });

  const states: IssueState[] = ["open", "completed", "not_planned"];
  const all = states.flatMap((synced) =>
    states.flatMap((seen) =>
      states.flatMap((item) => states.map((issue) => ({ synced, seen, item, issue }))),
    ),
  );

  it("lets Leeroy win whenever it changed", () => {
    for (const s of all.filter((s) => s.item !== s.synced))
      expect(reconcileIssueState(s)).not.toBe("move_work_item");
  });

  it("settles after one step, so no change ever travels back", () => {
    for (const s of all) {
      const action = reconcileIssueState(s);
      const item = action === "move_work_item" ? s.issue : s.item;
      const issue = action === "close_or_reopen_issue" ? s.item : s.issue;
      expect(reconcileIssueState({ synced: item, seen: issue, item, issue })).toBe("nothing");
    }
  });
});
