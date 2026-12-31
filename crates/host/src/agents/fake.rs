//! A server that answers like a model, from a script, for tests. It speaks both interfaces.

use std::{
    collections::VecDeque,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

use serde_json::{Value, json};

use super::models::{Model, Provider};
use crate::live::net::lock;

#[derive(Debug, Clone)]
pub enum Say {
    Text(&'static str),
    Call(&'static str, Value),
    /// Both, and more than one.
    Many(Vec<Say>),
    /// Word after word, with a pause between them.
    Slowly(&'static str, u64),
    /// Ends the connection in the middle.
    BreakOff,
    Refuse,
    Status(u16),
    /// The first model declines in the middle, and another goes on.
    Fallback(&'static str),
    /// Full, so that the talk has to be summed up.
    Full(Box<Say>),
}

type Mind = Arc<dyn Fn(&Value) -> Say + Send + Sync>;

#[derive(Default)]
struct State {
    /// Decides by what was asked, for several agents at once whose order nobody knows.
    mind: Option<Mind>,
    script: VecDeque<Say>,
    heard: Vec<Value>,
    paths: Vec<String>,
}

pub struct FakeModel {
    port: u16,
    state: Arc<Mutex<State>>,
}

impl FakeModel {
    pub fn new(script: impl IntoIterator<Item = Say>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = Arc::new(Mutex::new(State {
            script: script.into_iter().collect(),
            ..State::default()
        }));
        let shared = Arc::clone(&state);
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let state = Arc::clone(&shared);
                thread::spawn(move || answer(&stream, &state));
            }
        });
        Self { port, state }
    }

    pub fn thinking(mind: impl Fn(&Value) -> Say + Send + Sync + 'static) -> Self {
        let fake = Self::new([]);
        lock(&fake.state).mind = Some(Arc::new(mind));
        fake
    }

    pub fn then(&self, say: Say) {
        lock(&self.state).script.push_back(say);
    }

    /// What was asked, in order.
    pub fn heard(&self) -> Vec<Value> {
        lock(&self.state).heard.clone()
    }

    pub fn paths(&self) -> Vec<String> {
        lock(&self.state).paths.clone()
    }

    pub fn model(&self, provider: Provider) -> Model {
        Model {
            name: "Fake".to_owned(),
            provider,
            url: Some(match provider {
                Provider::Anthropic => format!("http://127.0.0.1:{}", self.port),
                Provider::Openai => format!("http://127.0.0.1:{}/v1", self.port),
            }),
            model: "fake-1".to_owned(),
            effort: None,
            max_tokens: None,
            context: None,
        }
    }
}

fn answer(stream: &TcpStream, state: &Mutex<State>) -> Option<()> {
    let mut reader = BufReader::new(stream);
    let mut first = String::new();
    reader.read_line(&mut first).ok()?;
    let mut length = 0;
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).ok()?;
        let line = line.trim().to_lowercase();
        if line.is_empty() {
            break;
        }
        if let Some(value) = line.strip_prefix("content-length:") {
            length = value.trim().parse().ok()?;
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).ok()?;
    let mut out = stream;
    let path = first.split(' ').nth(1)?.to_owned();
    lock(state).paths.push(path.clone());
    if path.contains("/models") {
        let list = json!({ "data": [{ "id": "fake-1", "type": "model", "display_name": "Fake", "created_at": "2026-01-01T00:00:00Z" }], "has_more": false, "first_id": null, "last_id": null });
        return reply(&mut out, 200, &list.to_string());
    }
    if path.contains("/embeddings") {
        // Two numbers: about fruit, and about anything else. Backwards, which is allowed.
        let asked: Value = serde_json::from_slice(&body).ok()?;
        let texts = asked["input"].as_array()?.clone();
        lock(state).heard.push(asked);
        let rows: Vec<Value> = texts
            .iter()
            .enumerate()
            .rev()
            .map(|(at, text)| {
                let text = text.as_str().unwrap_or_default();
                let is_fruit = ["fruit", "apple", "pear"]
                    .iter()
                    .any(|one| text.contains(one));
                json!({ "index": at, "embedding": if is_fruit { [1.0, 0.1] } else { [0.1, 1.0] } })
            })
            .collect();
        return reply(&mut out, 200, &json!({ "data": rows }).to_string());
    }
    let asked: Value = serde_json::from_slice(&body).ok()?;
    let mind = lock(state).mind.clone();
    let say = match mind {
        Some(mind) => {
            let say = mind(&asked);
            lock(state).heard.push(asked);
            Some(say)
        }
        None => {
            let mut state = lock(state);
            state.heard.push(asked);
            state.script.pop_front()
        }
    };
    let say = say.unwrap_or(Say::Text("Nothing more in the script."));
    if let Say::Status(code) = say {
        return reply(
            &mut out,
            code,
            r#"{"type":"error","error":{"type":"api_error","message":"no luck with sk-secret"}}"#,
        );
    }
    out.write_all(
        b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
    )
    .ok()?;
    if path.contains("/messages") {
        claude(&mut out, &say)
    } else {
        openai(&mut out, &say)
    }
}

fn reply(out: &mut &TcpStream, code: u16, body: &str) -> Option<()> {
    let length = body.len();
    write!(out, "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {length}\r\nconnection: close\r\n\r\n{body}").ok()
}

/// Flat, with what happens to the numbers of tokens and to the end.
fn parts(say: &Say) -> (Vec<Say>, u64) {
    match say {
        Say::Many(all) => (all.clone(), 100),
        Say::Full(inner) => (parts(inner).0, 1_000_000),
        one => (vec![one.clone()], 100),
    }
}

fn claude(out: &mut &TcpStream, say: &Say) -> Option<()> {
    let mut send = |event: Value| -> Option<()> {
        let kind = event["type"].as_str()?;
        write!(out, "event: {kind}\ndata: {event}\n\n").ok()?;
        out.flush().ok()
    };
    let (all, input) = parts(say);
    send(
        json!({ "type": "message_start", "message": { "id": "msg_1", "type": "message", "role": "assistant", "model": "fake-1", "content": [], "stop_reason": null, "stop_sequence": null, "usage": { "input_tokens": input, "output_tokens": 1 } } }),
    )?;
    let mut at = 0;
    let mut reason = "end_turn";
    let mut block =
        |start: Value, deltas: Vec<(Value, u64)>, send: &mut dyn FnMut(Value) -> Option<()>| {
            send(json!({ "type": "content_block_start", "index": at, "content_block": start }))?;
            for (delta, pause) in deltas {
                thread::sleep(Duration::from_millis(pause));
                send(json!({ "type": "content_block_delta", "index": at, "delta": delta }))?;
            }
            send(json!({ "type": "content_block_stop", "index": at }))?;
            at += 1;
            Some(())
        };
    let text = |text: &str| json!({ "type": "text_delta", "text": text });
    let thought = || {
        (
            json!({ "type": "thinking", "thinking": "", "signature": "" }),
            vec![(
                json!({ "type": "signature_delta", "signature": "signed" }),
                0,
            )],
        )
    };
    for one in &all {
        match one {
            Say::Text(words) => {
                let (start, deltas) = thought();
                block(start, deltas, &mut send)?;
                block(
                    json!({ "type": "text", "text": "" }),
                    vec![(text(words), 0)],
                    &mut send,
                )?;
            }
            Say::Slowly(words, pause) => {
                let deltas = words
                    .split_inclusive(' ')
                    .map(|word| (text(word), *pause))
                    .collect();
                block(json!({ "type": "text", "text": "" }), deltas, &mut send)?;
            }
            Say::Call(name, args) => {
                reason = "tool_use";
                let whole = args.to_string();
                let (one, two) = whole.split_at(whole.floor_char_boundary(whole.len() / 2));
                let piece = |text: &str| {
                    (
                        json!({ "type": "input_json_delta", "partial_json": text }),
                        0,
                    )
                };
                let id = format!("toolu_{}", rand::random::<u32>());
                block(
                    json!({ "type": "tool_use", "id": id, "name": name, "input": {} }),
                    vec![piece(one), piece(two)],
                    &mut send,
                )?;
            }
            Say::Fallback(words) => {
                let (start, deltas) = thought();
                block(start, deltas, &mut send)?;
                block(
                    json!({ "type": "tool_use", "id": "toolu_gone", "name": "run", "input": {} }),
                    vec![],
                    &mut send,
                )?;
                block(
                    json!({ "type": "fallback", "from": { "model": "fake-1" }, "to": { "model": "fake-0" }, "trigger": { "type": "refusal", "category": "cyber" } }),
                    vec![],
                    &mut send,
                )?;
                block(
                    json!({ "type": "text", "text": "" }),
                    vec![(text(words), 0)],
                    &mut send,
                )?;
            }
            Say::BreakOff => {
                block(
                    json!({ "type": "text", "text": "" }),
                    vec![(text("Half an "), 0)],
                    &mut send,
                )?;
                return None;
            }
            Say::Refuse => {
                reason = "refusal";
                block(
                    json!({ "type": "text", "text": "" }),
                    vec![(text("I "), 0)],
                    &mut send,
                )?;
            }
            Say::Many(_) | Say::Status(_) | Say::Full(_) => {}
        }
    }
    let mut delta = json!({ "stop_reason": reason, "stop_sequence": null });
    if reason == "refusal" {
        delta["stop_details"] =
            json!({ "type": "refusal", "category": "cyber", "explanation": "Not this." });
    }
    send(json!({ "type": "message_delta", "delta": delta, "usage": { "output_tokens": 10 } }))?;
    send(json!({ "type": "message_stop" }))
}

fn openai(out: &mut &TcpStream, say: &Say) -> Option<()> {
    let mut send = |event: Value| -> Option<()> {
        write!(out, "data: {event}\n\n").ok()?;
        out.flush().ok()
    };
    let delta = |delta: Value, reason: Value| json!({ "choices": [{ "index": 0, "delta": delta, "finish_reason": reason }] });
    let (all, input) = parts(say);
    let mut reason = "stop";
    let mut calls = 0;
    for one in &all {
        match one {
            Say::Text(words) | Say::Fallback(words) => {
                send(delta(json!({ "content": words }), Value::Null))?;
            }
            Say::Slowly(words, pause) => {
                for word in words.split_inclusive(' ') {
                    thread::sleep(Duration::from_millis(*pause));
                    send(delta(json!({ "content": word }), Value::Null))?;
                }
            }
            Say::Call(name, args) => {
                reason = "tool_calls";
                let whole = args.to_string();
                let (one, two) = whole.split_at(whole.floor_char_boundary(whole.len() / 2));
                let id = format!("call_{}", rand::random::<u32>());
                send(delta(
                    json!({ "tool_calls": [{ "index": calls, "id": id, "type": "function", "function": { "name": name, "arguments": one } }] }),
                    Value::Null,
                ))?;
                send(delta(
                    json!({ "tool_calls": [{ "index": calls, "function": { "arguments": two } }] }),
                    Value::Null,
                ))?;
                calls += 1;
            }
            Say::BreakOff => {
                send(delta(json!({ "content": "Half an " }), Value::Null))?;
                return None;
            }
            Say::Refuse => reason = "content_filter",
            Say::Many(_) | Say::Status(_) | Say::Full(_) => {}
        }
    }
    send(delta(json!({}), json!(reason)))?;
    send(json!({ "choices": [], "usage": { "prompt_tokens": input, "completion_tokens": 10 } }))?;
    write!(out, "data: [DONE]\n\n").ok()
}
