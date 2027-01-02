//! Static ES module requests and conservative local links for JavaScript and TypeScript.

use std::path::Path;

use oxc_allocator::Allocator;
use oxc_parser::Parser;
use oxc_span::SourceType;
use serde::{Deserialize, Serialize};

use crate::share::clean_path;

const EXTENSIONS: &[&str] = &["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"];
const MAX_REQUESTS: usize = 250;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub(super) struct Parsed {
    requests: Vec<Request>,
    incomplete: bool,
    truncated: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// Protocol and oversized specifiers are omitted from the stored index.
    pub specifier: Option<String>,
    pub line: u32,
    pub column: u32,
    pub reexport: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Destination {
    Local(String),
    Ambiguous,
    Unresolved,
    Bare,
    Omitted,
}

#[derive(Debug, Serialize)]
pub struct Edge {
    pub request: Request,
    pub destination: Destination,
}

#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum View {
    Indexing,
    Unsupported,
    Unavailable,
    Ready {
        edges: Vec<Edge>,
        incomplete: bool,
        truncated: bool,
    },
}

pub(super) fn supported(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| EXTENSIONS.contains(&extension))
}

pub(super) fn read(path: &str, source: &str) -> Option<Parsed> {
    if !supported(path) {
        return None;
    }
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(path).ok()?;
    let parsed = Parser::new(&allocator, source, source_type).parse();
    let mut requests = Vec::new();
    for (name, entries) in &parsed.module_record.requested_modules {
        for entry in entries {
            requests.push((entry.span.start as usize, name.as_str(), !entry.is_import));
        }
    }
    requests.sort_unstable_by_key(|request| request.0);
    let truncated = requests.len() > MAX_REQUESTS;
    let mut lines = source.split_inclusive('\n').peekable();
    let mut start = 0;
    let mut line = 1;
    let requests = requests
        .into_iter()
        .take(MAX_REQUESTS)
        .filter_map(|(offset, name, reexport)| {
            while let Some(next) = lines.peek().filter(|next| start + next.len() <= offset) {
                start += next.len();
                line += 1;
                lines.next();
            }
            let column = source.get(start..offset)?.encode_utf16().count() as u32 + 1;
            let specifier = (name.len() <= 512
                && !name.contains(char::is_control)
                && (!name.contains(':') || name.starts_with("node:")))
            .then(|| name.to_owned());
            Some(Request {
                specifier,
                line,
                column,
                reexport,
            })
        })
        .collect();
    Some(Parsed {
        requests,
        incomplete: !parsed.diagnostics.is_empty(),
        truncated,
    })
}

impl Parsed {
    pub(super) fn view(self, source: &str, mut can_open: impl FnMut(&str) -> bool) -> View {
        let edges = self
            .requests
            .into_iter()
            .map(|request| {
                let destination = match request.specifier.as_deref() {
                    None => Destination::Omitted,
                    Some(name) if name.starts_with("./") || name.starts_with("../") => {
                        resolve(source, name, &mut can_open)
                    }
                    Some(_) => Destination::Bare,
                };
                Edge {
                    request,
                    destination,
                }
            })
            .collect();
        View::Ready {
            edges,
            incomplete: self.incomplete,
            truncated: self.truncated,
        }
    }
}

fn resolve(source: &str, name: &str, can_open: &mut impl FnMut(&str) -> bool) -> Destination {
    let mut parts: Vec<&str> = source.split('/').collect();
    parts.pop();
    for part in name.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.pop().is_some() => {}
            ".." => return Destination::Unresolved,
            _ => parts.push(part),
        }
    }
    let base = parts.join("/");
    if !base.is_empty() && !clean_path(&base).is_ok_and(|clean| clean == base) {
        return Destination::Unresolved;
    }
    let directory_only =
        base.is_empty() || name.ends_with('/') || name.ends_with("/.") || name.ends_with("/..");
    if !directory_only && supported(&base) {
        return if can_open(&base) {
            Destination::Local(base)
        } else {
            Destination::Unresolved
        };
    }
    let index = if base.is_empty() {
        "index".to_owned()
    } else {
        format!("{base}/index")
    };
    let mut found = [(!directory_only).then_some(base), Some(index)]
        .into_iter()
        .flatten()
        .flat_map(|stem| {
            EXTENSIONS
                .iter()
                .map(move |extension| format!("{stem}.{extension}"))
        })
        .filter(|path| can_open(path));
    match (found.next(), found.next()) {
        (Some(path), None) => Destination::Local(path),
        (Some(_), Some(_)) => Destination::Ambiguous,
        _ => Destination::Unresolved,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_static_requests_and_keeps_source_order() {
        let source = "// import 'fake';\nimport {\n  foo\n} from './one';\nexport { bar } from '../two.js';\nimport 'node:fs';\nconst lazy = import('./lazy');\n";
        let View::Ready {
            edges,
            incomplete,
            truncated,
        } = read("src/main.ts", source)
            .unwrap()
            .view("src/main.ts", |path| {
                matches!(path, "src/one.ts" | "two.js")
            })
        else {
            panic!("expected imports");
        };
        assert!(!incomplete && !truncated);
        assert_eq!(edges.len(), 3);
        assert_eq!((edges[0].request.line, edges[0].request.column), (4, 8));
        assert!(matches!(&edges[0].destination, Destination::Local(path) if path == "src/one.ts"));
        assert!(edges[1].request.reexport);
        assert!(matches!(&edges[1].destination, Destination::Local(path) if path == "two.js"));
        assert!(matches!(edges[2].destination, Destination::Bare));
    }

    #[test]
    fn reports_ambiguous_and_outside_requests_without_links() {
        let View::Ready { edges, .. } = read(
            "src/main.ts",
            "import './x'; import '../../outside'; import 'https://host/x';",
        )
        .unwrap()
        .view("src/main.ts", |path| {
            matches!(path, "src/x.ts" | "src/x/index.js")
        }) else {
            panic!("expected imports");
        };
        assert!(matches!(edges[0].destination, Destination::Ambiguous));
        assert!(matches!(edges[1].destination, Destination::Unresolved));
        assert!(matches!(edges[2].destination, Destination::Omitted));
        assert!(edges[2].request.specifier.is_none());
        assert!(read("src/main.rs", "use std::fs;").is_none());
    }
}
