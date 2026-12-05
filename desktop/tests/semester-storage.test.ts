import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopRuntime, type DesktopView } from "../server/runtime";
import { createVaultStore } from "../server/vault";
import { createServerCipher } from "../server/cipher";
import { semesterName } from "../../typescript/src/semester";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
async function directory() {
  const path = await mkdtemp(join(tmpdir(), "course-semesters-"));
  directories.push(path);
  return path;
}
function catalog(termId: number) {
  return {
    termId,
    catalogInfo: {
      termId,
      termName: semesterName(termId),
      recordedAt: "fixture-date",
    },
    courses: [
      {
        code: "SHARED",
        name: `虚构${termId}课程`,
        credit: "2",
        department: "测试学院",
      },
    ],
    sections: {
      SHARED: [
        {
          cttId: String(termId * 1000),
          courseCode: "SHARED",
          courseName: `虚构${termId}课程`,
          classNo: "1",
          teacher: `教师${termId}`,
          capacity: 20,
          enrolled: termId % 10,
          applied: 0,
          scope: "",
          campus: "松江",
          schedule: [],
        },
      ],
    },
  };
}
function environment(path: string) {
  const cipher = createServerCipher(path),
    store = createVaultStore(path, cipher);
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    throw new Error("Real upstream forbidden");
  });
  const runtime = new DesktopRuntime(
    { storage: store, fetch, notify: async () => {} },
    catalog(89),
  );
  return { cipher, store, runtime, fetch };
}

describe("durable semester catalogs", () => {
  it("restores both semester sections offline after reopening encrypted storage and includes them in backups", async () => {
    const path = await directory(),
      first = environment(path);
    await first.runtime.importCatalog(catalog(89));
    await first.runtime.importCatalog(catalog(88));
    await first.runtime.dispatch("/catalog", { termId: 89 });
    const restarted = environment(path);
    expect(
      (await restarted.runtime.dispatch<DesktopView>("/state")).termId,
    ).toBe(89);
    const fall = await restarted.runtime.dispatch<DesktopView>("/catalog", {
      termId: 88,
    });
    expect(fall.courses).toEqual(catalog(88).courses);
    expect(fall.sections).toEqual(catalog(88).sections);
    expect(fall.catalogInfo).toEqual(catalog(88).catalogInfo);
    expect((fall as any).semesterCatalogs).toBeUndefined();
    const spring = await restarted.runtime.dispatch<DesktopView>("/catalog", {
      termId: 89,
    });
    expect(spring.sections).toEqual(catalog(89).sections);
    expect(first.fetch).not.toHaveBeenCalled();
    expect(restarted.fetch).not.toHaveBeenCalled();
    const index = JSON.parse(
      await restarted.cipher.decrypt(
        await readFile(join(path, "academic.vault")),
      ),
    );
    expect(index.format).toBe(3);
    expect(Object.keys(index.catalogs)).toEqual(["88", "89"]);
    expect(index.state.semesterCatalogs).toBeUndefined();
    expect(index.state.courses).toBeUndefined();
    expect(index.state.sections).toBeUndefined();
    const backup = JSON.parse(
      await restarted.cipher.decrypt(await restarted.store.backupBytes()),
    );
    expect(backup.semesterCatalogs["88"].sections).toEqual(
      catalog(88).sections,
    );
    expect(backup.semesterCatalogs["89"].sections).toEqual(
      catalog(89).sections,
    );
  });
  it("keeps semesters beyond the former eight-entry limit across restarts", async () => {
    const path = await directory(),
      first = environment(path);
    for (let term = 100; term < 110; term++)
      await first.runtime.importCatalog(catalog(term));
    const restarted = environment(path);
    for (const term of [100, 109, 104, 89]) {
      const view = await restarted.runtime.dispatch<DesktopView>("/catalog", {
        termId: term,
      });
      expect(view.termId).toBe(term);
      expect(view.sections).toEqual(catalog(term).sections);
    }
    expect(restarted.fetch).not.toHaveBeenCalled();
  });
  it("migrates a legacy single-semester vault without replacing its active autumn semester during bundled-data upgrades", async () => {
    const path = await directory(),
      first = environment(path),
      fall = catalog(88);
    await first.store.write({
      version: 1,
      desktopVersion: 1,
      accounts: [],
      tasks: [],
      currentAccount: "",
      settings: {},
      drops: {},
      catalogRevision: "old-bundle",
      ...fall,
    });
    const restarted = environment(path);
    const before = await restarted.runtime.dispatch<DesktopView>("/state");
    expect(before.termId).toBe(88);
    expect(before.sections).toEqual(fall.sections);
    await restarted.runtime.dispatch("/desktop/settings", { theme: "dark" });
    const next = environment(path);
    expect((await next.runtime.dispatch<DesktopView>("/state")).termId).toBe(
      88,
    );
    await next.runtime.dispatch("/catalog", { termId: 89 });
    expect(
      (await next.runtime.dispatch<DesktopView>("/catalog", { termId: 88 }))
        .sections,
    ).toEqual(fall.sections);
    expect(next.fetch).not.toHaveBeenCalled();
  });
  it("reuses unchanged encrypted course files after restart when saving unrelated settings", async () => {
    const path = await directory(),
      first = environment(path);
    await first.runtime.importCatalog(catalog(88));
    await first.runtime.dispatch("/catalog", { termId: 89 });
    const files = (await readdir(path)).filter((file) =>
      file.startsWith("catalog-"),
    );
    const bytes = await Promise.all(
      files.map((file) => readFile(join(path, file))),
    );
    const restarted = environment(path),
      encrypt = vi.spyOn(restarted.cipher, "encrypt");
    await restarted.runtime.dispatch("/state");
    await restarted.runtime.dispatch("/desktop/settings", { theme: "dark" });
    expect(encrypt).toHaveBeenCalledTimes(1);
    expect(
      (await readdir(path)).filter((file) => file.startsWith("catalog-")),
    ).toEqual(files);
    for (let index = 0; index < files.length; index++)
      expect(await readFile(join(path, files[index]))).toEqual(bytes[index]);
  });
  it.each(["corrupt-blob", "unsafe-reference"])(
    "preserves the ledger and refuses silent data loss for %s",
    async (mode) => {
      const path = await directory(),
        first = environment(path);
      await first.runtime.importCatalog(catalog(88));
      await first.runtime.dispatch("/catalog", { termId: 89 });
      const ledgerPath = join(path, "academic.vault");
      const index = JSON.parse(
        await first.cipher.decrypt(await readFile(ledgerPath)),
      );
      if (mode === "unsafe-reference") {
        index.catalogs["88"].catalogFile = "../outside.vault";
        await writeFile(
          ledgerPath,
          await first.cipher.encrypt(JSON.stringify(index)),
        );
      } else
        await writeFile(
          join(path, index.catalogs["88"].catalogFile),
          Buffer.from("broken-history"),
        );
      const ledger = await readFile(ledgerPath);
      await expect(
        environment(path).runtime.dispatch("/state"),
      ).rejects.toThrow("原数据已保留");
      expect(await readFile(ledgerPath)).toEqual(ledger);
    },
  );
});
