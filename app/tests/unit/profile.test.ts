import { describe, expect, it } from "vitest";

import {
  AVATAR_MAX_BYTES,
  isSafeAvatarDataUrl,
  normalizeUsername,
  validateDisplayName,
  validateUsername,
} from "../../src/live/profile";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("profile validation", () => {
  it("normalises and validates usernames across Tailscale", () => {
    expect(normalizeUsername("  @aditya.dev  ")).toBe("aditya.dev");
    expect(normalizeUsername("@@user_1-2")).toBe("user_1-2");
    expect(validateUsername("")).toBeUndefined();
    expect(validateUsername("@aditya_01.dev-x")).toBeUndefined();
    expect(validateUsername("has spaces")).toBeDefined();
    expect(validateUsername("bad/slash")).toBeDefined();
    expect(validateUsername("a".repeat(33))).toBeDefined();
  });

  it("validates display names", () => {
    expect(validateDisplayName("")).toBeUndefined();
    expect(validateDisplayName("Aditya")).toBeUndefined();
    expect(validateDisplayName("a".repeat(64))).toBeUndefined();
    expect(validateDisplayName("a".repeat(65))).toBeDefined();
    expect(validateDisplayName("🌿".repeat(64))).toBeUndefined();
    expect(validateDisplayName("🌿".repeat(65))).toBeDefined();
    expect(validateDisplayName("a\u0085b")).toBeDefined();
    expect(validateDisplayName("line1\nline2")).toBeDefined();
  });

  it("accepts only bounded PNG data URLs for avatars", () => {
    expect(isSafeAvatarDataUrl("")).toBe(true);
    expect(isSafeAvatarDataUrl(TINY_PNG)).toBe(true);
    expect(isSafeAvatarDataUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toBe(false);
    expect(isSafeAvatarDataUrl("https://example.com/pic.png")).toBe(false);
    expect(isSafeAvatarDataUrl("javascript:alert(1)")).toBe(false);
    const prefix = "data:image/png;base64,";
    const blocks = AVATAR_MAX_BYTES / 3;
    const largest = prefix + "AAAA".repeat(blocks);
    expect(isSafeAvatarDataUrl(largest)).toBe(true);
    expect(isSafeAvatarDataUrl(largest + "AAAA")).toBe(false);
  });
});
