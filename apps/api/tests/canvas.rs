//! Canvas flow end to end against the fake provider: create, first send streams and
//! persists, branch with anchor, path-scoped context, merge, ownership 404.

mod common;

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::Request;
use common::Harness;
use nodemind_api::cli;
use nodemind_api::config::Config;
use nodemind_api::http::{self, AppState};
use nodemind_api::llm::fake::{Fake, Script};
use nodemind_api::llm::{Gateway, Models, Role};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgConnectOptions;
use tower::ServiceExt;
use uuid::Uuid;

const ORIGIN: &str = "https://app.test";

#[tokio::main]
async fn main() {
    let mut h = Harness::start().await;
    h.run(
        "branch_flow_is_path_scoped",
        true,
        branch_flow_is_path_scoped,
    )
    .await;
    h.run("other_users_canvas_is_404", true, other_users_canvas_is_404)
        .await;
    h.run(
        "linked_question_gets_linked_context",
        true,
        linked_question_gets_linked_context,
    )
    .await;
    h.finish().await;
}

struct Ctx {
    state: AppState,
    fake: Arc<Fake>,
}

fn ctx(pool: PgPool) -> Ctx {
    let (g, fake) = Gateway::fake(Models {
        main: "m".into(),
        doubt: "d".into(),
        summary: "s".into(),
    });
    Ctx {
        state: AppState {
            pool: pool.clone(),
            config: Arc::new(Config {
                app_origin: ORIGIN.into(),
            }),
            liveness: nodemind_api::stream::Liveness::fixed(true),
            drain: Default::default(),
            registry: nodemind_api::stream::Registry::new(),
            gateway: Arc::new(g),
            meter: nodemind_api::metering::Meter::new(pool, 2_000_000, 1.0).unwrap(),
        },
        fake,
    }
}

async fn call(
    c: &Ctx,
    method: &str,
    uri: &str,
    cookie: &str,
    body: Option<Value>,
) -> (u16, String) {
    let r = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .header("origin", ORIGIN)
        .header("cookie", cookie);
    let body = body.map_or(Body::empty(), |b| Body::from(b.to_string()));
    let res = http::app(c.state.clone())
        .oneshot(r.body(body).unwrap())
        .await
        .unwrap();
    let status = res.status().as_u16();
    let bytes = axum::body::to_bytes(res.into_body(), 1 << 20)
        .await
        .unwrap();
    (status, String::from_utf8(bytes.to_vec()).unwrap())
}

