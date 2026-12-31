// What main lets the renderer ask the engine for: /api/ routes only (never /mcp or the token page),
// with the methods the window uses.
export const allowed = (method, p) => ["GET", "POST", "PATCH"].includes(method) &&
  typeof p === "string" && p.startsWith("/api/") && !p.split(/[?#]/)[0].split("/").includes("..");
