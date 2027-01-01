/** Tiny dotted-path selector for transforms: "a.b.0.c". */
export function pickPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.split(".").filter(Boolean)) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/** Applies a `fields: {outName: "path"}` transform; without fields returns the value unchanged. */
export function transform(data: unknown, fields: unknown): unknown {
  if (!fields || typeof fields !== "object") return data;
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(fields as Record<string, unknown>)) if (typeof p === "string") out[k] = pickPath(data, p);
  return out;
}
