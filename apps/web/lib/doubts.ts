import type { DoubtType } from "@nodemind/schemas";

export const DOUBTS: { type: Exclude<DoubtType, "free">; action: string; chip: string; prompt: string }[] = [
  { type: "simpler", action: "Explain simpler", chip: "Simpler", prompt: "Explain this more simply." },
  { type: "example", action: "Give an example", chip: "Example", prompt: "Give me an example." },
  { type: "why", action: "Why does this work?", chip: "Why", prompt: "Why does this work?" },
  { type: "deeper", action: "Go deeper", chip: "Deeper", prompt: "Go deeper on this." },
  { type: "wrong", action: "I think this is wrong", chip: "Check", prompt: "I think this is wrong." },
];

export const doubtChip = (t: DoubtType | null) => (t === "free" || !t ? "Question" : DOUBTS.find((d) => d.type === t)!.chip);
export const doubtPrompt = (t: DoubtType | null) => DOUBTS.find((d) => d.type === t)?.prompt ?? "";
