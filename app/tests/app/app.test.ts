import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect } from "vitest";

import { it } from "./it.ts";
import { closeAll, launch } from "./launch";
import { open, project, removeProjects, run, state, textOf, until } from "./steps";

afterAll(async () => {
  await closeAll();
  await removeProjects();
});

describe.concurrent("the running app", () => {
  it("drags files and folders into nested Explorer folders", async () => {
    const root = project({
      "source/keep.txt": "keep",
      "target/inner/old.txt": "old",
      "note.txt": "note",
    });
    const app = await launch([root]);
    const { page } = app;
    const tree = page.getByRole("tree", { name: "Files" });
    const row = (name: string) => tree.locator("[data-row]", { hasText: name });
    await row("note.txt").hover();
    await page.mouse.down();
    await row("target").hover();
    await row("target").hover();
    await row("inner").waitFor({ timeout: 4000 });
    await row("inner").hover();
    await page.mouse.up();
    await until(() => existsSync(join(root, "target/inner/note.txt")), true);
    expect(existsSync(join(root, "note.txt"))).toBe(false);

    await page.keyboard.down("Control");
    await row("source").dragTo(row("inner"));
    await page.keyboard.up("Control");
    await until(() => existsSync(join(root, "target/inner/source/keep.txt")), true);
    expect(readFileSync(join(root, "source/keep.txt"), "utf8")).toBe("keep");
    await row("source").first().dragTo(row("target"));
    await until(() => existsSync(join(root, "target/source/keep.txt")), true);
    expect(existsSync(join(root, "source"))).toBe(false);
    await run(app, "marrow.undoFileOperation");
    await until(() => existsSync(join(root, "source/keep.txt")), true);
    expect(existsSync(join(root, "target/source"))).toBe(false);
    await row("target").dragTo(row("inner"));
    expect(existsSync(join(root, "target/inner/old.txt"))).toBe(true);
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("starts with the set-up page, and then the welcome page", async () => {
    const app = await launch();
    await app.page.getByRole("button", { name: "Skip" }).click();
    await app.page.getByRole("region", { name: "Start" }).waitFor();
    await until(() => readFileSync(join(app.dataDir, "state.json"), "utf8"), /"welcomed": true/);
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("walks through animated onboarding and saves theme, AI, and update choices", async () => {
    const app = await launch();
    await app.page.getByRole("button", { name: "Ayu mirage" }).click();
    await app.page.getByRole("button", { name: "Next" }).click();
    await app.page.getByRole("button", { name: "JetBrains" }).click();
    await app.page.getByRole("radio", { name: "On" }).click();
    await app.page.getByRole("button", { name: "Next" }).click();
    const automatic = app.page.getByRole("radio", { name: "Automatic" });
    expect(await automatic.getAttribute("aria-checked")).toBe("true");
    await app.page.getByRole("radio", { name: "Notify" }).click();
    await app.page.getByRole("button", { name: "Start Marrow" }).click();
    await app.page.getByRole("region", { name: "Start" }).waitFor();
    await until(() => readFileSync(join(app.dataDir, "state.json"), "utf8"), /"welcomed": true/);
    const saved = JSON.parse(readFileSync(join(app.dataDir, "settings.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(saved["workbench.colorTheme"]).toBe("mirage");
    expect(saved["marrow.keymap"]).toBe("jetbrains");
    expect(saved["ai.enabled"]).toBe(true);
    expect(saved["marrow.updates.mode"]).toBe("notify");
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("saves, brings back unsaved text after a crash, and notices other programs", async () => {
    const folder = project({ "a.txt": "one\n", "b.txt": "two\n" });
    const [a, b] = [join(folder, "a.txt"), join(folder, "b.txt")];
    const first = await launch([folder]);
    await open(first, a);
    await first.page.keyboard.type("zero ");
    await first.page.keyboard.press("Control+s");
    await until(() => readFileSync(a, "utf8"), "zero one\n");
    await open(first, b);
    await first.page.keyboard.type("unsaved ");
    await until(() => findBackup(first.dataDir), true);
    await first.kill();
    expect(readFileSync(b, "utf8")).toBe("two\n");

    const second = await launch([folder], first.dataDir);
    await until(() => textOf(second, "b.txt"), "unsaved two\n");
    writeFileSync(a, "from outside\n");
    await open(second, a);
    await until(() => textOf(second, "a.txt"), "from outside\n");
    writeFileSync(b, "also from outside\n");
    await until(
      async () => (await state(second)).documents.find(({ id }) => id.endsWith("b.txt"))?.conflict,
      true,
    );
    expect(await textOf(second, "b.txt")).toBe("unsaved two\n");
    expect(second.problems).toEqual([]);
    await second.close();
  });

  it("runs a shell and commits with Git", async () => {
    const folder = project({ "a.txt": "one\n" });
    const git = (...words: string[]) =>
      execFileSync("git", ["-C", folder, ...words], { encoding: "utf8", stdio: "pipe" }).trim();
    git("init", "--quiet");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    const app = await launch([folder]);
    await run(app, "workbench.action.terminal.new");
    await until(async () => (await state(app)).terminals.length, 1);
    await app.page.locator(".xterm-helper-textarea").first().focus();
    await app.page.keyboard.type("echo one-$(1+1)\r", { delay: 5 });
    const [terminal] = (await state(app)).terminals;
    await until(
      () => app.page.evaluate((id) => window.marrow.terminal(id), terminal?.id ?? 0),
      /one-(?:2|\$)/,
    );

    await run(app, "workbench.view.scm");
    await until(() => app.page.getByRole("treeitem", { name: /a\.txt/ }).count(), 1);
    await run(app, "git.stageAll");
    await until(() => git("diff", "--cached", "--name-only"), "a.txt");
    await app.page.getByLabel("Commit message").fill("First");
    await app.page.keyboard.press("Control+Enter");
    await until(() => existsSync(join(folder, ".git/refs/heads")), true);
    await until(() => {
      try {
        return git("log", "-1", "--format=%s");
      } catch {
        return "";
      }
    }, "First");

    // Turned off, nothing of Git is left on the screen, and the repository stays as it is.
    writeFileSync(join(folder, "a.txt"), "two\n");
    await until(() => app.page.getByRole("treeitem", { name: /a\.txt/ }).count(), 1);
    await open(app, join(folder, "a.txt"));
    const marks = () => app.page.locator(".git-mark").count();
    await until(marks, 1);
    await app.page.getByRole("button", { name: "Turn source control off" }).click();
    await app.page.getByText("Source control is off.").waitFor();
    await until(marks, 0);
    expect(existsSync(join(folder, ".git"))).toBe(true);
    await app.page.getByRole("button", { name: "Turn on", exact: true }).click();
    await until(() => app.page.getByRole("treeitem", { name: /a\.txt/ }).count(), 1);
    await until(marks, 1);
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("works with a language server", async () => {
    const folder = project({ "main.fake": "thing\nugly bad\n", "other.fake": "first\nthing\n" });
    const data = mkdtempSync(join(tmpdir(), "marrow-test-"));
    const server = {
      command: process.execPath,
      args: [join(import.meta.dirname, "fake-server.mjs")],
      languages: ["plaintext"],
    };
    writeFileSync(
      join(data, "settings.json"),
      JSON.stringify({ "marrow.languageServers": { fake: server } }),
    );
    const app = await launch([folder], data);
    const main = join(folder, "main.fake");
    await open(app, main);
    await app.page.getByRole("button", { name: "Trust this folder" }).click();
    await until(
      async () => (await state(app)).problems.map(({ message }) => message),
      ["This is bad"],
    );

    await run(app, "workbench.action.showAllSymbols");
    await app.page.getByRole("combobox").fill("#otherThing");
    await app.page.getByRole("option", { name: /otherThing/ }).click();
    await until(async () => (await state(app)).activeFile, join(folder, "other.fake"));

    await open(app, main, { line: 1, column: 2 });
    await run(app, "marrow.architecture.calls");
    await app.page.getByRole("heading", { name: "Call Hierarchy", exact: true }).waitFor();
    await app.page.getByText("2 sites", { exact: true }).waitFor();
    await app.page.getByRole("button", { name: "Open call site main.fake:2:2" }).click();
    const cursor = async () => {
      const { activeFile, selections } = await state(app);
      return [activeFile, selections[0]?.positionLineNumber, selections[0]?.positionColumn];
    };
    await until(cursor, [main, 2, 2]);
    const at = { path: main, line: 1, column: 2 };
    await run(app, "marrow.architecture.calls", at);
    await app.page.getByRole("button", { name: "Open call site other.fake:2:3" }).click();
    await until(cursor, [join(folder, "other.fake"), 2, 3]);
    await run(app, "marrow.architecture.calls", at);
    await app.page.getByRole("button", { name: /^caller / }).click();
    await until(async () => (await state(app)).activeFile, join(folder, "other.fake"));

    await open(app, main, { line: 1, column: 2 });
    await app.page.keyboard.press("F12");
    await until(async () => (await state(app)).activeFile, join(folder, "other.fake"));

    await open(app, main, { line: 1, column: 2 });
    const other = join(folder, "other.fake");
    const version = (await state(app)).documents.find(
      ({ input }) => input.type === "file" && input.path === other,
    )?.version;
    expect(version).toBeDefined();
    await app.page.keyboard.press("F2");
    // The old name is selected in the box, so typing replaces it.
    await app.page.waitForFunction(() => document.activeElement?.matches(".rename-input"));
    await app.page.keyboard.type("renamed");
    await app.page.keyboard.press("Enter");
    await until(() => textOf(app, "main.fake"), "renamed\nugly bad\n");
    expect(await textOf(app, "other.fake")).toBe("first\nrenamed\n");
    const { edits } = await state(app);
    expect(edits.at(-1)).toMatchObject({ author: "language-server" });
    expect(edits.at(-1)?.paths).toHaveLength(2);
    await app.page.evaluate((id) => window.marrow.undo(id), edits.at(-1)?.id ?? 0);
    await until(() => textOf(app, "other.fake"), "first\nthing\n");
    const range = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 6 };
    await expect(
      app.page.evaluate(
        ({ changes, versions }) =>
          window.marrow.edit("language-server", changes, { label: "Stale edit", versions }),
        {
          changes: [main, other].map((path) => ({ path, range, text: "stale" })),
          versions: { [other]: version ?? -1 },
        },
      ),
    ).rejects.toThrow("changed in the meantime");
    expect(await textOf(app, "main.fake")).toBe("thing\nugly bad\n");
    expect(await textOf(app, "other.fake")).toBe("first\nthing\n");

    // A server that crashes comes back, and with it what it knows.
    await app.page.keyboard.press("Control+Home");
    await app.page.keyboard.type("☠");
    await until(async () => (await state(app)).problems.length, 0);
    await until(async () => (await state(app)).problems.length, 1);
    await app.page.keyboard.press("Control+z");
    await until(() => textOf(app, "main.fake"), "thing\nugly bad\n");

    await run(app, "editor.action.formatDocument");
    await until(() => textOf(app, "main.fake"), "thing\nneat bad\n");
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("inspects static imports and follows disk changes with AI off", async () => {
    const folder = project({
      "main.ts":
        "// A saved source file.\nimport './thing';\nimport value from 'sample-package';\n",
      "thing.ts": "export {};\n",
      "example.py": "import helper as h\n",
      "helper.py": "value = 42\n",
      "notes.txt": "plain text\n",
    });
    const data = mkdtempSync(join(tmpdir(), "marrow-test-"));
    writeFileSync(
      join(data, "settings.json"),
      JSON.stringify({ "ai.enabled": false, "marrow.languageServers": { typescript: false } }),
    );
    const main = join(folder, "main.ts");
    const app = await launch([folder], data);
    await open(app, main);
    await run(app, "marrow.architecture.imports");
    await app.page.getByRole("heading", { name: "Imports", exact: true }).waitFor();
    await app.page.getByText("Bare specifier", { exact: true }).waitFor();
    await app.page.getByRole("button", { name: "./thing Import · 2:8" }).click();
    await until(async () => (await state(app)).selections[0]?.positionLineNumber, 2);
    await run(app, "marrow.architecture.imports");
    await app.page.getByRole("button", { name: "thing.ts", exact: true }).click();
    await until(async () => (await state(app)).activeFile, join(folder, "thing.ts"));

    await open(app, main);
    await run(app, "marrow.architecture.imports");
    renameSync(join(folder, "thing.ts"), join(folder, "moved.ts"));
    writeFileSync(main, "import './moved';\n");
    await app.page.getByRole("button", { name: "moved.ts", exact: true }).waitFor();
    expect(await app.page.getByRole("button", { name: "thing.ts", exact: true }).count()).toBe(0);

    await open(app, join(folder, "example.py"));
    await run(app, "marrow.architecture.imports");
    await app.page.getByRole("button", { name: "helper.py", exact: true }).click();
    await until(async () => (await state(app)).activeFile, join(folder, "helper.py"));

    await open(app, join(folder, "notes.txt"));
    await run(app, "marrow.architecture.imports");
    await app.page
      .getByText("Import inspection supports JavaScript, TypeScript and Python files.")
      .waitFor();
  });

  it("shows pictures, sound, PDFs and bytes", async () => {
    const folder = project({
      "a b#1.svg": drawing(40),
      "two.pdf": pdf("First", "Second"),
      "notes.md": "# Notes\n",
    });
    writeFileSync(join(folder, "tone.wav"), wav());
    writeFileSync(join(folder, "thing.bin"), Buffer.from([0x4d, 0x5a, 0, 1, 2, 3]));
    const app = await launch([folder]);
    const facts = async () => (await state(app)).viewer;
    const show = (name: string) => run(app, "vscode.open", { path: join(folder, name) });

    await open(app, join(folder, "a b#1.svg"));
    await run(app, "workbench.action.reopenWithEditor", { as: "image" });
    await until(facts, ["40 × 20", "100%", "64 bytes"]);
    await app.page.locator("[data-viewer]").focus();
    await app.page.keyboard.press("Control+=");
    await until(facts, ["40 × 20", "150%", "64 bytes"]);
    writeFileSync(join(folder, "a b#1.svg"), drawing(60));
    await until(facts, ["60 × 20", "150%", "64 bytes"]);

    await open(app, join(folder, "notes.md"));
    await run(app, "markdown.showPreviewToSide");
    const heading = app.page.locator(".markdown h1");
    await until(() => heading.textContent(), "Notes");
    await app.page.locator('[data-group="1"] .monaco-editor').click();
    await app.page.keyboard.press("Control+Home");
    await app.page.keyboard.type("# New\n");
    await until(() => heading.first().textContent(), "New");
    await app.page.keyboard.press("Control+z");

    await show("tone.wav");
    await until(facts, ["0:01", "7.86 KB"]);

    await show("two.pdf");
    await app.page.locator(".textLayer", { hasText: "First" }).waitFor();
    await run(app, "marrow.viewer.goTo", { page: 2 });
    await app.page.getByRole("button", { name: "2 of 2" }).waitFor();
    await app.page.locator('[data-viewer="pdf"]').focus();
    await app.page.keyboard.press("Control+f");
    await app.page.getByLabel("Find in the PDF").fill("first");
    await app.page.getByText("1 of 1").waitFor();

    await show("thing.bin");
    await app.page.getByText("4D 5A 00 01 02 03").waitFor();
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("splits terminals into multiple panes, creates sub-terminals, and shows Phase 2 views", async () => {
    const folder = project({
      "Cargo.toml": '[package]\nname = "demo"\nversion = "0.1.0"\nrust-version = "1.88"\n',
      "main.rs": "fn main() {}\n",
    });
    const app = await launch([folder]);

    // Open a terminal, split twice -> 3 panes visible side-by-side at once
    await run(app, "workbench.action.terminal.new");
    await until(async () => (await state(app)).terminals.length, 1);
    await app.page.getByRole("button", { name: "Split terminal" }).click();
    await until(async () => (await state(app)).terminalTabs[0]?.panes.length, 2);
    await app.page.getByRole("button", { name: "Split terminal" }).click();
    await until(async () => (await state(app)).terminalTabs[0]?.panes.length, 3);
    expect(await app.page.locator("[data-terminal-pane]").count()).toBe(3);

    // Refreshing keeps the shells and gives them back their full size
    await app.page.getByRole("button", { name: "Refresh terminal" }).click();
    await until(async () => (await state(app)).terminals.length, 3);

    // Create a nested sub-terminal -> appears in the terminal tree
    await run(app, "marrow.terminal.newSubTerminal");
    await until(async () => (await state(app)).terminals.length, 4);
    await app.page.getByRole("tree", { name: "Terminals" }).waitFor();

    // The live projects, the toolchains and the backups
    await run(app, "marrow.view.live");
    await app.page.locator('[data-view="live"]').waitFor();

    await run(app, "marrow.view.compilers");
    await until(
      async () => (await state(app)).compilers?.detected.some((d) => d.id === "rust"),
      true,
    );

    await run(app, "marrow.view.backups");
    await run(app, "marrow.backups.createSnapshot");
    await until(async () => (await state(app)).backups.snapshotCount, 1);

    expect(app.problems).toEqual([]);
    await app.close();
  });
});

/** A PDF with one line of text on each page. */
function pdf(...lines: string[]): string {
  const pages = lines.map((_, index) => 4 + index * 2);
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Count ${lines.length}/Kids[${pages.map((page) => `${page} 0 R`).join(" ")}]>>`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    ...lines.flatMap((line, index) => {
      const drawing = `BT /F1 24 Tf 40 200 Td (${line}) Tj ET`;
      return [
        `<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 300]/Contents ${5 + index * 2} 0 R/Resources<</Font<</F1 3 0 R>>>>>>`,
        `<</Length ${drawing.length}>>stream\n${drawing}\nendstream`,
      ];
    }),
  ];
  let text = "%PDF-1.4\n";
  const places = objects.map((object, index) => {
    const place = text.length;
    text += `${index + 1} 0 obj${object}endobj\n`;
    return `${String(place).padStart(10, "0")} 00000 n \n`;
  });
  const size = objects.length + 1;
  return `${text}xref\n0 ${size}\n0000000000 65535 f \n${places.join("")}trailer<</Size ${size}/Root 1 0 R>>\nstartxref\n${text.length}\n%%EOF`;
}

/** One second of silence. */
function wav(): Buffer {
  const head = Buffer.from(
    "RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x40\x1f\0\0\x01\0\x08\0data\0\0\0\0",
    "latin1",
  );
  head.writeUInt32LE(8036, 4);
  head.writeUInt32LE(8000, 40);
  return Buffer.concat([head, Buffer.alloc(8000, 128)]);
}

const drawing = (width: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20"/>`;

function findBackup(dataDir: string): boolean {
  const found = execFileSync("where", ["/r", dataDir, "*.json"], { encoding: "utf8" });
  return found.split("\n").some((line) => line.includes("\\backups\\"));
}

beforeAll(() => {
  if (process.platform !== "win32") throw new Error("Only WebView2 can be driven like this.");
  mkdirSync(tmpdir(), { recursive: true });
});
