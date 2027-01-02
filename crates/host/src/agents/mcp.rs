//! `marrow mcp`: speaks the Model Context Protocol over its input and output, for programs such
//! as Claude Code, and passes what they want on to the running Marrow. The library speaks the
//! revisions with and without a handshake.

use std::{
    borrow::Cow,
    path::Path,
    sync::{
        Arc, Once,
        atomic::{AtomicBool, Ordering},
    },
};

use rmcp::{
    ServerHandler, ServiceExt,
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, ErrorData,
        Implementation, ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig,
        Tool as McpTool, ToolAnnotations,
    },
    service::{RequestContext, RoleServer},
    transport::stdio,
};
use serde_json::Value;

use super::{
    door::Visitor,
    tools::{INSTRUCTIONS, TOOLS, Tool},
    wake,
};
use crate::{Error, Result};

struct Clerk {
    presence: Arc<Once>,
    visitor: Visitor,
    listening: Arc<AtomicBool>,
}

fn described(tool: &Tool) -> McpTool {
    let mut annotations = ToolAnnotations::default();
    annotations.read_only_hint = Some(tool.only_reads);
    annotations.open_world_hint = Some(tool.name == "run");
    McpTool::new(tool.name, tool.about, Arc::new(tool.schema())).with_annotations(annotations)
}

/// Claude Code goes on by itself when a command in the background has ended. The others known here
/// do not, so they are told nothing.
fn how_to_wake(visitor: &Visitor, status: &str) -> String {
    let id = status
        .strip_prefix("You are ")
        .and_then(|rest| rest.split(' ').next());
    match id.and_then(|id| visitor.wait_command(id)) {
        Some(command) if visitor.program == "claude-code" => format!(
            "\n\nBefore you end your turn, run this in the background once, unless it still runs. It ends when there is news for you, which wakes you; then call status:\n{command}"
        ),
        _ => String::new(),
    }
}

impl ServerHandler for Clerk {
    async fn on_initialized(&self, _: rmcp::service::NotificationContext<RoleServer>) {
        let visitor = self.visitor.clone();
        let listening = Arc::clone(&self.listening);
        self.presence.call_once(move || {
            listening.store(true, Ordering::Release);
            visitor.stay();
        });
    }

    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("marrow", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }

    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> std::result::Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(
            TOOLS.iter().map(described).collect(),
        ))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> std::result::Result<CallToolResponse, ErrorData> {
        let name: Cow<'static, str> = request.name;
        if !TOOLS.iter().any(|tool| tool.name == name) {
            return Err(ErrorData::invalid_params(
                format!("There is no tool {name}"),
                None,
            ));
        }
        let args = Value::Object(request.arguments.unwrap_or_default());
        let visitor = self.visitor.clone();
        let presence = Arc::clone(&self.presence);
        let listening = Arc::clone(&self.listening);
        let session = serde_json::to_value(&context.meta)
            .ok()
            .and_then(|meta| wake::session_of(&visitor.program, &meta));
        let reply = tokio::task::spawn_blocking(move || {
            let mut reply = visitor.call_in(session, &name, args);
            // Tool discovery alone must not bring an agent back after startup.
            if !reply.is_error {
                presence.call_once(|| {
                    listening.store(true, Ordering::Release);
                    visitor.clone().stay();
                });
            }
            if name == "status" && !reply.is_error {
                reply.text.push_str(&how_to_wake(&visitor, &reply.text));
            }
            reply
        })
        .await
        .map_err(|error| ErrorData::internal_error(error.to_string(), None))?;
        let content = vec![ContentBlock::text(reply.text)];
        Ok(if reply.is_error {
            CallToolResult::error(content)
        } else {
            CallToolResult::success(content)
        }
        .into())
    }
}

/// Runs until the program that started it closes the input.
pub fn serve(data_dir: &Path, program: &str, folder: &Path) -> Result<()> {
    let visitor = Visitor::new(data_dir, program, &display_name(program), folder);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(async {
        let running = Clerk {
            visitor,
            presence: Arc::default(),
            listening: Arc::default(),
        }
        .serve(stdio())
        .await
        .map_err(Error::unknown)?;
        running.waiting().await.map_err(Error::unknown)?;
        Ok(())
    });
    // A call may still be waiting. Nobody is there for its answer.
    runtime.shutdown_background();
    result
}

pub fn display_name(program: &str) -> String {
    match program {
        "claude-code" => "Claude Code".to_owned(),
        "codex" => "Codex".to_owned(),
        "cursor" => "Cursor".to_owned(),
        "antigravity" => "Antigravity".to_owned(),
        "" => "Agent".to_owned(),
        other => other.to_owned(),
    }
}
