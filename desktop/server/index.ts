import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBackend } from "./app";
const root = fileURLToPath(new URL("../", import.meta.url));
const directory = resolve(
  process.env.COURSESELECT_DATA_DIR ?? join(root, ".runtime"),
);
const lockPath = join(directory, "server.lock");
const owner = `${process.pid}:${crypto.randomUUID()}`;
async function lock() {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = await open(lockPath, "wx", 0o600);
      await file.writeFile(owner);
      await file.close();
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const previous = await readFile(lockPath, "utf8"),
        pid = Number(previous.split(":")[0]);
      if (!Number.isInteger(pid) || pid < 1)
        throw new Error("后端锁文件无效，原数据已保留。");
      try {
        process.kill(pid, 0);
        throw new Error("该数据目录的后端已在运行。");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      await unlink(lockPath);
    }
  }
  throw new Error("无法取得后端数据锁。");
}
async function release() {
  try {
    if ((await readFile(lockPath, "utf8")) === owner) await unlink(lockPath);
  } catch {}
}
let service: Awaited<ReturnType<typeof createBackend>> | undefined,
  stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  try {
    await service?.close();
  } finally {
    await release();
    process.exit(0);
  }
}
try {
  const port = Number(process.env.PORT ?? 4320);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("PORT 必须为有效端口。");
  await lock();
  service = await createBackend({
    root,
    directory,
    port,
    dev: process.argv.includes("--dev"),
    staticDirectory: process.env.COURSESELECT_STATIC_DIR,
    publicOrigin: process.env.COURSESELECT_PUBLIC_ORIGIN,
    gatewayKey: process.env.COURSESELECT_GATEWAY_KEY,
    policyUrl: process.env.COURSESELECT_CAS_POLICY_URL,
  });
  console.log(`CourseSelect 前后端已启动：${await service.listen()}`);
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
} catch (error) {
  await release();
  console.error(error instanceof Error ? error.message : "后端启动失败。");
  process.exit(1);
}
