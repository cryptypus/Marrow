//! The local toolbar and the untrusted page are separate webviews.
use crate::windows::Windows;
use marrow_host::live::net::lock;
use std::{
    collections::HashMap,
    sync::{
        LazyLock, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Rect, Url, Webview, WebviewUrl,
    webview::{NewWindowResponse, PermissionResponse, WebviewBuilder},
    window::WindowBuilder,
};

static PRIVATE_PAGES: LazyLock<Mutex<HashMap<String, bool>>> = LazyLock::new(Mutex::default);

fn allowed(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            !matches!(
                host.trim_end_matches('.'),
                "tauri.localhost" | "asset.localhost" | "ipc.localhost"
            )
        })
}

#[tauri::command]
pub async fn open_browser(app: AppHandle, url: Option<String>) -> Result<(), String> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let mut address = String::from("index.html?browser");
    if let Some(raw) = url {
        let url = Url::parse(&raw).map_err(|e| e.to_string())?;
        if !allowed(&url) {
            return Err("Enter an HTTP or HTTPS address.".into());
        }
        address.push('#');
        address.push_str(url.as_str());
    }
    let window = WindowBuilder::new(&app, format!("browser-{id}"))
        .title("Marrow Browser")
        .inner_size(1140.0, 780.0)
        .min_inner_size(590.0, 380.0)
        .build()
        .map_err(|e| e.to_string())?;
    let toolbar = WebviewBuilder::new(format!("browser-ui-{id}"), WebviewUrl::App(address.into()))
        .data_directory(app.state::<Windows>().data_dir.join("browser-toolbar"))
        .auto_resize()
        .on_new_window(|_, _| NewWindowResponse::Deny);
    let result = window
        .inner_size()
        .and_then(|size| window.add_child(toolbar, PhysicalPosition::new(0, 0), size));
    if let Err(e) = result {
        let _ = window.destroy();
        return Err(e.to_string());
    }
    let page_label = format!("page-{id}");
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            lock(&PRIVATE_PAGES).remove(&page_label);
        }
    });
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    Go { url: String, private: bool },
    Back,
    Forward,
    Reload,
    Status,
    Resize,
    Zoom { scale: f64 },
    Cookies { origin: String, clear: bool },
}

#[tauri::command]
pub async fn browser_control(
    webview: Webview,
    action: Action,
    top: u32,
) -> Result<Vec<String>, String> {
    let id = webview
        .label()
        .strip_prefix("browser-ui-")
        .ok_or("Invalid toolbar")?;
    let window = webview.window();
    if window.label() != format!("browser-{id}") {
        return Err("Invalid window".into());
    }
    let label = format!("page-{id}");
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let position = PhysicalPosition::new(0, top as i32);
    let bounds = PhysicalSize::new(size.width, size.height.saturating_sub(top).max(1));
    let page = window.get_webview(&label);
    if let Action::Go { url, private } = action {
        let url = Url::parse(&url).map_err(|e| e.to_string())?;
        if !allowed(&url) {
            return Err("Use HTTP or HTTPS without embedded credentials.".into());
        }
        let mode_matches = lock(&PRIVATE_PAGES).get(&label).copied() == Some(private);
        if let Some(page) = page {
            if mode_matches {
                page.navigate(url).map_err(|e| e.to_string())?;
                return Ok(vec![]);
            }
            let _ = page.close();
        }
        let dir = window.state::<Windows>().data_dir.join("browser");
        let mut builder = WebviewBuilder::new(label.clone(), WebviewUrl::External(url))
            .data_directory(dir)
            .disable_drag_drop_handler()
            .on_navigation(allowed)
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_permission_request(|_, _| PermissionResponse::Deny);
        builder = if private {
            builder.incognito(true)
        } else {
            builder.profile_identifier(*b"marrow-browser01")
        };
        window
            .add_child(builder, position, bounds)
            .map_err(|e| e.to_string())?;
        lock(&PRIVATE_PAGES).insert(label, private);
        return Ok(vec![]);
    }
    let page = page.ok_or("Open a page first.")?;
    match action {
        Action::Back => page.eval("history.back()"),
        Action::Forward => page.eval("history.forward()"),
        Action::Reload => page.reload(),
        Action::Resize => page.set_bounds(Rect {
            position: position.into(),
            size: bounds.into(),
        }),
        Action::Zoom { scale } if (0.5..=2.0).contains(&scale) => page.set_zoom(scale),
        Action::Status => {
            return page
                .url()
                .map(|u| vec![u.to_string()])
                .map_err(|e| e.to_string());
        }
        Action::Cookies { origin, clear } => {
            let url = page.url().map_err(|e| e.to_string())?;
            if !allowed(&url) || url.origin().ascii_serialization() != origin {
                return Err("The page changed. Reopen site settings.".into());
            }
            let mut names = vec![];
            for cookie in page.cookies_for_url(url).map_err(|e| e.to_string())? {
                if clear {
                    page.delete_cookie(cookie).map_err(|e| e.to_string())?;
                } else {
                    names.push(cookie.name().to_owned());
                }
            }
            return Ok(names);
        }
        _ => return Err("Invalid browser action".into()),
    }
    .map_err(|e| e.to_string())?;
    Ok(vec![])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn browser_destinations() {
        for raw in ["http://localhost:3000", "https://example.org"] {
            assert!(allowed(&Url::parse(raw).unwrap()));
        }
        for raw in [
            "file:///x",
            "javascript:alert(1)",
            "https://asset.localhost/x",
            "http://tauri.localhost",
            "http://ipc.localhost",
            "https://user:secret@example.org",
        ] {
            assert!(!allowed(&Url::parse(raw).unwrap()));
        }
    }
}
