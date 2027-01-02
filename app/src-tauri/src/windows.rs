//! Opening windows, and remembering which were open and where.

use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{
        Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
};

use marrow_host::{Error, ErrorCode, platform};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, Window, window::Color};

use crate::arguments::{Arguments, Target};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Place {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    maximized: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    folder: Option<PathBuf>,
    place: Option<Place>,
}

#[derive(Default)]
struct Open {
    saved: Saved,
    /// Files to show once the window is ready, then forgotten.
    files: Vec<Target>,
}

pub struct Windows {
    pub data_dir: PathBuf,
    isolated: bool,
    open: Mutex<HashMap<String, Open>>,
    next: AtomicU32,
    restarting: AtomicBool,
}

pub struct Restart<'a>(&'a AtomicBool);

impl Drop for Restart<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl Windows {
    pub fn load(data_dir: Option<PathBuf>) -> Self {
        Self {
            isolated: data_dir.is_some(),
            data_dir: data_dir.unwrap_or_else(platform::data_dir),
            open: Mutex::default(),
            next: AtomicU32::new(1),
            restarting: AtomicBool::new(false),
        }
    }

    fn open(&self) -> MutexGuard<'_, HashMap<String, Open>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn state_file(&self) -> PathBuf {
        self.data_dir.join("windows.json")
    }

    fn saved(&self) -> Vec<Saved> {
        fs::read(self.state_file())
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn is_isolated(&self) -> bool {
        self.isolated
    }

    pub fn begin_restart(&self, label: &str) -> marrow_host::Result<Restart<'_>> {
        let open = self.open();
        if open.len() != 1 || !open.contains_key(label) {
            return Err(Error::new(
                ErrorCode::Unavailable,
                "Close the other Marrow windows before restarting.",
            ));
        }
        self.restarting.store(true, Ordering::Release);
        Ok(Restart(&self.restarting))
    }

    pub fn save(&self) {
        let open = self.open();
        // The last window to close is the one to bring back, so never save an empty list.
        if open.is_empty() {
            return;
        }
        let saved: Vec<&Saved> = open.values().map(|window| &window.saved).collect();
        let written = fs::create_dir_all(&self.data_dir)
            .map_err(serde_json::Error::io)
            .and_then(|()| serde_json::to_vec_pretty(&saved))
            .and_then(|json| fs::write(self.state_file(), json).map_err(serde_json::Error::io));
        if let Err(error) = written {
            eprintln!("could not remember the open windows: {error}");
        }
    }

    pub fn closed(&self, label: &str) {
        self.save_if_last(label);
        self.open().remove(label);
        self.save();
    }

    fn save_if_last(&self, label: &str) {
        let is_last = {
            let open = self.open();
            open.len() == 1 && open.contains_key(label)
        };
        if is_last {
            self.save();
        }
    }

    /// What the window should show. The files are handed over once.
    pub fn take(&self, label: &str) -> (Option<PathBuf>, Vec<Target>) {
        self.open()
            .get_mut(label)
            .map(|window| {
                (
                    window.saved.folder.clone(),
                    std::mem::take(&mut window.files),
                )
            })
            .unwrap_or_default()
    }

    pub fn folder(&self, label: &str) -> Option<PathBuf> {
        self.open().get(label)?.saved.folder.clone()
    }

    /// Changes what a window shows the next time it loads.
    pub fn show(&self, label: &str, folder: Option<PathBuf>) {
        if let Some(window) = self.open().get_mut(label) {
            window.saved.folder = folder;
        }
        self.save();
    }
}

pub fn remember_place(window: &Window) {
    let windows = window.state::<Windows>();
    let mut open = windows.open();
    let Some(known) = open.get_mut(window.label()) else {
        return;
    };
    let maximized = window.is_maximized().unwrap_or(false);
    if window.is_minimized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return;
    }
    if maximized {
        // Keep the size to return to.
        if let Some(place) = known.saved.place.as_mut() {
            place.maximized = true;
            return;
        }
    }
    let (Ok(scale), Ok(position), Ok(size)) = (
        window.scale_factor(),
        window.outer_position(),
        window.inner_size(),
    ) else {
        return;
    };
    let (position, size) = (
        position.to_logical::<f64>(scale),
        size.to_logical::<f64>(scale),
    );
    known.saved.place = Some(Place {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        maximized,
    });
}

