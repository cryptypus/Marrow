//! The desktop window. What Marrow does to the computer lives in `marrow-host`; this crate opens
//! windows and passes requests to it.

// Release builds should not open a console window next to the application.
#![cfg_attr(
    any(not(debug_assertions), feature = "custom-protocol"),
    windows_subsystem = "windows"
)]

mod agents;
mod arguments;
mod browser;
mod commands;
mod live;
mod live_commands;
mod session;
mod tray;
mod updates;
mod windows;

use std::process::ExitCode;

use agents::Agents;
use arguments::{Arguments, Mcp, Wait};
use live::LiveProjects;
use session::Sessions;
use tauri::{Manager, RunEvent, WindowEvent};
use windows::Windows;

/// For programs such as Claude Code, which start this and talk to it through its input and output.
fn serve(mcp: &Mcp) -> ExitCode {
    let data_dir = mcp.data_dir.clone();
    let data_dir = data_dir.unwrap_or_else(marrow_host::platform::data_dir);
    match marrow_host::agents::mcp::serve(&data_dir, &mcp.program, &mcp.project) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("marrow mcp: {error}");
            ExitCode::FAILURE
        }
    }
}

/// How long Marrow may be closed before nobody waits for it any more.
const PATIENCE: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// Ends when there is news for an agent, which wakes programs that watch their commands.
fn wait(wait: &Wait) -> ExitCode {
    let data_dir = wait.data_dir.clone();
    let data_dir = data_dir.unwrap_or_else(marrow_host::platform::data_dir);
    let visitor = marrow_host::agents::door::Visitor::new(&data_dir, "", "", &wait.project);
    match visitor.wait_for_news(&wait.agent, PATIENCE) {
        Ok(()) => {
            println!("There is news in Marrow. Call status.");
            ExitCode::SUCCESS
        }
        Err(error) => {
            println!("Nobody waits any more: {error}");
            ExitCode::FAILURE
        }
    }
}

fn main() -> ExitCode {
    let current = std::env::current_dir().unwrap_or_default();
    if let Some(found) = Wait::parse(std::env::args().skip(1), &current) {
        return wait(&found);
    }
    if let Some(mcp) = Mcp::parse(std::env::args().skip(1), &current) {
        return serve(&mcp);
    }
    if let Some(answer) = arguments::answer(std::env::args().skip(1)) {
        println!("{answer}");
        return ExitCode::SUCCESS;
    }
    if let Some(why) = marrow_host::platform::no_windows() {
        eprintln!("marrow: {why}");
        return ExitCode::FAILURE;
    }
    let arguments = Arguments::parse(std::env::args().skip(1), &current);

    let windows = Windows::load(arguments.data_dir.clone());
    let projects = match LiveProjects::new(windows.data_dir.clone(), &arguments) {
        Ok(projects) => projects,
        Err(error) => {
            eprintln!("could not start Marrow: {error}");
            return ExitCode::FAILURE;
        }
    };

    let agents = Agents::new(windows.data_dir.clone(), &arguments);

    let mut builder = tauri::Builder::default();
    // Its own data folder means its own copy of Marrow, which tests rely on.
    if arguments.data_dir.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, words, cwd| {
            let arguments = Arguments::parse(words.into_iter().skip(1), cwd.as_ref());
            // Still running without a window, for a live project.
            if app.webview_windows().is_empty() && arguments == Arguments::default() {
                tray::come_back(app);
                return;
            }
            if let Err(error) = windows::open_from_arguments(app, &arguments) {
                eprintln!("could not open another window: {error}");
            }
        }));
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(updates::Updates::default())
        .manage(Sessions::default())
        .manage(windows)
        .manage(projects)
        .manage(agents)
        .manage(marrow_host::local_models::LocalModels::default())
        .manage(tray::Shown::default())
        .setup(move |app| {
            if updates::has_signing_key(app.handle()) {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            Ok(windows::open_first(app.handle(), &arguments)?)
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Resized(_) | WindowEvent::Moved(_) => windows::remember_place(window),
            WindowEvent::Destroyed => {
                window.state::<Sessions>().end(window.label());
                window.state::<Agents>().left(window.label());
                window.state::<LiveProjects>().closed(window.label());
                window.state::<Windows>().closed(window.label());
            }
            _ => {}
        })
        .invoke_handler(commands::handler())
        .build(tauri::generate_context!());
    match app {
        Ok(app) => {
            app.run(|app, event| match event {
                // The last window closed. Others may still be working in a project of this one.
                RunEvent::ExitRequested {
                    code: None, api, ..
                } if live::keeps_running(&app.state::<LiveProjects>()) => api.prevent_exit(),
                RunEvent::Exit => {
                    app.state::<marrow_host::local_models::LocalModels>().stop();
                    app.state::<Sessions>().end_all();
                    app.state::<Agents>().close();
                    app.state::<LiveProjects>().close();
                    app.state::<Windows>().save();
                }
                _ => {}
            });
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("could not start Marrow: {error}");
            ExitCode::FAILURE
        }
    }
}
