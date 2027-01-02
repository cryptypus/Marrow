import { executeCommand, registerCommands } from "../commands/registry";
import { activeCodeEditor } from "../editors/active";
import { activePath } from "../stores/editors";
import { inform } from "../stores/notifications";
import { askText, pick } from "../stores/overlay";
import { projectRoot } from "../stores/project";
import { addLineComment, saveLineComments, useLineComments } from "./comments";
import {
  clearTestResults,
  discoverTests,
  rerunFailedTests,
  runAllTests,
  runCurrentFileTests,
} from "./store";

import { loadCoverage, useCoverage } from "./coverageView";

const hasProject = () => projectRoot() !== null;

export function registerTestingCommands(showView: (view: "testing") => void) {
  registerCommands("Test", {
    "workbench.view.testing": {
      title: "Show Testing",
      run: () => {
        showView("testing");
        void discoverTests();
      },
    },
    "testing.loadCoverage": {
      title: "Open LCOV Report",
      enabled: hasProject,
      run: async () => {
        await loadCoverage();
        if (useCoverage.getState().report) showView("testing");
      },
    },
    "testing.clearCoverage": {
      title: "Clear Test Coverage",
      enabled: () => !!useCoverage.getState().report,
      run: () => useCoverage.setState({ report: null }),
    },
    "testing.refreshTests": {
      title: "Refresh Tests",
      enabled: hasProject,
      run: () => discoverTests(),
    },
    "testing.runAll": {
      title: "Run All Tests",
      enabled: hasProject,
      run: () => {
        showView("testing");
        return runAllTests();
      },
    },
    "testing.runCurrentFile": {
      title: "Run Tests in Current File",
      enabled: hasProject,
      run: () => {
        showView("testing");
        return runCurrentFileTests();
      },
    },
    "testing.reRunFailTests": {
      title: "Rerun Failed Tests",
      enabled: hasProject,
      run: () => rerunFailedTests(),
    },
    "testing.clearTestResults": {
      title: "Clear Test Results",
      run: () => clearTestResults(),
    },
    "marrow.review.addLineComment": {
      title: "Add Review Line Comment…",
      enabled: hasProject,
      run: async () => {
        const root = projectRoot();
        const path = activePath();
        const line = activeCodeEditor()?.getPosition()?.lineNumber;
        if (!root || !path || line === undefined) {
          inform("Open a file and place the cursor on a line first.");
          return;
        }
        const body = await askText({
          title: `Add comment at line ${line}`,
          value: "",
          placeholder: "Write a review comment…",
          action: "Save",
        });
        if (!body?.trim()) return;
        addLineComment(path, line, body);
        await saveLineComments(root);
        inform(`Saved comment at line ${line}.`);
      },
    },
    "marrow.review.listComments": {
      title: "Show Review Line Comments…",
      enabled: hasProject,
      run: () => {
        const { comments } = useLineComments.getState();
        if (comments.length === 0) {
          inform("No saved review line comments yet.");
          return;
        }
        pick(
          "Jump to a review line comment",
          comments.map((c) => ({
            id: c.id,
            label: `${c.resolved ? "[resolved] " : ""}${c.body}`,
            detail: `${c.path}:${c.line}`,
            run: () => void executeCommand("vscode.open", { path: c.path, line: c.line }),
          })),
        );
      },
    },
  });
}
