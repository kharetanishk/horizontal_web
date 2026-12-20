//! Prompt assembly for an AI node: its root path only, merged branch summaries on the path,
//! and branch user turns wrapped in their quick-action template and anchor block.

use sqlx::PgPool;
use uuid::Uuid;

use super::{Mode, anchor, templates};
use crate::llm::{Message, Role};
use crate::types::{Anchor, DoubtType};

/// Rough tokenizer: 4 chars per token. Used for budgets and estimated usage.
/// ponytail: char heuristic, swap for provider tokenizers (T9) if budgets need precision.
pub fn approx_tokens(s: &str) -> usize {
    s.chars().count().div_ceil(4)
}

/// Path input budget in approx tokens; oldest turns are dropped past it.
/// ponytail: drops oldest turns instead of compacting them into a summary (T18).
const PATH_BUDGET_TOKENS: usize = 14_000;

pub struct Assembled {
    pub mode: Mode,
    pub messages: Vec<Message>,
}

#[derive(sqlx::FromRow)]
struct PathRow {
    id: Uuid,
    node_type: String,
    content: String,
    edge_type: Option<String>,
    anchor: Option<sqlx::types::Json<Anchor>>,
    doubt_type: Option<String>,
    parent_content: Option<String>,
}

fn doubt(s: &str) -> Option<DoubtType> {
    serde_json::from_value(serde_json::Value::String(s.into())).ok()
}

/// Per linked node cap; the whole block still counts against the path budget.
/// ponytail: char cap per node, not token-exact truncation.
const LINKED_NODE_MAX_CHARS: usize = 6_000;

fn linked_block(links: &[&(Uuid, String, String, Option<String>)]) -> String {
    let cap = |s: &str| s.chars().take(LINKED_NODE_MAX_CHARS).collect::<String>();
    let mut out = String::from(
        "The learner linked these nodes from their canvas as context for the question below.\n<linked>\n",
    );
    for (i, (_, kind, content, question)) in links.iter().enumerate() {
        out += &format!("[{}] ", i + 1);
        match (kind.as_str(), question) {
            ("ai_message", Some(q)) => out += &format!("Q: {}\nA: {}\n\n", cap(q), cap(content)),
            ("ai_message", None) => out += &format!("Answer: {}\n\n", cap(content)),
            _ => out += &format!("Learner: {}\n\n", cap(content)),
        }
    }
    out + "</linked>"
}

/// Messages for answering `ai_node_id` (whose own content is excluded).
pub async fn assemble(pool: &PgPool, ai_node_id: Uuid) -> sqlx::Result<Assembled> {
    let rows: Vec<PathRow> = sqlx::query_as(
        "WITH RECURSIVE path AS ( \
             SELECT n.id, 0 AS depth FROM nodes n WHERE n.id = $1 \
             UNION ALL \
             SELECT e.source_id, path.depth + 1 FROM path \
             JOIN edges e ON e.target_id = path.id AND e.type <> 'link' \
         ) \
         SELECT n.id, n.type AS node_type, n.content, e.type AS edge_type, e.anchor, e.doubt_type, \
                p.content AS parent_content \
         FROM path JOIN nodes n ON n.id = path.id \
         LEFT JOIN edges e ON e.target_id = n.id AND e.type <> 'link' \
         LEFT JOIN nodes p ON p.id = e.source_id \
         ORDER BY path.depth DESC",
    )
    .bind(ai_node_id)
    .fetch_all(pool)
    .await?;
    let ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let summaries: Vec<String> = sqlx::query_scalar(
        "SELECT merge_summary FROM edges WHERE source_id = ANY($1) AND type = 'branch' \
         AND merge_summary IS NOT NULL AND NOT (target_id = ANY($1)) ORDER BY merged_at",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await?;

    // Linked nodes feed the linked question they point at, in link order.
    let linked: Vec<(Uuid, String, String, Option<String>)> = sqlx::query_as(
        "SELECT e.target_id, s.type, s.content, q.content \
         FROM edges e JOIN nodes s ON s.id = e.source_id \
         LEFT JOIN edges pe ON pe.target_id = s.id AND pe.type = 'reply' AND s.type = 'ai_message' \
         LEFT JOIN nodes q ON q.id = pe.source_id \
         WHERE e.type = 'link' AND e.target_id = ANY($1) ORDER BY e.id",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await?;

    let mode = if rows
        .iter()
        .any(|r| r.edge_type.as_deref() == Some("branch"))
    {
        Mode::Doubt
    } else {
        Mode::Main
    };
    let mut system = templates::system_prompt(mode).to_string();
    if !summaries.is_empty() {
        system += "\n\nSide questions the learner already resolved on this path:\n";
        for s in &summaries {
            system += &format!("- {s}\n");
        }
    }

    let mut turns: Vec<Message> = Vec::new();
    for r in rows.iter().filter(|r| r.id != ai_node_id) {
        if r.node_type == "ai_message" {
            turns.push(Message {
                role: Role::Assistant,
                content: r.content.clone(),
            });
            continue;
        }
        let branch = r.edge_type.as_deref() == Some("branch");
        let d = branch
            .then(|| r.doubt_type.as_deref().and_then(doubt))
            .flatten();
        let block = match (&r.anchor, &r.parent_content) {
            (Some(a), Some(parent)) if branch => {
                // An anchor that no longer validates only loses its block, never the turn.
                anchor::render(&a.0, parent, approx_tokens).unwrap_or_default()
            }
            _ => String::new(),
        };
        let mut content = templates::user_message(d, &block, &r.content);
        let links: Vec<_> = linked.iter().filter(|l| l.0 == r.id).collect();
        if !links.is_empty() {
            content = format!(
                "{}\n\n<question>\n{}\n</question>",
                linked_block(&links),
                r.content
            );
        }
        turns.push(Message {
            role: Role::User,
            content,
        });
    }
    // Drop oldest turns (keeping the newest) while over budget.
    let mut total: usize = turns.iter().map(|m| approx_tokens(&m.content)).sum();
    let mut skip = 0;
    while total > PATH_BUDGET_TOKENS && skip + 1 < turns.len() {
        total -= approx_tokens(&turns[skip].content);
        skip += 1;
    }
    // Providers want the first non-system turn to be the user's.
    while turns.get(skip).is_some_and(|m| m.role == Role::Assistant) && skip + 1 < turns.len() {
        skip += 1;
    }
    let mut messages = vec![Message {
        role: Role::System,
        content: system,
    }];
    messages.extend(turns.into_iter().skip(skip));
    Ok(Assembled { mode, messages })
}
