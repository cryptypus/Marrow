/** Texts in which both sides of a clash are marked. The Rust side writes the marks. */
export const isSolved = (text: string) => !/^(?:<{7}|>{7}) /m.test(text);

/** Takes one side, or both after each other, wherever the marks are. */
export function settle(marked: string, side: "project" | "agent" | "both"): string {
  let state: "same" | "project" | "agent" = "same";
  const kept: string[] = [];
  for (const line of marked.split("\n")) {
    if (line.startsWith("<<<<<<< ")) state = "agent";
    else if (state === "agent" && line.startsWith("=======")) state = "project";
    else if (state === "project" && line.startsWith(">>>>>>> ")) state = "same";
    else if (state === "same" || side === "both" || side === state) kept.push(line);
  }
  return kept.join("\n");
}

/** The marks are written for the agent, whose side is "yours" then. A person sees its name. */
export const named = (marked: string, name: string) =>
  marked.replaceAll(/^<{7} yours$/gm, `<<<<<<< ${name}`);
