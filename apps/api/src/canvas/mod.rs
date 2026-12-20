//! Canvases, messages (send, retry, reattach) and branch merge/collapse.
//! Anything not owned by the caller is 404 (NFR-8).

pub mod answer;

use std::convert::Infallible;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::sse::Event;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json as JsonOut, Router};
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::AssertSqlSafe;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::context::Mode;
use crate::context::anchor;
use crate::context::assemble::approx_tokens;
use crate::http::AppState;
use crate::http::error::{ApiError, Json};
use crate::http::sanitize::sanitize;
use crate::llm::{Message, Role};
use crate::metering::Kind;
use crate::stream;
use crate::types::{Anchor, DoubtType, ErrorCode};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/canvases", get(list).post(create))
        .route("/api/canvases/{id}", get(load).patch(rename).delete(remove))
        .route("/api/canvases/{id}/messages", post(send))
        .route("/api/nodes/{id}/stream", get(reattach))
        .route("/api/nodes/{id}/retry", post(retry))
        .route("/api/edges/{id}/merge-proposal", post(merge_proposal))
        .route("/api/edges/{id}/merge", put(merge))
        .route("/api/edges/{id}", axum::routing::patch(set_collapsed))
}

const MAX_CONTENT_CHARS: usize = 8_000;
const MAX_TITLE_CHARS: usize = 200;
const MAX_SUMMARY_CHARS: usize = 200;

fn code(c: ErrorCode) -> ApiError {
    ApiError::Code(c)
}

const CANVAS_JSON: &str = "json_build_object('id', id, 'title', title, 'root_node_id', root_node_id, \
     'created_at', created_at, 'updated_at', updated_at)";
const NODE_JSON: &str = "json_build_object('id', n.id, 'canvas_id', n.canvas_id, 'type', n.type, \
     'content', n.content, 'status', n.status, 'error_code', n.error_code, 'attempt', n.attempt, \
     'model', n.model, 'position_x', n.position_x, 'position_y', n.position_y, \
     'created_at', n.created_at, 'updated_at', n.updated_at)";
const EDGE_JSON: &str = "json_build_object('id', e.id, 'canvas_id', e.canvas_id, 'source_id', e.source_id, \
     'target_id', e.target_id, 'type', e.type, 'anchor', e.anchor, 'doubt_type', e.doubt_type, \
     'merge_summary', e.merge_summary, 'merged_at', e.merged_at, 'collapsed', e.collapsed, \
     'created_at', e.created_at)";

async fn list(State(s): State<AppState>, user: CurrentUser) -> Result<JsonOut<Value>, ApiError> {
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(json_agg(json_build_object('id', id, 'title', title, 'updated_at', updated_at) \
         ORDER BY updated_at DESC), '[]')::jsonb FROM canvases WHERE user_id = $1",
    )
    .bind(user.id)
    .fetch_one(&s.pool)
    .await?;
    Ok(JsonOut(v))
}

#[derive(Deserialize)]
struct CreateCanvas {
    title: Option<String>,
}

fn clean_title(t: Option<String>) -> Result<String, ApiError> {
    let t = sanitize(t.unwrap_or_default()).trim().to_string();
    if t.chars().count() > MAX_TITLE_CHARS {
        return Err(code(ErrorCode::BadRequest));
    }
    Ok(if t.is_empty() { "Untitled".into() } else { t })
}

async fn create(
    State(s): State<AppState>,
    user: CurrentUser,
    Json(body): Json<CreateCanvas>,
) -> Result<impl IntoResponse, ApiError> {
    let title = clean_title(body.title)?;
    let v: Value = sqlx::query_scalar(AssertSqlSafe(format!(
        "INSERT INTO canvases (id, user_id, title) VALUES ($1, $2, $3) RETURNING {CANVAS_JSON}::jsonb"
    )))
    .bind(Uuid::now_v7())
    .bind(user.id)
    .bind(title)
    .fetch_one(&s.pool)
    .await?;
    Ok((StatusCode::CREATED, JsonOut(v)))
}

