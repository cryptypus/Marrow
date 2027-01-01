//! Installing models in the local Ollama runtime.
use std::{
    process::{Child, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use reqwest::{Client, RequestBuilder, Response, redirect};
use serde::{Deserialize, Serialize};

use crate::{
    Error, ErrorCode, Result, live::net::lock, platform, platform::family::Family, process,
};

const ADDRESS: &str = "http://127.0.0.1:11434";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Size {
    Small,
    Large,
}

impl Size {
    fn tag(self) -> &'static str {
        match self {
            Self::Small => "qwen2.5-coder:1.5b",
            Self::Large => "qwen2.5-coder:7b",
        }
    }
}

#[derive(Serialize, Deserialize)]
pub struct Progress {
    pub status: String,
    pub completed: Option<u64>,
    pub total: Option<u64>,
}

impl Progress {
    fn stage(status: &str) -> Self {
        Self {
            status: status.to_owned(),
            completed: None,
            total: None,
        }
    }
}

struct Runner {
    child: Child,
    family: Family,
    attempt: Arc<()>,
}

impl Drop for Runner {
    fn drop(&mut self) {
        self.family.end();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct LocalModels {
    runner: Mutex<Option<Runner>>,
    pulling: AtomicBool,
}

struct Pull<'a>(&'a AtomicBool);

impl Drop for Pull<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn client() -> Result<Client> {
    Client::builder()
        .no_proxy()
        .redirect(redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .build()
        .map_err(Error::unknown)
}

async fn response(request: RequestBuilder) -> Result<Response> {
    let response = request.send().await.map_err(Error::unknown)?;
    if response.status().is_success() {
        return Ok(response);
    }
    let status = response.status();
    let error = response.json::<serde_json::Value>().await.ok();
    Err(Error::unknown(
        error
            .as_ref()
            .and_then(|body| body["error"].as_str())
            .map_or_else(|| format!("Ollama returned {status}"), str::to_owned),
    ))
}

async fn ready(client: &Client) -> bool {
    let request = client
        .get(format!("{ADDRESS}/api/version"))
        .timeout(Duration::from_secs(2));
    let Ok(reply) = response(request).await else {
        return false;
    };
    reply
        .json::<serde_json::Value>()
        .await
        .is_ok_and(|body| body["version"].is_string())
}

impl LocalModels {
    pub async fn start(&self) -> Result<()> {
        let client = client()?;
        if ready(&client).await {
            return Ok(());
        }
        let attempt = {
            let mut runner = lock(&self.runner);
            let running = runner
                .as_mut()
                .is_some_and(|runner| matches!(runner.child.try_wait(), Ok(None)));
            if !running {
                let executable = platform::ollama_program().ok_or_else(|| {
                    Error::new(
                        ErrorCode::NotFound,
                        "Ollama is required. Install it, then retry the download.",
                    )
                })?;
                let child = process::command(&executable.to_string_lossy())?
                    .arg("serve")
                    .env("OLLAMA_HOST", "127.0.0.1:11434")
                    .env("OLLAMA_NO_CLOUD", "1")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()?;
                let family = Family::of(&child);
                let attempt = Arc::new(());
                *runner = Some(Runner {
                    child,
                    family,
                    attempt: Arc::clone(&attempt),
                });
                Some(attempt)
            } else {
                None
            }
        };
        let until = Instant::now() + Duration::from_secs(15);
        while Instant::now() < until {
            if ready(&client).await {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        if let Some(attempt) = attempt {
            let mut runner = lock(&self.runner);
            if runner
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(&current.attempt, &attempt))
            {
                let stopped = runner.take();
                drop(runner);
                drop(stopped);
            }
        }
        Err(Error::new(
            ErrorCode::Unavailable,
            "Ollama did not answer on port 11434. Check that the port is available and try again.",
        ))
    }

    pub async fn download(&self, size: Size, progress: impl Fn(Progress)) -> Result<&'static str> {
        self.pulling
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .map_err(|_| {
                Error::new(
                    ErrorCode::Unavailable,
                    "A model download is already in progress.",
                )
            })?;
        let _pull = Pull(&self.pulling);
        progress(Progress::stage("Starting Ollama"));
        self.start().await?;
        let client = client()?;
        let model = size.tag();
        let mut reply = response(
            client
                .post(format!("{ADDRESS}/api/pull"))
                .timeout(Duration::from_secs(7_200))
                .json(&serde_json::json!({ "model": model, "stream": true })),
        )
        .await?;
        let mut pending = Vec::new();
        let mut success = false;
        while let Some(bytes) = reply.chunk().await.map_err(Error::unknown)? {
            pending.extend_from_slice(&bytes);
            while let Some(end) = pending.iter().position(|byte| *byte == b'\n') {
                success = pull_update(&pending[..end], &progress)? || success;
                pending.drain(..=end);
            }
            if pending.len() > 64 * 1024 {
                return Err(Error::unknown(
                    "Ollama returned an oversized progress update.",
                ));
            }
        }
        success = pull_update(&pending, &progress)? || success;
        if !success {
            return Err(Error::unknown(
                "Ollama ended the download before confirming success.",
            ));
        }
        progress(Progress::stage("Loading model"));
        let loaded = response(
            client
                .post(format!("{ADDRESS}/api/generate"))
                .timeout(Duration::from_secs(180))
                .json(&serde_json::json!({ "model": model, "stream": false })),
        )
        .await?;
        let result: serde_json::Value = loaded.json().await.map_err(Error::unknown)?;
        if let Some(error) = result["error"].as_str() {
            return Err(Error::unknown(error));
        }
        if result["done"].as_bool() != Some(true) {
            return Err(Error::unknown(
                "Ollama did not confirm that the model loaded.",
            ));
        }
        Ok(model)
    }

    pub fn stop(&self) {
        let started_by_us = lock(&self.runner).take();
        drop(started_by_us);
    }
}

fn pull_update(line: &[u8], progress: &impl Fn(Progress)) -> Result<bool> {
    if line.iter().all(u8::is_ascii_whitespace) {
        return Ok(false);
    }
    let data: serde_json::Value = serde_json::from_slice(line).map_err(Error::unknown)?;
    if let Some(error) = data["error"].as_str() {
        return Err(Error::unknown(error));
    }
    let update: Progress = serde_json::from_value(data).map_err(Error::unknown)?;
    let success = update.status == "success";
    progress(update);
    Ok(success)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_distinguishes_completion_from_errors_and_partial_downloads() {
        let read = |line: &[u8]| pull_update(line, &|_| {});
        assert!(!read(br#"{"status":"pulling","completed":12,"total":20}"#).unwrap());
        assert!(read(br#"{"status":"success"}"#).unwrap());
        assert_eq!(
            read(br#"{"error":"out of space"}"#).unwrap_err().message,
            "out of space"
        );
        assert!(read(b"{").is_err());
    }
}
