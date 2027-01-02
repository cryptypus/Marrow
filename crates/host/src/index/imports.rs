//! Static ES module requests and conservative local links for JavaScript and TypeScript.

use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingEdge {
    pub source: String,
    pub request: Request,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencySummary {
    pub indexed_files: usize,
    pub total_local_edges: usize,
    pub cycle_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum View {
    Indexing,
    Unsupported,
    Unavailable,
    Ready {
        edges: Vec<Edge>,
        incoming: Vec<IncomingEdge>,
        cycles: Vec<Vec<String>>,
        summary: DependencySummary,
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

const MAX_CYCLES: usize = 20;
const MAX_CYCLE_DEPTH: usize = 16;

impl Parsed {
    #[cfg(test)]
    pub(super) fn view(self, source: &str, mut can_open: impl FnMut(&str) -> bool) -> View {
        let edges = self.resolve_edges(source, &mut can_open);
        View::Ready {
            edges,
            incoming: Vec::new(),
            cycles: Vec::new(),
            summary: DependencySummary::default(),
            incomplete: self.incomplete,
            truncated: self.truncated,
        }
    }

    fn resolve_edges(&self, source: &str, can_open: &mut impl FnMut(&str) -> bool) -> Vec<Edge> {
        self.requests
            .iter()
            .cloned()
            .map(|request| {
                let destination = match request.specifier.as_deref() {
                    None => Destination::Omitted,
                    Some(name) if name.starts_with("./") || name.starts_with("../") => {
                        resolve(source, name, can_open)
                    }
                    Some(_) => Destination::Bare,
                };
                Edge {
                    request,
                    destination,
                }
            })
            .collect()
    }
}

/// Computes outgoing edges for `target`, incoming edges from all indexed files, circular
/// dependency chains involving `target`, and a project-wide dependency summary.
pub(super) fn analyze<'a>(
    target: &str,
    parsed: Parsed,
    all_files: impl Iterator<Item = (&'a str, &'a Parsed)>,
    mut can_open: impl FnMut(&str) -> bool,
) -> View {
    let edges = parsed.resolve_edges(target, &mut can_open);
    let mut incoming = Vec::new();
    let mut graph: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut indexed_files = 0usize;
    let mut total_local_edges = 0usize;

    for (source, file_parsed) in all_files {
        indexed_files += 1;
        let mut local_targets = Vec::new();
        for request in &file_parsed.requests {
            let Some(spec) = request.specifier.as_deref() else {
                continue;
            };
            if !spec.starts_with("./") && !spec.starts_with("../") {
                continue;
            }
            if let Destination::Local(dest) = resolve(source, spec, &mut can_open) {
                total_local_edges += 1;
                if dest == target {
                    incoming.push(IncomingEdge {
                        source: source.to_owned(),
                        request: request.clone(),
                    });
                }
                if !local_targets.contains(&dest) {
                    local_targets.push(dest);
                }
            }
        }
        graph.insert(source.to_owned(), local_targets);
    }

    incoming.sort_by(|a, b| {
        a.source
            .cmp(&b.source)
            .then_with(|| a.request.line.cmp(&b.request.line))
            .then_with(|| a.request.column.cmp(&b.request.column))
    });

    let cycles = find_cycles_for(target, &graph);
    let cycle_count = count_project_cycles(&graph);

    View::Ready {
        edges,
        incoming,
        cycles,
        summary: DependencySummary {
            indexed_files,
            total_local_edges,
            cycle_count,
        },
        incomplete: parsed.incomplete,
        truncated: parsed.truncated,
    }
}

fn find_cycles_for(start: &str, graph: &BTreeMap<String, Vec<String>>) -> Vec<Vec<String>> {
    let mut found = Vec::new();
    let mut path = vec![start.to_owned()];
    let mut visited = BTreeSet::new();
    visited.insert(start.to_owned());

    fn dfs(
        current: &str,
        start: &str,
        graph: &BTreeMap<String, Vec<String>>,
        path: &mut Vec<String>,
        visited: &mut BTreeSet<String>,
        found: &mut Vec<Vec<String>>,
    ) {
        if found.len() >= MAX_CYCLES || path.len() > MAX_CYCLE_DEPTH {
            return;
        }
        let Some(neighbors) = graph.get(current) else {
            return;
        };
        for next in neighbors {
            if next == start {
                let mut cycle = path.clone();
                cycle.push(start.to_owned());
                found.push(cycle);
                if found.len() >= MAX_CYCLES {
                    return;
                }
            } else if !visited.contains(next) {
                visited.insert(next.clone());
                path.push(next.clone());
                dfs(next, start, graph, path, visited, found);
                path.pop();
                visited.remove(next);
            }
        }
    }

    dfs(start, start, graph, &mut path, &mut visited, &mut found);
    found
}

/// Counts files that participate in at least one cycle in the project's local import graph.
fn count_project_cycles(graph: &BTreeMap<String, Vec<String>>) -> usize {
    // Tarjan's strongly connected components: any SCC of size > 1 or self-loop is a cycle.
    let mut index = 0u32;
    let mut indices: BTreeMap<&str, u32> = BTreeMap::new();
    let mut lowlink: BTreeMap<&str, u32> = BTreeMap::new();
    let mut on_stack: BTreeSet<&str> = BTreeSet::new();
    let mut stack: Vec<&str> = Vec::new();
    let mut cycle_groups = 0usize;

    #[allow(clippy::too_many_arguments)]
    fn strongconnect<'a>(
        v: &'a str,
        graph: &'a BTreeMap<String, Vec<String>>,
        index: &mut u32,
        indices: &mut BTreeMap<&'a str, u32>,
        lowlink: &mut BTreeMap<&'a str, u32>,
        on_stack: &mut BTreeSet<&'a str>,
        stack: &mut Vec<&'a str>,
        cycle_groups: &mut usize,
    ) {
        indices.insert(v, *index);
        lowlink.insert(v, *index);
        *index += 1;
        stack.push(v);
        on_stack.insert(v);

        if let Some(neighbors) = graph.get(v) {
            for w in neighbors {
                let w_str = w.as_str();
                if !indices.contains_key(w_str) {
                    strongconnect(
                        w_str,
                        graph,
                        index,
                        indices,
                        lowlink,
                        on_stack,
                        stack,
                        cycle_groups,
                    );
                    let low_w = lowlink[w_str];
                    let low_v = lowlink[v];
                    lowlink.insert(v, low_v.min(low_w));
                } else if on_stack.contains(w_str) {
                    let idx_w = indices[w_str];
                    let low_v = lowlink[v];
                    lowlink.insert(v, low_v.min(idx_w));
                }
            }
        }

        if lowlink[v] == indices[v] {
            let mut component = Vec::new();
            while let Some(w) = stack.pop() {
                on_stack.remove(w);
                component.push(w);
                if w == v {
                    break;
                }
            }
            let has_self_loop = component.len() == 1
                && graph
                    .get(component[0])
                    .is_some_and(|n| n.iter().any(|x| x == component[0]));
            if component.len() > 1 || has_self_loop {
                *cycle_groups += 1;
            }
        }
    }

    for node in graph.keys() {
        if !indices.contains_key(node.as_str()) {
            strongconnect(
                node.as_str(),
                graph,
                &mut index,
                &mut indices,
                &mut lowlink,
                &mut on_stack,
                &mut stack,
                &mut cycle_groups,
            );
        }
    }
    cycle_groups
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
            ..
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

    #[test]
    fn analyzes_incoming_edges_and_circular_dependencies() {
        let a = read("src/a.ts", "import './b';\n").unwrap();
        let b = read("src/b.ts", "import './c';\n").unwrap();
        let c = read("src/c.ts", "import './a';\n").unwrap();
        let d = read("src/d.ts", "import './b';\n").unwrap();
        let files = [
            ("src/a.ts", &a),
            ("src/b.ts", &b),
            ("src/c.ts", &c),
            ("src/d.ts", &d),
        ];
        let View::Ready {
            edges,
            incoming,
            cycles,
            summary,
            ..
        } = analyze("src/b.ts", b.clone(), files.into_iter(), |path| {
            matches!(path, "src/a.ts" | "src/b.ts" | "src/c.ts" | "src/d.ts")
        })
        else {
            panic!("expected ready view");
        };
        assert_eq!(edges.len(), 1);
        let sources: Vec<&str> = incoming.iter().map(|i| i.source.as_str()).collect();
        assert_eq!(sources, vec!["src/a.ts", "src/d.ts"]);
        assert_eq!(
            cycles,
            vec![vec!["src/b.ts", "src/c.ts", "src/a.ts", "src/b.ts"]]
        );
        assert_eq!(summary.indexed_files, 4);
        assert_eq!(summary.total_local_edges, 4);
        assert_eq!(summary.cycle_count, 1);
    }
}
