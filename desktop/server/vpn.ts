import { connect as connectTls } from 'node:tls';
import { Agent, fetch as pooledFetch } from 'undici';
import { SocksClient, SocksClientError } from 'socks';
import { CourseSelectError, isRequestTimeout } from '../../typescript/src/client';
import { CAS, JW, WEBPROXY } from '../../typescript/src/webproxy';
import type { VpnView } from '../shared/types';

export const VPN_HOST = 'vvpn.dhu.edu.cn';
const destinations = new Set([CAS, JW, WEBPROXY]);
interface Transport { fetch: typeof fetch; close(): Promise<void> }
export interface DesktopVpn {
  view(): VpnView;
  login(accountId: string, username: string, password: string): Promise<void>;
  verify(code: string): Promise<void>;
  disconnect(): Promise<void>;
  fetch: typeof fetch;
  close(): Promise<void>;
}

// DNS resolution happens in the SOCKS server inside the VPN container.
// TLS is still verified by Node against the original school hostname.
export function createSocksTransport(port: number): Transport {
  const agent = new Agent({ keepAliveTimeout: 60_000, maxResponseSize: 24 * 1024 * 1024,
    connect(options, callback) {
      if (options.protocol !== 'https:' || !destinations.has(`https://${options.hostname}`) || Number(options.port || 443) !== 443) {
        callback(new Error('Unsupported VPN destination'), null); return;
      }
      void SocksClient.createConnection({ proxy: { host: '127.0.0.1', port, type: 5 }, command: 'connect',
        destination: { host: options.hostname, port: 443 }, timeout: 15_000,
      }).then(({ socket }) => {
        const tls = connectTls({ socket, servername: options.hostname, rejectUnauthorized: true, ALPNProtocols: ['http/1.1'] });
        tls.setTimeout(15_000, () => tls.destroy(new CourseSelectError('ACADEMIC_NETWORK', 'VPN TLS 连接超时。', true)));
        const failed = (error: Error) => callback(error, null);
        tls.once('error', failed);
        tls.once('secureConnect', () => { tls.setTimeout(0); tls.removeListener('error', failed); callback(null, tls); });
      }, error => callback(error instanceof SocksClientError && error.message === 'Proxy connection timed out'
        ? new CourseSelectError('ACADEMIC_NETWORK', 'VPN SOCKS 连接超时。', true)
        : error instanceof Error ? error : new Error('VPN connection failed'), null));
    },
  });
  return {
    async fetch(input, init) {
      const req = new Request(input, init), url = new URL(req.url);
      if (!destinations.has(url.origin) || url.username || url.password) throw new CourseSelectError('ACADEMIC_REDIRECT', 'VPN 仅支持学校认证、教务与 WebProxy 地址。');
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.from(await req.arrayBuffer());
      const result = await pooledFetch(req.url, { method: req.method, headers: [...req.headers], body,
        dispatcher: agent, redirect: 'manual', signal: req.signal });
      const headers = new Headers();
      for (const [key, value] of result.headers) if (key !== 'set-cookie') headers.append(key, value);
      for (const cookie of result.headers.getSetCookie()) headers.append('set-cookie', cookie);
      const response = new Response(req.method === 'HEAD' || [204, 205, 304].includes(result.status) ? null : await result.arrayBuffer(),
        { status: result.status, statusText: result.statusText, headers });
      Object.defineProperty(response, 'url', { value: req.url });
      return response;
    },
    close: () => agent.destroy(),
  };
}

