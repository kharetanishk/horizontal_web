import { create } from "zustand";
import type { Anchor, Canvas, DoubtType, Edge, EdgeType, Node } from "@nodemind/schemas";
import { api, ApiError, describeError, type CanvasDetail, type StreamEvent } from "./api";
import { buildGraph, mainLeaf } from "./graph";
import { toast } from "./toast";
import { uuidv7 } from "./uuid";

export type SendInput = { parentId: string | null; edge: EdgeType; anchor?: Anchor; doubtType?: DoubtType; content: string };
/** Open selection toolbar: `text` null means "ask about the whole answer". */
export type Ask = { nodeId: string; text: string | null; expected: number; x: number; top: number; bottom: number };

type State = {
  canvasId: string | null;
  status: "idle" | "loading" | "ready" | "error" | "notfound" | "unauthorized";
  canvas: Canvas | null;
  nodes: Record<string, Node>;
  edges: Record<string, Edge>;
  /** Streaming text by AI node id. */
  live: Record<string, string>;
  heights: Record<string, number>;
  selectedId: string | null;
  focusId: string | null;
  sending: boolean;
  ask: Ask | null;
  mergeEdgeId: string | null;
};

type Actions = {
  load(id: string): Promise<void>;
  refresh(): Promise<void>;
  reset(): void;
  send(input: SendInput): Promise<boolean>;
  retry(nodeId: string): void;
  select(id: string | null, focus?: boolean): void;
  clearFocus(): void;
  setHeight(id: string, h: number): void;
  setAsk(a: Ask | null): void;
  setMerge(edgeId: string | null): void;
  putEdge(e: Edge): void;
  setCollapsed(edgeId: string, collapsed: boolean): Promise<void>;
  rename(title: string): Promise<void>;
};

const initial: State = {
  canvasId: null, status: "idle", canvas: null, nodes: {}, edges: {}, live: {}, heights: {},
  selectedId: null, focusId: null, sending: false, ask: null, mergeEdgeId: null,
};

const streams = new Set<AbortController>();
const byId = <T extends { id: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x]));

