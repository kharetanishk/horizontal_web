import { create } from "zustand";
import type { Anchor, Canvas, DoubtType, Node } from "@nodemind/schemas";
import type { Edge, EdgeType } from "./types";
import { api, ApiError, describeError, type CanvasDetail, type StreamEvent } from "./api";
import { buildGraph, mainLeaf } from "./graph";
import { toast } from "./toast";
import { uuidv7 } from "./uuid";

export type SendInput = { parentId: string | null; edge: EdgeType; anchor?: Anchor; doubtType?: DoubtType; links?: string[]; content: string };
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
  /** Client-only "Linked question" cards being wired up, by draft id. */
  drafts: Record<string, Draft>;
  /** Draft that Link buttons / modifier-clicks add to. */
  activeDraft: string | null;
  /** One-time "drag to link" coach mark already dismissed. */
  coachSeen: boolean;
};

export type Draft = { id: string; x: number; y: number; links: string[]; text: string; shakeAt: number };
export type XY = { x: number; y: number };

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
  createDraft(at: XY, links: string[]): void;
  addLink(draftId: string, nodeId: string): void;
  removeLink(draftId: string, nodeId: string): void;
  moveDraft(id: string, at: XY): void;
  setDraftText(id: string, text: string): void;
  removeDraft(id: string): void;
  setActiveDraft(id: string): void;
  /** Link button / modifier-click: add to (or remove from) the active draft, creating one at `at`. */
  toggleLink(id: string, at: XY): void;
  sendDraft(id: string): Promise<void>;
  dismissCoach(): void;
  putEdge(e: Edge): void;
  setCollapsed(edgeId: string, collapsed: boolean): Promise<void>;
  rename(title: string): Promise<void>;
};

const initial: State = {
  canvasId: null, status: "idle", canvas: null, nodes: {}, edges: {}, live: {}, heights: {},
  selectedId: null, focusId: null, sending: false, ask: null, mergeEdgeId: null, drafts: {}, activeDraft: null, coachSeen: true,
};

const streams = new Set<AbortController>();
const MAX_LINKS = 10;
const COACH_KEY = "nodemind.coach.link";
const byId = <T extends { id: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x]));

export const useCanvas = create<State & Actions>()((set, get) => {
  const patchDraft = (id: string, patch: Partial<Draft>) =>
    set((s) => (s.drafts[id] ? { drafts: { ...s.drafts, [id]: { ...s.drafts[id], ...patch } } } : {}));
  const linkable = (id: string) => {
    if (get().nodes[id]?.status === "complete") return true;
    toast("Only finished messages can be linked.", "info");
    return false;
  };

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
        let coachSeen = true;
        try {
          coachSeen = !!localStorage.getItem(COACH_KEY);
        } catch {}
        set({ status: "ready", selectedId: leaf, focusId: leaf, coachSeen });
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
        ...(input.links ? { links: input.links } : {}),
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
    createDraft(at, links) {
      const ok = links.filter((l, i) => links.indexOf(l) === i && linkable(l));
      if (!ok.length) return;
      const id = `draft-${uuidv7()}`;
      set((s) => ({ drafts: { ...s.drafts, [id]: { id, ...at, links: ok.slice(0, MAX_LINKS), text: "", shakeAt: 0 } }, activeDraft: id, ask: null }));
    },
    addLink(draftId, nodeId) {
      const d = get().drafts[draftId];
      if (!d || d.links.includes(nodeId)) return;
      if (!linkable(nodeId) || d.links.length >= MAX_LINKS) {
        if (d.links.length >= MAX_LINKS) toast(`A linked question can use up to ${MAX_LINKS} messages.`, "info");
        return patchDraft(draftId, { shakeAt: Date.now() });
      }
      patchDraft(draftId, { links: [...d.links, nodeId] });
      set({ activeDraft: draftId });
    },
    removeLink(draftId, nodeId) {
      const d = get().drafts[draftId];
      if (d) patchDraft(draftId, { links: d.links.filter((l) => l !== nodeId) });
    },
    moveDraft: (id, at) => patchDraft(id, at),
    setDraftText: (id, text) => patchDraft(id, { text }),
    removeDraft: (id) =>
      set((s) => {
        const drafts = { ...s.drafts };
        delete drafts[id];
        return { drafts, activeDraft: s.activeDraft === id ? (Object.keys(drafts).at(-1) ?? null) : s.activeDraft };
      }),
    setActiveDraft: (id) => set({ activeDraft: id }),
    toggleLink(id, at) {
      const s = get();
      const d = s.activeDraft ? s.drafts[s.activeDraft] : null;
      if (d?.links.includes(id)) s.removeLink(d.id, id);
      else if (d) s.addLink(d.id, id);
      else s.createDraft(at, [id]);
    },
    async sendDraft(id) {
      const d = get().drafts[id];
      const content = d?.text.trim();
      if (!d || !content || !d.links.length) return;
      const ok = await get().send({ parentId: null, edge: "link", links: d.links, content: content.slice(0, 8000) });
      if (ok) get().removeDraft(id);
    },
    dismissCoach() {
      try {
        localStorage.setItem(COACH_KEY, "1");
      } catch {}
      set({ coachSeen: true });
    },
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
