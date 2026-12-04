import { createReadStream, existsSync, statSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { SITE_CONFIG } from "../dist/assets/site-config.js";

const root = resolve(import.meta.dirname, "..", "dist");
const port = Number(process.env.MILONO_PORT || process.env.PORT || 4173);
process.env.MILONO_PUBLIC_ORIGIN ||= `http://127.0.0.1:${port}`;
const types = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml"
};

const server = createServer(async (request, response) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https://api.devnet.solana.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  let pathname;
  try { pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname); }
  catch { response.writeHead(400).end("Invalid URL"); return; }
  if (pathname === "/api/quantum") {
    try {
      const { default: handler } = await import("../api/quantum.mjs");
      await handler(request, response);
    } catch {
      if (!response.headersSent) response.writeHead(503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({ error: { code: "SERVICE_UNAVAILABLE", message: "Archive services are temporarily unavailable." } }));
    }
    return;
  }
  if (!["GET", "HEAD"].includes(request.method)) { response.writeHead(405, { Allow: "GET, HEAD" }).end("Method not allowed"); return; }
  if (pathname.split("/").some(part => part === "node_modules" || part.startsWith("."))) { response.writeHead(403).end("Forbidden"); return; }
  const archiveRoute = pathname === "/verify" || /^\/specimen\/milono:[a-f0-9]{64}$/.test(pathname);
  const requested = pathname === "/" || archiveRoute ? "index.html" : pathname.replace(/^\/+/, "");
  let target = resolve(root, requested);

  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    response.writeHead(403).end("Forbidden");
    return;
  }

  if (existsSync(target) && statSync(target).isDirectory()) target = resolve(target, "index.html");
  if (!existsSync(target) || !statSync(target).isFile()) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
    return;
  }
  const actual = realpathSync(target);
  if (!actual.startsWith(`${realpathSync(root)}${sep}`)) { response.writeHead(403).end("Forbidden"); return; }

  response.writeHead(200, {
    "content-type": types[extname(target).toLowerCase()] || "application/octet-stream",
    "cache-control": "no-store"
  });
  if (request.method === "HEAD") { response.end(); return; }
  const stream = createReadStream(target);
  stream.on("error", () => response.destroy());
  stream.pipe(response);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`${SITE_CONFIG.name} research console: http://127.0.0.1:${port}`);
});