async fn load(
    State(s): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> Result<JsonOut<Value>, ApiError> {
    let v: Option<Value> = sqlx::query_scalar(AssertSqlSafe(format!(
        "SELECT json_build_object( \
           'canvas', (SELECT {CANVAS_JSON} FROM canvases WHERE id = c.id), \
           'nodes', (SELECT coalesce(json_agg({NODE_JSON} ORDER BY n.id), '[]') FROM nodes n WHERE n.canvas_id = c.id), \
           'edges', (SELECT coalesce(json_agg({EDGE_JSON} ORDER BY e.id), '[]') FROM edges e WHERE e.canvas_id = c.id) \
         )::jsonb FROM canvases c WHERE c.id = $1 AND c.user_id = $2"
    )))
    .bind(id)
    .bind(user.id)
    .fetch_optional(&s.pool)
    .await?;
    v.map(JsonOut).ok_or(code(ErrorCode::NotFound))
}

#[derive(Deserialize)]
struct Rename {
    title: String,
}

async fn rename(
    State(s): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<Rename>,
) -> Result<JsonOut<Value>, ApiError> {
    let title = clean_title(Some(body.title))?;
    let v: Option<Value> = sqlx::query_scalar(AssertSqlSafe(format!(
        "UPDATE canvases SET title = $3, updated_at = now() WHERE id = $1 AND user_id = $2 \
         RETURNING {CANVAS_JSON}::jsonb"
    )))
    .bind(id)
    .bind(user.id)
    .bind(title)
    .fetch_optional(&s.pool)
    .await?;
    v.map(JsonOut).ok_or(code(ErrorCode::NotFound))
}

async fn remove(
    State(s): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    let mut tx = s.pool.begin().await?;
    let gone = sqlx::query("DELETE FROM canvases WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user.id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if gone == 0 {
        return Err(code(ErrorCode::NotFound));
    }
    sqlx::query("INSERT INTO tombstones (kind, id) VALUES ('canvas_deleted', $1)")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    tracing::info!(event = "tombstone", canvas_id = %id, "canvas_deleted");
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum EdgeKind {
    Reply,
    Branch,
    Link,
}

/// Most nodes one linked question may take as context.
const MAX_LINKS: usize = 10;

#[derive(Deserialize)]
struct Send {
    user_node_id: Uuid,
    ai_node_id: Uuid,
    parent_id: Option<Uuid>,
    edge: EdgeKind,
    anchor: Option<Anchor>,
    doubt_type: Option<DoubtType>,
    #[serde(default)]
    content: String,
    /// For `edge = link`: the nodes linked into the new question, in order.
    #[serde(default)]
    links: Vec<Uuid>,
}

fn is_v7(id: Uuid) -> bool {
    id.get_version_num() == 7
}

fn doubt_str(d: DoubtType) -> String {
    serde_json::to_value(d)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default()
}

/// Maps a unique/PK violation (repeated client id, second reply child) to 409.
fn conflict_or(e: sqlx::Error) -> ApiError {
    if e.as_database_error()
        .is_some_and(|d| d.is_unique_violation())
    {
        code(ErrorCode::Conflict)
    } else {
        e.into()
    }
}

async fn send(
    State(s): State<AppState>,
    user: CurrentUser,
    Path(canvas_id): Path<Uuid>,
    Json(body): Json<Send>,
) -> Result<Response, ApiError> {
    s.liveness.require_held()?;
    if s.drain.is_draining() {
        return Err(code(ErrorCode::Unavailable));
    }
    let content = sanitize(body.content).trim().to_string();
    let branch = body.edge == EdgeKind::Branch;
    if !is_v7(body.user_node_id) || !is_v7(body.ai_node_id) || body.user_node_id == body.ai_node_id
    {
        return Err(code(ErrorCode::BadRequest));
    }
    if content.chars().count() > MAX_CONTENT_CHARS {
        return Err(code(ErrorCode::MessageTooLong));
    }
    let quick_action = branch && body.doubt_type.is_some_and(|d| d != DoubtType::Free);
    if content.is_empty() && !quick_action {
        return Err(code(ErrorCode::BadRequest));
    }
    if branch != (body.anchor.is_some() && body.doubt_type.is_some()) {
        return Err(code(ErrorCode::BadRequest));
    }
    if branch && body.parent_id.is_none() {
        return Err(code(ErrorCode::BadRequest));
    }
    let link = body.edge == EdgeKind::Link;
    let mut uniq = body.links.clone();
    uniq.sort();
    uniq.dedup();
    if link != !body.links.is_empty()
        || (link
            && (body.parent_id.is_some()
                || uniq.len() != body.links.len()
                || body.links.len() > MAX_LINKS))
    {
        return Err(code(ErrorCode::BadRequest));
    }

    let mode = if branch { Mode::Doubt } else { Mode::Main };
    let model = s.gateway.model_for(mode).to_string();
    let mut tx = s.pool.begin().await?;
    // SQL built only from the static *_JSON constants above, never from input.
    // Lock order: user (in admit), then canvas.
    let reservation = s
        .meter
        .admit(
            &mut tx,
            user.id,
            Kind::Answer,
            &model,
            Some(body.ai_node_id),
            s.liveness.owner_key(),
        )
        .await?;
    let root: Option<Option<Uuid>> = sqlx::query_scalar(
        "UPDATE canvases SET updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING root_node_id",
    )
    .bind(canvas_id)
    .bind(user.id)
    .fetch_optional(&mut *tx)
    .await?;
    let root = root.ok_or(code(ErrorCode::NotFound))?;

    if link {
        let (found, complete): (i64, i64) = sqlx::query_as(
            "SELECT count(*), count(*) FILTER (WHERE status = 'complete') FROM nodes \
             WHERE id = ANY($1) AND canvas_id = $2",
        )
        .bind(&body.links)
        .bind(canvas_id)
        .fetch_one(&mut *tx)
        .await?;
        if found as usize != body.links.len() {
            return Err(code(ErrorCode::NotFound));
        }
        if complete != found {
            return Err(code(ErrorCode::ParentNotComplete));
        }
    }
    match body.parent_id {
        None if link => {}
        None if root.is_some() => return Err(code(ErrorCode::Conflict)),
        None => {}
        Some(p) => {
            let parent: Option<(String, String, String)> = sqlx::query_as(
                "SELECT type, status, content FROM nodes WHERE id = $1 AND canvas_id = $2",
            )
            .bind(p)
            .bind(canvas_id)
            .fetch_optional(&mut *tx)
            .await?;
            let (ptype, pstatus, pcontent) = parent.ok_or(code(ErrorCode::NotFound))?;
            if pstatus != "complete" {
                return Err(code(ErrorCode::ParentNotComplete));
            }
            if let Some(a) = &body.anchor {
                if !matches!(a, Anchor::None) && ptype != "ai_message" {
                    return Err(code(ErrorCode::InvalidAnchor));
                }
                anchor::validate(a, &pcontent, approx_tokens)?;
            }
        }
    }

    sqlx::query(
        "INSERT INTO nodes (id, canvas_id, type, content, status, position_x, position_y) \
         VALUES ($1, $2, 'user_message', $3, 'complete', 0, 0)",
    )
    .bind(body.user_node_id)
    .bind(canvas_id)
    .bind(&content)
    .execute(&mut *tx)
    .await
    .map_err(conflict_or)?;
    sqlx::query(
        "INSERT INTO nodes (id, canvas_id, type, status, owner_key, model, position_x, position_y) \
         VALUES ($1, $2, 'ai_message', 'streaming', $3, $4, 0, 0)",
    )
    .bind(body.ai_node_id)
    .bind(canvas_id)
    .bind(s.liveness.owner_key())
    .bind(&model)
    .execute(&mut *tx)
    .await
    .map_err(conflict_or)?;
    if let Some(p) = body.parent_id {
        sqlx::query(
            "INSERT INTO edges (id, canvas_id, source_id, target_id, type, anchor, doubt_type) \
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(Uuid::now_v7())
        .bind(canvas_id)
        .bind(p)
        .bind(body.user_node_id)
        .bind(if branch { "branch" } else { "reply" })
        .bind(body.anchor.as_ref().map(sqlx::types::Json))
        .bind(body.doubt_type.map(doubt_str))
        .execute(&mut *tx)
        .await
        .map_err(conflict_or)?;
        if branch {
            sqlx::query(
                "INSERT INTO events (user_id, canvas_id, kind, payload) VALUES ($1, $2, 'branch_created', $3)",
            )
            .bind(user.id)
            .bind(canvas_id)
            .bind(json!({ "doubt_type": body.doubt_type, "anchor_kind": body.anchor.as_ref().map(anchor_kind) }))
            .execute(&mut *tx)
            .await?;
        }
    } else if link {
        for source in &body.links {
            sqlx::query(
                "INSERT INTO edges (id, canvas_id, source_id, target_id, type) VALUES ($1, $2, $3, $4, 'link')",
            )
            .bind(Uuid::now_v7())
            .bind(canvas_id)
            .bind(source)
            .bind(body.user_node_id)
            .execute(&mut *tx)
            .await
            .map_err(conflict_or)?;
        }
    } else {
        let title: String = content.chars().take(60).collect();
        sqlx::query(
            "UPDATE canvases SET root_node_id = $2, title = CASE WHEN title = 'Untitled' THEN $3 ELSE title END \
             WHERE id = $1",
        )
        .bind(canvas_id)
        .bind(body.user_node_id)
        .bind(title)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "INSERT INTO edges (id, canvas_id, source_id, target_id, type) VALUES ($1, $2, $3, $4, 'reply')",
    )
    .bind(Uuid::now_v7())
    .bind(canvas_id)
    .bind(body.user_node_id)
    .bind(body.ai_node_id)
    .execute(&mut *tx)
    .await
    .map_err(conflict_or)?;

    let created: Value = sqlx::query_scalar(AssertSqlSafe(format!(
        "SELECT json_build_object( \
           'nodes', (SELECT json_agg({NODE_JSON} ORDER BY n.id) FROM nodes n WHERE n.id IN ($1, $2)), \
           'edges', (SELECT json_agg({EDGE_JSON} ORDER BY e.id) FROM edges e WHERE e.target_id IN ($1, $2)) \
         )::jsonb"
    )))
    .bind(body.user_node_id)
    .bind(body.ai_node_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;

    answer::spawn(
        s.clone(),
        answer::Job {
            node_id: body.ai_node_id,
            user_id: user.id,
            attempt: 0,
            reservation,
        },
    );
    let first: Result<Event, Infallible> =
        Ok(Event::default().event("created").data(created.to_string()));
    let rest = stream::events(&s.registry, body.ai_node_id, user.id)?;
    Ok(stream::sse(
        futures_util::stream::once(async { first }).chain(rest),
    ))
}

fn anchor_kind(a: &Anchor) -> &'static str {
    match a {
        Anchor::None => "none",
        Anchor::Text { .. } => "text",
        Anchor::Code { .. } => "code",
    }
}

/// Owned AI node: `(status, content)`, else 404.
async fn owned_node(s: &AppState, user: Uuid, id: Uuid) -> Result<(String, String), ApiError> {
    sqlx::query_as(
        "SELECT n.status, n.content FROM nodes n JOIN canvases c ON c.id = n.canvas_id \
         WHERE n.id = $1 AND c.user_id = $2",
    )
    .bind(id)
    .bind(user)
    .fetch_optional(&s.pool)
    .await?
    .ok_or(code(ErrorCode::NotFound))
}

/// Live stream if this instance has it; otherwise the stored text and its terminal state.
async fn reattach(
    State(s): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    let (status, content) = owned_node(&s, user.id, id).await?;
    if let Ok(ev) = stream::events(&s.registry, id, user.id) {
        return Ok(stream::sse(ev));
    }
    let terminal = if status == "complete" {
        "done"
    } else {
        "error"
    };
    let evs = vec![
        stream::attach::ev("snapshot", &content),
        stream::attach::ev(terminal, ""),
    ];
    Ok(stream::sse(futures_util::stream::iter(evs)))
}

async fn retry(
    State(s): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> Result<Response, ApiError> {
    s.liveness.require_held()?;
    if s.drain.is_draining() {
        return Err(code(ErrorCode::Unavailable));
    }
    owned_node(&s, user.id, id).await?;
    let model = s.gateway.model_for(Mode::Main).to_string();
    let mut tx = s.pool.begin().await?;
    let reservation = s
        .meter
        .admit(
            &mut tx,
            user.id,
            Kind::Answer,
            &model,
            Some(id),
            s.liveness.owner_key(),
        )
        .await?;
    let attempt: Option<i32> = sqlx::query_scalar(
        "UPDATE nodes n SET status = 'streaming', content = '', error_code = NULL, \
         attempt = attempt + 1, owner_key = $3, updated_at = now() \
         FROM canvases c WHERE n.id = $1 AND c.id = n.canvas_id AND c.user_id = $2 \
         AND n.status = 'error' AND n.type = 'ai_message' RETURNING n.attempt",
    )
    .bind(id)
    .bind(user.id)
    .bind(s.liveness.owner_key())
    .fetch_optional(&mut *tx)
    .await?;
    let attempt = attempt.ok_or(code(ErrorCode::Conflict))?;
    tx.commit().await?;
    answer::spawn(
        s.clone(),
        answer::Job {
            node_id: id,
            user_id: user.id,
            attempt,
            reservation,
        },
    );
    Ok(stream::sse(stream::events(&s.registry, id, user.id)?))
}

/// Owned branch edge: `(canvas_id, target_id)`, else 404.
async fn owned_branch(s: &AppState, user: Uuid, id: Uuid) -> Result<(Uuid, Uuid), ApiError> {
    sqlx::query_as(
        "SELECT e.canvas_id, e.target_id FROM edges e JOIN canvases c ON c.id = e.canvas_id \
         WHERE e.id = $1 AND c.user_id = $2 AND e.type = 'branch'",
    )
    .bind(id)
    .bind(user)
    .fetch_optional(&s.pool)
    .await?
    .ok_or(code(ErrorCode::NotFound))
}

/// The branch's main line: its first node, then along `reply` edges.
async fn branch_line(s: &AppState, first: Uuid) -> sqlx::Result<Vec<(String, String, String)>> {
    sqlx::query_as(
        "WITH RECURSIVE line AS ( \
             SELECT $1::uuid AS id, 0 AS depth \
             UNION ALL \
             SELECT e.target_id, line.depth + 1 FROM line JOIN edges e ON e.source_id = line.id AND e.type = 'reply' \
         ) SELECT n.type, n.status, n.content FROM line JOIN nodes n ON n.id = line.id ORDER BY line.depth",
    )
    .bind(first)
    .fetch_all(&s.pool)
    .await
}

async fn merge_proposal(
    State(s): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> Result<JsonOut<Value>, ApiError> {
    s.liveness.require_held()?;
    let (_, first) = owned_branch(&s, user.id, id).await?;
    let line = branch_line(&s, first).await?;
    if line.iter().any(|(_, st, _)| st == "streaming") {
        return Err(code(ErrorCode::BranchStreaming));
    }
    let mut convo = String::new();
    for (t, _, c) in &line {
        let who = if t == "user_message" {
            "Learner"
        } else {
            "Tutor"
        };
        // ponytail: per-message char cap instead of token-exact middle truncation
        let c: String = c.chars().take(6_000).collect();
        convo += &format!("{who}: {c}\n\n");
    }
    let model = s.gateway.model_for(Mode::Summary).to_string();
    let mut tx = s.pool.begin().await?;
    let reservation = s
        .meter
        .admit(
            &mut tx,
            user.id,
            Kind::MergeProposal,
            &model,
            None,
            s.liveness.owner_key(),
        )
        .await?;
    tx.commit().await?;
    let out = s
        .gateway
        .complete(
            Mode::Summary,
            vec![
                Message {
                    role: Role::System,
                    content: "Summarize what the learner figured out in this side discussion as ONE short sentence (max 160 characters) that can be dropped into their main notes. No preamble, no quotes.".into(),
                },
                Message {
                    role: Role::User,
                    content: convo,
                },
            ],
        )
        .await;
    let out = match out {
        Ok(c) => {
            let _ = reservation
                .settle(c.usage.unwrap_or(crate::metering::Usage {
                    estimated: true,
                    ..Default::default()
                }))
                .await;
            c.text
        }
        Err(_) => return Err(code(ErrorCode::LlmUnavailable)),
    };
    let summary: String = sanitize(out)
        .trim()
        .trim_matches('"')
        .chars()
        .take(MAX_SUMMARY_CHARS)
        .collect();
    sqlx::query("UPDATE edges SET last_proposal = $2 WHERE id = $1")
        .bind(id)
        .bind(&summary)
        .execute(&s.pool)
        .await?;
    Ok(JsonOut(json!({ "summary": summary })))
}

#[derive(Deserialize)]
struct Merge {
    summary: String,
}

async fn edge_json(s: &AppState, id: Uuid) -> Result<JsonOut<Value>, ApiError> {
    let v: Value = sqlx::query_scalar(AssertSqlSafe(format!(
        "SELECT {EDGE_JSON}::jsonb FROM edges e WHERE e.id = $1"
    )))
    .bind(id)
    .fetch_one(&s.pool)
    .await?;
    Ok(JsonOut(v))
}

async fn merge(
    State(s): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<Merge>,
) -> Result<JsonOut<Value>, ApiError> {
    let summary = sanitize(body.summary).trim().to_string();
    if summary.is_empty() || summary.chars().count() > MAX_SUMMARY_CHARS {
        return Err(code(ErrorCode::BadRequest));
    }
    let (canvas_id, first) = owned_branch(&s, user.id, id).await?;
    if branch_line(&s, first)
        .await?
        .iter()
        .any(|(_, st, _)| st == "streaming")
    {
        return Err(code(ErrorCode::BranchStreaming));
    }
    let mut tx = s.pool.begin().await?;
    let prev: Option<String> =
        sqlx::query_scalar("SELECT merge_summary FROM edges WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if prev.as_deref() != Some(summary.as_str()) {
        sqlx::query(
            "UPDATE edges SET merge_summary = $2, merge_ctok = $3, merged_at = now(), collapsed = true WHERE id = $1",
        )
        .bind(id)
        .bind(&summary)
        .bind(approx_tokens(&summary) as i32)
        .execute(&mut *tx)
        .await?;
        let kind = if prev.is_some() {
            "merge_updated"
        } else {
            "merge_confirmed"
        };
        sqlx::query(
            "INSERT INTO events (user_id, canvas_id, kind, payload) VALUES ($1, $2, $3, $4)",
        )
        .bind(user.id)
        .bind(canvas_id)
        .bind(kind)
        .bind(json!({ "edge_id": id, "edited": true }))
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    edge_json(&s, id).await
}

#[derive(Deserialize)]
struct Collapse {
    collapsed: bool,
}

async fn set_collapsed(
    State(s): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<Collapse>,
) -> Result<JsonOut<Value>, ApiError> {
    owned_branch(&s, user.id, id).await?;
    sqlx::query("UPDATE edges SET collapsed = $2 WHERE id = $1")
        .bind(id)
        .bind(body.collapsed)
        .execute(&s.pool)
        .await?;
    edge_json(&s, id).await
}
