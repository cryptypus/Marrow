//! Names that a file defines, found line by line without a language server. It knows the words
//! that begin a definition in common languages. What has no such word, such as functions in C, is
//! not found.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SymbolKind {
    Function,
    Type,
    Module,
    Constant,
    Heading,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Symbol {
    pub name: String,
    pub kind: SymbolKind,
    /// Counting from one.
    pub line: u32,
}

/// Stand before the word that says what it is.
const BEFORE: &[&str] = &[
    "pub",
    "export",
    "default",
    "declare",
    "async",
    "unsafe",
    "extern",
    "static",
    "final",
    "abstract",
    "public",
    "private",
    "protected",
    "internal",
    "sealed",
    "partial",
    "override",
    "virtual",
    "open",
    "data",
    "inline",
    "suspend",
    "readonly",
];

const MOST: usize = 5_000;

fn kind_of(word: &str, extension: &str, indented: bool) -> Option<SymbolKind> {
    let is_script = matches!(
        extension,
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts" | "cts" | "vue" | "svelte"
    );
    Some(match word {
        "fn" | "func" | "function" | "function*" | "fun" | "def" | "macro_rules!" | "sub" => {
            SymbolKind::Function
        }
        "class" | "struct" | "enum" | "trait" | "interface" | "union" | "protocol" | "record"
        | "object" => SymbolKind::Type,
        // Elsewhere it is an ordinary word.
        "type" if !indented || extension == "rs" => SymbolKind::Type,
        "mod" | "module" | "namespace" => SymbolKind::Module,
        // Within a function it is of no interest to anyone else.
        "const" if !indented || extension == "rs" => SymbolKind::Constant,
        "static" if extension == "rs" => SymbolKind::Constant,
        "let" | "var" if is_script && !indented => SymbolKind::Constant,
        "var" if extension == "go" && !indented => SymbolKind::Constant,
        _ => return None,
    })
}

fn name_at(text: &str) -> Option<&str> {
    let end = text
        .find(|letter: char| !(letter.is_alphanumeric() || matches!(letter, '_' | '$')))
        .unwrap_or(text.len());
    let name = &text[..end];
    let first = name.chars().next()?;
    (!first.is_numeric() && name.len() <= 200).then_some(name)
}

fn in_line(line: &str, extension: &str) -> Option<(String, SymbolKind)> {
    let trimmed = line.trim_start();
    let indented = trimmed.len() != line.len();
    let mut rest = trimmed;
    // A few words may stand before, and `pub(crate)` counts as one.
    for _ in 0..8 {
        let end = rest.find(char::is_whitespace)?;
        let (word, after) = (&rest[..end], rest[end..].trim_start());
        // `static NAME` in Rust defines, elsewhere it is only said before something.
        let is_definition = kind_of(word, extension, indented);
        if let Some(kind) = is_definition {
            // `const fn`, `const enum`.
            if word == "const"
                && let Some((name, inner)) = in_line(after, extension)
                && inner != SymbolKind::Constant
            {
                return Some((name, inner));
            }
            let after = after.strip_prefix("mut ").unwrap_or(after);
            // Go puts the receiver before the name of a method.
            let after = match after.strip_prefix('(') {
                Some(inner) if word == "func" => inner.split_once(')')?.1.trim_start(),
                _ => after,
            };
            return name_at(after).map(|name| (name.to_owned(), kind));
        }
        let plain = word.split('(').next().unwrap_or(word);
        if !BEFORE.contains(&plain) && !word.starts_with('"') {
            return None;
        }
        rest = after;
    }
    None
}

/// Whether the names in such a file are worth looking for.
fn is_code(extension: &str) -> bool {
    !matches!(
        extension,
        "txt"
            | "json"
            | "yaml"
            | "yml"
            | "toml"
            | "lock"
            | "csv"
            | "svg"
            | "html"
            | "css"
            | "log"
            | "xml"
    )
}

pub fn symbols(path: &str, text: &str) -> Vec<Symbol> {
    let name = path.rsplit('/').next().unwrap_or(path);
    let extension = name.rsplit_once('.').map_or("", |(_, ending)| ending);
    let mut found = Vec::new();
    if !is_code(extension) {
        return found;
    }
    let is_markdown = matches!(extension, "md" | "markdown" | "mdx");
    let mut in_fence = false;
    for (number, line) in text.lines().enumerate() {
        if found.len() >= MOST {
            break;
        }
        let symbol = if is_markdown {
            in_fence ^= line.trim_start().starts_with("```");
            let title = line.trim_start_matches('#');
            let is_heading = !in_fence && title.len() < line.len() && title.starts_with(' ');
            let title: String = title.trim().chars().take(200).collect();
            (is_heading && !title.is_empty()).then_some((title, SymbolKind::Heading))
        } else {
            (line.len() < 2000)
                .then(|| in_line(line, extension))
                .flatten()
        };
        if let Some((name, kind)) = symbol {
            found.push(Symbol {
                name,
                kind,
                line: number as u32 + 1,
            });
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(path: &str, text: &str) -> Vec<String> {
        let found = symbols(path, text).into_iter();
        found
            .map(|one| format!("{}:{}:{:?}", one.line, one.name, one.kind))
            .collect()
    }

    #[test]
    fn definitions_are_found_in_several_languages() {
        let rust = "pub(crate) async fn go() {\n    let x = 1;\n}\npub const fn two() {}\nconst MOST: u8 = 1;\nimpl A {\n    pub fn inner(&self) {}\n}\npub struct A;\nstatic mut B: u8 = 0;\nmod tests {}\n";
        assert_eq!(
            names("src/a.rs", rust),
            [
                "1:go:Function",
                "4:two:Function",
                "5:MOST:Constant",
                "7:inner:Function",
                "9:A:Type",
                "10:B:Constant",
                "11:tests:Module"
            ]
        );
        let script = "export default function App() {\n  const inner = 1;\n}\nexport const useIt = () => 1;\nexport interface Props {}\ntype A = string;\n";
        assert_eq!(
            names("a.tsx", script),
            [
                "1:App:Function",
                "4:useIt:Constant",
                "5:Props:Type",
                "6:A:Type"
            ]
        );
        assert_eq!(
            names("a.py", "class A:\n    async def go(self):\n        pass\n"),
            ["1:A:Type", "2:go:Function"]
        );
        assert_eq!(
            names("a.go", "func (s *Shop) Open() {}\nfunc main() {}\n"),
            ["1:Open:Function", "2:main:Function"]
        );
    }

    #[test]
    fn prose_and_data_define_nothing_but_headings() {
        assert_eq!(
            names(
                "a.md",
                "# One two\nclass of its own\n```\n# not one\n```\n## Three\n"
            ),
            ["1:One two:Heading", "6:Three:Heading"]
        );
        assert!(names("a.json", "{ \"class\": 1 }").is_empty());
        assert!(names("a.rs", "// the function below\nreturn class;\n").is_empty());
    }
}