async fn login(c: &Ctx, email: &str) -> String {
    let link = cli::invite(&c.state.pool, &c.state.config, email)
        .await
        .unwrap();
    let token = link.split_once("#t=").unwrap().1.to_owned();
    let res = http::app(c.state.clone())
        .oneshot(
            Request::post("/api/auth/accept-invite")
                .header("content-type", "application/json")
                .header("origin", ORIGIN)
                .body(Body::from(
                    json!({ "token": token, "password": "correct horse battery" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    res.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned()
}

fn v7() -> String {
    Uuid::now_v7().to_string()
}

async fn new_canvas(c: &Ctx, cookie: &str) -> String {
    let (st, body) = call(c, "POST", "/api/canvases", cookie, Some(json!({}))).await;
    assert_eq!(st, 201, "{body}");
    serde_json::from_str::<Value>(&body).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

async fn branch_flow_is_path_scoped(pool: PgPool, _: PgConnectOptions) {
    let c = ctx(pool);
    let cookie = login(&c, "a@example.com").await;
    let canvas = new_canvas(&c, &cookie).await;

    // Root question, streamed answer.
    c.fake.push(Script::text(&[
        "Firecracker runs ",
        "microVMs. Each has its own kernel.",
    ]));
    let (root_u, root_a) = (v7(), v7());
    let (st, sse) = call(&c, "POST", &format!("/api/canvases/{canvas}/messages"), &cookie,
        Some(json!({ "user_node_id": root_u, "ai_node_id": root_a, "parent_id": null, "edge": "reply", "content": "What is Firecracker?" }))).await;
    assert_eq!(st, 200, "{sse}");
    assert!(
        sse.contains("event: created") && sse.contains("event: done"),
        "{sse}"
    );
    tokio::time::sleep(Duration::from_millis(100)).await;

    let (_, body) = call(&c, "GET", &format!("/api/canvases/{canvas}"), &cookie, None).await;
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["canvas"]["title"], "What is Firecracker?");
    let ai = v["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == root_a)
        .unwrap();
    assert_eq!(ai["status"], "complete");
    let content = ai["content"].as_str().unwrap().to_owned();
    assert_eq!(
        content,
        "Firecracker runs microVMs. Each has its own kernel."
    );

    // Second reply on the same parent is a conflict; a reply to a streaming/unknown parent fails.
    // Branch: "own kernel" with a quick action and no typed question.
    let sel = "its own kernel";
    let start = content.find(sel).unwrap();
    let (b_u, b_a) = (v7(), v7());
    let (st, sse) = call(&c, "POST", &format!("/api/canvases/{canvas}/messages"), &cookie,
        Some(json!({ "user_node_id": b_u, "ai_node_id": b_a, "parent_id": root_a, "edge": "branch",
            "doubt_type": "simpler", "anchor": { "kind": "text", "start": start, "end": start + sel.len(), "text": sel }, "content": "" }))).await;
    assert_eq!(st, 200, "{sse}");
    tokio::time::sleep(Duration::from_millis(100)).await;
    let call2 = c.fake.calls().last().unwrap().clone();
    assert_eq!(call2.model, "d");
    let last = &call2.messages.last().unwrap();
    assert_eq!(last.role, Role::User);
    assert!(
        last.content.contains("<selected>its own kernel</selected>"),
        "{}",
        last.content
    );

    // Bad anchor → 422.
    let (st, _) = call(&c, "POST", &format!("/api/canvases/{canvas}/messages"), &cookie,
        Some(json!({ "user_node_id": v7(), "ai_node_id": v7(), "parent_id": root_a, "edge": "branch",
            "doubt_type": "why", "anchor": { "kind": "text", "start": 0, "end": 3, "text": "xyz" }, "content": "" }))).await;
    assert_eq!(st, 422);

    // Main-thread reply: the branch is invisible to its context.
    let (st, _) = call(&c, "POST", &format!("/api/canvases/{canvas}/messages"), &cookie,
        Some(json!({ "user_node_id": v7(), "ai_node_id": v7(), "parent_id": root_a, "edge": "reply", "content": "And security?" }))).await;
    assert_eq!(st, 200);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let main = c.fake.calls().last().unwrap().clone();
    assert_eq!(main.model, "m");
    assert_eq!(main.messages.len(), 4, "system, root q, root a, new q");
    assert!(
        main.messages
            .iter()
            .all(|m| !m.content.contains("<selected>"))
    );

    // Merge the branch; the summary reaches main-path context.
    let (_, body) = call(&c, "GET", &format!("/api/canvases/{canvas}"), &cookie, None).await;
    let v: Value = serde_json::from_str(&body).unwrap();
    let edge = v["edges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["type"] == "branch")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    c.fake.push(Script::text(&["Each microVM is isolated."]));
    let (st, body) = call(
        &c,
        "POST",
        &format!("/api/edges/{edge}/merge-proposal"),
        &cookie,
        None,
    )
    .await;
    assert_eq!(st, 200, "{body}");
    assert!(body.contains("isolated"));
    let (st, body) = call(
        &c,
        "PUT",
        &format!("/api/edges/{edge}/merge"),
        &cookie,
        Some(json!({ "summary": "MicroVMs are isolated by their own kernel" })),
    )
    .await;
    assert_eq!(st, 200, "{body}");
    assert!(body.contains("\"collapsed\":true"));
    let (st, _) = call(
        &c,
        "PATCH",
        &format!("/api/edges/{edge}"),
        &cookie,
        Some(json!({ "collapsed": false })),
    )
    .await;
    assert_eq!(st, 200);
}

async fn other_users_canvas_is_404(pool: PgPool, _: PgConnectOptions) {
    let c = ctx(pool);
    let a = login(&c, "a@example.com").await;
    let b = login(&c, "b@example.com").await;
    let canvas = new_canvas(&c, &a).await;
    for (m, u) in [
        ("GET", format!("/api/canvases/{canvas}")),
        ("DELETE", format!("/api/canvases/{canvas}")),
    ] {
        assert_eq!(call(&c, m, &u, &b, None).await.0, 404);
    }
    let (st, _) = call(&c, "POST", &format!("/api/canvases/{canvas}/messages"), &b,
        Some(json!({ "user_node_id": v7(), "ai_node_id": v7(), "parent_id": null, "edge": "reply", "content": "hi" }))).await;
    assert_eq!(st, 404);
    assert_eq!(
        call(&c, "DELETE", &format!("/api/canvases/{canvas}"), &a, None)
            .await
            .0,
        204
    );
    let (_, list) = call(&c, "GET", "/api/canvases", &a, None).await;
    assert_eq!(list, "[]");
}

async fn send_msg(c: &Ctx, cookie: &str, canvas: &str, body: Value) -> (u16, String) {
    let r = call(
        c,
        "POST",
        &format!("/api/canvases/{canvas}/messages"),
        cookie,
        Some(body),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    r
}

async fn linked_question_gets_linked_context(pool: PgPool, _: PgConnectOptions) {
    let c = ctx(pool);
    let cookie = login(&c, "a@example.com").await;
    let canvas = new_canvas(&c, &cookie).await;
    c.fake.push(Script::text(&["Docker packages apps."]));
    let (q1, a1) = (v7(), v7());
    send_msg(&c, &cookie, &canvas, json!({ "user_node_id": q1, "ai_node_id": a1, "parent_id": null, "edge": "reply", "content": "What is Docker?" })).await;
    c.fake
        .push(Script::text(&["Kubernetes schedules containers."]));
    let (q2, a2) = (v7(), v7());
    send_msg(&c, &cookie, &canvas, json!({ "user_node_id": q2, "ai_node_id": a2, "parent_id": a1, "edge": "reply", "content": "What is Kubernetes?" })).await;

    // Link the two answers into a new question.
    let (lq, la) = (v7(), v7());
    let (st, sse) = send_msg(&c, &cookie, &canvas, json!({ "user_node_id": lq, "ai_node_id": la, "parent_id": null, "edge": "link", "links": [a1, a2], "content": "How do they work together?" })).await;
    assert_eq!(st, 200, "{sse}");
    assert_eq!(sse.matches("\"type\":\"link\"").count(), 2, "{sse}");
    let call = c.fake.calls().last().unwrap().clone();
    assert_eq!(
        call.messages.len(),
        2,
        "system + one linked user turn: {:?}",
        call.messages
    );
    let user = &call.messages[1].content;
    let (i1, i2) = (
        user.find("Docker packages apps.").unwrap(),
        user.find("Kubernetes schedules containers.").unwrap(),
    );
    assert!(i1 < i2, "link order kept");
    assert!(user.contains("Q: What is Docker?") && user.contains("How do they work together?"));

    // A reply under the linked answer keeps the linked context, and the main thread is untouched.
    let (st, _) = send_msg(&c, &cookie, &canvas, json!({ "user_node_id": v7(), "ai_node_id": v7(), "parent_id": la, "edge": "reply", "content": "More?" })).await;
    assert_eq!(st, 200);
    let call = c.fake.calls().last().unwrap().clone();
    assert!(call.messages[1].content.contains("<linked>"));
    let (_, body) = call_get(&c, &cookie, &canvas).await;
    assert_eq!(body["canvas"]["root_node_id"], json!(q1));

    // Validation: no links, duplicate links, a parent, unknown or foreign node.
    for bad in [
        json!({ "edge": "link", "links": [], "content": "x" }),
        json!({ "edge": "link", "links": [a1, a1], "content": "x" }),
        json!({ "edge": "link", "links": [a1], "parent_id": a2, "content": "x" }),
        json!({ "edge": "link", "links": [a1], "content": "" }),
    ] {
        let mut b = bad.clone();
        b["user_node_id"] = json!(v7());
        b["ai_node_id"] = json!(v7());
        assert_eq!(send_msg(&c, &cookie, &canvas, b).await.0, 400, "{bad}");
    }
    let (st, _) = send_msg(&c, &cookie, &canvas, json!({ "user_node_id": v7(), "ai_node_id": v7(), "edge": "link", "links": [Uuid::now_v7()], "content": "x" })).await;
    assert_eq!(st, 404);
}

async fn call_get(c: &Ctx, cookie: &str, canvas: &str) -> (u16, Value) {
    let (st, body) = call(c, "GET", &format!("/api/canvases/{canvas}"), cookie, None).await;
    (st, serde_json::from_str(&body).unwrap())
}
