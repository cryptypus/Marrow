/** Hides the parts the user does not want, and offers that by a right click on them. */
import { Check } from "lucide-react";

import { runCommand } from "../commands/registry";
import {
  barOf,
  hidingRule,
  isPart,
  PART_NAMES,
  type Part,
  partsOf,
  withPart,
} from "../layout/parts";
import { changeSetting, setting, useSettings } from "../stores/settings";
import type { MenuEntry } from "./Menu";

export function startParts() {
  const sheet = new CSSStyleSheet();
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  let shown: string | undefined;
  const update = () => {
    const rule = hidingRule(setting("workbench.hiddenParts"));
    if (rule === shown) return;
    shown = rule;
    sheet.replaceSync(rule);
  };
  update();
  useSettings.subscribe(update);
}

export const togglePart = (part: Part) =>
  changeSetting("workbench.hiddenParts", withPart(setting("workbench.hiddenParts"), part));

/** All parts of the bar under the pointer, with a tick on those that show. */
export function partMenu(target: Element): MenuEntry[] {
  const name = target.closest<HTMLElement>("[data-part]")?.dataset["part"] ?? "";
  if (!isPart(name)) return [];
  const hidden = setting("workbench.hiddenParts");
  const [bar, ...parts] = partsOf(barOf(name));
  const toggle = (part: Part): MenuEntry => ({
    label: PART_NAMES[part],
    ...(hidden[part] === true ? {} : { icon: Check }),
    run: () => runCommand("marrow.ui.toggle", { part }),
  });
  return [
    ...(name === bar
      ? []
      : [
          {
            label: `Hide “${PART_NAMES[name]}”`,
            run: () => runCommand("marrow.ui.toggle", { part: name }),
          },
          "separator" as const,
        ]),
    ...parts.map(toggle),
    ...(parts.length > 0 ? (["separator"] as const) : []),
    toggle(bar!),
    "separator",
    ...((bar === "activity" || bar === "status") && parts.some((part) => hidden[part])
      ? [
          {
            label: `Reset ${PART_NAMES[bar]} items`,
            run: () => {
              const next = { ...setting("workbench.hiddenParts") };
              for (const part of parts) delete next[part];
              void changeSetting("workbench.hiddenParts", next);
            },
          },
        ]
      : []),
    {
      label: "Customize Layout…",
      command: "workbench.action.customizeLayout",
      run: () => runCommand("workbench.action.customizeLayout"),
    },
  ];
}
