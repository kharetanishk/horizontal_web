import { expect, test } from "vitest";
import type { Node } from "@nodemind/schemas";
import type { Edge } from "./types";
import { buildGraph, enclosingBranch, hiddenNodes, mainLeaf, onMainThread, pathTo, subtree, threadLeaf } from "./graph";

let t = 0;
const node = (id: string): Node => ({
  id, canvas_id: "c", type: id.startsWith("u") ? "user_message" : "ai_message", content: id, status: "complete",
  error_code: null, attempt: 1, model: null, position_x: 0, position_y: 0, created_at: `${t++}`.padStart(4, "0"), updated_at: "",
});
const edge = (s: string, d: string, type: Edge["type"], collapsed = false): Edge => ({
  id: `${s}-${d}`, canvas_id: "c", source_id: s, target_id: d, type, anchor: type === "branch" ? { kind: "none" } : null,
  doubt_type: type === "branch" ? "why" : null, merge_summary: null, merged_at: null, collapsed, created_at: `${t++}`.padStart(4, "0"),
});
const graph = (ids: string[], es: Edge[]) =>
  buildGraph(Object.fromEntries(ids.map(node).map((n) => [n.id, n])), Object.fromEntries(es.map((e) => [e.id, e])));

test("threads, paths, branches and collapsed subtrees", () => {
  const g = graph(["u1", "a1", "u2", "a2", "ub", "ab", "ub2"], [edge("u1", "a1", "reply"), edge("a1", "u2", "reply"), edge("u2", "a2", "reply"),
    edge("a1", "ub", "branch", true), edge("ub", "ab", "reply"), edge("ab", "ub2", "branch")]);
  expect(mainLeaf(g)).toBe("a2");
  expect(threadLeaf(g, "ub")).toBe("ab");
  expect(pathTo(g, "ub2")).toEqual(["u1", "a1", "ub", "ab", "ub2"]);
  expect(enclosingBranch(g, "ab")?.id).toBe("a1-ub");
  expect(enclosingBranch(g, "ub2")?.id).toBe("ab-ub2");
  expect(enclosingBranch(g, "a2")).toBeNull();
  expect([...hiddenNodes(g)].sort()).toEqual(["ab", "ub", "ub2"]);
});

test("link edges never act as tree parents", () => {
  const g = graph(["u1", "a1", "uL", "aL"], [edge("u1", "a1", "reply"), edge("u1", "uL", "link"), edge("a1", "uL", "link"), edge("uL", "aL", "reply")]);
  expect(mainLeaf(g)).toBe("a1");
  expect(pathTo(g, "aL")).toEqual(["uL", "aL"]);
  expect(g.links.get("uL")!.map((e) => e.source_id)).toEqual(["u1", "a1"]);
  expect(subtree(g, "u1")).toEqual(["u1", "a1"]);
  expect(onMainThread(g, "a1")).toBe(true);
  expect(onMainThread(g, "aL")).toBe(false);
  expect(g.roots.map((r) => r.id)).toEqual(["u1", "uL"]);
});
