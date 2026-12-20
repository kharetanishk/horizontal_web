//! In-process streaming of AI node text to SSE clients.
pub mod attach;
pub mod drain;
pub mod liveness;
pub mod registry;
pub mod sweeper;

pub use attach::{attach, events, sse};
pub use drain::Drain;
pub use liveness::Liveness;
pub use registry::{Registry, Writer};
