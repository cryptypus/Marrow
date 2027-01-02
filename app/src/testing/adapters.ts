import { host, messageOf } from "../host/bridge";
import { isInside, join, relativeTo } from "../utils/paths";
import {
  parseCargoTestOutput,
  parseGoTestJson,
  parsePytestOutput,
  parseVitestJson,
} from "./parsers";
import type { TestCase, TestSuite } from "./types";

async function exists(path: string): Promise<boolean> {
  try {
    await host.stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readText(path: string): Promise<string | null> {
  try {
    const bytes = await host.read(path);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

async function detectVitestIn(dir: string, labelPrefix: string): Promise<TestSuite | null> {
  const pkgText = await readText(join(dir, "package.json"));
  if (!pkgText) return null;
  try {
    const pkg = JSON.parse(pkgText) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };
    const hasVitest =
      Boolean(pkg.devDependencies?.vitest) ||
      Boolean(pkg.dependencies?.vitest) ||
      Object.values(pkg.scripts ?? {}).some((s) => s.includes("vitest"));
    if (!hasVitest) return null;
    const hasPnpm = await exists(join(dir, "pnpm-lock.yaml"));
    return {
      id: `vitest:${dir}`,
      framework: "vitest",
      label: labelPrefix ? `Vitest (${labelPrefix})` : "Vitest",
      cwd: dir,
      program: hasPnpm ? "pnpm" : "npx",
      args: hasPnpm
        ? ["exec", "vitest", "run", "--reporter=json"]
        : ["vitest", "run", "--reporter=json"],
      cases: [],
      status: "idle",
      output: "",
    };
  } catch {
    return null;
  }
}

/** Discovers test suites in `root` and immediate sub-packages (such as `app/`). */
export async function detectTestSuites(root: string): Promise<TestSuite[]> {
  const suites: TestSuite[] = [];

  if (await exists(join(root, "Cargo.toml"))) {
    suites.push({
      id: `cargo:${root}`,
      framework: "cargo",
      label: "Cargo tests",
      cwd: root,
      program: "cargo",
      args: ["test"],
      cases: [],
      status: "idle",
      output: "",
    });
  }

  const rootVitest = await detectVitestIn(root, "");
  if (rootVitest) suites.push(rootVitest);

  if (await exists(join(root, "go.mod"))) {
    suites.push({
      id: `go:${root}`,
      framework: "go",
      label: "Go tests",
      cwd: root,
      program: "go",
      args: ["test", "-json", "./..."],
      cases: [],
      status: "idle",
      output: "",
    });
  }

  if (
    (await exists(join(root, "pytest.ini"))) ||
    (await exists(join(root, "pyproject.toml"))) ||
    (await exists(join(root, "requirements.txt")))
  ) {
    suites.push({
      id: `pytest:${root}`,
      framework: "pytest",
      label: "pytest",
      cwd: root,
      program: "pytest",
      args: ["-v", "--tb=short"],
      cases: [],
      status: "idle",
      output: "",
    });
  }

  // Check one-level subdirectories for monorepo JS/TS suites (e.g. `app/package.json`).
  try {
    const entries = await host.list(root);
    for (const [name, type] of entries) {
      if (type !== 2) continue; // directory
      if (
        name.startsWith(".") ||
        name === "node_modules" ||
        name === "target" ||
        name === "dist"
      ) {
        continue;
      }
      const sub = join(root, name);
      const subVitest = await detectVitestIn(sub, name);
      if (subVitest) suites.push(subVitest);
    }
  } catch {
    // Root listing failed; keep top-level suites discovered so far.
  }

  return suites;
}

/** Runs a discovered test suite (optionally filtered to a single file) and parses results. */
export async function executeTestSuite(
  suite: TestSuite,
  filterFile?: string,
): Promise<{
  cases: TestCase[];
  status: TestSuite["status"];
  durationMs: number;
  output: string;
  error?: string | undefined;
}> {
  const started = Date.now();
  const args = [...suite.args];
  if (filterFile && isInside(filterFile, suite.cwd)) {
    const rel = relativeTo(filterFile, suite.cwd);
    if (suite.framework === "vitest" || suite.framework === "pytest") {
      args.push(rel);
    }
  }

  try {
    const result = await host.run({
      program: suite.program,
      args,
      cwd: suite.cwd,
    });
    const durationMs = Date.now() - started;
    const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    let cases: TestCase[] = [];
    switch (suite.framework) {
      case "vitest":
        cases = parseVitestJson(result.stdout, suite.cwd);
        break;
      case "cargo":
        cases = parseCargoTestOutput(result.stdout, result.stderr, suite.cwd);
        break;
      case "pytest":
        cases = parsePytestOutput(result.stdout, result.stderr, suite.cwd);
        break;
      case "go":
        cases = parseGoTestJson(result.stdout);
        break;
    }
    const anyFailed = cases.some((c) => c.status === "failed") || result.code !== 0;
    return {
      cases,
      status: anyFailed ? "failed" : "passed",
      durationMs,
      output,
      error:
        result.code !== 0 && cases.length === 0
          ? `Exited with code ${result.code ?? "unknown"}`
          : undefined,
    };
  } catch (error) {
    return {
      cases: [],
      status: "failed",
      durationMs: Date.now() - started,
      output: "",
      error: messageOf(error),
    };
  }
}
