import { projectRoot } from "../stores/project";
import { registerCommands } from "../commands/registry";
import {
  clearTestResults,
  discoverTests,
  rerunFailedTests,
  runAllTests,
  runCurrentFileTests,
} from "./store";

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
  });
}
