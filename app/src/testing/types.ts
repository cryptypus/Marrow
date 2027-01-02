export type TestFramework = "vitest" | "cargo" | "pytest" | "go";

export type TestStatus = "idle" | "running" | "passed" | "failed" | "skipped";

export interface TestCase {
  id: string;
  name: string;
  file?: string | undefined;
  line?: number | undefined;
  status: TestStatus;
  durationMs?: number | undefined;
  message?: string | undefined;
}

export interface TestSuite {
  id: string;
  framework: TestFramework;
  label: string;
  cwd: string;
  program: string;
  args: string[];
  cases: TestCase[];
  status: TestStatus;
  durationMs?: number | undefined;
  output: string;
  error?: string | undefined;
}
