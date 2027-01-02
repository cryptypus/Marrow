import { describe, expect, it } from "vitest";

import {
  addLineComment,
  commentsForFile,
  removeLineComment,
  toggleLineCommentResolved,
  useLineComments,
} from "../../src/testing/comments";
import { coverageKey, parseLcov } from "../../src/testing/coverage";

describe("Coverage LCOV parser", () => {
  it("matches relative and absolute paths and ignores invalid line records", () => {
    expect(coverageKey("/work", "./src/a.ts")).toBe(coverageKey("/work", "/work/src/a.ts"));
    const report = parseLcov("SF:a.ts\nDA:0,0\nDA:2,\nDA:3,-1\nDA:4,0\nDA:5,1");
    expect(report.linesFound).toBe(2);
    expect(report.files[0]?.uncoveredLines).toEqual([4]);
  });

  it("parses file and summary line/branch coverage", () => {
    const lcov = `
TN:
SF:src/math.ts
DA:1,3
DA:2,3
DA:3,0
BRF:2
BRH:1
end_of_record
SF:src/util.ts
DA:1,1
DA:2,1
BRF:0
BRH:0
end_of_record
`;
    const summary = parseLcov(lcov);
    expect(summary.files).toHaveLength(2);
    expect(summary.files[0]).toMatchObject({
      file: "src/math.ts",
      linesHit: 2,
      linesFound: 3,
      uncoveredLines: [3],
      branchesHit: 1,
      branchesFound: 2,
    });
    expect(summary.linesHit).toBe(4);
    expect(summary.linesFound).toBe(5);
    expect(summary.linePercent).toBe(80);
    expect(summary.branchPercent).toBe(50);
  });
});

describe("Persistent line comments", () => {
  it("adds, resolves, filters, and deletes review comments", () => {
    useLineComments.setState({ comments: [] });
    const c1 = addLineComment("src/app.ts", 12, "Check null case");
    const c2 = addLineComment("src/other.ts", 4, "Rename helper");

    expect(commentsForFile("src/app.ts")).toHaveLength(1);
    expect(c1.resolved).toBe(false);

    toggleLineCommentResolved(c1.id);
    expect(commentsForFile("src/app.ts")[0]?.resolved).toBe(true);

    removeLineComment(c2.id);
    expect(useLineComments.getState().comments).toHaveLength(1);
  });
});
