/**
 * A language server for tests. It marks every `bad`, and knows one definition and one rename, so
 * that Marrow's side of the protocol is tested without installing anything.
 */
let input = Buffer.alloc(0);
const texts = new Map();

const send = (message) => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
};

const places = (text, word) =>
  text.split("\n").flatMap((line, number) =>
    [...line.matchAll(new RegExp(`\\b${word}\\b`, "g"))].map(({ index }) => ({
      start: { line: number, character: index },
      end: { line: number, character: index + word.length },
    })),
  );

function check(uri) {
  const diagnostics = places(texts.get(uri) ?? "", "bad").map((range) => ({
    range,
    message: "This is bad",
    severity: 1,
    source: "fake",
  }));
  send({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics } });
}

const offsetOf = (text, { line, character }) =>
  text
    .split("\n")
    .slice(0, line)
    .reduce((sum, one) => sum + one.length + 1, 0) + character;

function change(text, { range, text: added }) {
  if (!range) return added;
  return text.slice(0, offsetOf(text, range.start)) + added + text.slice(offsetOf(text, range.end));
}

const answers = {
  initialize: () => ({
    capabilities: {
      textDocumentSync: 2,
      definitionProvider: true,
      renameProvider: true,
      documentFormattingProvider: true,
      completionProvider: {},
      workspaceSymbolProvider: true,
      callHierarchyProvider: true,
    },
  }),
  "textDocument/definition": ({ textDocument }) => ({
    uri: textDocument.uri.replace(/[^/]+$/, "other.fake"),
    range: { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } },
  }),
  "textDocument/rename": ({ textDocument, newName }) => {
    const other = textDocument.uri.replace(/[^/]+$/, "other.fake");
    const edits = (text) => places(text, "thing").map((range) => ({ range, newText: newName }));
    return {
      changes: {
        [textDocument.uri]: edits(texts.get(textDocument.uri)),
        [other]: [
          {
            range: { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } },
            newText: newName,
          },
        ],
      },
    };
  },
  "textDocument/formatting": ({ textDocument }) =>
    places(texts.get(textDocument.uri), "ugly").map((range) => ({ range, newText: "neat" })),
  "textDocument/completion": () => [{ label: "fakeWord", kind: 3 }],
  "workspace/symbol": ({ query }) => {
    const uri = texts.keys().next().value;
    if (!uri || !"otherThing".toLowerCase().includes(query.toLowerCase())) return [];
    return [{
      name: "otherThing", kind: 12, containerName: "Other",
      location: { uri: uri.replace(/[^/]+$/, "other.fake"), range: {
        start: { line: 1, character: 1 }, end: { line: 1, character: 5 },
      }},
    }];
  },
  "textDocument/prepareCallHierarchy": ({ textDocument, position }) => {
    const range = { start: { line: position.line, character: 0 }, end: { line: position.line, character: 5 } };
    return [{ name: "thing", kind: 12, uri: textDocument.uri, range, selectionRange: range }];
  },
  "callHierarchy/incomingCalls": ({ item }) => [{
    from: { ...item, name: "caller", uri: item.uri.replace(/[^/]+$/, "other.fake") },
    fromRanges: [item.range, { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } }],
  }],
  "callHierarchy/outgoingCalls": ({ item }) => [{
    to: { ...item, name: "callee", uri: item.uri.replace(/[^/]+$/, "other.fake") },
    fromRanges: [{ start: { line: 1, character: 1 }, end: { line: 1, character: 4 } }],
  }],
  shutdown: () => null,
};

const notes = {
  "textDocument/didOpen": ({ textDocument: { uri, text } }) => {
    texts.set(uri, text);
    check(uri);
  },
  "textDocument/didChange": ({ textDocument: { uri }, contentChanges }) => {
    // The changes of one event all count from the text before it, last place first.
    texts.set(uri, contentChanges.reduce(change, texts.get(uri)));
    if (contentChanges.some(({ text }) => text === "☠")) process.exit(1);
    check(uri);
  },
  exit: () => process.exit(0),
};

process.stdin.on("data", (chunk) => {
  input = Buffer.concat([input, chunk]);
  for (;;) {
    const head = input.indexOf("\r\n\r\n");
    if (head < 0) return;
    const length = Number(/content-length: (\d+)/i.exec(input.subarray(0, head).toString())?.[1]);
    if (input.length < head + 4 + length) return;
    const { id, method, params } = JSON.parse(input.subarray(head + 4, head + 4 + length));
    input = input.subarray(head + 4 + length);
    if (id === undefined) notes[method]?.(params);
    else if (method) send({ id, result: answers[method]?.(params) ?? null });
  }
});
