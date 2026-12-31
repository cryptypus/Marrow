import { expect, it } from "vitest";

import { parseBranches, parseStatus } from "../../src/git/parse";

const NUL = "\0";

it("reads branch, staged and unstaged changes, renames and conflicts", () => {
  const hash = "0".repeat(40);
  const output = [
    "# branch.oid 1234567",
    "# branch.head main",
    "# branch.upstream origin/main",
    "# branch.ab +2 -1",
    `1 MM N... 100644 100644 100644 ${hash} ${hash} src/both sides.rs`,
    `2 R. N... 100644 100644 100644 ${hash} ${hash} R100 new.rs${NUL}old.rs`,
    `u UU N... 100644 100644 100644 100644 ${hash} ${hash} ${hash} fight.rs`,
    "? fresh.rs",
    "",
  ].join(NUL);
  const status = parseStatus(output);
  expect(status).toMatchObject({ branch: "main", upstream: "origin/main", ahead: 2, behind: 1 });
  const of = (path: string) => status.changes.filter((change) => change.path === path);
  expect(
    of("src/both sides.rs")
      .map(({ staged }) => staged)
      .toSorted(),
  ).toEqual([false, true]);
  expect(of("new.rs")).toMatchObject([{ kind: "renamed", from: "old.rs", staged: true }]);
  expect(of("fight.rs")[0]?.kind).toMatch(/conflict/);
  expect(of("fresh.rs")).toMatchObject([{ kind: "untracked", staged: false }]);
});

it("knows when no branch is checked out", () => {
  const status = parseStatus(["# branch.oid 12", "# branch.head (detached)", ""].join(NUL));
  expect(status.branch).toBeUndefined();
  expect(status.changes).toEqual([]);
});

it("lists branches without the remote's pointer to its main one", () => {
  const lines = [
    ["*", "refs/heads/main", "2 days ago", ""],
    [" ", "refs/remotes/origin/HEAD", "2 days ago", "refs/remotes/origin/main"],
    [" ", "refs/remotes/origin/fix/one", "3 days ago", ""],
  ];
  const branches = parseBranches(lines.map((line) => line.join(NUL)).join("\n"));
  expect(branches.map(({ name, current, remote }) => [name, current, remote])).toEqual([
    ["main", true, false],
    ["origin/fix/one", false, true],
  ]);
});
