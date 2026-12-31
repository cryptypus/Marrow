const FAILURE = /\b(?:error|failed|failure|panicked|exception|traceback)\b|\bFAIL\b/i;

/** Whether a line of a terminal says that something went wrong. */
export const isFailure = (line: string) => FAILURE.test(line);

/** The last line that says so. */
export const lastFailure = (text: string) =>
  text
    .split("\n")
    .findLast((line) => isFailure(line))
    ?.trim();
