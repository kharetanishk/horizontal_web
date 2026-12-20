import { expect, test } from "vitest";
import { COL_GAP, NODE_W, ROW_GAP, layout, type LayoutEdge } from "./layout";

const COL = NODE_W + COL_GAP;
const n = (id: string, height = 100) => ({ id, height });
const reply = (source: string, target: string): LayoutEdge => ({ source, target, type: "reply" });
const branch = (source: string, target: string): LayoutEdge => ({ source, target, type: "branch" });

test("replies stack in one column", () => {
  const p = layout([n("a"), n("b", 50), n("c")], [reply("a", "b"), reply("b", "c")]);
  expect(p.get("a")).toEqual({ x: 0, y: 0 });
  expect(p.get("b")).toEqual({ x: 0, y: 100 + ROW_GAP });
  expect(p.get("c")).toEqual({ x: 0, y: 150 + 2 * ROW_GAP });
});

test("a branch opens a column to the right at its parent's y; nested branches go further right", () => {
  const p = layout(
    [n("a"), n("b"), n("q"), n("r"), n("q2")],
    [reply("a", "b"), branch("b", "q"), reply("q", "r"), branch("r", "q2")],
  );
  expect(p.get("q")).toEqual({ x: COL, y: p.get("b")!.y });
  expect(p.get("r")).toEqual({ x: COL, y: p.get("b")!.y + 100 + ROW_GAP });
  expect(p.get("q2")).toEqual({ x: 2 * COL, y: p.get("r")!.y });
});

test("sibling branches and later branches are pushed down instead of overlapping", () => {
  const p = layout(
    [n("a"), n("b", 20), n("x", 300), n("y"), n("z")],
    [reply("a", "b"), branch("a", "x"), branch("a", "y"), branch("b", "z")],
  );
  expect(p.get("x")).toEqual({ x: COL, y: 0 });
  expect(p.get("y")).toEqual({ x: COL, y: 300 + ROW_GAP });
  // b sits at y=140 but column 1 is used down to 340, so z goes below y.
  expect(p.get("z")).toEqual({ x: COL, y: 300 + ROW_GAP + 100 + ROW_GAP });
});

test("edges to unknown (hidden) nodes are ignored", () => {
  const p = layout([n("a")], [branch("a", "gone")]);
  expect([...p.keys()]).toEqual(["a"]);
});

test("a linked question opens right of its rightmost source, at the lowest source's y, then flows down", () => {
  const link = (source: string, target: string): LayoutEdge => ({ source, target, type: "link" });
  const p = layout(
    [n("u1"), n("a1"), n("q"), n("qa"), n("u2"), n("a2"), n("L"), n("La")],
    [reply("u1", "a1"), branch("a1", "q"), reply("q", "qa"), reply("a1", "u2"), reply("u2", "a2"),
      link("a2", "L"), link("qa", "L"), reply("L", "La")],
  );
  // sources: a2 (col 0, y 420) and qa (col 1, y 280) → column 2 at y 420
  expect(p.get("L")).toEqual({ x: 2 * COL, y: p.get("a2")!.y });
  expect(p.get("La")).toEqual({ x: 2 * COL, y: p.get("a2")!.y + 100 + ROW_GAP });
  // the linked node never counts as a parent, so its sources keep their tree positions
  expect(p.get("a2")).toEqual({ x: 0, y: 3 * (100 + ROW_GAP) });
});
