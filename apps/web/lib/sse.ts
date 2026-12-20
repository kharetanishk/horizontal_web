export type SseMessage = { event: string; data: string };

/** Incremental text/event-stream parser. Feed it decoded chunks; comment lines (":") are ignored. */
export function createSseParser(onMessage: (m: SseMessage) => void) {
  let buf = "";
  return (chunk: string) => {
    buf += chunk.replace(/\r\n?/g, "\n");
    let i: number;
    while ((i = buf.indexOf("\n\n")) !== -1) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of block.split("\n")) {
        if (line === "" || line.startsWith(":")) continue;
        const c = line.indexOf(":");
        const field = c === -1 ? line : line.slice(0, c);
        let value = c === -1 ? "" : line.slice(c + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "event") event = value;
        else if (field === "data") data.push(value);
      }
      if (data.length) onMessage({ event, data: data.join("\n") });
    }
  };
}

export async function readSse(body: ReadableStream<Uint8Array>, onMessage: (m: SseMessage) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const feed = createSseParser(onMessage);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    feed(decoder.decode(value, { stream: true }));
  }
  feed(decoder.decode() + "\n\n");
}
