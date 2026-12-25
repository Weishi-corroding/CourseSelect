import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DesktopRuntime } from './runtime';
import { createVaultStore } from './vault';
import { createServerCipher } from './cipher';
import type { Notice } from '../shared/types';
import { createDesktopVpn } from './vpn';
import { resolveRuntimeFeatures, type RuntimeFeatures } from './config';

interface Access {
  allowed: boolean;
  admin?: boolean;
}

function managed(directory: string, features: RuntimeFeatures, override?: DesktopRuntime, authorize?: () => Promise<Access>) {
  const storage = createVaultStore(directory, createServerCipher(directory));
  const notices: Notice[] = [];
  let sequence = 0;
  let blocked = false;
  let administrator = false;
  const vpn = !override && features.enableVpn
    ? createDesktopVpn({ apiUrl: process.env.COURSESELECT_ISEC2SOCKS_URL,
        socksPort: process.env.COURSESELECT_VPN_SOCKS_PORT ? Number(process.env.COURSESELECT_VPN_SOCKS_PORT) : undefined }) : undefined;
  const pause = async () => { if (!blocked) { blocked = true; await runtime.dispatch('/stop-all'); } };
  const permitted = async () => {
    const access = await authorize?.().catch(() => undefined);
    const allowed = !authorize || access?.allowed === true;
    administrator = allowed && access?.admin === true;
    if (!allowed) await pause(); else blocked = false;
    return allowed;
  };
  const guardedFetch: typeof fetch = async (input, init) => {
    if (!await permitted()) throw new Error('统一账号已到期、停用或无课程权限，任务已停止。');
    return vpn ? vpn.fetch(input, init) : globalThis.fetch(input, init);
  };
  const runtime = override ?? new DesktopRuntime({ storage, fetch: guardedFetch, vpn,
    features: {
      mode: features.mode,
      directLogin: features.enableDirectLogin,
      vpn: features.enableVpn,
      minInterval: features.minInterval,
    },
    minimumInterval: () => features.minInterval > 0 && !(features.adminExemptMinInterval && administrator) ? features.minInterval : 0,
    notify: async value => { notices.push({ id: ++sequence, title: value.title, body: value.body }); if (notices.length > 100) notices.shift(); },
  });
  return { directory, storage, runtime, notices, permitted, close: () => runtime.close(), get cursor() { return sequence; } };
}

export function createRuntimePool(
  directory: string,
  central: boolean,
  override?: DesktopRuntime,
  authorize?: (id:string) => Promise<Access>,
  features?: RuntimeFeatures,
) {
  const resolved = features ?? resolveRuntimeFeatures({ mode: central ? 'server' : 'client' });
  const local = managed(directory, resolved, override, undefined);
  const owners = new Map<string, ReturnType<typeof managed>>();
  async function ownerHash(hash: string) {
    let entry = owners.get(hash);
    if (!entry) { entry = managed(join(directory, 'users', hash), resolved, undefined, authorize ? () => authorize(hash) : undefined); owners.set(hash, entry); }
    try { await entry.runtime.dispatch('/state'); await entry.permitted(); return entry; }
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
    async get(username: string, ownerId?:string) { return central ? ownerHash(ownerId ?? createHash('sha256').update('wishsite\0' + username).digest('hex')) : local; },
    all() { return central ? [...owners.values()] : [local]; },
  };
}
