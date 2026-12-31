//! The icon that is there while a project is live from this computer, also without a window.

use std::sync::{Mutex, PoisonError};

use marrow_host::live::{protocol::Role, session::Session};
use tauri::{
    AppHandle, Manager,
    menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

use crate::{live::LiveProjects, windows};

const ID: &str = "live";

/// What the menu shows now, so that it is not built again for nothing.
#[derive(Default)]
pub struct Shown(Mutex<Vec<Item>>);

#[derive(Debug, Clone, PartialEq, Eq)]
enum Item {
    Text(String),
    Act { id: String, text: String },
    Line,
}

fn act(id: String, text: impl Into<String>) -> Item {
    Item::Act {
        id,
        text: text.into(),
    }
}

fn describe(session: &Session, items: &mut Vec<Item>) {
    let view = session.view();
    let others = view.people.len().saturating_sub(1);
    let people = match others {
        0 => "nobody else is inside".to_owned(),
        1 => "1 other person is inside".to_owned(),
        count => format!("{count} others are inside"),
    };
    items.push(Item::Text(format!("{} is live, {people}", view.name)));
    for request in view.requests {
        let id = format!("{}:{}", view.id, request.id);
        let who = format!("{} ({})", request.name, request.device);
        items.push(act(format!("yes:{id}"), format!("Let {who} in to edit")));
        items.push(act(format!("look:{id}"), format!("Let {who} in to look")));
        items.push(act(format!("no:{id}"), format!("Refuse {who}")));
    }
    items.push(act(format!("open:{}", view.id), "Open the project"));
    items.push(act(format!("stop:{}", view.id), "Stop being live"));
    items.push(Item::Line);
}

fn items(app: &AppHandle) -> Vec<Item> {
    let mut items = Vec::new();
    if let Some(live) = app.state::<LiveProjects>().if_started() {
        for session in live.sessions() {
            if session.is_host() && !session.is_over() {
                describe(&session, &mut items);
            }
        }
    }
    if !items.is_empty() {
        items.push(act("quit".to_owned(), "Quit Marrow"));
    }
    items
}

/// Shows, changes or removes the icon.
pub fn update(app: &AppHandle) {
    let now = items(app);
    {
        let state = app.state::<Shown>();
        let mut shown = state.0.lock().unwrap_or_else(PoisonError::into_inner);
        if *shown == now {
            return;
        }
        shown.clone_from(&now);
    }
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Err(error) = show(&handle, &now) {
            eprintln!("could not show the icon for live projects: {error}");
        }
    })
    .ok();
}

fn show(app: &AppHandle, items: &[Item]) -> tauri::Result<()> {
    if items.is_empty() {
        app.remove_tray_by_id(ID);
        return Ok(());
    }
    let mut entries: Vec<Box<dyn IsMenuItem<tauri::Wry>>> = Vec::new();
    for item in items {
        entries.push(match item {
            Item::Text(text) => {
                Box::new(MenuItem::new(app, text, false, None::<&str>)?) as Box<dyn IsMenuItem<_>>
            }
            Item::Act { id, text } => {
                Box::new(MenuItem::with_id(app, id, text, true, None::<&str>)?)
            }
            Item::Line => Box::new(PredefinedMenuItem::separator(app)?),
        });
    }
    let entries: Vec<_> = entries.iter().map(Box::as_ref).collect();
    let menu = Menu::with_items(app, &entries)?;
    let tip = match items.first() {
        Some(Item::Text(text)) => format!("Marrow: {text}"),
        _ => "Marrow".to_owned(),
    };
    if let Some(tray) = app.tray_by_id(ID) {
        tray.set_menu(Some(menu))?;
        return tray.set_tooltip(Some(tip));
    }
    let mut tray = TrayIconBuilder::with_id(ID)
        .menu(&menu)
        .tooltip(tip)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| chosen(app, &event.id().0))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
                && !cfg!(target_os = "macos")
            {
                come_back(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Brings a window to the front, or opens the first live project if there is none.
pub fn come_back(app: &AppHandle) {
    let window = app.webview_windows().into_values().next();
    let shown = if let Some(window) = window {
        window.unminimize().and_then(|()| window.set_focus())
    } else {
        let projects = app.state::<LiveProjects>();
        let root = projects.if_started().and_then(|live| {
            let sessions = live.sessions();
            sessions.first().map(|session| session.root.clone())
        });
        windows::open(app, root, Vec::new())
    };
    if let Err(error) = shown {
        eprintln!("could not open a window: {error}");
    }
}

fn chosen(app: &AppHandle, id: &str) {
    if id == "quit" {
        app.exit(0);
        return;
    }
    let (what, rest) = id.split_once(':').unwrap_or((id, ""));
    let (project, request) = rest.split_once(':').unwrap_or((rest, ""));
    let Ok(session) = app.state::<LiveProjects>().session(project) else {
        return;
    };
    if what == "open" {
        if let Err(error) = windows::open(app, Some(session.root.clone()), Vec::new()) {
            eprintln!("could not open a window: {error}");
        }
        return;
    }
    let (what, request) = (what.to_owned(), request.parse());
    // Saying goodbye to everyone can take a moment.
    std::thread::spawn(move || {
        let role = match what.as_str() {
            "stop" => return session.leave(),
            "yes" => Some(Role::Editor),
            "look" => Some(Role::Viewer),
            _ => None,
        };
        if let Ok(request) = request {
            session.answer(request, role, false).ok();
        }
    });
}
