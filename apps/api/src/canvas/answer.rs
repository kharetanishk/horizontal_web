//! Detached stream task: assembles context, streams the model into the registry and
//! writes the node. Fenced on `(id, attempt)` so a superseded task writes nothing.

use std::time::{Duration, Instant};

use futures_util::StreamExt;
use uuid::Uuid;

use crate::context::assemble::{approx_tokens, assemble};
use crate::http::AppState;
use crate::http::sanitize::sanitize;
use crate::llm::{Chunk, FinishReason};
use crate::metering::{Reservation, Usage};
use crate::types::NodeStatus;

/// Reply budget per answer.
pub const REPLY_MAX_TOKENS: u32 = 2_000;
const FLUSH_EVERY: Duration = Duration::from_secs(1);
const MAX_NODE_CHARS: usize = 100_000;

pub struct Job {
    pub node_id: Uuid,
    pub user_id: Uuid,
    pub attempt: i32,
    pub reservation: Reservation,
}

/// Registers the stream before returning, so an immediate attach finds it.
pub fn spawn(state: AppState, job: Job) {
    let writer = state
        .registry
        .start(job.node_id, job.user_id, job.attempt as u32);
    tokio::spawn(async move {
        let _guard = state.drain.track();
        let Job {
            node_id,
            attempt,
            reservation,
            ..
        } = job;
        let mut text = String::new();
        let outcome = tokio::select! {
            r = run(&state, node_id, attempt, &writer, &mut text) => r,
            _ = state.drain.cancelled() => Err("interrupted"),
        };
        let prompt_est = approx_tokens(&text) as i32; // overwritten below when known
        let (status, error_code, usage, model) = match outcome {
            Ok((usage, finish, model)) => {
                let code = (finish == FinishReason::Length
                    || text.chars().count() >= MAX_NODE_CHARS)
                    .then_some("truncated");
                (NodeStatus::Complete, code, usage, Some(model))
            }
            Err(code) => (NodeStatus::Error, Some(code), None, None),
        };
        let usage = usage.unwrap_or(Usage {
            prompt_tokens: Some(0),
            completion_tokens: Some(prompt_est),
            cached_tokens: None,
            estimated: true,
        });
        let status_str = if status == NodeStatus::Complete {
            "complete"
        } else {
            "error"
        };
        let res = sqlx::query(
            "UPDATE nodes SET content = $3, status = $4, error_code = $5, model = $6, \
             prompt_tokens = $7, completion_tokens = $8, cached_tokens = $9, updated_at = now() \
             WHERE id = $1 AND attempt = $2",
        )
        .bind(node_id)
        .bind(attempt)
        .bind(&text)
        .bind(status_str)
        .bind(error_code)
        .bind(model)
        .bind(usage.prompt_tokens)
        .bind(usage.completion_tokens)
        .bind(usage.cached_tokens)
        .execute(&state.pool)
        .await;
        if let Err(e) = res {
            tracing::error!(node_id = %node_id, db_error = ?e.as_database_error().and_then(|d| d.code()), "final write failed");
        }
        let _ = reservation.settle(usage).await;
        writer.finish(status);
    });
}

async fn run(
    state: &AppState,
    node_id: Uuid,
    attempt: i32,
    writer: &crate::stream::Writer,
    text: &mut String,
) -> Result<(Option<Usage>, FinishReason, String), &'static str> {
    let ctx = assemble(&state.pool, node_id)
        .await
        .map_err(|_| "persist_failed")?;
    let model = state.gateway.model_for(ctx.mode).to_string();
    let mut s = state
        .gateway
        .stream(ctx.mode, ctx.messages, REPLY_MAX_TOKENS);
    let mut last_flush = Instant::now();
    while let Some(chunk) = s.next().await {
        match chunk {
            Ok(Chunk::Delta(d)) => {
                if text.chars().count() >= MAX_NODE_CHARS {
                    continue;
                }
                let d = sanitize(d);
                text.push_str(&d);
                writer.append(&d);
                if last_flush.elapsed() >= FLUSH_EVERY {
                    last_flush = Instant::now();
                    let _ = sqlx::query(
                        "UPDATE nodes SET content = $3, updated_at = now() \
                         WHERE id = $1 AND attempt = $2 AND status = 'streaming'",
                    )
                    .bind(node_id)
                    .bind(attempt)
                    .bind(&*text)
                    .execute(&state.pool)
                    .await;
                }
            }
            Ok(Chunk::End { usage, finish }) => return Ok((usage, finish, model)),
            Err(e) => {
                tracing::warn!(error = %e, "answer stream failed");
                return Err("llm_unavailable");
            }
        }
    }
    Err("llm_unavailable")
}
