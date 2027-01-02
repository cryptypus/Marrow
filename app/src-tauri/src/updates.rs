//! Downloads and verifies release payloads without interrupting the workbench.

use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

use marrow_host::{Error, ErrorCode, Result, platform};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::{live::LiveProjects, windows::Windows};

pub fn has_signing_key(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config.get("pubkey"))
        .and_then(serde_json::Value::as_str)
        .is_some_and(|key| !key.trim().is_empty())
}

enum Ready {
    Install(Box<Update>, Vec<u8>),
    Restart(String),
}

impl Ready {
    fn version(&self) -> &str {
        match self {
            Self::Install(update, _) => &update.version,
            Self::Restart(version) => version,
        }
    }
}

#[derive(Default)]
pub struct Updates {
    busy: AtomicBool,
    ready: Mutex<Option<Ready>>,
}

struct Operation<'a>(&'a AtomicBool);

impl Drop for Operation<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl Updates {
    fn begin(&self) -> Result<Operation<'_>> {
        if self.busy.swap(true, Ordering::Acquire) {
            return Err(unavailable("An update operation is already in progress."));
        }
        Ok(Operation(&self.busy))
    }

    fn ready(&self) -> std::sync::MutexGuard<'_, Option<Ready>> {
        self.ready
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

fn unavailable(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::Unavailable, message)
}

#[tauri::command]
pub fn updates_supported(app: AppHandle, windows: State<'_, Windows>) -> Option<bool> {
    (!windows.is_isolated()).then(|| supported(&app, &windows))
}

fn supported(app: &AppHandle, windows: &Windows) -> bool {
    has_signing_key(app) && !windows.is_isolated() && platform::supports_self_update()
}

#[tauri::command]
pub async fn updates_stage(
    app: AppHandle,
    windows: State<'_, Windows>,
    updates: State<'_, Updates>,
) -> Result<Option<String>> {
    if !supported(&app, &windows) {
        return Err(unavailable(
            "In-app updates are unavailable for this installation.",
        ));
    }
    let _operation = updates.begin()?;
    if let Some(ready) = updates.ready().as_ref() {
        return Ok(Some(ready.version().to_owned()));
    }

    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|error| unavailable(format!("Could not start the updater: {error}")))?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|error| unavailable(format!("Could not check for a signed update: {error}")))?
    else {
        return Ok(None);
    };

    let bytes = update.download(|_, _| {}, || {}).await.map_err(|error| {
        unavailable(format!("Could not download and verify the update: {error}"))
    })?;
    let version = update.version.clone();
    let ready = if platform::update_needs_exit() {
        Ready::Install(Box::new(update), bytes)
    } else {
        tauri::async_runtime::spawn_blocking(move || update.install(bytes))
            .await
            .map_err(|error| unavailable(format!("Updater stopped: {error}")))?
            .map_err(|error| unavailable(format!("Could not apply the update: {error}")))?;
        Ready::Restart(version.clone())
    };
    *updates.ready() = Some(ready);
    Ok(Some(version))
}

#[tauri::command]
pub async fn updates_restart(
    app: AppHandle,
    window: WebviewWindow,
    updates: State<'_, Updates>,
) -> Result<()> {
    let _operation = updates.begin()?;
    let windows = app.state::<Windows>();
    let _restart = windows.begin_restart(window.label())?;
    if app.state::<LiveProjects>().is_hosting() {
        return Err(unavailable(
            "Stop hosting live projects before restarting Marrow.",
        ));
    }

    let ready = updates.ready().take();
    match ready {
        Some(Ready::Restart(_)) => app.restart(),
        Some(Ready::Install(update, bytes)) => {
            windows.save();
            let (update, bytes, result) = tauri::async_runtime::spawn_blocking(move || {
                let result = update.install(&bytes);
                (update, bytes, result)
            })
            .await
            .map_err(|error| unavailable(format!("Updater stopped: {error}")))?;
            *updates.ready() = Some(Ready::Install(update, bytes));
            result.map_err(|error| unavailable(format!("Could not apply the update: {error}")))
        }
        None => Err(unavailable("There is no update ready to install.")),
    }
}
