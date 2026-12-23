import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { readSemesterCatalogs } from "../../typescript/src/semester-catalogs";
export interface Cipher {
  available(): Promise<boolean>;
  encrypt(text: string): Promise<Buffer>;
  decrypt(bytes: Buffer): Promise<string>;
}
/** All semesters use content-addressed blobs; the durable submission ledger holds only references. */
export function createVaultStore(directory: string, cipher: Cipher) {
  const vault = join(directory, "academic.vault");
  const knownFiles = new Set<string>();
  async function encryptFile(path: string, text: string) {
    const bytes = await cipher.encrypt(text);
    await writeFile(path + ".tmp", bytes);
    await rename(path + ".tmp", path);
  }
  async function saveCatalog(courses: unknown[], sections: object) {
    const text = JSON.stringify({ courses, sections });
    const filename =
      "catalog-" + createHash("sha256").update(text).digest("hex") + ".vault";
    if (!knownFiles.has(filename)) {
      await encryptFile(join(directory, filename), text);
      knownFiles.add(filename);
    }
    return filename;
  }
  return {
    async read(): Promise<any> {
      let bytes: Buffer;
      try {
        bytes = await readFile(vault);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return undefined;
        throw error;
      }
      if (!(await cipher.available()))
        throw new Error("后端存储加密暂不可用，原数据已保留。");
      try {
        const value = JSON.parse(await cipher.decrypt(bytes));
        if (value.format === undefined) return value;
        if (value.format !== 2 && value.format !== 3) throw new Error();
        const loaded = new Map<string, any>();
        const loadCatalog = async (filename: string) => {
          if (
            typeof filename !== "string" ||
            !/^catalog-[a-f0-9]{64}\.vault$/.test(filename)
          )
            throw new Error();
          if (loaded.has(filename)) return loaded.get(filename);
          const text = await cipher.decrypt(
            await readFile(join(directory, filename)),
          );
          if (
            "catalog-" +
              createHash("sha256").update(text).digest("hex") +
              ".vault" !==
            filename
          )
            throw new Error();
          const catalog = JSON.parse(text);
          if (
            !Array.isArray(catalog.courses) ||
            !catalog.sections ||
            typeof catalog.sections !== "object" ||
            Array.isArray(catalog.sections)
          )
            throw new Error();
          knownFiles.add(filename);
          loaded.set(filename, catalog);
          return catalog;
        };
        const current = await loadCatalog(value.catalogFile);
        if (value.format === 2) return { ...value.state, ...current };
        if (
          !value.catalogs ||
          typeof value.catalogs !== "object" ||
          Array.isArray(value.catalogs)
        )
          throw new Error();
        const catalogs: Record<string, any> = Object.create(null);
        for (const [key, reference] of Object.entries(value.catalogs) as [
          string,
          any,
        ][])
          catalogs[key] = {
            ...(await loadCatalog(reference.catalogFile)),
            info: reference.info,
          };
        const semesterCatalogs = readSemesterCatalogs(catalogs);
        if (
          !Number.isInteger(value.state?.termId) ||
          value.catalogs[String(value.state.termId)]?.catalogFile !==
            value.catalogFile
        )
          throw new Error();
        return { ...value.state, ...current, semesterCatalogs };
      } catch {
        throw new Error("本地教务数据无法解密，原数据已保留。");
      }
    },
    async write(value: any) {
      if (!(await cipher.available()))
        throw new Error("后端存储加密暂不可用，未保存账号。");
      await mkdir(directory, { recursive: true });
      if (!Array.isArray(value?.courses) || !value.sections) {
        await encryptFile(vault, JSON.stringify(value));
        return;
      }
      const { courses, sections, semesterCatalogs, ...state } = value;
      const catalogFile = await saveCatalog(courses, sections);
      if (semesterCatalogs !== undefined) {
        const saved = readSemesterCatalogs(semesterCatalogs);
        const catalogs: Record<string, unknown> = {};
        for (const [key, catalog] of Object.entries(saved))
          catalogs[key] = {
            catalogFile: await saveCatalog(catalog.courses, catalog.sections),
            info: catalog.info,
          };
        if (
          (catalogs[String(state.termId)] as any)?.catalogFile !== catalogFile
        )
          throw new Error("当前学期课程索引无效，原数据已保留。");
        await encryptFile(
          vault,
          JSON.stringify({ format: 3, state, catalogFile, catalogs }),
        );
        return;
      }
      await encryptFile(
        vault,
        JSON.stringify({ format: 2, state, catalogFile }),
      );
    },
    async backupBytes() {
      const value = await this.read();
      return cipher.encrypt(JSON.stringify(value));
    },
  };
}
