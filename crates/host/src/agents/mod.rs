//! Agents that work in a project beside people. `features/agents.md` says how it is meant.
//!
//! - [`background`]: tasks that wait for their time
//! - [`board`]: what all agents share, decided on one device
//! - [`command`]: running a command line for an agent
//! - [`copy`]: an agent's own copy of the project
//! - [`door`]: how programs on this computer reach their project
//! - [`keys`]: keys for models, in the system's keychain
//! - [`log`]: what agents did and what their owner answered
//! - [`mcp`]: `marrow mcp`, which programs such as Claude Code start
//! - [`memory`]: what is worth knowing about the project, approved by the user
//! - [`merge`]: putting two versions of a text together
//! - [`models`]: talking to Claude and others
//! - [`outside`]: tools of other MCP servers
//! - [`quick`]: completions and changed pieces of text
//! - [`review`]: accepting work, and taking it back
//! - [`safety`]: which commands may run without asking
//! - [`setup`]: telling Claude Code, Codex, Cursor and Antigravity about Marrow
//! - [`talk`]: conversations, and the loop of Marrow's own agents
//! - [`team`]: agents with roles that do one task together
//! - [`tools`]: what an agent can do
//! - [`wake`]: starting programs from outside again when there is news for them
//! - [`workshop`]: the agents of a project on this device

pub mod background;
pub mod board;
pub mod command;
pub mod copy;
pub mod door;
pub mod keys;
pub mod log;
pub mod mcp;
pub mod memory;
pub mod merge;
pub mod models;
pub mod outside;
pub mod quick;
pub mod review;
pub mod safety;
pub mod setup;
pub mod talk;
pub mod team;
pub mod tools;
pub mod wake;
pub mod workshop;

#[cfg(test)]
mod benchmark;
#[cfg(test)]
pub(crate) mod fake;
#[cfg(test)]
mod talk_tests;
#[cfg(test)]
mod team_tests;
#[cfg(test)]
mod workshop_tests;
