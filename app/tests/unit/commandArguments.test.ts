import { expect, it } from "vitest";
import { checkArguments } from "../../src/commands/arguments";

it("validates path arrays, nested debug values, optional parameters and enumerations", () => {
  for (const [id, input] of [
    ["explorer.drop", { paths: ["a", null], folder: "b", copy: true }],
    ["marrow.files.openDropped", { paths: [] }],
    ["marrow.debug.setValue", { parent: 1, variable: { name: "foo", value: "1" } }],
    ["marrow.ui.toggle", { part: "constructor" }],
    ["marrow.browser.viewport", { viewport: "tv", group: "g", tab: "t" }],
    ["workbench.action.reopenWithEditor", { as: "unknown" }],
    ["workbench.action.openSettings", null],
    ["vscode.open", { path: "a", line: NaN }],
    ["vscode.open", undefined],
    ["workbench.action.files.save", {}],
  ] as const) {
    expect(() => checkArguments(id, input)).toThrow(id);
  }
  checkArguments("vscode.openFolder", undefined);
  checkArguments("marrow.plugins.applyAppearance", { id: null });
  checkArguments("explorer.drop", { paths: ["a"], folder: "b", copy: false });
  checkArguments("marrow.debug.setValue", {
    parent: 1,
    variable: { name: "x", value: "1", variablesReference: 0 },
  });
});
