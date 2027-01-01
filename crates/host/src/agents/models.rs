//! Talking to models: Claude through Anthropic's own library, and everything with OpenAI's chat
//! interface, which most local servers have too.

use std::{
    future::Future,
    sync::{
        OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use anthropic::types::beta::messages::{
    BetaCacheControl, BetaContentBlock, BetaContentBlockParam, BetaEffortLevel, BetaFallbacksParam,
    BetaMessageParam, BetaOutputConfig, BetaStopDetails, BetaStopReason, BetaTool,
    BetaToolInputSchema, BetaToolResultBlockParam, MessageCreateParams,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::runtime::Runtime;

use super::{keys::Keys, workshop::Usage};
use crate::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Provider {
    Anthropic,
    /// Anything with OpenAI's chat interface.
    Openai,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    /// What the user calls it.
    pub name: String,
    pub provider: Provider,
    /// Nothing for the provider's own address.
    #[serde(default)]
    pub url: Option<String>,
    pub model: String,
    /// How much it thinks, for those that let one choose.
    #[serde(default)]
    pub effort: Option<String>,
    /// The longest answer.
    #[serde(default)]
    pub max_tokens: Option<u32>,
    /// How much fits into one request. A long conversation is summed up before.
    #[serde(default)]
    pub context: Option<u64>,
}

const OPENAI: &str = "https://api.openai.com/v1";
const CLAUDE_TOKENS: u32 = 32_000;
const CONTEXT: u64 = 160_000;

impl Model {
    /// Under which name its key is kept: models at the same address share one.
    pub fn key_name(&self) -> String {
        match (&self.url, self.provider) {
            (Some(url), _) => url.trim_end_matches('/').to_owned(),
            (None, Provider::Anthropic) => "anthropic".to_owned(),
            (None, Provider::Openai) => "openai".to_owned(),
        }
    }

    pub fn room(&self) -> u64 {
        self.context.unwrap_or(CONTEXT)
    }

    fn is_local(&self) -> bool {
        self.url
            .as_deref()
            .and_then(|url| reqwest::Url::parse(url).ok())
            .is_some_and(|url| {
                matches!(url.scheme(), "http" | "https")
                    && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
            })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "is")]
pub enum Part {
    Text {
        text: String,
    },
    Call {
        id: String,
        name: String,
        args: Value,
    },
    #[serde(rename_all = "camelCase")]
    Result {
        id: String,
        text: String,
        is_error: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "by")]
pub enum Turn {
    User {
        parts: Vec<Part>,
    },
    Model {
        parts: Vec<Part>,
        /// As the provider sent it, which has to go back unchanged: its thoughts are signed.
        raw: Option<Vec<Value>>,
        /// Which model said it.
        model: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Offered {
    pub name: String,
    pub about: String,
    pub schema: Map<String, Value>,
}

#[derive(Debug, Clone, Default)]
pub struct Request {
    pub system: String,
    pub turns: Vec<Turn>,
    pub tools: Vec<Offered>,
    /// Less for what has to be quick.
    pub max_tokens: Option<u32>,
    pub effort: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum End {
    Done,
    /// It wants tools to be used.
    Tools,
    /// It was too long. Calls in it may not be whole.
    Cut,
    Refused(String),
}

#[derive(Debug, Clone)]
pub struct Reply {
    pub parts: Vec<Part>,
    pub raw: Option<Vec<Value>>,
    pub usage: Usage,
    pub end: End,
}

/// Something new in an answer that is still on its way.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Piece {
    Text(String),
    /// It thinks, or writes a call.
    Busy,
}

/// Waits for something from the network. The window's requests already run on a runtime of their own,
/// whose thread has to be told that it is going to wait.
pub fn wait<T>(work: impl Future<Output = T>) -> Result<T> {
    let runtime = runtime()?;
    Ok(tokio::task::block_in_place(|| runtime.block_on(work)))
}

/// Runs what waits for the network. Started when it is first needed.
fn runtime() -> Result<&'static Runtime> {
    static RUNTIME: OnceLock<std::result::Result<Runtime, String>> = OnceLock::new();
    RUNTIME
        .get_or_init(|| {
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .thread_name("models")
                .enable_all()
                .build()
                .map_err(|error| error.to_string())
        })
        .as_ref()
        .map_err(Error::unknown)
}

const STOPPED: &str = "Stopped";

pub fn is_stopped(error: &Error) -> bool {
    error.message == STOPPED
}

/// Gives up on something as soon as `stop` is set, which also ends its connection.
pub(super) async fn unless_stopped<T>(
    stop: &AtomicBool,
    work: impl Future<Output = Result<T>>,
) -> Result<T> {
    let mut work = std::pin::pin!(work);
    loop {
        if stop.load(Ordering::Acquire) {
            return Err(Error::unknown(STOPPED));
        }
        tokio::select! {
            biased;
            result = &mut work => return result,
            () = tokio::time::sleep(Duration::from_millis(20)) => {}
        }
    }
}

fn no_key(model: &Model) -> Error {
    Error::unknown(format!(
        "There is no key for {}. Add one under Models in the Agents view.",
        model.key_name()
    ))
}

/// Never lets a key into a message, whatever a server says.
fn without(key: Option<&str>, error: impl std::fmt::Display) -> Error {
    let mut text = error.to_string();
    if let Some(key) = key.filter(|key| !key.is_empty()) {
        text = text.replace(key, "…");
    }
    Error::unknown(text)
}

pub async fn ask(
    model: &Model,
    keys: &dyn Keys,
    request: &Request,
    stop: &AtomicBool,
    heard: &(dyn Fn(Piece) + Sync),
) -> Result<Reply> {
    if stop.load(Ordering::Acquire) {
        return Err(Error::unknown(STOPPED));
    }
    let key = keys.read(&model.key_name())?;
    let work = async {
        match model.provider {
            Provider::Anthropic => ask_claude(model, key.as_deref(), request, heard).await,
            Provider::Openai => ask_openai(model, key.as_deref(), request, heard).await,
        }
    };
    unless_stopped(stop, work).await
}

fn claude(model: &Model, key: Option<&str>) -> Result<anthropic::Client> {
    // Without a key of its own, the provider's own address may use the sign-in of Anthropic's
    // tools. Any other address gets only what was saved for it.
    let builder = match (key, &model.url) {
        (Some(key), Some(url)) => anthropic::Client::builder().api_key(key).base_url(url),
        (Some(key), None) => anthropic::Client::builder().api_key(key),
        (None, None) => anthropic::ClientBuilder::from_env(),
        (None, Some(url)) if model.is_local() => {
            anthropic::Client::builder().api_key("none").base_url(url)
        }
        (None, Some(_)) => return Err(no_key(model)),
    };
    builder.build().map_err(|error| without(key, error))
}

fn block(value: Value) -> Result<BetaContentBlockParam> {
    BetaContentBlockParam::try_from(value).map_err(Error::unknown)
}

fn claude_turn(turn: &Turn) -> Result<BetaMessageParam> {
    let part = |part: &Part| -> Option<Result<BetaContentBlockParam>> {
        match part {
            Part::Text { text } if text.is_empty() => None,
            Part::Text { text } => Some(Ok(BetaContentBlockParam::text(text))),
            Part::Call { id, name, args } => Some(block(
                json!({ "type": "tool_use", "id": id, "name": name, "input": args }),
            )),
            Part::Result { id, text, is_error } => {
                Some(Ok(BetaToolResultBlockParam::new(id.as_str())
                    .content(text.as_str())
                    .is_error(*is_error)
                    .into()))
            }
        }
    };
    Ok(match turn {
        Turn::User { parts } => {
            BetaMessageParam::user(parts.iter().filter_map(part).collect::<Result<Vec<_>>>()?)
        }
        Turn::Model {
            raw: Some(raw),
            parts,
            ..
        } if !raw.is_empty() => {
            // The API takes no empty texts back.
            let blocks: Result<Vec<_>> = raw
                .iter()
                .filter(|value| value["type"] != "text" || value["text"] != "")
                .cloned()
                .map(block)
                .collect();
            let blocks = match blocks {
                Ok(blocks) => blocks,
                Err(_) => parts.iter().filter_map(part).collect::<Result<Vec<_>>>()?,
            };
            BetaMessageParam::assistant(blocks)
        }
        Turn::Model { parts, .. } => {
            BetaMessageParam::assistant(parts.iter().filter_map(part).collect::<Result<Vec<_>>>()?)
        }
    })
}

const FALLBACK: &str = "server-side-fallback-2026-07-01";

/// Whether another model may answer when this one's filters decline without need.
fn has_fallback(model: &str) -> bool {
    [
        "claude-fable-5",
        "claude-opus-5",
        "claude-sonnet-5-5",
        "claude-sonnet-5-6",
    ]
    .iter()
    .any(|name| model.starts_with(name))
}

fn effort(name: Option<&String>) -> Option<BetaEffortLevel> {
    match name?.as_str() {
        "low" => Some(BetaEffortLevel::Low),
        "medium" => Some(BetaEffortLevel::Medium),
        "high" => Some(BetaEffortLevel::High),
        "xhigh" => Some(BetaEffortLevel::XHigh),
        "max" => Some(BetaEffortLevel::Max),
        _ => None,
    }
}

async fn ask_claude(
    model: &Model,
    key: Option<&str>,
    request: &Request,
    heard: &(dyn Fn(Piece) + Sync),
) -> Result<Reply> {
    let client = claude(model, key)?;
    let turns: Vec<BetaMessageParam> = request
        .turns
        .iter()
        .map(claude_turn)
        .collect::<Result<_>>()?;
    let limit = request
        .max_tokens
        .or(model.max_tokens)
        .unwrap_or(CLAUDE_TOKENS);
    let mut params = MessageCreateParams::new(model.model.as_str(), turns, i64::from(limit))
        .system(request.system.as_str())
        // The same beginning is sent again and again in a conversation.
        .cache_control(BetaCacheControl::ephemeral());
    if model.url.is_none() {
        // Kept for every model, because an earlier answer may have come from a fallback.
        params = params.add_beta(FALLBACK);
        if has_fallback(&model.model) {
            params = params.fallbacks(BetaFallbacksParam::Default);
        }
    }
    if let Some(level) = effort(request.effort.as_ref().or(model.effort.as_ref())) {
        params = params.output_config(BetaOutputConfig::new().effort(level));
    }
    for tool in &request.tools {
        let schema = BetaToolInputSchema::try_from(Value::Object(tool.schema.clone()))
            .map_err(Error::unknown)?;
        let mut offered =
            BetaTool::new(tool.name.as_str(), schema).description(tool.about.as_str());
        if model.url.is_none() {
            // Whole files are written in calls. Other servers may not know this field.
            offered = offered.eager_input_streaming(true);
        }
        params = params.add_tool(offered);
    }
    let mut stream = client
        .beta()
        .messages()
        .create_stream(params)
        .accumulate()
        .await
        .map_err(|error| without(key, error))?;
    while let Some(event) = stream
        .try_next()
        .await
        .map_err(|error| without(key, error))?
    {
        heard(match event.text_delta() {
            Some(text) => Piece::Text(text.to_owned()),
            None => Piece::Busy,
        });
    }
    let message = stream
        .final_message()
        .await
        .map_err(|error| without(key, error))?;
    // What came before another model took over belongs to the one that declined.
    let boundary = message
        .content
        .iter()
        .rposition(|block| block.kind() == "fallback")
        .unwrap_or(0);
    let content: Vec<&BetaContentBlock> = message
        .content
        .iter()
        .enumerate()
        .filter(|(at, block)| {
            *at >= boundary
                || !matches!(block.kind(), "thinking" | "redacted_thinking" | "tool_use")
        })
        .map(|(_, block)| block)
        .collect();
    let mut parts = Vec::new();
    for block in &content {
        match block {
            BetaContentBlock::Text(text) if !text.text.is_empty() => parts.push(Part::Text {
                text: text.text.clone(),
            }),
            BetaContentBlock::ToolUse(call) => parts.push(Part::Call {
                id: call.id.clone(),
                name: call.name.clone(),
                args: serde_json::to_value(&call.input).unwrap_or(Value::Null),
            }),
            _ => {}
        }
    }
    let raw = content
        .iter()
        .map(serde_json::to_value)
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(Error::unknown)?;
    let count = |tokens: i64| u64::try_from(tokens).unwrap_or(0);
    let usage = Usage {
        input: count(message.usage.input_tokens)
            + count(message.usage.cache_creation_input_tokens.unwrap_or(0))
            + count(message.usage.cache_read_input_tokens.unwrap_or(0)),
        output: count(message.usage.output_tokens),
        steps: 0,
    };
    let end = match &message.stop_reason {
        Some(BetaStopReason::ToolUse) => End::Tools,
        Some(BetaStopReason::EndTurn | BetaStopReason::StopSequence) => End::Done,
        Some(BetaStopReason::MaxTokens | BetaStopReason::ModelContextWindowExceeded) => End::Cut,
        Some(BetaStopReason::Refusal) => End::Refused(
            match &message.stop_details {
                Some(BetaStopDetails::Refusal(details)) => details.explanation.clone(),
                _ => None,
            }
            .unwrap_or_else(|| "It gave no reason.".to_owned()),
        ),
        other => End::Refused(format!("It ended in an unknown way: {other:?}")),
    };
    Ok(Reply {
        parts,
        raw: Some(raw),
        usage,
        end,
    })
}

fn openai_messages(request: &Request) -> Vec<Value> {
    let mut messages = vec![json!({ "role": "system", "content": request.system })];
    for turn in &request.turns {
        match turn {
            Turn::User { parts } => {
                let mut said = Vec::new();
                for part in parts {
                    match part {
                        Part::Text { text } => said.push(text.as_str()),
                        Part::Result { id, text, is_error } => {
                            let text = if *is_error {
                                format!("Error: {text}")
                            } else {
                                text.clone()
                            };
                            messages.push(
                                json!({ "role": "tool", "tool_call_id": id, "content": text }),
                            );
                        }
                        Part::Call { .. } => {}
                    }
                }
                if !said.is_empty() {
                    messages.push(json!({ "role": "user", "content": said.join("\n\n") }));
                }
            }
            Turn::Model { parts, .. } => {
                let mut text = String::new();
                let mut calls = Vec::new();
                for part in parts {
                    match part {
                        Part::Text { text: more } => text.push_str(more),
                        Part::Call { id, name, args } => calls.push(json!({
                            "id": id,
                            "type": "function",
                            "function": { "name": name, "arguments": args.to_string() }
                        })),
                        Part::Result { .. } => {}
                    }
                }
                let mut message = json!({ "role": "assistant", "content": text });
                if !calls.is_empty() {
                    message["tool_calls"] = Value::Array(calls);
                }
                messages.push(message);
            }
        }
    }
    messages
}

fn web(local: bool) -> Result<&'static reqwest::Client> {
    static CLIENT: OnceLock<std::result::Result<reqwest::Client, String>> = OnceLock::new();
    static LOCAL: OnceLock<std::result::Result<reqwest::Client, String>> = OnceLock::new();
    let cache = if local { &LOCAL } else { &CLIENT };
    cache
        .get_or_init(|| {
            let client = reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                // Local models may think for long before they begin.
                .read_timeout(Duration::from_secs(600));
            let client = if local {
                client
                    .no_proxy()
                    .redirect(reqwest::redirect::Policy::none())
            } else {
                client
            };
            client.build().map_err(|error| error.to_string())
        })
        .as_ref()
        .map_err(Error::unknown)
}

fn openai(
    model: &Model,
    key: Option<&str>,
    method: reqwest::Method,
    path: &str,
) -> Result<reqwest::RequestBuilder> {
    let local = model.is_local();
    if key.is_none() && !local {
        return Err(no_key(model));
    }
    let base = model.url.as_deref().unwrap_or(OPENAI).trim_end_matches('/');
    let mut request = web(local)?.request(method, format!("{base}/{path}"));
    if let Some(key) = key {
        request = request.bearer_auth(key);
    }
    Ok(request)
}

/// Sends a request, again after a moment if the server is busy.
async fn send(request: reqwest::RequestBuilder, key: Option<&str>) -> Result<reqwest::Response> {
    let mut wait = Duration::from_millis(500);
    for attempt in 0.. {
        let again = request
            .try_clone()
            .ok_or_else(|| Error::unknown("The request cannot be sent"))?;
        let (error, may_repeat) = match again.send().await {
            Ok(response) if response.status().is_success() => return Ok(response),
            Ok(response) => {
                let status = response.status();
                let asked = response
                    .headers()
                    .get("retry-after")
                    .and_then(|value| value.to_str().ok()?.parse().ok())
                    .map(Duration::from_secs);
                if let Some(asked) = asked {
                    wait = asked.min(Duration::from_secs(20));
                }
                let body = response.text().await.unwrap_or_default();
                let said = serde_json::from_str::<Value>(&body)
                    .ok()
                    .and_then(|body| Some(body["error"]["message"].as_str()?.to_owned()))
                    .unwrap_or_else(|| body.chars().take(300).collect());
                (
                    format!("The model's server answered {status}: {said}"),
                    status.is_server_error() || status.as_u16() == 429,
                )
            }
            Err(error) => {
                let what = if error.is_connect() {
                    "The model's server cannot be reached"
                } else {
                    "The connection to the model failed"
                };
                (format!("{what}: {}", root_of(&error)), error.is_connect())
            }
        };
        if !may_repeat || attempt >= 2 {
            return Err(without(key, error));
        }
        tokio::time::sleep(wait).await;
        wait *= 2;
    }
    Err(Error::unknown("The request was not sent"))
}

/// What is really wrong is at the end of a chain of errors.
fn root_of(error: &dyn std::error::Error) -> String {
    let mut inner = error;
    while let Some(next) = inner.source() {
        inner = next;
    }
    inner.to_string()
}

#[derive(Default)]
struct Call {
    id: String,
    name: String,
    args: String,
}

async fn ask_openai(
    model: &Model,
    key: Option<&str>,
    request: &Request,
    heard: &(dyn Fn(Piece) + Sync),
) -> Result<Reply> {
    let mut body = json!({
        "model": model.model,
        "messages": openai_messages(request),
        "stream": true,
        "stream_options": { "include_usage": true },
    });
    if !request.tools.is_empty() {
        body["tools"] = request
            .tools
            .iter()
            .map(|tool| {
                json!({
                    "type": "function",
                    "function": {
                        "name": tool.name,
                        "description": tool.about,
                        "parameters": tool.schema,
                    }
                })
            })
            .collect();
    }
    if let Some(limit) = model.max_tokens {
        body["max_tokens"] = json!(limit);
    }
    if let Some(effort) = &model.effort {
        body["reasoning_effort"] = json!(effort);
    }
    let sent = openai(model, key, reqwest::Method::POST, "chat/completions")?.json(&body);
    let mut response = send(sent, key).await?;
    const MAX_SSE_LINE: usize = 2 * 1024 * 1024;
    const MAX_REPLY: usize = 8 * 1024 * 1024;
    let mut reply_bytes = 0;
    let mut waiting = Vec::new();
    let mut text = String::new();
    let mut calls: Vec<Call> = Vec::new();
    let mut usage = Usage::default();
    let mut reason = None;
    let mut is_over = false;
    while !is_over {
        let bytes = response
            .chunk()
            .await
            .map_err(|error| without(key, format!("The answer broke off: {}", root_of(&error))))?;
        let Some(bytes) = bytes else { break };
        for segment in bytes.split_inclusive(|byte| *byte == b'\n') {
            if waiting.len().saturating_add(segment.len()) > MAX_SSE_LINE {
                return Err(without(key, "The model sent an oversized stream event"));
            }
            waiting.extend_from_slice(segment);
            if segment.last() != Some(&b'\n') {
                continue;
            }
            let line = std::mem::take(&mut waiting);
            let line = String::from_utf8_lossy(&line);
            let Some(data) = line.trim().strip_prefix("data:") else {
                continue;
            };
            let data = data.trim();
            if data == "[DONE]" {
                is_over = true;
                break;
            }
            let Ok(event) = serde_json::from_str::<Value>(data) else {
                continue;
            };
            if let Some(error) = event["error"]["message"].as_str() {
                return Err(without(key, format!("The model failed: {error}")));
            }
            if let Some(tokens) = event["usage"]["prompt_tokens"].as_u64() {
                usage.input = tokens;
                usage.output = event["usage"]["completion_tokens"].as_u64().unwrap_or(0);
            }
            let choice = &event["choices"][0];
            if let Some(why) = choice["finish_reason"].as_str() {
                reason = Some(why.to_owned());
            }
            let delta = &choice["delta"];
            let tool_calls = delta["tool_calls"].as_array().into_iter().flatten();
            reply_bytes += delta["content"].as_str().map_or(0, str::len)
                + tool_calls
                    .clone()
                    .map(|part| {
                        part["id"].as_str().map_or(0, str::len)
                            + part["function"]["name"].as_str().map_or(0, str::len)
                            + part["function"]["arguments"].as_str().map_or(0, str::len)
                    })
                    .sum::<usize>();
            if reply_bytes > MAX_REPLY {
                return Err(without(key, "The model reply exceeded the 8 MB limit"));
            }
            match delta["content"].as_str() {
                Some(more) if !more.is_empty() => {
                    text.push_str(more);
                    heard(Piece::Text(more.to_owned()));
                }
                _ => heard(Piece::Busy),
            }
            for part in tool_calls {
                let at = part["index"].as_u64().unwrap_or(calls.len() as u64) as usize;
                if at > 100 {
                    continue;
                }
                while calls.len() <= at {
                    calls.push(Call::default());
                }
                let call = &mut calls[at];
                if let Some(id) = part["id"].as_str() {
                    id.clone_into(&mut call.id);
                }
                if let Some(name) = part["function"]["name"].as_str() {
                    call.name.push_str(name);
                }
                if let Some(args) = part["function"]["arguments"].as_str() {
                    call.args.push_str(args);
                }
            }
        }
    }
    let Some(reason) = reason else {
        return Err(Error::unknown("The answer broke off"));
    };
    let mut parts = Vec::new();
    if !text.is_empty() {
        parts.push(Part::Text { text });
    }
    let has_calls = !calls.is_empty();
    for (number, call) in calls.into_iter().enumerate() {
        parts.push(Part::Call {
            id: if call.id.is_empty() {
                format!("call-{number}")
            } else {
                call.id
            },
            name: call.name,
            // What cannot be read is refused by the tool, which tells the model.
            args: if call.args.trim().is_empty() {
                json!({})
            } else {
                serde_json::from_str(&call.args).unwrap_or(Value::String(call.args))
            },
        });
    }
    Ok(Reply {
        parts,
        raw: None,
        usage,
        end: match reason.as_str() {
            "length" => End::Cut,
            "content_filter" => End::Refused("Its filter stopped it.".to_owned()),
            // Some servers say `stop` although there are calls.
            _ if has_calls => End::Tools,
            _ => End::Done,
        },
    })
}

/// Texts as rows of numbers, for search by meaning.
pub struct Embedder {
    pub model: Model,
    pub keys: std::sync::Arc<dyn Keys>,
}

impl crate::index::keeper::Embed for Embedder {
    fn name(&self) -> String {
        format!("{} at {}", self.model.model, self.model.key_name())
    }

    fn embed(&self, texts: &[String], stop: &AtomicBool) -> Result<Vec<Vec<f32>>> {
        wait(unless_stopped(stop, embed(&self.model, &*self.keys, texts)))?
    }
}

async fn embed(model: &Model, keys: &dyn Keys, texts: &[String]) -> Result<Vec<Vec<f32>>> {
    if model.provider == Provider::Anthropic {
        return Err(Error::unknown(
            "Claude has no embedding models. Choose another one for search by meaning.",
        ));
    }
    let key = keys.read(&model.key_name())?;
    let key = key.as_deref();
    let body = json!({ "model": model.model, "input": texts });
    let sent = openai(model, key, reqwest::Method::POST, "embeddings")?.json(&body);
    let answer: Value = send(sent, key)
        .await?
        .json()
        .await
        .map_err(|error| without(key, root_of(&error)))?;
    let mut rows = vec![Vec::new(); texts.len()];
    for (at, one) in answer["data"].as_array().into_iter().flatten().enumerate() {
        // They need not come in order.
        let at = one["index"].as_u64().map_or(at, |index| index as usize);
        let numbers: Option<Vec<f32>> = one["embedding"].as_array().map(|numbers| {
            numbers
                .iter()
                .map(|number| number.as_f64().unwrap_or(0.0) as f32)
                .collect()
        });
        if let (Some(row), Some(numbers)) = (rows.get_mut(at), numbers) {
            *row = numbers;
        }
    }
    if rows.iter().any(Vec::is_empty) {
        return Err(Error::unknown(format!(
            "{} gave no numbers. Is it an embedding model?",
            model.model
        )));
    }
    Ok(rows)
}

/// The names of the models at an address. Waits for them, but not for ever.
pub fn known(model: &Model, keys: &dyn Keys) -> Result<Vec<String>> {
    wait(async {
        tokio::time::timeout(Duration::from_secs(30), list(model, keys))
            .await
            .unwrap_or_else(|_| Err(Error::unknown("The server did not answer in 30 seconds")))
    })?
}

/// The names of the models at an address, which also shows whether the key is right.
async fn list(model: &Model, keys: &dyn Keys) -> Result<Vec<String>> {
    let key = keys.read(&model.key_name())?;
    let key = key.as_deref();
    match model.provider {
        Provider::Anthropic => {
            let mut pages = claude(model, key)?
                .models()
                .list(anthropic::types::models::ModelListParams::default())
                .auto_pager();
            let mut names = Vec::new();
            while let Some(known) = pages
                .try_next()
                .await
                .map_err(|error| without(key, error))?
            {
                names.push(known.id);
            }
            Ok(names)
        }
        Provider::Openai => {
            let response = send(openai(model, key, reqwest::Method::GET, "models")?, key).await?;
            let body: Value = response
                .json()
                .await
                .map_err(|error| without(key, root_of(&error)))?;
            Ok(body["data"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|model| model["id"].as_str().map(str::to_owned))
                .collect())
        }
    }
}
