import { Check } from "lucide-react";
import { type ReactNode, useState } from "react";

import { runCommand } from "../commands/registry";
import { codeFont } from "../editors/options";
import { type SettingKey, SETTINGS, type Settings } from "../settings/schema";
import { useEditors } from "../stores/editors";
import { run } from "../stores/notifications";
import { finishWelcome } from "../stores/session";
import { changeSetting, useSetting, useSettings } from "../stores/settings";

const FONTS = [
  "",
  "Cascadia Code",
  "Consolas",
  "Menlo",
  "SF Mono",
  "Fira Code",
  "DejaVu Sans Mono",
];

/** Fonts that are installed. A font that is not would silently look like another. */
function installed(name: string): boolean {
  const canvas = document.createElement("canvas").getContext("2d");
  if (!canvas) return false;
  const width = (font: string) => {
    canvas.font = `40px ${font}`;
    return canvas.measureText("mmmmiiiiWW0Oil").width;
  };
  return ["monospace", "serif"].every((other) => width(`"${name}", ${other}`) !== width(other));
}

const SAMPLE = `fn main() {
    let words = ["bone", "marrow"];
    for (index, word) in words.iter().enumerate() {
        println!("{index}: {word}"); // 0O 1lI => != >=
    }
}`;

/** The first run: looks, font, shortcuts, and a project. Every step can be left as it is. */
export function SetUp() {
  const settings = useSettings((state) => state.values);
  const [fonts] = useState(() => FONTS.filter((font) => font === "" || installed(font)));
  const font = useSetting("editor.fontFamily");
  const size = useSetting("editor.fontSize");

  const finish = (command?: string) =>
    run(async () => {
      await finishWelcome();
      const editors = useEditors.getState();
      editors.open({ type: "welcome" });
      editors.close({ type: "setup" });
      if (command) runCommand(command);
    });

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-8 px-10 pt-[8vh] pb-10">
        <header className="flex items-center">
          <h1 className="text-lg font-semibold">Set up Marrow</h1>
          <button
            type="button"
            className="ml-auto text-secondary hover:text-primary"
            onClick={() => finish()}
          >
            Skip
          </button>
        </header>
        <Step title="Theme">
          <Choices name="workbench.colorTheme" />
        </Step>
        <Step title="Code font">
          <div className="flex flex-wrap gap-2">
            {fonts.map((name) => (
              <Choice
                key={name}
                label={name || "JetBrains Mono"}
                chosen={font === (name && `"${name}"`)}
                onChoose={() => void changeSetting("editor.fontFamily", name && `"${name}"`)}
              />
            ))}
            <label className="ml-auto flex items-center gap-2 text-secondary">
              Size
              <input
                type="number"
                min={8}
                max={32}
                className="field w-16"
                value={size}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (next >= 6 && next <= 60) void changeSetting("editor.fontSize", next);
                }}
              />
            </label>
          </div>
          <pre
            className="mt-3 overflow-hidden rounded-[3px] border border-border bg-background p-3"
            style={{ fontFamily: codeFont(settings), fontSize: size, lineHeight: 1.5 }}
          >
            {SAMPLE}
          </pre>
        </Step>
        <Step title="Shortcuts">
          <Choices name="marrow.keymap" />
        </Step>
        <Step title="Project">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="button button-primary"
              onClick={() => finish("vscode.openFolder")}
            >
              Open folder
            </button>
            <button type="button" className="button" onClick={() => finish("git.clone")}>
              Clone a repository
            </button>
            <button type="button" className="button" onClick={() => finish()}>
              Later
            </button>
          </div>
        </Step>
      </div>
    </div>
  );
}

function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="pb-2 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** One button for each value of a setting. */
function Choices<K extends SettingKey>({ name }: { name: K }) {
  const value = useSetting(name);
  const definition = SETTINGS[name];
  if (definition.type !== "choice") return null;
  return (
    <div className="flex flex-wrap gap-2">
      {Object.entries(definition.options).map(([id, label]) => (
        <Choice
          key={id}
          label={label}
          chosen={value === id}
          onChoose={() => void changeSetting(name, id as Settings[K])}
        />
      ))}
    </div>
  );
}

interface ChoiceProps {
  label: string;
  chosen: boolean;
  onChoose: () => void;
}

function Choice({ label, chosen, onChoose }: ChoiceProps) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      className={`button flex items-center gap-1.5 ${chosen ? "button-primary" : ""}`}
      onClick={onChoose}
    >
      {chosen && <Check size={13} />}
      {label}
    </button>
  );
}
