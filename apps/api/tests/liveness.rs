//! Owner lock, sweeper and drain (harness: tests/common).

mod common;

use std::sync::Arc;
use std::time::Duration;

use common::{Harness, exec, user};
use nodemind_api::config::check_drain;
use nodemind_api::stream::drain::mark_interrupted;
use nodemind_api::stream::sweeper::sweep_once;
use nodemind_api::stream::{Drain, Liveness, Registry};
use sqlx::postgres::{PgConnectOptions, PgConnection};
use sqlx::{Connection, PgPool};
use uuid::Uuid;

const FAST: Duration = Duration::from_millis(100);

#[tokio::main]
async fn main() {
    let mut h = Harness::start().await;
    macro_rules! run {
        ($($case:ident),*) => {$( h.run(stringify!($case), true, $case).await; )*};
    }
    run!(
        lock_is_held_and_visible_in_pg_locks,
        lock_is_reacquired_after_backend_termination,
        sweeper_settles_dead_owner_only,
        sweeper_removes_expired_sessions,
        no_broad_streaming_update_in_source,
        drain_cancels_after_grace_and_fences_by_attempt,
        drain_secs_must_cover_task_deadline,
        gate_returns_503_when_not_held
    );
    h.finish().await;
}

async fn lock_holders(pool: &PgPool, key: i64) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND granted \
         AND ((classid::bigint << 32) | objid::bigint) = $1",
    )
    .bind(key)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn lock_is_held_and_visible_in_pg_locks(pool: PgPool, opts: PgConnectOptions) {
    let a = Liveness::start(opts.clone(), FAST).await.unwrap();
    let b = Liveness::start(opts, FAST).await.unwrap();
    assert!(a.is_held() && b.is_held());
    assert_ne!(a.owner_key(), b.owner_key());
    assert_eq!(lock_holders(&pool, a.owner_key()).await, 1);
}

async fn lock_is_reacquired_after_backend_termination(pool: PgPool, opts: PgConnectOptions) {
    let live = Liveness::start(opts, FAST).await.unwrap();
    let key = live.owner_key();
    sqlx::query(
        "SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' \
         AND ((classid::bigint << 32) | objid::bigint) = $1",
    )
    .bind(key)
    .fetch_all(&pool)
    .await
    .unwrap();
    let mut was_lost = false;
    for _ in 0..100 {
        tokio::time::sleep(Duration::from_millis(50)).await;
        was_lost |= !live.is_held();
        if was_lost && live.is_held() {
            break;
        }
    }
    assert!(was_lost, "held never dropped");
    assert!(live.is_held(), "lock was not re-acquired");
    assert_eq!(lock_holders(&pool, key).await, 1);
}

async fn node(pool: &PgPool, canvas: Uuid, key: i64, content: &str) -> Uuid {
    let id = Uuid::now_v7();
    exec(
        pool,
        &format!(
            "INSERT INTO nodes (id, canvas_id, type, content, status, attempt, owner_key, position_x, position_y) \
             VALUES ('{id}', '{canvas}', 'ai_message', '{content}', 'streaming', 1, {key}, 0, 0)"
        ),
    )
    .await
    .unwrap();
    id
}

