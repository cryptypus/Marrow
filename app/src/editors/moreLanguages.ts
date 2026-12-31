/** Colours for common files that Monaco does not know. */
import type { languages } from "monaco-editor/editor/editor.api";

type Monaco = typeof import("monaco-editor/editor/editor.api");

interface Extra {
  language: languages.ILanguageExtensionPoint;
  tokens: languages.IMonarchLanguage;
  comment?: string;
}

const EXTRAS: Extra[] = [
  {
    language: {
      id: "toml",
      aliases: ["TOML"],
      extensions: [".toml"],
      filenames: ["Cargo.lock", "poetry.lock", "uv.lock"],
    },
    comment: "#",
    tokens: {
      tokenizer: {
        root: [
          [/#.*$/, "comment"],
          [/^\s*\[\[?[^\]]*\]\]?/, "type"],
          [/[\w.-]+(?=\s*=)|"[^"]*"(?=\s*=)/, "variable"],
          [/"""/, "string", "@longBasic"],
          [/'''/, "string", "@longLiteral"],
          [/"(?:[^"\\]|\\.)*"/, "string"],
          [/'[^']*'/, "string"],
          [/\b(?:true|false|inf|nan)\b/, "keyword"],
          [/\d{4}-\d\d-\d\d(?:[T ][\d:.]+(?:Z|[+-]\d\d:\d\d)?)?/, "number"],
          [
            /[+-]?(?:0x[\da-fA-F_]+|0o[0-7_]+|0b[01_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)/,
            "number",
          ],
        ],
        longBasic: [
          [/"""/, "string", "@pop"],
          [/[^"\\]+|\\.|"/, "string"],
        ],
        longLiteral: [
          [/'''/, "string", "@pop"],
          [/[^']+|'/, "string"],
        ],
      },
    },
  },
  {
    language: {
      id: "makefile",
      aliases: ["Makefile"],
      extensions: [".mk", ".mak"],
      filenames: ["Makefile", "makefile", "GNUmakefile"],
    },
    comment: "#",
    tokens: {
      tokenizer: {
        root: [
          [/#.*$/, "comment"],
          [/^\s*(?:-?include|ifn?eq|ifn?def|else|endif|define|endef|export|override)\b/, "keyword"],
          [/^[\w.\-/%$() ]+(?=:(?!=))/, "type"],
          [/^\s*[\w.-]+(?=\s*[:?+!]?=)/, "variable"],
          [/\$[({][^)}]*[)}]|\$[@<^+?*%$]/, "variable.predefined"],
          [/"(?:[^"\\]|\\.)*"|'[^']*'/, "string"],
        ],
      },
    },
  },
  {
    language: {
      id: "diff",
      aliases: ["Diff"],
      extensions: [".diff", ".patch"],
    },
    tokens: {
      tokenizer: {
        root: [
          [/^(?:diff|index|---|\+\+\+).*$/, "keyword"],
          [/^@@.*$/, "type"],
          [/^\+.*$/, "comment"],
          [/^-.*$/, "string"],
        ],
      },
    },
  },
  {
    language: {
      id: "ignore",
      aliases: ["Ignore"],
      extensions: [".gitignore", ".dockerignore", ".npmignore", ".prettierignore", ".ignore"],
      filenames: [".gitattributes", "CODEOWNERS"],
    },
    comment: "#",
    tokens: {
      tokenizer: {
        root: [
          [/^\s*#.*$/, "comment"],
          [/^!/, "keyword"],
          [/[*?]+/, "number"],
        ],
      },
    },
  },
];

/** Files of a kind Monaco knows under names it does not. */
const MORE_NAMES: languages.ILanguageExtensionPoint[] = [
  {
    id: "json",
    extensions: [".jsonc", ".code-workspace", ".webmanifest", ".geojson"],
    filenames: [".oxlintrc.json", ".oxfmtrc.json", ".babelrc", ".eslintrc", ".prettierrc"],
  },
  { id: "html", extensions: [".vue", ".svelte", ".astro"] },
  { id: "shell", extensions: [".zsh", ".fish"], filenames: [".bashrc", ".zshrc", ".profile"] },
  { id: "ini", extensions: [".env", ".editorconfig", ".service", ".desktop"], filenames: [".env"] },
  { id: "xml", extensions: [".plist", ".xaml", ".csproj", ".props", ".targets", ".manifest"] },
  { id: "ruby", filenames: ["Gemfile", "Podfile", "Brewfile"] },
  { id: "python", extensions: [".pyi"] },
];

export function addLanguages(monaco: Monaco) {
  for (const { language, tokens, comment } of EXTRAS) {
    monaco.languages.register(language);
    monaco.languages.setMonarchTokensProvider(language.id, tokens);
    monaco.languages.setLanguageConfiguration(language.id, {
      ...(comment ? { comments: { lineComment: comment } } : {}),
      brackets: [
        ["{", "}"],
        ["[", "]"],
        ["(", ")"],
      ],
      autoClosingPairs: [
        { open: "{", close: "}" },
        { open: "[", close: "]" },
        { open: "(", close: ")" },
        { open: '"', close: '"', notIn: ["string"] },
      ],
    });
  }
  for (const language of MORE_NAMES) monaco.languages.register(language);
}
