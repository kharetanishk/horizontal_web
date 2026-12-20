import { expect, test } from "vitest";
import { createSseParser, type SseMessage } from "./sse";
import { uuidv7 } from "./uuid";

test("parses events split across chunks and ignores keepalive comments", () => {
  const got: SseMessage[] = [];
  const feed = createSseParser((m) => got.push(m));
  feed(':\n\nevent: snapshot\ndata: {"text":"He');
  feed('"}\n\n:\n\nevent: delta\r\ndata: {"text":"llo"}\r\n\r\nevent: done\ndata: {"text":""}\n\n');
  expect(got).toEqual([
    { event: "snapshot", data: '{"text":"He"}' },
    { event: "delta", data: '{"text":"llo"}' },
    { event: "done", data: '{"text":""}' },
  ]);
});

test("uuidv7 has version 7, variant bits and a sortable timestamp prefix", () => {
  const a = uuidv7(1_700_000_000_000);
  const b = uuidv7(1_700_000_000_001);
  expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(a.slice(0, 13) < b.slice(0, 13)).toBe(true);
  expect(a.slice(0, 13)).toBe("018bcfe5-6800");
});
