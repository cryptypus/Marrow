import { expect, test } from "vitest";
import { destination } from "../../src/browser/destination";

test("addresses and searches use separate routes", () => {
  expect(destination(":3000", "Google")).toBe("http://localhost:3000/");
  expect(destination("example.com", "Bing")).toBe("https://example.com/");
  expect(destination("a & b", "DuckDuckGo")).toBe("https://duckduckgo.com/?q=a%20%26%20b");
  for (const raw of ["", "javascript:alert(1)", "file:///x", "https://a:b@example.com"]) {
    expect(destination(raw, "Google")).toBeUndefined();
  }
});
