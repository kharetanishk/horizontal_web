import { expect, test } from "vitest";
import { findAnchor, quoteSelection } from "./anchor";

const raw = "A **closure** captures scope. Later, a closure runs.";

test("finds the raw offsets of a selection and picks the match nearest the expected position", () => {
  const first = findAnchor(raw, "closure", 0)!;
  expect(raw.slice(first.start, first.end)).toBe("closure");
  expect(first.start).toBe(4);
  const second = findAnchor(raw, " closure ", 45)!;
  expect(second.start).toBe(raw.lastIndexOf("closure"));
  expect(second.text).toBe("closure");
});

test("returns null when the rendered text isn't verbatim in the markdown", () => {
  expect(findAnchor(raw, "A closure captures", 0)).toBeNull();
  expect(findAnchor(raw, "   ", 0)).toBeNull();
});

test("quotes an unanchorable selection as a blockquote", () => {
  expect(quoteSelection("line one\nline two", "Why?")).toBe("> line one\n> line two\n\nWhy?");
  expect(quoteSelection("x", "")).toBe("> x");
});
