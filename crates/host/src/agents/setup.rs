//! Telling Claude Code, Codex, Cursor and Antigravity about Marrow. What will change is shown before, and only
//! what was shown is done.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::{Value, json};

use crate::{Error, Result, files, platform, process, share};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "is")]
pub enum Step {
    /// A command of the program itself.
    Run { command: Vec<String> },
    /// A file of its settings becomes this.
    #[serde(rename_all = "camelCase")]
    Write {
        file: PathBuf,
        before: Option<String>,
        after: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub program: String,
    pub name: String,
    /// Whether it seems to be on this computer.
    pub is_found: bool,
    /// Whether it already knows this Marrow.
    pub is_done: bool,
    pub step: Option<Step>,
    /// What to put in by hand, if it cannot be done here.
    pub text: String,
    pub problem: Option<String>,
    /// To be given back, so that nothing else is done than what was shown.
    pub seen: String,
}

/// Where the programs keep their settings.
#[derive(Debug, Clone)]
pub struct Homes {
    pub claude: PathBuf,
    pub codex: PathBuf,
    pub cursor: PathBuf,
    /// Shared by its desktop app, editor and command line, and in part with Gemini CLI.
    pub gemini: PathBuf,
}

impl Homes {
    pub fn of_user() -> Result<Self> {
        let home = platform::home();
        let own = |name: &str| std::env::var_os(name).map(PathBuf::from);
        Ok(Self {
            claude: own("CLAUDE_CONFIG_DIR").unwrap_or_else(|| home.clone()),
            codex: own("CODEX_HOME").unwrap_or_else(|| home.join(".codex")),
            cursor: home.join(".cursor"),
            gemini: home.join(".gemini"),
        })
    }
}

/// How `marrow mcp` is started for a program.
pub fn command(marrow: &Path, data_dir: Option<&Path>, program: &str) -> Vec<String> {
    let mut words = vec![
        marrow.to_string_lossy().into_owned(),
        "mcp".to_owned(),
        "--as".to_owned(),
        program.to_owned(),
    ];
    if let Some(dir) = data_dir {
        words.extend(["--data-dir".to_owned(), dir.to_string_lossy().into_owned()]);
    }
    words
}

pub const PROGRAMS: [&str; 4] = ["claude-code", "codex", "cursor", "antigravity"];

fn read(file: &Path) -> Result<Option<String>> {
    match fs::read(file) {
        Ok(bytes) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| Error::unknown(format!("{} is not a text", file.display()))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

/// Puts an entry into the file of Cursor or Antigravity and leaves everything else in it as it is written.
fn with_entry(before: Option<&str>, entry: &Value) -> std::result::Result<String, String> {
    let pretty = |value: &Value| serde_json::to_string_pretty(value).unwrap_or_default();
    let Some(text) = before.filter(|text| !text.trim().is_empty()) else {
        return Ok(pretty(&json!({ "mcpServers": { "marrow": entry } })) + "\n");
    };
    let mut wanted: Value = serde_json::from_str(text)
        .map_err(|_| "Its settings are not plain JSON, so add this yourself.".to_owned())?;
    if !wanted.is_object() || wanted.get("mcpServers").is_some_and(|all| !all.is_object()) {
        return Err("Its settings look different than expected, so add this yourself.".to_owned());
    }
    let has_marrow = wanted["mcpServers"].get("marrow").is_some();
    let is_empty = wanted["mcpServers"]
        .as_object()
        .is_none_or(serde_json::Map::is_empty);
    wanted["mcpServers"]["marrow"] = entry.clone();
    let at = text
        .find("\"mcpServers\"")
        .and_then(|start| Some(start + text[start..].find('{')? + 1));
    if let Some(at) = at.filter(|_| !has_marrow) {
        let inner = pretty(entry).replace('\n', "\n    ");
        let comma = if is_empty { "\n  " } else { "," };
        let after = format!(
            "{}\n    \"marrow\": {inner}{comma}{}",
            &text[..at],
            &text[at..]
        );
        if serde_json::from_str::<Value>(&after).is_ok_and(|value| value == wanted) {
            return Ok(after);
        }
    }
    Ok(pretty(&wanted) + "\n")
}

const ANTIGRAVITY_MCP_ALLOW: &str = "mcp(marrow/*)";

fn has_antigravity_allow(before: Option<&str>) -> bool {
    before
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .and_then(|value| value.get("permissions")?.get("allow")?.as_array().cloned())
        .is_some_and(|rules| {
            rules
                .iter()
                .any(|rule| rule.as_str() == Some(ANTIGRAVITY_MCP_ALLOW))
        })
}

/// Adds or removes `mcp(marrow/*)` in Antigravity CLI's `settings.json`, keeping everything else.
fn with_antigravity_allow(
    before: Option<&str>,
    allow: bool,
) -> std::result::Result<String, String> {
    let pretty = |value: &Value| serde_json::to_string_pretty(value).unwrap_or_default() + "\n";
    let Some(text) = before.filter(|text| !text.trim().is_empty()) else {
        return Ok(if allow {
            pretty(&json!({ "permissions": { "allow": [ANTIGRAVITY_MCP_ALLOW] } }))
        } else {
            "{}\n".to_owned()
        });
    };
    let mut root: Value = serde_json::from_str(text)
        .map_err(|_| "Its settings are not plain JSON, so change this yourself.".to_owned())?;
    let Some(object) = root.as_object_mut() else {
        return Err(
            "Its settings look different than expected, so change this yourself.".to_owned(),
        );
    };
    let permissions = object
        .entry("permissions")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| {
            "Its permissions section looks different than expected, so change this yourself."
                .to_owned()
        })?;
    let rules = permissions
        .entry("allow")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or_else(|| {
            "Its permissions.allow list looks different than expected, so change this yourself."
                .to_owned()
        })?;
    if allow {
        if !rules
            .iter()
            .any(|rule| rule.as_str() == Some(ANTIGRAVITY_MCP_ALLOW))
        {
            rules.push(json!(ANTIGRAVITY_MCP_ALLOW));
        }
    } else {
        rules.retain(|rule| rule.as_str() != Some(ANTIGRAVITY_MCP_ALLOW));
    }
    Ok(pretty(&root))
}

/// Puts our table into the file of Codex, or replaces it, and leaves the rest as it is.
fn with_table(before: Option<&str>, words: &[String]) -> String {
    let quoted = |word: &String| serde_json::to_string(word).unwrap_or_default();
    let args: Vec<String> = words[1..].iter().map(quoted).collect();
    let table = format!(
        "[mcp_servers.marrow]\ncommand = {}\nargs = [{}]\n",
        quoted(&words[0]),
        args.join(", ")
    );
    let before = before.unwrap_or_default();
    let mut kept = String::new();
    let mut is_ours = false;
    for line in before.split_inclusive('\n') {
        let start = line.trim();
        if start.starts_with('[') {
            is_ours = start.starts_with("[mcp_servers.marrow]")
                || start.starts_with("[mcp_servers.marrow.");
        }
        if !is_ours {
            kept.push_str(line);
        }
    }
    let kept = kept.trim_end();
    if kept.is_empty() {
        table
    } else {
        format!("{kept}\n\n{table}")
    }
}

/// What `claude mcp add` wrote, only to see whether it is there already.
fn claude_knows(homes: &Homes, words: &[String]) -> bool {
    let entry = read(&homes.claude.join(".claude.json"))
        .ok()
        .flatten()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .map(|settings| settings["mcpServers"]["marrow"].clone());
    entry.is_some_and(|entry| {
        entry["command"] == words[0].as_str()
            && entry["args"].as_array().is_some_and(|args| {
                args.iter()
                    .filter_map(Value::as_str)
                    .eq(words[1..].iter().map(String::as_str))
            })
    })
}

fn has_claude_entry(homes: &Homes) -> bool {
    read(&homes.claude.join(".claude.json"))
        .ok()
        .flatten()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .is_some_and(|settings| settings["mcpServers"].get("marrow").is_some())
}

pub fn plan(program: &str, marrow: &Path, data_dir: Option<&Path>, homes: &Homes) -> Result<Plan> {
    let words = command(marrow, data_dir, program);
    let entry = json!({ "command": words[0], "args": words[1..] });
    let mut problem = None;
    let (name, is_found, is_done, step, text) = match program {
        "claude-code" => {
            let mut whole: Vec<String> =
                ["claude", "mcp", "add", "--scope", "user", "marrow", "--"]
                    .map(str::to_owned)
                    .to_vec();
            whole.extend(words.iter().cloned());
            let is_found = platform::find_program("claude").is_some();
            if !is_found {
                problem = Some("The command claude was not found on this computer.".to_owned());
            }
            (
                "Claude Code",
                is_found,
                claude_knows(homes, &words),
                is_found.then(|| Step::Run {
                    command: whole.clone(),
                }),
                shown(&whole),
            )
        }
        "codex" => {
            let file = homes.codex.join("config.toml");
            let before = read(&file)?;
            let after = with_table(before.as_deref(), &words);
            let is_done = before.as_deref() == Some(after.as_str());
            (
                "Codex",
                homes.codex.is_dir() || platform::find_program("codex").is_some(),
                is_done,
                Some(Step::Write {
                    file,
                    before,
                    after,
                }),
                with_table(None, &words),
            )
        }
        "cursor" | "antigravity" => {
            let (name, file, is_found) = if program == "cursor" {
                (
                    "Cursor",
                    homes.cursor.join("mcp.json"),
                    homes.cursor.is_dir(),
                )
            } else {
                // The folder alone may be from Gemini CLI, which reads another file.
                let is_found = ["antigravity", "antigravity-cli"]
                    .iter()
                    .any(|part| homes.gemini.join(part).is_dir())
                    || platform::find_program("agy").is_some();
                (
                    "Antigravity",
                    homes.gemini.join("config").join("mcp_config.json"),
                    is_found,
                )
            };
            let before = read(&file)?;
            let text = with_entry(None, &entry).unwrap_or_default();
            let known = before
                .as_deref()
                .and_then(|text| serde_json::from_str::<Value>(text).ok());
            let is_done = known.is_some_and(|value| value["mcpServers"]["marrow"] == entry);
            let step = match with_entry(before.as_deref(), &entry) {
                Ok(after) => Some(Step::Write {
                    file,
                    before,
                    after,
                }),
                Err(why) => {
                    problem = Some(why);
                    None
                }
            };
            (name, is_found, is_done, step, text)
        }
        "antigravity-allow" | "antigravity-disallow" => {
            let allow = program == "antigravity-allow";
            let is_found = ["antigravity", "antigravity-cli"]
                .iter()
                .any(|part| homes.gemini.join(part).is_dir())
                || platform::find_program("agy").is_some();
            let file = homes.gemini.join("antigravity-cli").join("settings.json");
            let before = read(&file)?;
            let is_allowed = has_antigravity_allow(before.as_deref());
            let is_done = if allow { is_allowed } else { !is_allowed };
            let text = serde_json::to_string_pretty(&json!({
                "permissions": { "allow": [ANTIGRAVITY_MCP_ALLOW] }
            }))
            .unwrap_or_default();
            let step = match with_antigravity_allow(before.as_deref(), allow) {
                Ok(after) => Some(Step::Write {
                    file,
                    before,
                    after,
                }),
                Err(why) => {
                    problem = Some(why);
                    None
                }
            };
            ("Antigravity", is_found, is_done, step, text)
        }
        _ => {
            return Ok(Plan {
                program: program.to_owned(),
                name: "Another program".to_owned(),
                is_found: true,
                is_done: false,
                step: None,
                text: serde_json::to_string_pretty(&json!({ "mcpServers": { "marrow": entry } }))
                    .unwrap_or_default(),
                problem: None,
                seen: String::new(),
            });
        }
    };
    let seen = share::digest_hex(&serde_json::to_vec(&step).map_err(Error::unknown)?);
    Ok(Plan {
        program: program.to_owned(),
        name: name.to_owned(),
        is_found,
        is_done,
        step,
        text,
        problem,
        seen,
    })
}

fn shown(words: &[String]) -> String {
    let quote = |word: &String| {
        if word.contains([' ', '"', '\'']) {
            format!("\"{word}\"")
        } else {
            word.clone()
        }
    };
    words.iter().map(quote).collect::<Vec<_>>().join(" ")
}

/// Does what was shown, or nothing if it would be something else by now.
pub fn apply(
    program: &str,
    seen: &str,
    marrow: &Path,
    data_dir: Option<&Path>,
    homes: &Homes,
) -> Result<()> {
    let plan = plan(program, marrow, data_dir, homes)?;
    if plan.seen != seen {
        return Err(Error::unknown(
            "The settings of this program have changed meanwhile. Look at them again.",
        ));
    }
    match plan.step {
        None => Err(Error::unknown(
            plan.problem
                .unwrap_or_else(|| "There is nothing to do".to_owned()),
        )),
        Some(Step::Write { file, after, .. }) => {
            files::write(&file, after.as_bytes(), true, true)?;
            Ok(())
        }
        Some(Step::Run { command }) => {
            // It refuses to replace an entry of the same name.
            if has_claude_entry(homes) {
                run(&["claude", "mcp", "remove", "--scope", "user", "marrow"].map(str::to_owned))?;
            }
            run(&command)
        }
    }
}

fn run(words: &[String]) -> Result<()> {
    let output = process::command(&words[0])?.args(&words[1..]).output()?;
    if output.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&output.stderr);
    Err(Error::unknown(format!(
        "{} failed: {}",
        words[..3.min(words.len())].join(" "),
        said.trim()
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn homes(dir: &Path) -> Homes {
        Homes {
            claude: dir.join("claude"),
            codex: dir.join("codex"),
            cursor: dir.join("cursor"),
            gemini: dir.join("gemini"),
        }
    }

    #[test]
    fn what_others_wrote_stays() {
        let dir = tempfile::tempdir().unwrap();
        let homes = homes(dir.path());
        let marrow = Path::new(r"C:\Program Files\Marrow\marrow.exe");
        fs::create_dir_all(&homes.codex).unwrap();
        fs::create_dir_all(&homes.cursor).unwrap();
        let toml = "# mine\nmodel = \"x\"\n\n[mcp_servers.other]\ncommand = \"o\"\n";
        let json =
            "{\n  \"mcpServers\": {\n    \"other\": { \"command\": \"o\" }\n  },\n  \"z\": 1\n}\n";
        fs::write(homes.codex.join("config.toml"), toml).unwrap();
        fs::write(homes.cursor.join("mcp.json"), json).unwrap();
        for program in ["codex", "cursor"] {
            let plan_it = || plan(program, marrow, None, &homes).unwrap();
            let first = plan_it();
            assert!(first.is_found && !first.is_done);
            apply(program, &first.seen, marrow, None, &homes).unwrap();
            assert!(plan_it().is_done, "{program}");
        }
        let after = fs::read_to_string(homes.codex.join("config.toml")).unwrap();
        assert!(after.starts_with(toml.trim_end()), "{after}");
        assert!(after.contains(r#"command = "C:\\Program Files\\Marrow\\marrow.exe""#));
        let after = fs::read_to_string(homes.cursor.join("mcp.json")).unwrap();
        assert!(
            after.contains("    \"other\": { \"command\": \"o\" }\n  },\n  \"z\": 1"),
            "{after}"
        );
        // Another place of Marrow replaces only our own entry.
        for program in ["codex", "cursor"] {
            let marrow = Path::new("/opt/marrow");
            let again = plan(program, marrow, None, &homes).unwrap();
            assert!(!again.is_done);
            apply(program, &again.seen, marrow, None, &homes).unwrap();
        }
        let after = fs::read_to_string(homes.codex.join("config.toml")).unwrap();
        assert_eq!(after.matches("[mcp_servers.marrow]").count(), 1);
        assert!(after.contains("/opt/marrow") && after.contains("[mcp_servers.other]"));
        let after = fs::read_to_string(homes.cursor.join("mcp.json")).unwrap();
        assert!(after.contains("/opt/marrow") && after.contains("\"other\""));
    }

    #[test]
    fn antigravity_is_told_in_its_own_file() {
        let dir = tempfile::tempdir().unwrap();
        let homes = homes(dir.path());
        let marrow = Path::new("/opt/marrow");
        let plan_it = || plan("antigravity", marrow, None, &homes).unwrap();
        let file = homes.gemini.join("config").join("mcp_config.json");
        fs::create_dir_all(homes.gemini.join("antigravity")).unwrap();
        let first = plan_it();
        assert!(first.is_found && !first.is_done);
        apply("antigravity", &first.seen, marrow, None, &homes).unwrap();
        assert!(plan_it().is_done);

        let json = "{\n  \"mcpServers\": {\n    \"other\": { \"serverUrl\": \"u\" }\n  }\n}\n";
        fs::write(&file, json).unwrap();
        apply("antigravity", &plan_it().seen, marrow, None, &homes).unwrap();
        let after = fs::read_to_string(&file).unwrap();
        assert!(
            after.contains("    \"other\": { \"serverUrl\": \"u\" }\n"),
            "{after}"
        );
        let known: Value = serde_json::from_str(&after).unwrap();
        assert_eq!(
            known["mcpServers"]["marrow"],
            json!({ "command": "/opt/marrow", "args": ["mcp", "--as", "antigravity"] })
        );
    }

    #[test]
    fn only_what_was_shown_is_done() {
        let dir = tempfile::tempdir().unwrap();
        let homes = homes(dir.path());
        let marrow = Path::new("/opt/marrow");
        let shown = plan("cursor", marrow, None, &homes).unwrap();
        fs::create_dir_all(&homes.cursor).unwrap();
        fs::write(homes.cursor.join("mcp.json"), "{ \"a\": 1 }").unwrap();
        assert!(apply("cursor", &shown.seen, marrow, None, &homes).is_err());
        assert_eq!(
            fs::read_to_string(homes.cursor.join("mcp.json")).unwrap(),
            "{ \"a\": 1 }"
        );
        fs::write(homes.cursor.join("mcp.json"), "{ // with a remark\n}").unwrap();
        let odd = plan("cursor", marrow, None, &homes).unwrap();
        assert!(odd.step.is_none() && odd.problem.is_some());
    }

    #[test]
    fn antigravity_cli_can_allow_and_remove_marrow_tools() {
        let dir = tempfile::tempdir().unwrap();
        let homes = homes(dir.path());
        let marrow = Path::new("/opt/marrow");
        let file = homes.gemini.join("antigravity-cli").join("settings.json");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(
            &file,
            "{\n  \"theme\": \"dark\",\n  \"permissions\": { \"allow\": [\"mcp(other/*)\"] }\n}\n",
        )
        .unwrap();

        let allow = plan("antigravity-allow", marrow, None, &homes).unwrap();
        assert!(allow.is_found && !allow.is_done);
        apply("antigravity-allow", &allow.seen, marrow, None, &homes).unwrap();
        assert!(
            plan("antigravity-allow", marrow, None, &homes)
                .unwrap()
                .is_done
        );

        let after: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(after["theme"], "dark");
        assert_eq!(
            after["permissions"]["allow"],
            json!(["mcp(other/*)", "mcp(marrow/*)"])
        );

        let remove = plan("antigravity-disallow", marrow, None, &homes).unwrap();
        assert!(!remove.is_done);
        apply("antigravity-disallow", &remove.seen, marrow, None, &homes).unwrap();
        assert!(
            !plan("antigravity-allow", marrow, None, &homes)
                .unwrap()
                .is_done
        );

        let after: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(after["permissions"]["allow"], json!(["mcp(other/*)"]));
    }
}