async fn reservation(pool: &PgPool, user: Uuid, node: Uuid, key: i64) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO llm_usage (user_id, node_id, kind, model, owner_key, reserved_tokens) \
         VALUES ($1, $2, 'answer', 'm', $3, 4000) RETURNING id",
    )
    .bind(user)
    .bind(node)
    .bind(key)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn sweeper_settles_dead_owner_only(pool: PgPool, opts: PgConnectOptions) {
    let me = Liveness::start(opts.clone(), FAST).await.unwrap();
    let u = user(&pool).await;
    let canvas = Uuid::now_v7();
    exec(
        &pool,
        &format!("INSERT INTO canvases (id, user_id, title) VALUES ('{canvas}', '{u}', 't')"),
    )
    .await
    .unwrap();
    let (dead, alive) = (777_001_i64, 777_002_i64);
    // a live foreign owner: its lock is held on another session
    let mut other = PgConnection::connect_with(&opts).await.unwrap();
    sqlx::query("SELECT pg_advisory_lock($1)")
        .bind(alive)
        .execute(&mut other)
        .await
        .unwrap();

    let n_dead = node(&pool, canvas, dead, "partial").await;
    let n_alive = node(&pool, canvas, alive, "live").await;
    let n_own = node(&pool, canvas, me.owner_key(), "mine").await;
    let r_dead = reservation(&pool, u, n_dead, dead).await;
    let r_alive = reservation(&pool, u, n_alive, alive).await;
    let r_own = reservation(&pool, u, n_own, me.owner_key()).await;

    sweep_once(&pool, &me, &Registry::new()).await.unwrap();

    let state = |id: Uuid| {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (String, Option<String>, String)>(
                "SELECT status, error_code, content FROM nodes WHERE id = $1",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    assert_eq!(
        state(n_dead).await,
        ("error".into(), Some("interrupted".into()), "partial".into())
    );
    assert_eq!(state(n_alive).await.0, "streaming");
    assert_eq!(state(n_own).await.0, "streaming");
    let settled = |id: i64| {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (bool, Option<i32>, bool)>(
                "SELECT settled_at IS NOT NULL, prompt_tokens, estimated FROM llm_usage WHERE id = $1",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    assert_eq!(settled(r_dead).await, (true, Some(4000), true));
    assert!(!settled(r_alive).await.0);
    assert!(!settled(r_own).await.0);
    other.close().await.unwrap();
}

async fn sweeper_removes_expired_sessions(pool: PgPool, opts: PgConnectOptions) {
    let me = Liveness::start(opts, FAST).await.unwrap();
    let u = user(&pool).await;
    exec(
        &pool,
        &format!(
            "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES \
             ('\\x01', '{u}', now() - interval '1 hour'), ('\\x02', '{u}', now() + interval '1 hour')"
        ),
    )
    .await
    .unwrap();
    sweep_once(&pool, &me, &Registry::new()).await.unwrap();
    assert_eq!(common::count(&pool, "sessions").await, 1);
}

/// Every `UPDATE nodes` must be fenced by an owner key or an id, never by status alone.
async fn no_broad_streaming_update_in_source(_: PgPool, _: PgConnectOptions) {
    fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                walk(&p, out);
            } else if p.extension().is_some_and(|x| x == "rs") {
                out.push(p);
            }
        }
    }
    let mut files = Vec::new();
    walk(
        &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    let mut checked = 0;
    for f in files {
        let src = std::fs::read_to_string(&f).unwrap();
        for (i, _) in src.match_indices("UPDATE nodes") {
            // the statement ends at its closing quote-comma/paren; 400 chars covers it
            let stmt: String = src[i..].chars().take(400).collect();
            let stmt = stmt.split("\",").next().unwrap();
            let wh = stmt.split("WHERE").nth(1).unwrap_or("");
            assert!(
                wh.contains("owner_key = $") || wh.contains("id = $") || wh.contains("id = ANY"),
                "broad nodes update in {}: {stmt}",
                f.display()
            );
            checked += 1;
        }
    }
    assert!(checked >= 3, "found only {checked} UPDATE nodes statements");
}

async fn drain_cancels_after_grace_and_fences_by_attempt(pool: PgPool, opts: PgConnectOptions) {
    let me = Liveness::start(opts, FAST).await.unwrap();
    let u = user(&pool).await;
    let canvas = Uuid::now_v7();
    exec(
        &pool,
        &format!("INSERT INTO canvases (id, user_id, title) VALUES ('{canvas}', '{u}', 't')"),
    )
    .await
    .unwrap();
    let n = node(&pool, canvas, me.owner_key(), "").await;
    let other = node(&pool, canvas, me.owner_key(), "").await;

    let drain = Arc::new(Drain::new());
    let task = {
        let (drain, pool, key) = (drain.clone(), pool.clone(), me.owner_key());
        tokio::spawn(async move {
            let _guard = drain.track();
            drain.cancelled().await;
            // a stale attempt must not match; the current one must
            assert!(!mark_interrupted(&pool, n, 0, key, "x").await.unwrap());
            assert!(
                mark_interrupted(&pool, n, 1, key, "partial text")
                    .await
                    .unwrap()
            );
        })
    };
    tokio::task::yield_now().await;
    assert!(!drain.is_draining());
    let run = tokio::spawn({
        let d = drain.clone();
        async move { d.run(Duration::from_millis(200)).await }
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(drain.is_draining(), "readiness must fail immediately");
    assert!(!task.is_finished(), "task gets the grace period first");
    run.await.unwrap();
    task.await.unwrap();

    let row = |id: Uuid| {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (String, Option<String>, String)>(
                "SELECT status, error_code, content FROM nodes WHERE id = $1",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    assert_eq!(
        row(n).await,
        (
            "error".into(),
            Some("interrupted".into()),
            "partial text".into()
        )
    );
    assert_eq!(row(other).await.0, "streaming", "other nodes untouched");
}

async fn drain_secs_must_cover_task_deadline(_: PgPool, _: PgConnectOptions) {
    assert!(check_drain(240, 270).is_ok());
    assert!(check_drain(240, 269).is_err());
    assert!(check_drain(240, 0).is_err());
}

async fn gate_returns_503_when_not_held(_: PgPool, _: PgConnectOptions) {
    use axum::response::IntoResponse;
    assert!(Liveness::fixed(true).require_held().is_ok());
    let err = Liveness::fixed(false).require_held().unwrap_err();
    assert_eq!(err.into_response().status(), 503);
}
