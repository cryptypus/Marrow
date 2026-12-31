/** Shows where agents are in an editor: the line they read or changed last, and who they are. */
import { documentOf } from "../documents/documents";
import type { CodeEditor } from "../editors/active";
import { monaco } from "../editors/monaco";
import { projectRoot } from "../stores/project";
import { pathKey, relativeTo } from "../utils/paths";
import { agentColor, agentsByPath } from "./AgentFace";
import { useAgents } from "./store";

export function attachAgentLayer(editor: CodeEditor): () => void {
  const marks = editor.createDecorationsCollection();
  let drawn = "";
  const draw = () => {
    const model = editor.getModel();
    const input = model ? documentOf(model)?.input : undefined;
    const agents = useAgents.getState().view?.agents;
    if (!model || input?.type !== "file" || !agents || agents.length === 0) {
      if (drawn !== "") marks.clear();
      drawn = "";
      return;
    }
    const path = pathKey(relativeTo(input.path, projectRoot()).replaceAll("\\", "/"));
    const here = agentsByPath(agents).get(path) ?? [];
    const spots = here.map(({ id, name, owner, spot }) => ({
      id,
      line: Math.min(Math.max(1, spot?.line ?? 1), model.getLineCount()),
      text: `${name}, ${owner}'s agent${spot?.isEditing ? ", edits here" : ""}`,
    }));
    const next = JSON.stringify([model.id, spots]);
    if (next === drawn) return;
    drawn = next;
    marks.set(
      spots.map(({ id, line, text }) => ({
        range: new monaco.Range(
          line,
          model.getLineMaxColumn(line),
          line,
          model.getLineMaxColumn(line),
        ),
        options: {
          isWholeLine: true,
          className: `agent-line agent-${agentColor(id)}`,
          after: { content: `  ${text}`, inlineClassName: `agent-label agent-${agentColor(id)}` },
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          showIfCollapsed: true,
        },
      })),
    );
  };
  const stop = useAgents.subscribe(draw);
  const models = editor.onDidChangeModel(draw);
  draw();
  return () => {
    stop();
    models.dispose();
    marks.clear();
  };
}