/// Whether some of the title bar would be on a screen that is still there.
fn is_reachable(app: &AppHandle, place: Place) -> bool {
    app.available_monitors().is_ok_and(|monitors| {
        monitors.iter().any(|monitor| {
            let scale = monitor.scale_factor();
            let corner = monitor.position().to_logical::<f64>(scale);
            let size = monitor.size().to_logical::<f64>(scale);
            place.x + place.width > corner.x + 100.0
                && place.x < corner.x + size.width - 100.0
                && place.y >= corner.y - 10.0
                && place.y < corner.y + size.height - 50.0
        })
    })
}

fn create(app: &AppHandle, saved: Saved, files: Vec<Target>) -> tauri::Result<()> {
    let windows = app.state::<Windows>();
    let label = format!("window-{}", windows.next.fetch_add(1, Ordering::Relaxed));
    let place = saved.place.filter(|place| is_reachable(app, *place));
    {
        let mut open = windows.open();
        if windows.restarting.load(Ordering::Acquire) {
            return Err(tauri::Error::Io(std::io::Error::other(
                "Marrow is restarting to finish an update.",
            )));
        }
        open.insert(label.clone(), Open { saved, files });
    }

    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::default())
        .title("Marrow")
        .min_inner_size(400.0, 270.0)
        .background_color(Color(13, 16, 23, 255))
        .data_directory(windows.data_dir.join("webview"))
        // Only Marrow's own page runs here, and Paste in its menus must not ask first.
        .enable_clipboard_access()
        // Keep browser reload, print, find and zoom shortcuts out of the editor window.
        .browser_accelerator_keys(false);
    // Elevated Windows CI runners ignore WebView2 env vars unless passed via environment options.
    if windows.isolated
        && let Ok(args) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")
        && !args.trim().is_empty()
    {
        builder = builder.additional_browser_args(args.trim());
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(11.0, 11.0));
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.decorations(false).shadow(true);
    }
    builder = match place {
        Some(place) => builder
            .position(place.x, place.y)
            .inner_size(place.width, place.height)
            .maximized(place.maximized),
        None => builder.inner_size(1200.0, 800.0).center(),
    };
    if let Err(error) = builder.build() {
        windows.open().remove(&label);
        return Err(error);
    }
    windows.save();
    Ok(())
}

/// Opens what was asked for, or else the windows that were open last time.
pub fn open_first(app: &AppHandle, arguments: &Arguments) -> tauri::Result<()> {
    if arguments.folder.is_some() || !arguments.files.is_empty() {
        return open_from_arguments(app, arguments);
    }
    let mut saved = app.state::<Windows>().saved();
    if saved.is_empty() {
        saved.push(Saved::default());
    }
    for mut window in saved {
        window.folder = window.folder.filter(|folder| folder.is_dir());
        create(app, window, Vec::new())?;
    }
    Ok(())
}

pub fn open_from_arguments(app: &AppHandle, arguments: &Arguments) -> tauri::Result<()> {
    let folder = arguments.folder.as_ref().map(|folder| tidy(folder));
    open(app, folder, arguments.files.clone())
}

/// Removes `.` and `..`, so the same folder is always remembered under the same name.
pub fn tidy(folder: &std::path::Path) -> PathBuf {
    folder
        .components()
        .collect::<PathBuf>()
        .canonicalize()
        .map_or_else(
            |_| folder.to_owned(),
            |path| {
                let text = path.to_string_lossy();
                // Windows adds this prefix, which other programs do not understand.
                text.strip_prefix(r"\\?\")
                    .filter(|rest| !rest.starts_with("UNC"))
                    .map_or(path.clone(), PathBuf::from)
            },
        )
}

pub fn open(app: &AppHandle, folder: Option<PathBuf>, files: Vec<Target>) -> tauri::Result<()> {
    let windows = app.state::<Windows>();
    let known = {
        let open = windows.open();
        open.iter()
            .find(|(_, window)| folder.is_some() && window.saved.folder == folder)
            .map(|(label, _)| label.clone())
    };
    // A folder that is already open comes to the front instead of opening twice.
    if let Some(window) = known.and_then(|label| app.get_webview_window(&label)) {
        window.unminimize()?;
        window.emit_to(window.label(), "open-files", files)?;
        return window.set_focus();
    }
    let place = app
        .state::<Windows>()
        .saved()
        .into_iter()
        .find(|saved| saved.folder == folder)
        .and_then(|saved| saved.place);
    create(app, Saved { folder, place }, files)
}
