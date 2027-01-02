import { join, pathKey } from "../utils/paths";

export function coverageKey(root: string, file: string) {
  const absolute = /^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(file);
  return pathKey(absolute ? file : join(root, file.replace(/^(\.\/)+/, "")));
}

export interface FileCoverage {
  file: string;
  linesHit: number;
  linesFound: number;
  branchesHit: number;
  branchesFound: number;
  uncoveredLines: number[];
}

export interface CoverageSummary {
  files: FileCoverage[];
  linesHit: number;
  linesFound: number;
  linePercent: number;
  branchesHit: number;
  branchesFound: number;
  branchPercent: number;
}

/** Parses standard LCOV coverage output (from Vitest, cargo-llvm-cov, pytest-cov, etc.). */
export function parseLcov(text: string): CoverageSummary {
  const files: FileCoverage[] = [];
  let current: FileCoverage | null = null;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      current = {
        file: line.slice(3).trim(),
        linesHit: 0,
        linesFound: 0,
        branchesHit: 0,
        branchesFound: 0,
        uncoveredLines: [],
      };
    } else if (current && line.startsWith("DA:")) {
      const [lineNumRaw, hitsRaw] = line.slice(3).split(",");
      const lineNum = Number(lineNumRaw);
      const hits = Number(hitsRaw);
      if (
        Number.isSafeInteger(lineNum) &&
        lineNum > 0 &&
        hitsRaw?.trim() &&
        Number.isSafeInteger(hits) &&
        hits >= 0
      ) {
        current.linesFound++;
        if (hits > 0) current.linesHit++;
        else current.uncoveredLines.push(lineNum);
      }
    } else if (current && line.startsWith("BRH:")) {
      const n = Number(line.slice(4));
      if (Number.isFinite(n)) current.branchesHit = n;
    } else if (current && line.startsWith("BRF:")) {
      const n = Number(line.slice(4));
      if (Number.isFinite(n)) current.branchesFound = n;
    } else if (line === "end_of_record" && current) {
      files.push(current);
      current = null;
    }
  }
  if (current) files.push(current);

  const linesHit = files.reduce((s, f) => s + f.linesHit, 0);
  const linesFound = files.reduce((s, f) => s + f.linesFound, 0);
  const branchesHit = files.reduce((s, f) => s + f.branchesHit, 0);
  const branchesFound = files.reduce((s, f) => s + f.branchesFound, 0);

  return {
    files,
    linesHit,
    linesFound,
    linePercent: linesFound > 0 ? Math.round((linesHit / linesFound) * 1000) / 10 : 100,
    branchesHit,
    branchesFound,
    branchPercent: branchesFound > 0 ? Math.round((branchesHit / branchesFound) * 1000) / 10 : 100,
  };
}
