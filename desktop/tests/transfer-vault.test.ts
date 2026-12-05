import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopRuntime, type DesktopView } from "../server/runtime";
import { decodeCatalog } from "../server/transfer";
import { createVaultStore } from "../server/vault";
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function directory() {
  const path = await mkdtemp(join(tmpdir(), "course-vault-test-"));
  dirs.push(path);
  return path;
}
function cipher() {
  return {
    available: vi.fn(async () => true),
    encrypt: vi.fn(async (text: string) =>
      Buffer.from("cipher:" + Buffer.from(text).toString("base64")),
    ),
    decrypt: vi.fn(async (bytes: Buffer) => {
      if (!bytes.toString().startsWith("cipher:")) throw new Error();
      return Buffer.from(bytes.toString().slice(7), "base64").toString();
    }),
  };
}
function manager() {
  let saved: unknown;
  const fetch = vi.fn();
  const runtime = new DesktopRuntime({
    storage: {
      read: async () => saved,
      write: async (value) => {
        saved = structuredClone(value);
      },
    },
    fetch,
    notify: async () => {},
  });
  return { runtime, fetch, saved: () => saved };
}
const raw =
  "<tr><td>130101</td><td>数据结构</td><td>学院</td><td>294277</td><td>1</td><td>95</td><td>0</td><td>89</td><td>松江</td><td>教师</td><td><table><tr><td>1-16周</td><td>周二.3.4节</td><td>松1346</td></tr></table></td></tr>";
describe("desktop legacy migration", () => {
  it("uses original HTML for all imported courses rather than ambiguous legacy field names", () => {
    const result = decodeCatalog({
      meta: { term_id: 89 },
      courses: [
        {
          kcbh: "130101",
          kcmc: "数据结构",
          timetable: {
            raw_html: raw,
            classes: [{ cttId: "294277", enrollCnt: 0, applyCnt: 89 }],
          },
        },
      ],
    });
    expect(result.sections["130101"][0]).toMatchObject({
      enrolled: 89,
      applied: 0,
      capacity: 95,
    });
  });
  it("migrates old reversed fields once and accepts canonical exported JSON without swapping again", () => {
    const input = {
      meta: { term_id: 89 },
      courses: [
        {
          kcbh: "130101",
          kcmc: "数据结构",
          timetable: {
            classes: [
              {
                cttId: "294277",
                classNo: "1",
                maxCnt: 95,
                enrollCnt: 0,
                applyCnt: 89,
                schedule: [],
              },
            ],
          },
        },
      ],
    };
    const result = decodeCatalog(input);
    expect(result.sections["130101"][0].enrolled).toBe(89);
    expect(decodeCatalog(result)).toEqual(result);
  });
  it("imports accounts, cookies, plans, drops and settings without executing or exposing credentials", async () => {
    const e = manager();
    await e.runtime.importLegacy({
      "accounts.json": {
        accounts: [
          {
            name: "虚构用户",
            username: "fictional-student",
            password: "secret-migration-password",
          },
        ],
      },
      "cookies.json": { 虚构用户: "JSESSIONID=fake; newjwgl=fake" },
      "courses.json": { 虚构用户: ["294277", "999999"] },
      "delete_courses.json": { 虚构用户: [{ courseCode: "C0", classNo: "1" }] },
      "settings.json": { push_token: "fake-push-secret", dark_mode: false },
    });
    const view = await e.runtime.dispatch<DesktopView>("/state");
    expect(view.tasks).toHaveLength(3);
    expect(view.tasks.every((t) => t.state === "paused")).toBe(true);
    expect(view.people[0].name).toBe("虚构用户");
    expect(view.settings.theme).toBe("light");
    expect(JSON.stringify(view)).not.toContain("secret-migration-password");
    expect(JSON.stringify(view)).not.toContain("fake-push-secret");
    expect(e.fetch).not.toHaveBeenCalled();
    expect(JSON.stringify(e.saved())).toContain("secret-migration-password");
  });
  it("keeps the previous state unchanged if any legacy file is invalid", async () => {
    const e = manager();
    const before = await e.runtime.dispatch<DesktopView>("/state");
    await expect(
      e.runtime.importLegacy({
        "accounts.json": [{ name: "a", username: "x" }],
        "courses.json": { a: ["invalid-id"] },
      }),
    ).rejects.toThrow("编号");
    expect(await e.runtime.dispatch("/state")).toEqual(before);
  });
  it("rejects unsafe keys, duplicate section identifiers and files without a semester", () => {
    expect(() => decodeCatalog({ courses: [] })).toThrow("学期");
    expect(() =>
      decodeCatalog({
        termId: 89,
        courses: [{ code: "__proto__", name: "bad" }],
        sections: {},
      }),
    ).toThrow("标识");
  });
});
describe("encrypted catalog partition and durable ledger", () => {
  it("reuses unchanged catalog data and restores the exact account/task state", async () => {
    const dir = await directory(),
      crypto = cipher(),
      store = createVaultStore(dir, crypto);
    const state = {
      accounts: [{ password: "private-password" }],
      tasks: [{ state: "pending" }],
      courses: [{ code: "C1" }],
      sections: { C1: [] },
    };
    await store.write(state);
    await store.write({ ...state, tasks: [{ state: "done" }] });
    const files = await readdir(dir);
    expect(files.filter((f) => f.startsWith("catalog-"))).toHaveLength(1);
    expect(crypto.encrypt).toHaveBeenCalledTimes(3);
    expect((await createVaultStore(dir, crypto).read()).tasks[0].state).toBe(
      "done",
    );
    expect(await readFile(join(dir, "academic.vault"), "utf8")).not.toContain(
      "private-password",
    );
    const backup = await store.backupBytes();
    expect(JSON.parse(await crypto.decrypt(backup))).toMatchObject({
      accounts: state.accounts,
      courses: state.courses,
    });
  });
  it("refuses plaintext fallback and preserves a damaged existing vault", async () => {
    const dir = await directory(),
      crypto = cipher(),
      store = createVaultStore(dir, crypto);
    await writeFile(join(dir, "academic.vault"), "corrupt");
    await expect(store.read()).rejects.toThrow("原数据已保留");
    expect(await readFile(join(dir, "academic.vault"), "utf8")).toBe("corrupt");
    crypto.available.mockResolvedValue(false);
    await expect(store.write({ private: true })).rejects.toThrow("未保存");
    expect(await readFile(join(dir, "academic.vault"), "utf8")).toBe("corrupt");
  });
  it("rejects a catalog reference that escapes the application directory", async () => {
    const dir = await directory(),
      crypto = cipher();
    await writeFile(
      join(dir, "academic.vault"),
      await crypto.encrypt(
        JSON.stringify({
          format: 2,
          state: {},
          catalogFile: "../private.vault",
        }),
      ),
    );
    await expect(createVaultStore(dir, crypto).read()).rejects.toThrow(
      "原数据已保留",
    );
  });
  it("reads an old monolithic encrypted vault without losing data", async () => {
    const dir = await directory(),
      crypto = cipher(),
      original = { version: 1, accounts: [{ id: "a" }], tasks: [] };
    await writeFile(
      join(dir, "academic.vault"),
      await crypto.encrypt(JSON.stringify(original)),
    );
    expect(await createVaultStore(dir, crypto).read()).toEqual(original);
  });
});
