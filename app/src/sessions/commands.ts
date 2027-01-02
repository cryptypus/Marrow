import { executeCommand, registerCommands } from "../commands/registry";
import { inform, notify } from "../stores/notifications";
import { askText, pick } from "../stores/overlay";
import { changeSetting, useSettings } from "../stores/settings";
import type { SettingKey, Settings } from "../settings/schema";
import { copy } from "../utils/copy";
import { exportProfile, importProfile } from "./profiles";
import { clearTimeline, recordTimelineEvent, searchTimeline, useTimeline } from "./timeline";

export function registerSessionCommands() {
  registerCommands("Sessions", {
    "marrow.profile.export": {
      title: "Export Settings Profile to Clipboard",
      run: async () => {
        const { own } = useSettings.getState();
        const { bundle, excludedKeys } = exportProfile("Marrow Profile", own);
        await copy(JSON.stringify(bundle, null, 2), "profile");
        const count = Object.keys(bundle.settings).length;
        const suffix =
          excludedKeys.length > 0
            ? ` (${excludedKeys.length} machine-wide or secret entries excluded)`
            : "";
        recordTimelineEvent({
          kind: "system",
          title: `Exported profile (${count} settings)`,
          detail: suffix.trim() || undefined,
        });
        inform(`Copied profile with ${count} setting${count === 1 ? "" : "s"}${suffix}.`);
      },
    },
    "marrow.profile.import": {
      title: "Import Settings Profile from JSON…",
      run: async () => {
        const raw = await askText({
          title: "Paste a Marrow settings profile JSON",
          value: "",
          placeholder: '{"schemaVersion":1,"name":"My Profile","settings":{...}}',
          action: "Import",
        });
        if (!raw?.trim()) return;
        let result;
        try {
          result = importProfile(raw);
        } catch (error) {
          notify(error instanceof Error ? error.message : String(error));
          return;
        }
        const entries = Object.entries(result.accepted) as [SettingKey, Settings[SettingKey]][];
        for (const [key, value] of entries) {
          await changeSetting(key, value);
        }
        recordTimelineEvent({
          kind: "system",
          title: `Imported profile "${result.name}"`,
          detail: `${entries.length} applied, ${result.rejected.length} rejected`,
        });
        inform(
          `Imported "${result.name}": ${entries.length} applied${
            result.rejected.length > 0 ? `, ${result.rejected.length} excluded` : ""
          }.`,
        );
      },
    },
    "marrow.sessions.searchTimeline": {
      title: "Search Session Timeline…",
      run: () => {
        const events = searchTimeline(useTimeline.getState().events, "");
        if (events.length === 0) {
          inform("No session timeline events recorded yet.");
          return;
        }
        pick(
          "Search session timeline…",
          events.map((ev) => ({
            id: String(ev.id),
            label: `[${ev.kind}] ${ev.title}`,
            detail: [ev.detail, ev.path, new Date(ev.timestamp).toLocaleTimeString()]
              .filter(Boolean)
              .join(" · "),
            run: () => {
              if (ev.path) void executeCommand("vscode.open", { path: ev.path });
            },
          })),
        );
      },
    },
    "marrow.sessions.clearTimeline": {
      title: "Clear Session Timeline",
      run: () => {
        clearTimeline();
        inform("Cleared session timeline.");
      },
    },
  });
}
