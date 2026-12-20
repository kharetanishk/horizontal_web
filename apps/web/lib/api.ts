import type { Anchor, Canvas, DoubtType, Node } from "@nodemind/schemas";
import type { Edge, EdgeType } from "./types";
import { readSse } from "./sse";

export type User = { id: string; email: string };
export type CanvasSummary = { id: string; title: string; updated_at: string };
export type CanvasDetail = { canvas: Canvas; nodes: Node[]; edges: Edge[] };
export type MessageBody = {
  user_node_id: string;
  ai_node_id: string;
  parent_id: string | null;
  edge: EdgeType;
  anchor?: Anchor;
  doubt_type?: DoubtType;
  /** Only with edge "link": 1–10 complete node ids. */
  links?: string[];
  content: string;
};
export type StreamEvent =
  | { event: "created"; data: { nodes: Node[]; edges: Edge[] } }
  | { event: "snapshot" | "delta" | "done" | "error"; data: { text?: string; node?: Node; error?: { code: string; message: string } } };

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryAfter: number | null = null,
  ) {
    super(message);
  }
}

async function toError(res: Response): Promise<ApiError> {
  let code = res.status === 401 ? "unauthorized" : "internal";
  let message = res.statusText || "Request failed";
  try {
    const body = await res.json();
    code = body.error.code ?? code;
    message = body.error.message ?? message;
  } catch {}
  const ra = Number(res.headers.get("Retry-After"));
  return new ApiError(res.status, code, message, Number.isFinite(ra) && ra > 0 ? ra : null);
}

function init(method: string, body?: unknown, signal?: AbortSignal): RequestInit {
  return {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  };
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, init(method, body));
  } catch {
    throw new ApiError(0, "unavailable", "Can't reach the server. Check your connection.");
  }
  if (!res.ok) throw await toError(res);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** POST/GET an SSE endpoint. Rejects with ApiError before the stream starts; resolves when it ends. */
async function stream(method: string, path: string, body: unknown, onEvent: (e: StreamEvent) => void, signal: AbortSignal) {
  let res: Response;
  try {
    res = await fetch(path, init(method, body, signal));
  } catch (e) {
    if (signal.aborted) throw e;
    throw new ApiError(0, "unavailable", "Can't reach the server. Check your connection.");
  }
  if (!res.ok) throw await toError(res);
  if (!res.body) return;
  await readSse(res.body, ({ event, data }) => {
    try {
      onEvent({ event, data: JSON.parse(data) } as StreamEvent);
    } catch {}
  });
}

export const api = {
  me: () => request<User>("GET", "/api/me"),
  login: (email: string, password: string) => request<User>("POST", "/api/auth/login", { email, password }),
  acceptInvite: (token: string, password: string) => request<User>("POST", "/api/auth/accept-invite", { token, password }),
  logout: () => request<void>("POST", "/api/auth/logout"),
  listCanvases: () => request<CanvasSummary[]>("GET", "/api/canvases"),
  createCanvas: (title?: string) => request<Canvas>("POST", "/api/canvases", title ? { title } : {}),
  getCanvas: (id: string) => request<CanvasDetail>("GET", `/api/canvases/${id}`),
  renameCanvas: (id: string, title: string) => request<Canvas>("PATCH", `/api/canvases/${id}`, { title }),
  deleteCanvas: (id: string) => request<void>("DELETE", `/api/canvases/${id}`),
  mergeProposal: (edgeId: string) => request<{ summary: string }>("POST", `/api/edges/${edgeId}/merge-proposal`),
  merge: (edgeId: string, summary: string) => request<Edge>("PUT", `/api/edges/${edgeId}/merge`, { summary }),
  setCollapsed: (edgeId: string, collapsed: boolean) => request<Edge>("PATCH", `/api/edges/${edgeId}`, { collapsed }),
  sendMessage: (canvasId: string, body: MessageBody, on: (e: StreamEvent) => void, signal: AbortSignal) =>
    stream("POST", `/api/canvases/${canvasId}/messages`, body, on, signal),
  attach: (nodeId: string, on: (e: StreamEvent) => void, signal: AbortSignal) =>
    stream("GET", `/api/nodes/${nodeId}/stream`, undefined, on, signal),
  retry: (nodeId: string, on: (e: StreamEvent) => void, signal: AbortSignal) =>
    stream("POST", `/api/nodes/${nodeId}/retry`, undefined, on, signal),
};

const FRIENDLY: Record<string, string> = {
  parent_not_complete: "Wait for the answer to finish first.",
  conflict: "That thread already has a reply. Select the latest message and try again.",
  message_too_long: "That message is too long (8,000 characters max).",
  invalid_anchor: "Couldn't attach the highlighted text. Try selecting it again.",
  branch_streaming: "An answer in this branch is still streaming. Merge when it's done.",
  merge_budget_exhausted: "No more AI summaries available right now. Write one yourself.",
  llm_unavailable: "The AI is unavailable right now. Try again in a moment.",
  not_found: "That item no longer exists.",
};

export function describeError(e: unknown): string {
  if (!(e instanceof ApiError)) return "Something went wrong. Try again.";
  if (e.code === "rate_limited") return `You're going a bit fast. Try again in ${e.retryAfter ?? "a few"} s.`;
  if (e.code === "daily_cap_reached")
    return `You've reached today's limit.${e.retryAfter ? ` It resets in about ${Math.ceil(e.retryAfter / 3600)} h.` : ""}`;
  return FRIENDLY[e.code] ?? e.message;
}
