import { describe, expect, it } from "vitest";

import {
  checkDatabaseQuery,
  displayEnvValue,
  formatEnvValue,
  parseEnvFile,
  removeEnvEntry,
  upsertEnvEntry,
} from "../../src/environment/projectEnv";
import { parseWorktreeList } from "../../src/environment/worktrees";

describe("Git worktrees", () => {
  it("parses git worktree list --porcelain output", () => {
    const output = [
      "worktree /repo/main",
      "HEAD abcdef1234567890",
      "branch refs/heads/main",
      "",
      "worktree /repo/feature-x",
      "HEAD 1234567890abcdef",
      "branch refs/heads/feat/x",
      "locked reason",
      "",
      "worktree /repo/detached",
      "HEAD 9999999999999999",
      "detached",
      "",
    ].join("\n");

    const list = parseWorktreeList(output);
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({
      path: "/repo/main",
      branch: "main",
      isLocked: false,
      isDetached: false,
    });
    expect(list[1]).toMatchObject({
      path: "/repo/feature-x",
      branch: "feat/x",
      isLocked: true,
    });
    expect(list[2]).toMatchObject({
      path: "/repo/detached",
      branch: null,
      isDetached: true,
    });
  });
});

describe("Project environments and read-only database guard", () => {
  it("parses .env files and masks secret values", () => {
    const entries = parseEnvFile(`
# comment
PORT=3000
export API_KEY="super-secret-value"
DATABASE_URL='postgres://localhost/app'
AUTH_TOKEN=tok_123
`);
    expect(entries).toHaveLength(4);
    expect(entries[0]).toEqual({ key: "PORT", value: "3000", isSecret: false });
    expect(displayEnvValue(entries[0]!)).toBe("3000");
    expect(entries[1]).toEqual({ key: "API_KEY", value: "super-secret-value", isSecret: true });
    expect(displayEnvValue(entries[1]!)).toBe("••••••••");
    expect(entries[3]?.isSecret).toBe(true);
  });

  it("enforces read-only defaults for database queries", () => {
    expect(checkDatabaseQuery("SELECT * FROM users LIMIT 10").allowed).toBe(true);
    expect(checkDatabaseQuery("WITH active AS (SELECT id FROM users) SELECT * FROM active").allowed).toBe(true);
    expect(checkDatabaseQuery("PRAGMA table_info(users)").allowed).toBe(true);

    expect(checkDatabaseQuery("DELETE FROM users").allowed).toBe(false);
    expect(checkDatabaseQuery("DROP TABLE users").allowed).toBe(false);
    expect(checkDatabaseQuery("SELECT 1; DROP TABLE users").allowed).toBe(false);
    expect(checkDatabaseQuery("PRAGMA journal_mode = WAL").allowed).toBe(false);
    expect(checkDatabaseQuery("WITH d AS (DELETE FROM users RETURNING *) SELECT * FROM d").allowed).toBe(false);

    // Explicit readWrite permission permits mutations
    expect(checkDatabaseQuery("DELETE FROM users WHERE id = 1", "readWrite").allowed).toBe(true);
  });

  it("updates, quotes, appends, and removes .env entries while preserving comments", () => {
    const initial = "# app settings\nPORT=3000\nexport API_KEY=\"old\"\n";
    expect(formatEnvValue("plain")).toBe("plain");
    expect(formatEnvValue("hello world")).toBe('"hello world"');
    expect(formatEnvValue('a"b')).toBe('"a\\"b"');

    const updated = upsertEnvEntry(initial, "API_KEY", "new #secret");
    expect(updated).toBe('# app settings\nPORT=3000\nexport API_KEY="new #secret"\n');

    const appended = upsertEnvEntry(updated, "APP_NAME", "Marrow IDE");
    expect(appended).toBe(
      '# app settings\nPORT=3000\nexport API_KEY="new #secret"\nAPP_NAME="Marrow IDE"\n',
    );

    expect(removeEnvEntry(appended, "API_KEY")).toBe(
      '# app settings\nPORT=3000\nAPP_NAME="Marrow IDE"\n',
    );
    expect(() => upsertEnvEntry(initial, "bad-key", "x")).toThrow(/Invalid environment variable/);
  });
});
