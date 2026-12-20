//! Instance identity: a random `owner_key` backed by a session-level advisory lock on a
//! dedicated direct connection. While the connection lives the lock proves this instance is
//! alive; the sweeper treats any key whose lock it can take as dead.
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use sqlx::postgres::{PgConnectOptions, PgConnection};
use sqlx::{Connection, Executor};

use crate::http::error::ApiError;
use crate::types::ErrorCode;

pub const CHECK_EVERY: Duration = Duration::from_secs(5);

pub struct Liveness {
    key: i64,
    held: AtomicBool,
}

impl Liveness {
    /// A fixed state without a database, for tests that only need the gate.
    pub fn fixed(held: bool) -> Arc<Self> {
        Arc::new(Liveness {
            key: 1,
            held: AtomicBool::new(held),
        })
    }

    pub fn owner_key(&self) -> i64 {
        self.key
    }

    pub fn is_held(&self) -> bool {
        self.held.load(Ordering::Acquire)
    }

    /// Gate for sends, retries and merge proposals: 503 `unavailable` unless the lock is held.
    pub fn require_held(&self) -> Result<(), ApiError> {
        if self.is_held() {
            Ok(())
        } else {
            Err(ApiError::Code(ErrorCode::Unavailable))
        }
    }

    /// Takes and verifies the lock, then keeps it alive in a background task that re-checks
    /// every `check_every` and re-acquires (non-blocking) after the connection is lost.
    pub async fn start(
        direct: PgConnectOptions,
        check_every: Duration,
    ) -> Result<Arc<Self>, String> {
        let key = (rand::random::<u64>() >> 2) as i64; // positive, never collides in practice
        let (conn, pid) = acquire(&direct, key).await?;
        let live = Arc::new(Liveness {
            key,
            held: AtomicBool::new(true),
        });
        tokio::spawn(monitor(live.clone(), direct, conn, pid, check_every));
        Ok(live)
    }
}

/// Connects, sets keepalives, try-locks `key` and verifies the lock in `pg_locks`
/// against the backend pid. Returns the connection and its pid.
async fn acquire(opts: &PgConnectOptions, key: i64) -> Result<(PgConnection, i32), String> {
    let e = |e: sqlx::Error| e.to_string();
    let mut conn = PgConnection::connect_with(opts).await.map_err(e)?;
    // Server-side GUCs so Postgres notices a vanished client and frees the lock.
    for set in [
        "SET tcp_keepalives_idle = 10",
        "SET tcp_keepalives_interval = 5",
        "SET tcp_keepalives_count = 3",
    ] {
        conn.execute(set).await.map_err(e)?;
    }
    // Unsupported on some platforms (macOS); best effort.
    let _ = conn.execute("SET tcp_user_timeout = 15000").await;
    let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
        .bind(key)
        .fetch_one(&mut conn)
        .await
        .map_err(e)?;
    if !locked {
        return Err("owner lock already held".into());
    }
    let pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut conn)
        .await
        .map_err(e)?;
    if !verify(&mut conn, pid, key).await {
        return Err("owner lock not visible in pg_locks (is DATABASE_URL_DIRECT pooled?)".into());
    }
    Ok((conn, pid))
}

/// Same backend pid as at acquire time and a granted advisory lock on `key` held by it.
async fn verify(conn: &mut PgConnection, pid: i32, key: i64) -> bool {
    sqlx::query_scalar(
        "SELECT pg_backend_pid() = $1 AND EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' \
         AND granted AND pid = $1 AND ((classid::bigint << 32) | objid::bigint) = $2)",
    )
    .bind(pid)
    .bind(key)
    .fetch_one(conn)
    .await
    .unwrap_or(false)
}

async fn monitor(
    live: Arc<Liveness>,
    opts: PgConnectOptions,
    conn: PgConnection,
    pid: i32,
    every: Duration,
) {
    let mut cur = Some((conn, pid));
    loop {
        tokio::time::sleep(every).await;
        if let Some((conn, pid)) = cur.as_mut() {
            if verify(conn, *pid, live.key).await {
                continue;
            }
            live.held.store(false, Ordering::Release);
            tracing::error!("owner lock lost");
            cur = None;
        }
        match acquire(&opts, live.key).await {
            Ok(c) => {
                cur = Some(c);
                live.held.store(true, Ordering::Release);
                tracing::info!("owner lock re-acquired");
            }
            Err(err) => tracing::warn!(%err, "owner lock re-acquire failed"),
        }
    }
}
