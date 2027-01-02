import { registerCommands } from "../commands/registry";
import { useEditors } from "../stores/editors";
import { openFile } from "../stores/files";
import { confirmDone } from "../stores/notifications";
import { askText } from "../stores/overlay";
import { projectRoot } from "../stores/project";
import { join } from "../utils/paths";
import { saveWorkflowFile } from "./analyze";
import { createEmptyWorkflow } from "./model";
import { useWorkflowRefresh } from "./WorkflowEditor";

export function registerWorkflowCommands(showView: (view: "workflows") => void) {
  registerCommands("Workflows", {
    "marrow.view.workflows": {
      title: "Show Workflows",
      run: () => showView("workflows"),
    },
    "marrow.workflows.atlas": {
      title: "Open Project Atlas Flowchart",
      enabled: () => projectRoot() !== null,
      run: () => {
        useEditors.getState().open({ type: "atlas" });
      },
    },
    "marrow.workflows.new": {
      title: "New Workflow (.workflow.json)…",
      enabled: () => projectRoot() !== null,
      run: async () => {
        const root = projectRoot();
        if (!root) return;
        const raw = await askText({
          title: "New workflow file",
          value: "architecture.workflow.json",
          description: "Saved inside the open project folder",
          action: "Create",
        });
        if (!raw?.trim()) return;
        const fileName = raw.trim().endsWith(".workflow.json")
          ? raw.trim()
          : `${raw.trim().replace(/\.json$/i, "")}.workflow.json`;
        const title = fileName.replace(/\.workflow\.json$/i, "");
        const abs = join(root, fileName);
        await saveWorkflowFile(abs, createEmptyWorkflow(title));
        useWorkflowRefresh.setState((s) => ({ revision: s.revision + 1 }));
        confirmDone(`Created ${fileName}`);
        openFile(abs);
      },
    },
    "marrow.workflows.refresh": {
      title: "Refresh Project Atlas",
      run: () => useWorkflowRefresh.setState((s) => ({ revision: s.revision + 1 })),
    },
  });
}
