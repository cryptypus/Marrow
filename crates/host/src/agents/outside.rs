//! Tools of other MCP servers, for Marrow's own agents. The user lists the servers; a project
//! cannot. What they answer is information like any other.

use std::{
    collections::BTreeMap,
    sync::{Mutex, atomic::AtomicBool},
    time::Duration,
};

use rmcp::{
    RoleClient, ServiceExt,
    model::{CallToolRequestParams, ContentBlock},
    service::RunningService,
    transport::{
        StreamableHttpClientTransport, TokioChildProcess,
        child_process::process_wrap::tokio::{CommandWrap, KillOnDrop},
        streamable_http_client::StreamableHttpClientTransportConfig,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::models::{Offered, unless_stopped, wait};
use crate::{Error, Result, live::net::lock, process};

/// As other programs write it: a command to start, or an address.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Server {
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub url: Option<String>,
}

type Running = RunningService<RoleClient, ()>;

struct Known {
    server: Server,
    state: std::result::Result<(Running, Vec<Offered>), String>,
}

/// The servers that run, for all projects of this device.
#[derive(Default)]
pub struct Servers {
    known: Mutex<BTreeMap<String, Known>>,
    /// Held by whoever starts and ends servers, so that nobody else has to wait for that.
    changing: Mutex<()>,
}

const START: Duration = Duration::from_secs(30);
const CALL: Duration = Duration::from_secs(300);
const LONGEST: usize = 40_000;

async fn start(server: &Server) -> Result<(Running, Vec<Offered>)> {
    let running = match &server.url {
        Some(url) => {
            let config = StreamableHttpClientTransportConfig::with_uri(url.as_str());
            ().serve(StreamableHttpClientTransport::from_config(config))
                .await
                .map_err(Error::unknown)?
        }
        None => {
            let mut command = process::command(&server.command)?;
            command.args(&server.args).envs(&server.env);
            let mut command = CommandWrap::from(tokio::process::Command::from(command));
            // On Windows this ends all of it with Marrow, even if Marrow crashes.
            command.wrap(KillOnDrop);
            let (transport, _) = TokioChildProcess::builder(command)
                .stderr(std::process::Stdio::null())
                .spawn()?;
            ().serve(transport).await.map_err(Error::unknown)?
        }
    };
    let tools = running.list_all_tools().await.map_err(Error::unknown)?;
    let tools = tools
        .into_iter()
        .take(100)
        .map(|tool| Offered {
            name: tool.name.into_owned(),
            about: tool
                .description
                .unwrap_or_default()
                .chars()
                .take(1000)
                .collect(),
            schema: (*tool.input_schema).clone(),
        })
        .collect();
    Ok((running, tools))
}

/// The name of a tool as a model sees it: `server__tool`, with letters every provider takes.
fn full_name(server: &str, tool: &str) -> String {
    let clean = |text: &str| -> String {
        text.chars()
            .map(|letter| {
                if letter.is_ascii_alphanumeric() || matches!(letter, '-' | '_') {
                    letter
                } else {
                    '_'
                }
            })
            .collect()
    };
    let mut name = format!("{}__{}", clean(server), clean(tool));
    name.truncate(64);
    name
}

impl Servers {
    /// Starts the servers that are listed, all at the same time, and ends the others.
    pub fn set(&self, wanted: &BTreeMap<String, Server>) {
        let _changing = lock(&self.changing);
        let mut known = lock(&self.known);
        known.retain(|name, one| wanted.get(name) == Some(&one.server));
        let mut new = Vec::new();
        for (name, server) in wanted {
            if known.contains_key(name) {
                continue;
            }
            new.push((name.clone(), server.clone()));
            known.insert(
                name.clone(),
                Known {
                    server: server.clone(),
                    state: Err("It is starting".to_owned()),
                },
            );
        }
        drop(known);
        if new.is_empty() {
            return;
        }
        let started = wait(async {
            let mut starting = tokio::task::JoinSet::new();
            for (name, server) in new.clone() {
                starting.spawn(async move {
                    let state = match tokio::time::timeout(START, start(&server)).await {
                        Ok(state) => state.map_err(|error| error.message),
                        Err(_) => Err("It did not start in 30 seconds".to_owned()),
                    };
                    (name, state)
                });
            }
            // Each can be used as soon as it is there.
            while let Some(done) = starting.join_next().await {
                if let Ok((name, state)) = done
                    && let Some(one) = lock(&self.known).get_mut(&name)
                {
                    one.state = state;
                }
            }
        });
        if let Err(error) = started {
            let mut known = lock(&self.known);
            for (name, _) in new {
                if let Some(one) = known.get_mut(&name) {
                    one.state = Err(error.message.clone());
                }
            }
        }
    }

    /// How each server is: its tools, or why it does not work.
    pub fn states(&self) -> BTreeMap<String, std::result::Result<Vec<String>, String>> {
        lock(&self.known)
            .iter()
            .map(|(name, known)| {
                let state = match &known.state {
                    Ok((_, tools)) => Ok(tools.iter().map(|tool| tool.name.clone()).collect()),
                    Err(error) => Err(error.clone()),
                };
                (name.clone(), state)
            })
            .collect()
    }

    pub fn tools(&self) -> Vec<Offered> {
        lock(&self.known)
            .iter()
            .filter_map(|(name, known)| Some((name, known.state.as_ref().ok()?)))
            .flat_map(|(name, (_, tools))| {
                tools.iter().map(|tool| Offered {
                    name: full_name(name, &tool.name),
                    ..tool.clone()
                })
            })
            .collect()
    }

    pub fn call(
        &self,
        name: &str,
        args: &Value,
        stop: &AtomicBool,
    ) -> std::result::Result<String, String> {
        let (peer, tool) = lock(&self.known)
            .iter()
            .filter_map(|(server, known)| Some((server, known.state.as_ref().ok()?)))
            .find_map(|(server, (running, tools))| {
                let tool = tools
                    .iter()
                    .find(|tool| full_name(server, &tool.name) == name)?;
                Some((running.peer().clone(), tool.name.clone()))
            })
            .ok_or_else(|| format!("There is no tool {name}"))?;
        let mut params = CallToolRequestParams::new(tool);
        params.arguments = args.as_object().cloned();
        let result = wait(unless_stopped(stop, async {
            tokio::time::timeout(CALL, peer.call_tool(params))
                .await
                .map_err(|_| Error::unknown("The server did not answer in 5 minutes"))?
                .map_err(Error::unknown)
        }))
        .map_err(|error| error.message)?
        .map_err(|error| error.message)?;
        let mut text = String::new();
        for block in &result.content {
            match block {
                ContentBlock::Text(said) => {
                    text.push_str(&said.text);
                    text.push('\n');
                }
                _ => text.push_str("[something that is not text]\n"),
            }
        }
        if text.len() > LONGEST {
            text.truncate(text.floor_char_boundary(LONGEST));
            text.push_str("\n… cut");
        }
        if result.is_error == Some(true) {
            Err(text)
        } else {
            Ok(text)
        }
    }
}
