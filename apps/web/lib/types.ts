import type { Edge as WireEdge } from "@nodemind/schemas";

/** The generated wire type predates link edges; widen it here until the generator catches up. */
export type EdgeType = WireEdge["type"] | "link";
export type Edge = Omit<WireEdge, "type"> & { type: EdgeType };
