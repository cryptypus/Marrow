/** Conditions such as `editorTextFocus && !terminalFocus`, a part of what VS Code accepts. */
export type Context = (name: string) => string | boolean;

const TOKEN = /\s*(&&|\|\||==|!=|!|\(|\)|'[^']*'|[^\s&|=!()]+)/y;

/** Throws if the condition cannot be read. */
export function evaluate(condition: string, context: Context): boolean {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  const text = condition.trim();
  while (TOKEN.lastIndex < text.length) {
    const token = TOKEN.exec(text)?.[1];
    if (token === undefined) throw new Error(`“${condition}” cannot be read`);
    tokens.push(token);
  }
  let position = 0;
  const next = () => tokens[position++];
  const isNext = (token: string) => tokens[position] === token && ++position > 0;

  const either = (): boolean => {
    let value = both();
    // Every part is read even if the result is already known.
    while (isNext("||")) value = both() || value;
    return value;
  };
  const both = (): boolean => {
    let value = single();
    while (isNext("&&")) value = single() && value;
    return value;
  };
  const single = (): boolean => {
    if (isNext("!")) return !single();
    if (isNext("(")) {
      const value = either();
      if (!isNext(")")) throw new Error(`“${condition}” lacks a )`);
      return value;
    }
    const name = next();
    if (name === undefined) throw new Error(`“${condition}” ends too early`);
    if (name === "true" || name === "false") return name === "true";
    const value = context(name);
    const negated = tokens[position] === "!=";
    if (!negated && tokens[position] !== "==") return value !== false && value !== "";
    position += 1;
    const wanted = next()?.replaceAll("'", "");
    return (String(value) === wanted) !== negated;
  };
  const value = either();
  if (position < tokens.length) throw new Error(`“${condition}” cannot be read`);
  return value;
}
