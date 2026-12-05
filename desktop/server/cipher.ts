import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdir, open, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Cipher } from "./vault";

export function createServerCipher(directory: string): Cipher {
  let pending: Promise<Buffer> | undefined;
  async function key() {
    return (pending ??= (async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const filename = join(directory, "storage.key");
      try {
        const bytes = await readFile(filename);
        if (bytes.length !== 32)
          throw new Error("后端存储密钥无效，原数据已保留。");
        return bytes;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if ((await readdir(directory)).some((file) => file.endsWith(".vault")))
        throw new Error("后端存储密钥缺失，原数据已保留。");
      const bytes = randomBytes(32);
      try {
        const file = await open(filename, "wx", 0o600);
        try {
          await file.writeFile(bytes);
          await file.sync();
        } finally {
          await file.close();
        }
        return bytes;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const existing = await readFile(filename);
        if (existing.length !== 32) throw new Error("后端存储密钥无效。");
        return existing;
      }
    })());
  }
  return {
    async available() {
      await key();
      return true;
    },
    async encrypt(text) {
      const iv = randomBytes(12),
        cipher = createCipheriv("aes-256-gcm", await key(), iv);
      cipher.setAAD(Buffer.from("CourseSelect backend v1"));
      return Buffer.concat([
        Buffer.from("CSB1"),
        iv,
        cipher.update(text, "utf8"),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
    },
    async decrypt(bytes) {
      if (bytes.length < 32 || bytes.subarray(0, 4).toString() !== "CSB1")
        throw new Error("加密文件格式不兼容，原数据已保留。");
      const decipher = createDecipheriv(
        "aes-256-gcm",
        await key(),
        bytes.subarray(4, 16),
      );
      decipher.setAAD(Buffer.from("CourseSelect backend v1"));
      decipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([
        decipher.update(bytes.subarray(16, -16)),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}