export const useCanvas = create<State & Actions>()((set, get) => {
  const apply = (d: CanvasDetail) =>
    set((s) => {
      const nodes = byId(d.nodes);
      const live = Object.fromEntries(Object.entries(s.live).filter(([id]) => nodes[id]?.status === "streaming"));
      return { canvas: d.canvas, nodes, edges: byId(d.edges), live };
    });

  /** Run one SSE stream. `nodeId` is null for a send; the `created` event names the AI node. */
  async function run(
    nodeId: string | null,
    start: (on: (e: StreamEvent) => void, signal: AbortSignal) => Promise<void>,
    onCreated?: () => void,
  ): Promise<ApiError | null> {
    const ac = new AbortController();
    streams.add(ac);
    let id = nodeId;
    const setLive = (f: (prev: string) => string) => {
      if (id) set((s) => ({ live: { ...s.live, [id!]: f(s.live[id!] ?? "") } }));
    };
    let preError: ApiError | null = null;
    try {
      await start((e) => {
        if (e.event === "created") {
          const ai = e.data.nodes.find((n) => n.type === "ai_message");
          id = ai?.id ?? null;
          set((s) => ({
            nodes: { ...s.nodes, ...byId(e.data.nodes) },
            edges: { ...s.edges, ...byId(e.data.edges) },
            live: id ? { ...s.live, [id]: "" } : s.live,
            selectedId: id ?? s.selectedId,
            focusId: id ?? s.focusId,
            ask: null,
          }));
          onCreated?.();
        } else if (e.event === "snapshot") setLive(() => e.data.text ?? e.data.node?.content ?? "");
        else if (e.event === "delta") setLive((p) => p + (e.data.text ?? ""));
        else if (e.event === "error" && e.data.error?.message) toast(describeError(new ApiError(0, e.data.error.code, e.data.error.message)));
      }, ac.signal);
    } catch (e) {
      if (ac.signal.aborted) return null;
      if (e instanceof ApiError && !id) preError = e;
      else toast(describeError(e));
    } finally {
      streams.delete(ac);
    }
    if (!ac.signal.aborted && get().canvasId) await get().refresh();
    return preError;
  }

  return {
    ...initial,

    async load(id) {
      get().reset();
      set({ canvasId: id, status: "loading" });
      try {
        const d = await api.getCanvas(id);
        if (get().canvasId !== id) return;
        apply(d);
        const leaf = mainLeaf(buildGraph(get().nodes, get().edges));
        set({ status: "ready", selectedId: leaf, focusId: leaf });
        for (const n of d.nodes) if (n.type === "ai_message" && n.status === "streaming") {
          void run(n.id, (on, signal) => api.attach(n.id, on, signal));
        }
      } catch (e) {
        const status = e instanceof ApiError && e.status === 401 ? "unauthorized" : e instanceof ApiError && e.status === 404 ? "notfound" : "error";
        set({ status });
      }
    },

    async refresh() {
      const id = get().canvasId;
      if (!id) return;
      try {
        const d = await api.getCanvas(id);
        if (get().canvasId === id) apply(d);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) set({ status: "unauthorized" });
      }
    },

    reset() {
      for (const ac of streams) ac.abort();
      streams.clear();
      set(initial);
    },

    send(input) {
      const canvasId = get().canvasId;
      if (!canvasId || get().sending) return Promise.resolve(false);
      set({ sending: true });
      const body = {
        user_node_id: uuidv7(),
        ai_node_id: uuidv7(),
        parent_id: input.parentId,
        edge: input.edge,
        ...(input.anchor ? { anchor: input.anchor } : {}),
        ...(input.doubtType ? { doubt_type: input.doubtType } : {}),
        content: input.content,
      };
      return new Promise<boolean>((resolve) => {
        let started = false;
        void run(null, (on, signal) => api.sendMessage(canvasId, body, on, signal), () => {
          started = true;
          set({ sending: false });
          resolve(true);
        }).then((err) => {
          if (started) return;
          set({ sending: false });
          if (err?.status === 401) set({ status: "unauthorized" });
          else if (err) toast(describeError(err));
          resolve(false);
        });
      });
    },

    retry(nodeId) {
      set((s) => ({
        nodes: { ...s.nodes, [nodeId]: { ...s.nodes[nodeId], status: "streaming", error_code: null } },
        live: { ...s.live, [nodeId]: "" },
      }));
      void run(nodeId, (on, signal) => api.retry(nodeId, on, signal)).then((err) => err && toast(describeError(err)));
    },

    select: (id, focus = false) => set((s) => ({ selectedId: id, focusId: focus ? id : s.focusId })),
    clearFocus: () => set({ focusId: null }),
    setHeight: (id, h) => {
      if (get().heights[id] !== h) set((s) => ({ heights: { ...s.heights, [id]: h } }));
    },
    setAsk: (ask) => set({ ask }),
    setMerge: (mergeEdgeId) => set({ mergeEdgeId, ask: null }),
    putEdge: (e) => set((s) => ({ edges: { ...s.edges, [e.id]: e } })),

    async setCollapsed(edgeId, collapsed) {
      const prev = get().edges[edgeId];
      if (!prev) return;
      get().putEdge({ ...prev, collapsed });
      if (collapsed) set({ selectedId: prev.source_id, focusId: prev.source_id });
      try {
        get().putEdge(await api.setCollapsed(edgeId, collapsed));
      } catch (e) {
        get().putEdge(prev);
        toast(describeError(e));
      }
    },

    async rename(title) {
      const c = get().canvas;
      if (!c || !title.trim() || title === c.title) return;
      set({ canvas: { ...c, title } });
      try {
        set({ canvas: await api.renameCanvas(c.id, title.trim()) });
      } catch (e) {
        set({ canvas: c });
        toast(describeError(e));
      }
    },
  };
});

/** Text shown for a node: live stream text while streaming. */
export const displayContent = (n: Node, live: Record<string, string>) =>
  n.status === "streaming" ? (live[n.id] ?? n.content) : n.content;
