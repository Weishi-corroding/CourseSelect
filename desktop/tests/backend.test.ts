import { afterEach, describe, expect, it } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  readdir,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { get } from "node:http";
import { createBackend } from "../server/app";
import { createServerCipher } from "../server/cipher";
import { createApiClient } from "../src/api";
import type { DesktopView } from "../shared/types";
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function environment() {
  const root = await mkdtemp(join(tmpdir(), "course-http-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "dist"));
  await writeFile(
    join(root, "dist/workbench.json"),
    JSON.stringify({ architecture: "http", version: 1 }),
  );
  await writeFile(join(root, "dist/index.html"), "<html>frontend-only</html>");
  await writeFile(join(root, "private.json"), "should-not-be-served");
  const directory = join(root, "state"),
    service = await createBackend({ root, directory, port: 0 });
  const url = await service.listen();
  cleanups.push(() => service.close());
  const token = (await (await fetch(url + "/api/bootstrap")).json()).csrf;
  const post = (
    path: string,
    body: unknown = {},
    headers: Record<string, string> = {},
  ) =>
    fetch(url + "/api" + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-csrf-token": token,
        origin: url,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  return { root, directory, service, url, post, token };
}
describe("browser/backend boundary", () => {
  it("serves the frontend and full course snapshot through HTTP", async () => {
    const e = await environment();
    expect(await (await fetch(e.url + "/")).text()).toContain("frontend-only");
    const response = await fetch(e.url + "/api/state");
    const value = await response.json();
    expect(value.courses).toHaveLength(1643);
    expect(Object.values(value.sections).flat()).toHaveLength(2997);
    expect(value.catalogRef).toMatch(/^[a-f0-9]{64}$/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toBeNull();
  });
  it("reuses catalog revisions and returns 304 without retransmitting unchanged state", async () => {
    const e = await environment(),
      first = await (await fetch(e.url + "/api/state")).json();
    const response = await fetch(e.url + "/api/state", {
        headers: { "x-course-catalog": first.catalogRef },
      }),
      value = await response.json();
    expect(value.courses).toBeUndefined();
    expect(value.sections).toBeUndefined();
    const next = await fetch(e.url + "/api/state", {
      headers: {
        "x-course-catalog": first.catalogRef,
        "if-none-match": response.headers.get("etag")!,
      },
    });
    expect(next.status).toBe(304);
    expect(await next.text()).toBe("");
  });
  it("rejects cross-origin, missing CSRF, unsupported methods and arbitrary routes", async () => {
    const e = await environment();
    expect(
      (await e.post("/desktop/settings", {}, { origin: "https://evil.test" }))
        .status,
    ).toBe(403);
    expect(
      (await e.post("/desktop/settings", {}, { "x-csrf-token": "" })).status,
    ).toBe(403);
    expect((await fetch(e.url + "/api/desktop/settings")).status).toBe(405);
    expect((await e.post("/arbitrary")).status).toBe(404);
    const hostileHost = await new Promise<number>((resolve) =>
      get(e.url + "/api/state", { headers: { Host: "evil.test" } }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      }),
    );
    expect(hostileHost).toBe(403);
    expect((await fetch(e.url + "/private.json")).status).toBe(404);
    expect(
      (
        await fetch(e.url + "/api/state", {
          headers: { "sec-fetch-site": "cross-site" },
        })
      ).status,
    ).toBe(403);
  });
  it("persists accounts with server encryption and never sends passwords to the browser", async () => {
    const e = await environment(),
      response = await e.post("/desktop/account-save", {
        name: "fictional",
        username: "fixture",
        password: "secret-browser-password",
        remember: true,
      });
    expect(response.status).toBe(200);
    const value = await response.json();
    expect(value.people[0].name).toBe("fictional");
    expect(JSON.stringify(value)).not.toContain("secret-browser-password");
    expect(value.people[0].savedPassword).toBe(true);
    const encrypted = await readFile(join(e.directory, "academic.vault"));
    expect(encrypted.includes(Buffer.from("secret-browser-password"))).toBe(
      false,
    );
    expect((await readdir(e.directory)).includes("storage.key")).toBe(true);
    const backup = await e.post("/desktop/backup");
    expect(backup.headers.get("content-disposition")).toContain(
      "courseselect.vault",
    );
    expect((await backup.arrayBuffer()).byteLength).toBeGreaterThan(32);
  });
  it("imports only supplied whitelisted JSON and exports courses without credentials", async () => {
    const e = await environment();
    expect(
      (
        await e.post("/desktop/import-legacy", {
          files: { "arbitrary.txt": {} },
        })
      ).status,
    ).toBe(400);
    const response = await e.post("/desktop/import-legacy", {
      files: {
        "accounts.json": [
          {
            name: "fixture",
            username: "fixture",
            password: "private-import-password",
          },
        ],
        "courses.json": { fixture: ["294277"] },
      },
    });
    expect(response.status).toBe(200);
    const state = await response.json();
    expect(state.tasks[0].state).toBe("paused");
    expect(JSON.stringify(state)).not.toContain("private-import-password");
    const exported = await (await e.post("/desktop/export-catalog")).text();
    expect(exported).not.toContain("private-import-password");
    expect(JSON.parse(exported).termId).toBe(89);
  });
  it("rejects invalid bodies and does not expose the encryption directory", async () => {
    const e = await environment();
    expect(
      (await e.post("/desktop/import-catalog", { catalog: { courses: [] } }))
        .status,
    ).toBe(400);
    expect(
      (
        await fetch(e.url + "/api/desktop/settings", {
          method: "POST",
          headers: { "x-csrf-token": e.token, "content-type": "text/plain" },
          body: "{}",
        })
      ).status,
    ).toBe(415);
    expect((await fetch(e.url + "/.runtime/storage.key")).status).toBe(404);
    expect(
      (
        await fetch(e.url + "/api/desktop/settings", {
          method: "POST",
          headers: {
            "x-csrf-token": e.token,
            "content-type": "application/json",
          },
          body: "[",
        })
      ).status,
    ).toBe(400);
  });
  it("allows the actual browser API client to restore cached catalogs across repeated polls", async () => {
    const e = await environment(),
      transport: typeof fetch = (path, init) =>
        fetch(e.url + String(path), init),
      api = createApiClient(transport);
    const first = await api.request<DesktopView>("/state");
    expect(first.courses).toHaveLength(1643);
    const second = await api.request<DesktopView>("/state");
    expect(second.courses).toHaveLength(1643);
    const third = await api.request<DesktopView>("/state");
    expect(third.sections["130101"][0].enrolled).toBe(89);
    await api.request("/desktop/account-save", {
      username: "fixture",
      name: "fixture",
    });
    expect((await api.request<DesktopView>("/state")).people).toHaveLength(1);
  });
});
describe("backend encryption", () => {
  it("authenticates ciphertext, uses fresh nonces, and reads across restarts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "course-cipher-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const cipher = createServerCipher(dir),
      a = await cipher.encrypt("private-data"),
      b = await cipher.encrypt("private-data");
    expect(a.equals(b)).toBe(false);
    expect(await createServerCipher(dir).decrypt(a)).toBe("private-data");
    const corrupt = Buffer.from(a);
    corrupt[corrupt.length - 1] ^= 1;
    await expect(cipher.decrypt(corrupt)).rejects.toThrow();
    await writeFile(join(dir, "academic.vault"), a);
    await unlink(join(dir, "storage.key"));
    await expect(
      createServerCipher(dir).encrypt("replacement"),
    ).rejects.toThrow("密钥缺失");
    expect((await readFile(join(dir, "academic.vault"))).equals(a)).toBe(true);
  });
});
