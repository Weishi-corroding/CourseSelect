import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { createBackend } from "../server/app";
import { createVaultStore } from "../server/vault";
import { createServerCipher } from "../server/cipher";
import { DesktopRuntime } from "../server/runtime";
const root = fileURLToPath(new URL("../", import.meta.url));
const dev = process.argv.includes("--dev");
const temp = await mkdtemp(join(tmpdir(), "course-web-e2e-"));
const directory = join(temp, "state"),
  staticDirectory = join(temp, "frontend");
if (!dev)
  await build({
    root,
    configFile: join(root, "vite.config.ts"),
    build: { outDir: staticDirectory, emptyOutDir: true },
  });
const runtime = new DesktopRuntime({
  storage: createVaultStore(directory, createServerCipher(directory)),
  fetch: async (input, init) => {
    if (process.env.COURSESELECT_WEBPROXY_E2E !== '1') throw new Error("Real upstream requests forbidden in browser tests");
    const target = new URL(String(input));
    if (target.origin !== 'https://webproxy.dhu.edu.cn') throw new Error('Only the WebProxy fixture is allowed');
    const response = await fetch((process.env.ACADEMIC_TEST_BASE || 'http://127.0.0.1:4900/academic') + target.pathname + target.search, init);
    Object.defineProperty(response, 'url', { value: target.href });
    return response;
  },
  notify: async () => {},
});
const service = await createBackend({
  root,
  directory,
  staticDirectory,
  port: dev ? 4322 : 4321,
  runtime,
  dev,
});
console.log("Browser test service: " + (await service.listen()));
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await service.close();
  await rm(temp, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
