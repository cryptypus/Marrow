import { isBrowserViewport } from "../browser/viewport";
import { isPart } from "../layout/parts";
import { VIEW_KINDS } from "../viewers/kinds";
import type { CommandArguments } from "./registry";

type Check = (value: unknown) => boolean;
const text: Check = (v) => typeof v === "string";
const path: Check = (v) => typeof v === "string" && v.length > 0 && !v.includes("\0");
const paths: Check = (v) => Array.isArray(v) && v.length > 0 && Array.from(v).every(path);
const integer: Check = (v) => Number.isSafeInteger(v);
const bool: Check = (v) => typeof v === "boolean";
const optional =
  (check: Check): Check =>
  (v) =>
    v === undefined || check(v);
const oneOf =
  (...values: string[]): Check =>
  (v) =>
    typeof v === "string" && values.includes(v);
const fields =
  (schema: Record<string, Check>): Check =>
  (v) => {
    if (typeof v !== "object" || !v || Array.isArray(v)) return false;
    return Object.entries(schema).every(([key, check]) =>
      check(Object.hasOwn(v, key) ? (v as Record<string, unknown>)[key] : undefined),
    );
  };
const url = optional(fields({ url: optional(text) }));
const plugin = fields({ id: path });
const checks = {
  "marrow.debug.toggleException": fields({ sessionId: integer, filter: text }),
  "explorer.newFile": optional(path),
  "explorer.newFolder": optional(path),
  "explorer.drop": fields({ paths, folder: path, copy: bool }),
  "marrow.files.openDropped": fields({ paths, group: optional(text) }),
  "marrow.architecture.calls": optional(fields({ path, line: integer, column: integer })),
  "marrow.agents.dismiss": text,
  "vscode.open": fields({
    path,
    line: optional(integer),
    column: optional(integer),
    preview: optional(bool),
    group: optional(text),
  }),
  "vscode.openFolder": optional(fields({ path: optional(path), newWindow: optional(bool) })),
  "vscode.diff": fields({ path, staged: bool }),
  "workbench.action.openSettings": optional(fields({ search: optional(text) })),
  "workbench.action.quickOpen": optional(fields({ text: optional(text) })),
  "workbench.action.findInFiles": optional(
    fields({ query: optional(text), include: optional(text), replace: optional(bool) }),
  ),
  "workbench.action.terminal.sendSequence": fields({ text }),
  "workbench.action.terminal.new": optional(
    fields({ cwd: optional(text), shell: optional(text), run: optional(text) }),
  ),
  "workbench.action.reopenWithEditor": optional(fields({ as: oneOf(...VIEW_KINDS) })),
  "marrow.ui.toggle": fields({ part: (v) => typeof v === "string" && isPart(v) }),
  "marrow.viewer.goTo": optional(fields({ page: integer })),
  "marrow.live.join": optional(fields({ project: optional(text), folder: optional(path) })),
  "marrow.ai.addFile": fields({ path }),
  "marrow.ai.addTerminal": fields({ terminal: integer, selected: optional(text) }),
  "marrow.files.copyPath": fields({ paths }),
  "marrow.files.copyRelativePath": fields({ paths }),
  "marrow.problem.copy": fields({ message: text }),
  "marrow.debug.editWatch": fields({ id: integer, text }),
  "marrow.debug.setValue": fields({
    parent: integer,
    variable: fields({
      name: text,
      value: text,
      type: optional(text),
      evaluateName: optional(text),
      variablesReference: integer,
    }),
  }),
  "marrow.breakpoint.edit": fields({
    what: oneOf("condition", "hits", "log"),
    path,
    line: integer,
  }),
  "marrow.setLanguage": optional(fields({ language: text })),
  "marrow.browser.open": url,
  "simpleBrowser.show": url,
  "marrow.browser.new": url,
  "marrow.browser.viewport": optional(
    fields({ viewport: isBrowserViewport, group: text, tab: text }),
  ),
  "marrow.plugins.open": plugin,
  "marrow.plugins.enable": plugin,
  "marrow.plugins.disable": plugin,
  "marrow.plugins.editSource": plugin,
  "marrow.plugins.resetSettings": plugin,
  "marrow.plugins.remove": plugin,
  "marrow.plugins.applyAppearance": fields({ id: (v) => v === null || path(v) }),
  "marrow.plugins.buttons": fields({ place: oneOf("toolbar", "statusBar") }),
} satisfies Record<keyof CommandArguments, Check>;

export function checkArguments(id: string, args: unknown, fromMenu = false) {
  const valid = Object.hasOwn(checks, id)
    ? checks[id as keyof CommandArguments](args)
    : fromMenu || args === undefined;
  if (!valid) throw new TypeError(`Invalid arguments for command "${id}".`);
}
