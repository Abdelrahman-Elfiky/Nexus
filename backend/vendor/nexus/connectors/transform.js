/** Tiny dotted-path selector for transforms: "a.b.0.c". */
export function pickPath(obj, path) {
    let cur = obj;
    for (const seg of path.split(".").filter(Boolean)) {
        if (cur === null || typeof cur !== "object")
            return undefined;
        cur = cur[seg];
    }
    return cur;
}
/** Applies a `fields: {outName: "path"}` transform; without fields returns the value unchanged. */
export function transform(data, fields) {
    if (!fields || typeof fields !== "object")
        return data;
    const out = {};
    for (const [k, p] of Object.entries(fields))
        if (typeof p === "string")
            out[k] = pickPath(data, p);
    return out;
}
//# sourceMappingURL=transform.js.map