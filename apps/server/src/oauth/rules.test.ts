import { describe, expect, it } from "vitest";
import { isAllowedRedirectUri, isOwnResource, redirectUriMatches } from "./rules.ts";

describe("redirect URIs", () => {
  it.each([
    "https://claude.ai/api/mcp/auth_callback",
    "http://localhost:3118/callback",
    "http://127.0.0.1/callback/abc",
    "http://[::1]:9000/cb",
    "cursor://anysphere.cursor-mcp/oauth/callback",
  ])("allows %s", (uri) => expect(isAllowedRedirectUri(uri)).toBe(true));

  it.each([
    "http://example.com/callback",
    "http://localhost.example.com/callback",
    "javascript:alert(1)",
    "data:text/html,x",
    "https://user:pw@example.com/cb",
    "https://example.com/cb#x",
    "/relative",
  ])("refuses %s", (uri) => expect(isAllowedRedirectUri(uri)).toBe(false));

  it("matches exactly, with any port on loopback only", () => {
    const registered = ["http://localhost/callback", "https://example.com/cb"];
    expect(redirectUriMatches(registered, "http://localhost:5555/callback")).toBe(true);
    expect(redirectUriMatches(registered, "http://localhost:5555/other")).toBe(false);
    expect(redirectUriMatches(registered, "http://127.0.0.1:5555/callback")).toBe(false);
    expect(redirectUriMatches(registered, "https://example.com:8443/cb")).toBe(false);
    expect(redirectUriMatches(registered, "https://example.com/cb?x=1")).toBe(false);
  });
});

describe("resources", () => {
  const origin = "https://leeroy.example.com";
  it("accepts the instance and its MCP addresses only", () => {
    expect(isOwnResource(origin, origin)).toBe(true);
    expect(isOwnResource(`${origin}/api/v1/mcp`, origin)).toBe(true);
    expect(isOwnResource(`${origin}/api/v1/mcp/00000000-0000-0000-0000-000000000000`, origin)).toBe(
      true,
    );
    expect(isOwnResource(`${origin}/api/v1/workspaces`, origin)).toBe(false);
    expect(isOwnResource("https://evil.example.com/api/v1/mcp", origin)).toBe(false);
  });
});
