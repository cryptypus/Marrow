//! What is in a project, found quickly. `features/index.md` says how it is meant.
//!
//! - [`symbols`]: names that a file defines
//! - [`imports`]: static JavaScript and TypeScript module requests
//! - [`words`]: which file has which word, and the ranking
//! - [`meaning`]: pieces of text as numbers of an embedding model
//! - [`keeper`]: keeps all of it up to date in the background

pub mod imports;
pub mod keeper;
pub mod meaning;
pub mod symbols;
pub mod words;
