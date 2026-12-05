import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DesktopRuntime } from './runtime';
import { createVaultStore } from './vault';
import { createServerCipher } from './cipher';
import type { Notice } from '../shared/types';

function managed(directory: string, override?: DesktopRuntime) {
  const storage = createVaultStore(directory, createServerCipher(directory));
  const notices: Notice[] = [];
  let sequence = 0;
  const runtime = override ?? new DesktopRuntime({ storage, fetch: globalThis.fetch,
    notify: async value => { notices.push({ id: ++sequence, title: value.title, body: value.body }); if (notices.length > 100) notices.shift(); },
  });
  return { directory, storage, runtime, notices, get cursor() { return sequence; } };
}

export function createRuntimePool(directory: string, central: boolean, override?: DesktopRuntime) {
  const local = managed(directory, override);
  const owners = new Map<string, ReturnType<typeof managed>>();
  async function ownerHash(hash: string) {
    let entry = owners.get(hash);
    if (!entry) { entry = managed(join(directory, 'users', hash)); owners.set(hash, entry); }
    try { await entry.runtime.dispatch('/state'); return entry; }
    catch (error) { owners.delete(hash); throw error; }
  }
  return {
    local,
    async initialize() {
      if (!central) { await local.runtime.dispatch('/state'); return; }
      let names;
      try { names = await readdir(join(directory, 'users'), { withFileTypes: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
      for (const entry of names) if (entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name)) await ownerHash(entry.name);
    },
    async get(username: string) { return central ? ownerHash(createHash('sha256').update('wishsite\0' + username).digest('hex')) : local; },
    all() { return central ? [...owners.values()] : [local]; },
  };
}
