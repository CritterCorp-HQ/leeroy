import { describe, expect, it } from "vitest";
import {
  isIntakeTokenShape,
  isPrivateAddress,
  slidingWindow,
  sourceOf,
  validateSubmission,
} from "./intake.ts";

const modes = { nameMode: "hidden", emailMode: "hidden" } as const;

describe("validateSubmission", () => {
  it("needs a title and trims it; the text is optional", () => {
    expect(validateSubmission(modes, { title: "  Heizung  " })).toEqual({
      ok: true,
      value: { title: "Heizung", text: "", name: null, email: null },
    });
    expect(validateSubmission(modes, { title: "   " })).toMatchObject({ ok: false });
    expect(validateSubmission(modes, {})).toMatchObject({ ok: false });
    expect(validateSubmission(modes, { title: "x".repeat(256) })).toMatchObject({ ok: false });
    expect(validateSubmission(modes, { title: "x".repeat(255) })).toMatchObject({ ok: true });
    expect(validateSubmission(modes, { title: "a", text: "x".repeat(10_001) })).toMatchObject({
      ok: false,
    });
    expect(validateSubmission(modes, { title: 5 })).toMatchObject({ ok: false });
  });

  it("ignores hidden fields, accepts optional ones empty and insists on required ones", () => {
    const input = { title: "t", name: "Max", email: "max@example.com" };
    expect(validateSubmission(modes, input)).toMatchObject({
      ok: true,
      value: { name: null, email: null },
    });
    expect(
      validateSubmission({ nameMode: "optional", emailMode: "optional" }, { title: "t" }),
    ).toMatchObject({ ok: true, value: { name: null, email: null } });
    expect(
      validateSubmission({ nameMode: "required", emailMode: "required" }, { title: "t" }),
    ).toMatchObject({ ok: false, errors: { name: "required", email: "required" } });
    expect(
      validateSubmission({ nameMode: "optional", emailMode: "optional" }, input),
    ).toMatchObject({ ok: true, value: { name: "Max", email: "max@example.com" } });
  });

  it("checks the e-mail format and the lengths", () => {
    const optional = { nameMode: "optional", emailMode: "optional" } as const;
    for (const email of ["nope", "a@b", "a b@c.de", `${"a".repeat(250)}@b.de`])
      expect(validateSubmission(optional, { title: "t", email }), email).toMatchObject({
        ok: false,
        errors: { email: "invalid_email" },
      });
    expect(validateSubmission(optional, { title: "t", name: "n".repeat(101) })).toMatchObject({
      ok: false,
      errors: { name: "max_100" },
    });
  });
});

describe("slidingWindow", () => {
  it("allows up to the limit inside the window and says when the next one may come", () => {
    const window = 15 * 60_000;
    expect(slidingWindow([0, 1, 2], 10, window, 3)).toMatchObject({
      allowed: false,
      retryAfterMs: window - 10,
    });
    expect(slidingWindow([0, 1, 2], 10, window, 4).allowed).toBe(true);
    expect(slidingWindow([0, 1, 2], window + 1, window, 3)).toMatchObject({
      allowed: true,
      kept: [2],
    });
  });
});

describe("sourceOf", () => {
  it("keeps IPv4 and cuts IPv6 to the /64 prefix", () => {
    expect(sourceOf("203.0.113.7")).toBe("203.0.113.7");
    expect(sourceOf("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(sourceOf("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(sourceOf("2001:db8:1:2:1::1")).toBe("2001:db8:1:2::/64");
    expect(sourceOf("2001:DB8:1:2::9")).toBe(sourceOf("2001:db8:1:2:ffff::1"));
    expect(sourceOf("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(sourceOf("::1")).toBe("0:0:0:0::/64");
  });
});

describe("isPrivateAddress / isIntakeTokenShape", () => {
  it("recognizes private, loopback and link-local addresses", () => {
    for (const a of ["10.0.0.1", "127.0.0.1", "172.17.0.2", "192.168.1.1", "::1", "fd00::1"])
      expect(isPrivateAddress(a), a).toBe(true);
    for (const a of ["8.8.8.8", "172.32.0.1", "2001:db8::1"])
      expect(isPrivateAddress(a), a).toBe(false);
  });
  it("only looks up plausible tokens", () => {
    expect(isIntakeTokenShape("abc_DEF-123")).toBe(true);
    expect(isIntakeTokenShape("")).toBe(false);
    expect(isIntakeTokenShape("a".repeat(201))).toBe(false);
    expect(isIntakeTokenShape("a b")).toBe(false);
    expect(isIntakeTokenShape("a/b")).toBe(false);
  });
});
