//! SIGTERM drain: readiness fails at once, in-flight tasks get a grace period, then are
//! cancelled and mark only their own `(id, attempt)` interrupted.
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use sqlx::PgPool;
use tokio::sync::{Notify, watch};
use uuid::Uuid;

/// Time tasks get to write their interrupted state after cancellation.
const CANCEL_GRACE: Duration = Duration::from_secs(5);

pub struct Drain {
    draining: AtomicBool,
    active: AtomicUsize,
    idle: Notify,
    cancel: watch::Sender<bool>,
}

/// Held by a running LLM task for its whole life.
pub struct TaskGuard<'a>(&'a Drain);

impl Drop for TaskGuard<'_> {
    fn drop(&mut self) {
        if self.0.active.fetch_sub(1, Ordering::AcqRel) == 1 {
            self.0.idle.notify_waiters();
        }
    }
}

impl Drain {
    pub fn new() -> Self {
        Drain {
            draining: AtomicBool::new(false),
            active: AtomicUsize::new(0),
            idle: Notify::new(),
            cancel: watch::channel(false).0,
        }
    }

    pub fn is_draining(&self) -> bool {
        self.draining.load(Ordering::Acquire)
    }

    pub fn track(&self) -> TaskGuard<'_> {
        self.active.fetch_add(1, Ordering::AcqRel);
        TaskGuard(self)
    }

    /// Resolves when the grace period has run out; the task must then mark itself interrupted.
    pub async fn cancelled(&self) {
        let _ = self.cancel.subscribe().wait_for(|c| *c).await;
    }

    async fn wait_idle(&self, limit: Duration) {
        let _ = tokio::time::timeout(limit, async {
            loop {
                let n = self.idle.notified();
                tokio::pin!(n);
                n.as_mut().enable();
                if self.active.load(Ordering::Acquire) == 0 {
                    return;
                }
                n.await;
            }
        })
        .await;
    }

    /// Fails readiness, waits up to `grace` for tasks, then cancels the rest.
    pub async fn run(&self, grace: Duration) {
        self.draining.store(true, Ordering::Release);
        self.wait_idle(grace).await;
        self.cancel.send_replace(true);
        self.wait_idle(CANCEL_GRACE).await;
    }
}

impl Default for Drain {
    fn default() -> Self {
        Self::new()
    }
}

/// Marks one task's own node interrupted with its partial text. Fenced by `(id, attempt,
/// owner_key)` so a retry or another instance's row is never touched.
pub async fn mark_interrupted(
    pool: &PgPool,
    node_id: Uuid,
    attempt: i32,
    owner_key: i64,
    text: &str,
) -> sqlx::Result<bool> {
    sqlx::query(
        "UPDATE nodes SET status = 'error', error_code = 'interrupted', content = $4, \
         rev = rev + 1, updated_at = now() \
         WHERE id = $1 AND attempt = $2 AND owner_key = $3 AND status = 'streaming'",
    )
    .bind(node_id)
    .bind(attempt)
    .bind(owner_key)
    .bind(text)
    .execute(pool)
    .await
    .map(|r| r.rows_affected() == 1)
}
