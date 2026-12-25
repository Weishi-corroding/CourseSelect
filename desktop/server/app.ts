import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { readFile, writeFile, stat } from "node:fs/promises";
import { resolve, join, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopRuntime, desktopRoutes } from "./runtime";
import { CourseSelectError } from "../../typescript/src/client";
import { createRuntimePool } from './runtime-pool';
import { resolveRuntimeFeatures, type RuntimeFeatureOptions } from "./config";
const zip = promisify(gzip);
const imports = new Set([
  "accounts.json",
  "cookies.json",
  "courses.json",
  "delete_courses.json",
  "settings.json",
  "courses_full.json",
]);
const publicRoutes = new Set(["/state", "/timetables"]);
const fileRoutes = new Set([
  "/desktop/import-legacy",
  "/desktop/import-catalog",
  "/desktop/export-catalog",
  "/desktop/export-logs",
  "/desktop/backup",
]);
const limit = 90 * 1024 * 1024;
class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export interface ServiceOptions extends RuntimeFeatureOptions {
  directory: string;
  port?: number;
  dev?: boolean;
  root?: string;
  staticDirectory?: string;
  runtime?: DesktopRuntime;
  publicOrigin?: string;
  gatewayKey?: string;
  policyUrl?: string;
}

export async function createBackend(options: ServiceOptions) {
  const root = resolve(
    options.root ?? fileURLToPath(new URL("../", import.meta.url)),
  );
  const directory = resolve(options.directory);
  const features = resolveRuntimeFeatures(options);
  const publicOrigin = options.publicOrigin;
  if (features.mode === "client" && publicOrigin) throw new Error('client 模式不能配置公开域名，请改用 COURSESELECT_MODE=server。');
  if (features.mode === "server" && !publicOrigin) throw new Error('server 模式必须配置公开域名及 CAS 网关。');
  if (publicOrigin && (new URL(publicOrigin).origin !== publicOrigin || new URL(publicOrigin).protocol !== 'https:' || !/^[a-f0-9]{64}$/.test(options.gatewayKey || ''))) throw new Error('部署域名及 CAS 网关配置无效，拒绝公开运行。');
  if (!publicOrigin && options.gatewayKey) throw new Error('CAS 网关必须配置公开域名。');
  if (publicOrigin && options.dev) throw new Error('公开部署必须使用生产前端。');
  const policyUrl = options.policyUrl;
  if (publicOrigin && !policyUrl) throw new Error('公开部署必须配置 CAS 后台权限检查地址。');
  if (policyUrl) {
    const target = new URL(policyUrl);
    if ((target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !target.port) || target.pathname !== '/internal/cas/access' || target.search || target.hash || target.username || target.password) throw new Error('CAS 权限检查必须使用受保护的本机端点。');
  }
  const authorize = policyUrl ? async (id:string) => {
    const response = await fetch(policyUrl+'/'+id,{headers:{'x-course-gateway':options.gatewayKey!},redirect:'error',signal:AbortSignal.timeout(3000)});
    const access = response.ok ? await response.json() : null;
    return { allowed: access?.allowed === true, admin: access?.admin === true };
  } : undefined;
  const pool = createRuntimePool(directory, features.mode === "server", options.runtime, authorize, features);
  await pool.initialize();
  const runtime = pool.local.runtime;
  const csrf = randomBytes(32).toString("hex");
  let vite: import("vite").ViteDevServer | undefined;
  const server = createServer(
    (req, res) =>
      void handle(req, res).catch((error) => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        const message =
          error instanceof HttpError || error instanceof CourseSelectError
            ? error.message
            : error instanceof Error &&
                /存储|密钥|解密|原数据|配置|导入|文件格式|学期|编号|课程人数/.test(
                  error.message,
                )
              ? error.message
              : "请求未完成，请稍后重试。";
        res.statusCode = error instanceof HttpError ? error.status : 400;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: message }));
      }),
  );
  if (options.dev) {
    const { createServer: createViteServer } = await import("vite");
    vite = await createViteServer({
      root,
      configFile: resolve(root, "vite.config.ts"),
      server: { middlewareMode: true, hmr: { server } },
      appType: "spa",
    });
  }
  let port = options.port ?? 4320,
    timer: ReturnType<typeof setTimeout> | undefined,
    ticking = false;
  const policyChecks = new Map<object,number>();
  const origin = (host: string) => `http://${host}`;
  function protect(req: IncomingMessage) {
    const host = req.headers.host;
    if (publicOrigin) {
      if (host !== new URL(publicOrigin).host) throw new HttpError(403, '请求主机不匹配。');
      if (req.headers.origin && req.headers.origin !== publicOrigin) throw new HttpError(403, '仅允许同源请求。');
      if (req.headers['sec-fetch-site'] === 'cross-site' && (!['GET', 'HEAD'].includes(req.method || '') || req.url?.startsWith('/api/'))) throw new HttpError(403, '仅允许同源请求。');
      return;
    }
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
      throw new HttpError(403, "请求主机不匹配。");
    if (req.headers.origin && req.headers.origin !== origin(host))
      throw new HttpError(403, "仅允许同源请求。");
    if (req.headers["sec-fetch-site"] === "cross-site")
      throw new HttpError(403, "仅允许本机页面请求。");
  }
  async function body(
    req: IncomingMessage,
    large = false,
  ): Promise<Record<string, unknown>> {
    if (!req.headers["content-type"]?.startsWith("application/json"))
      throw new HttpError(415, "请求需要 JSON。");
    const maximum = large ? limit : 32 * 1024;
    if (Number(req.headers["content-length"] ?? 0) > maximum)
      throw new HttpError(413, "请求文件过大。");
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maximum) throw new HttpError(413, "请求文件过大。");
      chunks.push(Buffer.from(chunk));
    }
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error();
      return value;
    } catch {
      throw new HttpError(400, "JSON 格式无效。");
    }
  }
  async function json(req: IncomingMessage, res: ServerResponse, value: any) {
    if (value?.courses && value?.sections) {
      const catalogRef = createHash("sha256")
        .update(
          JSON.stringify({ courses: value.courses, sections: value.sections }),
        )
        .digest("hex");
      value = { ...value, catalogRef };
      if (req.headers["x-course-catalog"] === catalogRef) {
        delete value.courses;
        delete value.sections;
      }
    }
    const bytes = Buffer.from(JSON.stringify(value)),
      etag = '"' + createHash("sha256").update(bytes).digest("hex") + '"';
    res.setHeader("ETag", etag);
    res.setHeader("Vary", "Accept-Encoding, X-Course-Catalog");
    if (req.method === "GET" && req.headers["if-none-match"] === etag) {
      res.statusCode = 304;
      res.end();
      return;
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    if (
      bytes.length > 1024 &&
      /\bgzip\b/.test(req.headers["accept-encoding"] ?? "")
    ) {
      res.setHeader("Content-Encoding", "gzip");
      res.end(await zip(bytes));
    } else res.end(bytes);
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    protect(req);
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    if (url.pathname === '/api/health' && ['GET', 'HEAD'].includes(req.method || '')) { await json(req, res, { ok: true, mode: features.mode, centralLogin: features.mode === "server" }); return; }
    let username = '', ownerId = '';
    if (publicOrigin) {
      const key = String(req.headers['x-course-gateway'] ?? ''), principal = String(req.headers['x-course-principal'] ?? '');
      if (!/^[a-f0-9]{64}$/.test(key) || !timingSafeEqual(Buffer.from(key), Buffer.from(options.gatewayKey!)) || !/^[A-Za-z0-9_-]{1,512}$/.test(principal)) throw new HttpError(401, '请先通过统一登录进入课程工作台。');
      ownerId = String(req.headers['x-course-owner'] ?? '');
      if (!/^[a-f0-9]{64}$/.test(ownerId)) throw new HttpError(401, '统一登录账号标识无效。');
      username = Buffer.from(principal, 'base64url').toString('utf8');
      if (!username || username.length > 128 || Buffer.from(username).toString('base64url') !== principal) throw new HttpError(401, '统一登录身份无效。');
    }
    const managed = await pool.get(username,ownerId || undefined);
    if (!await managed.permitted()) throw new HttpError(403,'统一账号已到期、停用或无课程权限，任务已停止。');
    const { runtime, storage, directory, notices } = managed;
    const pageCsrf = publicOrigin ? createHmac('sha256', csrf).update(ownerId).digest('hex') : csrf;
    if (url.pathname.startsWith("/api/")) {
      const path = url.pathname.slice(4);
      if (path === "/bootstrap" && req.method === "GET") {
        await json(req, res, { csrf: pageCsrf, noticeCursor: managed.cursor });
        return;
      }
      if (path === "/health" && req.method === "GET") {
        await json(req, res, { ok: true });
        return;
      }
      if (path === "/notices" && req.method === "GET") {
        await json(req, res, {
          notices: notices.filter(
            (n) => n.id > Number(url.searchParams.get("after") ?? 0),
          ),
          cursor: managed.cursor,
        });
        return;
      }
      if (!desktopRoutes.has(path) && !fileRoutes.has(path))
        throw new HttpError(404, "接口不存在。");
      if (publicRoutes.has(path)) {
        if (req.method !== "GET")
          throw new HttpError(405, "该接口只允许读取。");
        await json(req, res, await runtime.dispatch(path));
        return;
      }
      if (req.method !== "POST") throw new HttpError(405, "该操作需要 POST。");
      const token = String(req.headers["x-csrf-token"] ?? "");
      if (
        token.length !== pageCsrf.length ||
        !timingSafeEqual(Buffer.from(token), Buffer.from(pageCsrf))
      )
        throw new HttpError(403, "页面会话已失效，请刷新后重试。");
      const data = await body(
        req,
        path === "/desktop/import-legacy" || path === "/desktop/import-catalog",
      );
      if (path === "/desktop/import-legacy") {
        const files = data.files;
        if (
          !files ||
          typeof files !== "object" ||
          Array.isArray(files) ||
          Object.keys(files).some((name) => !imports.has(name))
        )
          throw new HttpError(400, "导入文件名无效。");
        const backup = await storage.read();
        if (backup)
          await writeFile(
            join(directory, `before-import-${Date.now()}.vault`),
            await storage.backupBytes(),
            { mode: 0o600 },
          );
        await json(
          req,
          res,
          await runtime.importLegacy(files as Record<string, unknown>),
        );
        return;
      }
      if (path === "/desktop/import-catalog") {
        await json(req, res, await runtime.importCatalog(data.catalog));
        return;
      }
      if (
        path === "/desktop/export-catalog" ||
        path === "/desktop/export-logs" ||
        path === "/desktop/backup"
      ) {
        const catalog = path.endsWith("export-catalog"),
          backup = path.endsWith("backup");
        let bytes: Buffer;
        if (backup) {
          await runtime.dispatch("/desktop/settings");
          bytes = await storage.backupBytes();
        } else
          bytes = Buffer.from(
            catalog
              ? JSON.stringify(await runtime.exportCatalog())
              : await runtime.exportLogs(),
          );
        res.setHeader(
          "Content-Type",
          catalog
            ? "application/json"
            : backup
              ? "application/octet-stream"
              : "text/plain; charset=utf-8",
        );
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${catalog ? "courses-ts.json" : backup ? "courseselect.vault" : "courseselect.log"}"`,
        );
        res.end(bytes);
        return;
      }
      await json(req, res, await runtime.dispatch(path, data));
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD")
      throw new HttpError(405, "页面只允许读取。");
    if (vite) {
      if (/^\/(?:server|\.runtime)(?:\/|$)/.test(url.pathname))
        throw new HttpError(404, "页面不存在。");
      vite.middlewares(req, res);
      return;
    }
    const relative =
      url.pathname === "/"
        ? "index.html"
        : decodeURIComponent(url.pathname).slice(1);
    if (relative !== "index.html" && !/^assets\/[\w.-]+$/.test(relative))
      throw new HttpError(404, "页面不存在。");
    const base = resolve(options.staticDirectory ?? join(root, "dist")),
      path = resolve(base, relative);
    if (!path.startsWith(base + sep)) throw new HttpError(404, "页面不存在。");
    let bytes: Buffer;
    try {
      const marker = JSON.parse(
        await readFile(join(base, "workbench.json"), "utf8"),
      );
      if (marker.architecture !== "http" || marker.version !== 1)
        throw new Error("Legacy frontend");
      bytes = await readFile(path);
    } catch {
      throw new HttpError(
        404,
        "请先构建前端，或使用 npm run dev 启动源码模式。",
      );
    }
    const mime: Record<string, string> = {
      ".html": "text/html; charset=utf-8",
      ".js": "application/javascript",
      ".css": "text/css",
      ".json": "application/json",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".ico": "image/x-icon",
    };
    res.setHeader(
      "Content-Type",
      mime[extname(path)] ?? "application/octet-stream",
    );
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    if (relative.startsWith("assets/"))
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    if (
      bytes.length > 1024 &&
      /\bgzip\b/.test(req.headers["accept-encoding"] ?? "")
    ) {
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Vary", "Accept-Encoding");
      res.end(await zip(bytes));
    } else res.end(bytes);
  }
  return {
    runtime,
    async listen() {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("后端启动失败。");
      port = address.port;
      // Keep a stable clock across slightly late Windows timer callbacks. Never
      // replay missed ticks after the event loop has been blocked or suspended.
      let due = Date.now() + 100;
      const wake = () => {
        const now = Date.now();
        if (due > now + 100 || now - due >= 100) due = now;
        if (now < due) {
          timer = setTimeout(wake, due - now);
          return;
        }
        const tickAt = due;
        due += 100;
        timer = setTimeout(wake, due - now);
        if (ticking) return;
        ticking = true;
        void Promise.all(pool.all().map(async entry => {
          // Check once a second even when scheduled tasks are idle; every outbound
          // HTTP request independently checks policy without a positive cache.
          if (Date.now() - (policyChecks.get(entry) ?? 0) >= 1000) {
            policyChecks.set(entry,Date.now());
            if (!await entry.permitted()) return;
          }
          await entry.runtime.tick(tickAt);
        })).catch(() => {})
          .finally(() => {
            ticking = false;
          });
      };
      timer = setTimeout(wake, 100);
      return `http://127.0.0.1:${port}`;
    },
    async close() {
      if (timer) clearTimeout(timer);
      await Promise.all(pool.all().map(entry => entry.runtime.dispatch('/stop-all')));
      await Promise.race([
        Promise.all(pool.all().map(entry => entry.runtime.drain())),
        new Promise((resolve) => setTimeout(resolve, 3000).unref()),
      ]);
      await Promise.all(pool.all().map(entry => entry.close()));
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await vite?.close();
    },
  };
}
