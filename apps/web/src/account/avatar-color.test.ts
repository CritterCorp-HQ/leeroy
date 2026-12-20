import { expect, it } from "vitest";
import { avatarColor } from "./avatar-color.ts";

it("chooses a stable palette color for each account ID", () => {
  expect(avatarColor("account-1")).toBe("violet");
  expect(avatarColor("account-1")).toBe(avatarColor("account-1"));
  expect(avatarColor("account-2")).not.toBe(avatarColor("account-1"));
});