interface Options {
  apiUrl?: string;
  socksPort?: number;
  control?: typeof fetch;
  direct?: typeof fetch;
  transport?: () => Transport;
  pollMs?: number;
  timeoutMs?: number;
  monitorMs?: number;
}
export function createDesktopVpn(options: Options = {}): DesktopVpn {
  const endpoint = new URL(options.apiUrl ?? 'http://127.0.0.1:31081');
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(endpoint.hostname) || endpoint.pathname !== '/' || endpoint.search || endpoint.hash || endpoint.username || endpoint.password)
    throw new Error('VPN 管理接口必须是本机 HTTP 根地址。');
  const port = options.socksPort ?? 31080;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('VPN SOCKS 端口无效。');
  const control = options.control ?? globalThis.fetch, direct = options.direct ?? globalThis.fetch;
  let state: VpnView = { status: 'idle', host: VPN_HOST, routing: false };
  let transport: Transport | undefined, owned = false, queue: Promise<unknown> = Promise.resolve();
  let monitor: ReturnType<typeof setInterval> | undefined, expiry: ReturnType<typeof setTimeout> | undefined;
  let checking = false, closed = false;
  function exclusive(work: () => Promise<void>) {
    const result = queue.catch(() => {}).then(work); queue = result; return result;
  }
  async function api(path: string, body?: Record<string, unknown>) {
    try {
      const response = await control(new URL('/api/vpn/' + path, endpoint), {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(12_000),
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) throw new Error();
      const value = await response.json();
      if (!value || typeof value !== 'object' || value.error) throw new Error();
      return value as { status?: string; pending_prompt?: string; connected?: boolean; gost?: string };
    } catch { throw new CourseSelectError('ACADEMIC_VPN', '无法连接本机 VPN 服务，请确认 isec2socks 已启动。'); }
  }
  async function destroyTransport() { const current = transport; transport = undefined; await current?.close().catch(() => {}); }
  function stopTimers() { clearInterval(monitor); clearTimeout(expiry); monitor = undefined; expiry = undefined; }
  function failed(message: string) {
    state = { ...state, status: 'failed', error: message }; delete state.expiresAt;
    stopTimers(); void destroyTransport();
  }
  function connected() {
    stopTimers(); state = { ...state, status: 'connected', routing: true }; delete state.error; delete state.expiresAt;
    monitor = setInterval(() => {
      if (checking || state.status !== 'connected') return;
      checking = true;
      void api('status').then(value => {
        if (!value.connected || value.gost !== 'RUNNING') failed('VPN 隧道已断开，请重新登录 VPN；教务请求不会自动改走公网。');
      }, () => failed('本机 VPN 服务已断开，请重新启动并登录。')).finally(() => { checking = false; });
    }, options.monitorMs ?? 2000);
    monitor.unref?.();
  }
  async function wait() {
    const deadline = Date.now() + (options.timeoutMs ?? 55_000);
    while (Date.now() < deadline && !closed) {
      const value = await api('status');
      if (value.connected && value.gost === 'RUNNING') { connected(); return; }
      if (value.status === 'waiting_input') {
        if (!/verification\s*code|second.factor|验证码|额外凭据/i.test(value.pending_prompt ?? ''))
          throw new CourseSelectError('ACADEMIC_VPN', '学校 VPN 要求其他交互，请在 isec2socks 页面处理后重试。');
        state = { ...state, status: 'verification', expiresAt: state.expiresAt ?? Date.now() + 5 * 60_000 };
        clearTimeout(expiry);
        expiry = setTimeout(() => { void exclusive(async () => {
          if (state.status !== 'verification') return;
          await api('off', {}).catch(() => {}); owned = false;
          failed('VPN 验证码等待已过期，请重新登录。');
        }); }, Math.max(0, state.expiresAt! - Date.now())); expiry.unref?.();
        return;
      }
      if (value.status === 'failed' || value.status === 'idle') throw new CourseSelectError('ACADEMIC_VPN', 'VPN 登录未成功，请检查账号、密码或验证码后重试。');
      await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 250));
    }
    throw new CourseSelectError('ACADEMIC_VPN', '等待 VPN 隧道超时，请重新登录。');
  }
  async function attempt(work: () => Promise<void>) {
    try { await work(); }
    catch (error) {
      if (owned) { await api('off', {}).catch(() => {}); owned = false; }
      failed(error instanceof CourseSelectError ? error.message : 'VPN 登录未完成，请重试。');
      throw error instanceof CourseSelectError ? error : new CourseSelectError('ACADEMIC_VPN', state.error!);
    }
  }
  const service: DesktopVpn = {
    view: () => ({ ...state }),
    login: (accountId, username, password) => exclusive(async () => {
      if (state.status === 'verification' || state.status === 'connecting')
        throw new CourseSelectError('ACADEMIC_VPN', 'VPN 登录正在进行，请先完成验证或取消。');
      return attempt(async () => {
      if (closed) throw new CourseSelectError('ACADEMIC_VPN', 'VPN 控制器已关闭。');
      const existing = await api('status');
      if (existing.connected && existing.gost === 'RUNNING') { connected(); return; }
      if (existing.status === 'connecting' || existing.status === 'waiting_input')
        throw new CourseSelectError('ACADEMIC_VPN', '本机已有 VPN 登录正在进行，请先完成验证或取消。');
      if (existing.status === 'failed') await api('off', {});
      stopTimers(); state = { status: 'connecting', host: VPN_HOST, accountId, routing: state.routing };
      owned = true;
      await api('connect', { host: VPN_HOST, user: username, password });
      await wait();
      });
    }),
    verify: code => exclusive(async () => {
      if (state.status !== 'verification' || !state.expiresAt || state.expiresAt <= Date.now())
        throw new CourseSelectError('ACADEMIC_VERIFICATION', 'VPN 验证已过期，请重新登录。');
      if (!/^\d{6}$/.test(code)) throw new CourseSelectError('ACADEMIC_VERIFICATION', '请输入六位企业微信验证码。');
      return attempt(async () => {
      state = { ...state, status: 'connecting' };
      await api('input', { value: code }); await wait();
      });
    }),
    disconnect: () => exclusive(async () => {
      stopTimers(); await destroyTransport();
      try { await api('off', {}); owned = false; state = { status: 'idle', host: VPN_HOST, routing: false }; }
      catch (error) { state = { status: 'failed', host: VPN_HOST, routing: false, error: 'VPN 服务未响应，已恢复原有连接方式；请检查本机 VPN 状态。' }; throw error; }
    }),
    async fetch(input, init) {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!state.routing || !destinations.has(url.origin)) return direct(input, init);
      if (state.status !== 'connected') throw new CourseSelectError('ACADEMIC_NETWORK', 'VPN 已断开，请重新登录 VPN 或主动断开后使用原连接方式。');
      transport ??= options.transport?.() ?? createSocksTransport(port);
      try { return await transport.fetch(input, init); }
      catch (error) {
        if (isRequestTimeout(error)) throw new CourseSelectError('ACADEMIC_NETWORK', '通过 VPN 的教务请求超时。', true);
        failed('通过 VPN 的教务连接未完成，请检查 VPN 状态后重试。');
        throw new CourseSelectError('ACADEMIC_NETWORK', state.error!);
      }
    },
    async close() {
      closed = true; stopTimers();
      await queue.catch(() => {}); await destroyTransport();
      if (owned) await api('off', {}).catch(() => {});
    },
  };
  return service;
}
