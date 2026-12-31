/** AI in every menu: what fixes something first, then "Ask AI…" with the likeliest, then the rest. */
import { type AiAction, arrange, type Clicked, spotsOf } from "../agents/actionList";
import { allActions, commandOf, fits, isActionsOn } from "../agents/doAction";
import { type MenuItem, setAiGroup } from "./registry";

const NOTHING = { first: [], rest: [] };

export function defineAiMenus() {
  setAiGroup((place, at) => {
    if (!isActionsOn()) return NOTHING;
    const clicked = { place, at } as Clicked;
    const spots = spotsOf(clicked);
    if (spots.length === 0) return NOTHING;
    const offered = allActions().filter((action) => fits(action, clicked));
    const { first, top, more } = arrange(offered, spots);
    const item = (action: AiAction): MenuItem<unknown> => ({
      command: commandOf(action),
      label: action.label,
      with: () => clicked,
    });
    return {
      first: first.map(item),
      rest: [
        { command: "marrow.ai.ask", label: "Ask AI…", with: () => clicked },
        ...top.map(item),
        ...more.map((action) => ({ ...item(action), submenu: "AI" })),
      ],
    };
  });
}
