import { describe, expect, it } from "vitest";

import {
  parseCargoTestOutput,
  parseGoTestJson,
  parsePytestOutput,
  parseVitestJson,
} from "../../src/testing/parsers";

describe("Test Explorer parsers", () => {
  it("parses Vitest JSON output with locations and failure messages", () => {
    const stdout = [
      "some preamble log",
      JSON.stringify({
        testResults: [
          {
            name: "tests/unit/sample.test.ts",
            assertionResults: [
              {
                fullName: "math adds numbers",
                status: "passed",
                duration: 4.2,
                location: { line: 10, column: 3 },
              },
              {
                fullName: "math divides by zero",
                status: "failed",
                duration: 12.7,
                failureMessages: ["AssertionError: expected NaN to be 0"],
                location: { line: 18, column: 3 },
              },
            ],
          },
        ],
      }),
    ].join("\n");

    const cases = parseVitestJson(stdout, "/repo/app");
    expect(cases).toHaveLength(2);
    expect(cases[0]).toMatchObject({
      name: "math adds numbers",
      status: "passed",
      line: 10,
      durationMs: 4,
    });
    expect(cases[1]).toMatchObject({
      name: "math divides by zero",
      status: "failed",
      line: 18,
      message: "AssertionError: expected NaN to be 0",
    });
  });

  it("parses Cargo test output including panic locations", () => {
    const stdout = `
running 3 tests
test alpha::passes ... ok
test beta::fails ... FAILED
test gamma::skipped ... ignored

failures:

---- beta::fails stdout ----
thread 'beta::fails' panicked at crates/host/src/lib.rs:42:9:
assertion \`left == right\` failed
  left: 1
 right: 2

failures:
    beta::fails
`;
    const cases = parseCargoTestOutput(stdout, "", "/repo");
    expect(cases).toHaveLength(3);
    expect(cases[0]?.status).toBe("passed");
    expect(cases[1]).toMatchObject({
      name: "beta::fails",
      status: "failed",
      line: 42,
    });
    expect(cases[1]?.file).toContain("crates/host/src/lib.rs");
    expect(cases[1]?.message).toContain("assertion");
    expect(cases[2]?.status).toBe("skipped");
  });

  it("parses pytest verbose output", () => {
    const stdout = `
tests/test_app.py::test_ok PASSED [ 50%]
tests/test_app.py::test_bad FAILED [100%]
`;
    const cases = parsePytestOutput(stdout, "", "/repo");
    expect(cases).toHaveLength(2);
    expect(cases[0]).toMatchObject({ status: "passed" });
    expect(cases[1]).toMatchObject({ status: "failed" });
  });

  it("parses go test -json events", () => {
    const stdout = [
      JSON.stringify({ Action: "run", Package: "example.com/app", Test: "TestAdd" }),
      JSON.stringify({ Action: "pass", Package: "example.com/app", Test: "TestAdd", Elapsed: 0.02 }),
      JSON.stringify({ Action: "run", Package: "example.com/app", Test: "TestSub" }),
      JSON.stringify({
        Action: "output",
        Package: "example.com/app",
        Test: "TestSub",
        Output: "    sub_test.go:12: got 3, want 4\n",
      }),
      JSON.stringify({ Action: "fail", Package: "example.com/app", Test: "TestSub", Elapsed: 0.05 }),
    ].join("\n");

    const cases = parseGoTestJson(stdout);
    expect(cases).toHaveLength(2);
    expect(cases[0]).toMatchObject({ name: "example.com/app/TestAdd", status: "passed", durationMs: 20 });
    expect(cases[1]).toMatchObject({
      name: "example.com/app/TestSub",
      status: "failed",
      durationMs: 50,
      message: "sub_test.go:12: got 3, want 4",
    });
  });
});
