import { type Definition, SETTINGS } from "./schema";

/** Describes `settings.json`, for completion and warnings while it is edited by hand. */
export function settingsSchema() {
  const properties = Object.fromEntries(
    Object.entries(SETTINGS as Record<string, Definition>).map(([key, definition]) => [
      key,
      {
        description: `${definition.title}. ${definition.description}`,
        default: definition.default,
        ...shape(definition),
      },
    ]),
  );
  return { type: "object", properties, additionalProperties: true };
}

function shape(definition: Definition): object {
  switch (definition.type) {
    case "choice":
      return {
        enum: Object.keys(definition.options),
        enumDescriptions: Object.values(definition.options),
      };
    case "number":
      return { type: "number", minimum: definition.min, maximum: definition.max };
    case "patterns":
      return { type: "object", additionalProperties: { type: "boolean" } };
    case "shell":
    case "model":
      return { type: "string" };
    case "texts":
      return { type: "object", additionalProperties: { type: "string" } };
    case "lists":
      return {
        type: "object",
        additionalProperties: { type: "array", items: { type: "string" } },
      };
    case "models":
    case "actions":
    case "roles":
    case "tools":
    case "servers":
      return { type: "object" };
    default:
      return { type: definition.type };
  }
}
