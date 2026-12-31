/** The language servers Marrow knows, and how to get each on every system. */
import type { Boot } from "../host/bridge";

type Platform = Boot["platform"];

export interface Known {
  name: string;
  languages: string[];
  /** Tried in this order. */
  commands: {
    command: string;
    args: string[];
    /** The first version that is a language server. */
    atLeast?: number;
    /** Has to answer when it is asked for its version, because rustup puts a stand-in there. */
    mustAnswer?: true;
  }[];
  /** Files that mark the top of a project of this kind. */
  roots: string[];
  install: Record<Platform, string>;
}

const everywhere = (command: string): Known["install"] => ({
  win32: command,
  darwin: command,
  linux: command,
});

export const KNOWN: Record<string, Known> = {
  rust: {
    name: "rust-analyzer",
    languages: ["rust"],
    commands: [{ command: "rust-analyzer", args: [], mustAnswer: true }],
    roots: ["Cargo.toml"],
    install: everywhere("rustup component add rust-analyzer"),
  },
  typescript: {
    name: "TypeScript",
    languages: ["typescript", "javascript"],
    commands: [
      // From version 7 the compiler is a language server itself.
      { command: "tsc", args: ["--lsp", "--stdio"], atLeast: 7 },
      { command: "typescript-language-server", args: ["--stdio"] },
    ],
    roots: ["tsconfig.json", "jsconfig.json", "package.json"],
    install: everywhere("npm install --global typescript"),
  },
  python: {
    name: "Pyright",
    languages: ["python"],
    commands: [
      { command: "basedpyright-langserver", args: ["--stdio"] },
      { command: "pyright-langserver", args: ["--stdio"] },
      { command: "pylsp", args: [] },
    ],
    roots: ["pyproject.toml", "pyrightconfig.json", "setup.py", "requirements.txt"],
    install: everywhere("npm install --global pyright"),
  },
  go: {
    name: "gopls",
    languages: ["go"],
    commands: [{ command: "gopls", args: [] }],
    roots: ["go.work", "go.mod"],
    install: everywhere("go install golang.org/x/tools/gopls@latest"),
  },
  c: {
    name: "clangd",
    languages: ["c", "cpp", "objective-c"],
    commands: [{ command: "clangd", args: ["--background-index"] }],
    roots: ["compile_commands.json", ".clangd", "CMakeLists.txt"],
    install: {
      win32: "winget install LLVM.LLVM",
      darwin: "xcode-select --install",
      linux: "sudo apt install clangd",
    },
  },
  lua: {
    name: "lua-language-server",
    languages: ["lua"],
    commands: [{ command: "lua-language-server", args: [] }],
    roots: [".luarc.json", ".luarc.jsonc"],
    install: {
      win32: "winget install LuaLS.lua-language-server",
      darwin: "brew install lua-language-server",
      linux: "brew install lua-language-server",
    },
  },
  csharp: {
    name: "csharp-ls",
    languages: ["csharp"],
    commands: [{ command: "csharp-ls", args: [] }],
    roots: [],
    install: everywhere("dotnet tool install --global csharp-ls"),
  },
  ruby: {
    name: "ruby-lsp",
    languages: ["ruby"],
    commands: [{ command: "ruby-lsp", args: [] }],
    roots: ["Gemfile"],
    install: everywhere("gem install ruby-lsp"),
  },
  php: {
    name: "Intelephense",
    languages: ["php"],
    commands: [{ command: "intelephense", args: ["--stdio"] }],
    roots: ["composer.json"],
    install: everywhere("npm install --global intelephense"),
  },
  shell: {
    name: "bash-language-server",
    languages: ["shell"],
    commands: [{ command: "bash-language-server", args: ["start"] }],
    roots: [],
    install: everywhere("npm install --global bash-language-server"),
  },
  yaml: {
    name: "yaml-language-server",
    languages: ["yaml"],
    commands: [{ command: "yaml-language-server", args: ["--stdio"] }],
    roots: [],
    install: everywhere("npm install --global yaml-language-server"),
  },
};

/** Languages where a missing server is worth a word. For the others colours are mostly enough. */
export const WORTH_ASKING = new Set(["rust", "typescript", "python", "go", "c", "csharp"]);
