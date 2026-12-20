//! Periodic cleanup: nodes and reservations of dead instances, orphans of this one, and
//! expired sessions.
use std::sync::Arc;
use std::time::Duration;

use sqlx::PgPool;
use uuid::Uuid;

use super::{Liveness, Registry};

pub const EVERY: Duration = Duration::from_secs(30);

pub fn spawn(pool: PgPool, live: Arc<Liveness>, registry: Arc<Registry>) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(EVERY).await;
            if let Err(err) = sweep_once(&pool, &live, &registry).await {
                tracing::warn!(%err, "sweep failed");
            }
        }
    });
}

pub async fn sweep_once(pool: &PgPool, live: &Liveness, registry: &Registry) -> sqlx::Result<()> {
    let own = live.owner_key();
    let keys: Vec<i64> = sqlx::query_scalar(
        "SELECT owner_key FROM nodes WHERE status = 'streaming' AND owner_key IS NOT NULL \
         UNION SELECT owner_key FROM llm_usage WHERE settled_at IS NULL",
    )
    .fetch_all(pool)
    .await?;
    for key in keys.into_iter().filter(|k| *k != own) {
        let mut tx = pool.begin().await?;
        // Only a dead owner's lock can be taken; the xact lock also stops a concurrent sweeper.
        let dead: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock($1)")
            .bind(key)
            .fetch_one(&mut *tx)
            .await?;
        if dead {
            sqlx::query(
                "UPDATE nodes SET status = 'error', error_code = 'interrupted', rev = rev + 1, \
                 updated_at = now() WHERE owner_key = $1 AND status = 'streaming'",
            )
            .bind(key)
            .execute(&mut *tx)
            .await?;
            sqlx::query(
                "UPDATE llm_usage SET prompt_tokens = reserved_tokens, completion_tokens = 0, \
                 cached_tokens = 0, estimated = true, settled_at = now() \
                 WHERE owner_key = $1 AND settled_at IS NULL",
            )
            .bind(key)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
    }

    // Safety net (15 min, must exceed TASK_DEADLINE_SECS) for this instance's own orphans:
    // stale rows with no live stream in the registry.
    let nodes: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM nodes WHERE owner_key = $1 AND status = 'streaming' \
         AND updated_at < now() - interval '15 minutes'",
    )
    .bind(own)
    .fetch_all(pool)
    .await?;
    let nodes: Vec<Uuid> = nodes
        .into_iter()
        .filter(|n| !registry.is_live(*n))
        .collect();
    sqlx::query(
        "UPDATE nodes SET status = 'error', error_code = 'interrupted', rev = rev + 1, \
         updated_at = now() WHERE id = ANY($1) AND owner_key = $2 AND status = 'streaming'",
    )
    .bind(&nodes)
    .bind(own)
    .execute(pool)
    .await?;
    let usage: Vec<(i64, Option<Uuid>)> = sqlx::query_as(
        "SELECT id, node_id FROM llm_usage WHERE owner_key = $1 AND settled_at IS NULL \
         AND created_at < now() - interval '15 minutes'",
    )
    .bind(own)
    .fetch_all(pool)
    .await?;
    let orphans: Vec<i64> = usage
        .into_iter()
        .filter(|(_, n)| !n.is_some_and(|n| registry.is_live(n)))
        .map(|(id, _)| id)
        .collect();
    sqlx::query(
        "UPDATE llm_usage SET prompt_tokens = reserved_tokens, completion_tokens = 0, \
         cached_tokens = 0, estimated = true, settled_at = now() \
         WHERE id = ANY($1) AND settled_at IS NULL",
    )
    .bind(&orphans)
    .execute(pool)
    .await?;

    sqlx::query("DELETE FROM sessions WHERE expires_at < now()")
        .execute(pool)
        .await?;
    Ok(())
}
