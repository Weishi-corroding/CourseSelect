import { createHash } from 'node:crypto';
import { Agent, request as httpRequest } from 'node:http';
import { AcademicClient, CourseSelectError } from '../../typescript/src/client';
import { CAS, JW } from '../../typescript/src/webproxy';
import type { LoginChallenge } from '../../typescript/src/types';
import type { SerializedCookieJar } from 'tough-cookie';

export const VPN_HOST = 'vvpn.dhu.edu.cn';
export interface VpnConnection {
  fetch: typeof fetch;
  login(username: string, password: string): Promise<void>;
  challenge(): LoginChallenge | undefined;
  verify(code: string): Promise<void>;
  close(): Promise<void>;
}
export interface VpnProvider {
  account(id: string): VpnConnection;
  close(): Promise<void>;
}
export interface BrokerReply {
  ok: boolean;
  error?: string;
  state?: 'connected' | 'challenge' | 'idle';
  expiresAt?: number;
  response?: { status: number; headers: [string, string][]; body: string };
}
export type BrokerCall = (value: Record<string, unknown>, signal?: AbortSignal) => Promise<BrokerReply>;
const errors: Record<string, [string, string]> = {
  AUTH: ['ACADEMIC_LOGIN', 'VPN 账号或密码验证失败。'],
  VERIFY: ['ACADEMIC_VERIFICATION', 'VPN 验证码未通过，请重试。'],
  EXPIRED: ['ACADEMIC_VERIFICATION', 'VPN 验证已过期，请重新登录。'],
  CAPACITY: ['ACADEMIC_VPN', 'VPN 资源已达到服务器限额，请稍后再试。'],
  DOWN: ['ACADEMIC_SESSION', '该账号的 VPN 隧道已断开，请重新登录。'],
  NETWORK: ['ACADEMIC_NETWORK', 'VPN 请求未完成，请检查连接后重试。'],
  UNSUPPORTED: ['ACADEMIC_VERIFICATION', 'VPN 要求的验证方式暂不支持，请使用 WebProxy。'],
};
function checked(value: BrokerReply): BrokerReply {
  if (!value || typeof value !== 'object' || typeof value.ok !== 'boolean') throw new CourseSelectError('ACADEMIC_VPN', 'VPN 服务返回格式无效。');
  if (!value.ok) {
    const [code, message] = errors[value.error ?? ''] ?? ['ACADEMIC_VPN', 'VPN 服务暂时不可用。'];
    throw new CourseSelectError(code, message);
  }
  return value;
}

export function createBrokerCall(socketPath: string): { call: BrokerCall; close(): void } {
  if (!socketPath.startsWith('/')) throw new Error('VPN socket must be an absolute Unix socket path.');
  const agent = new Agent({ keepAlive: true, maxSockets: Infinity, maxFreeSockets: 16 });
  return {
    close: () => agent.destroy(),
    call: (value, signal) => new Promise((resolve, reject) => {
      const bytes = Buffer.from(JSON.stringify(value));
      const fail = () => reject(new CourseSelectError('ACADEMIC_NETWORK', 'VPN 本地服务连接未完成，请检查 VPN 服务。'));
      const req = httpRequest({ socketPath, path: '/rpc', method: 'POST', agent, signal,
        headers: { 'Content-Type': 'application/json', 'Content-Length': bytes.length } }, res => {
        const chunks: Buffer[] = []; let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 24 * 1024 * 1024) { res.destroy(); req.destroy(); fail(); }
          else chunks.push(chunk);
        });
        res.on('error', fail);
        res.on('end', () => {
          if (res.statusCode !== 200) { fail(); return; }
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as BrokerReply); }
          catch { fail(); }
        });
      });
      req.on('error', error => { if (signal?.aborted) reject(error); else fail(); });
      req.setTimeout(70_000, () => req.destroy());
      req.end(bytes);
    }),
  };
}

export function createVpnProvider(owner: string, call: BrokerCall, permitted: () => Promise<boolean> = async () => true): VpnProvider {
  const accounts = new Map<string, VpnConnection>();
  return {
    account(id) {
      let connection = accounts.get(id);
      if (connection) return connection;
      const key = createHash('sha256').update(owner + '\0' + id).digest('hex');
      let pending: LoginChallenge | undefined;
      let opened = false;
      let closing: Promise<void> | undefined;
      async function invoke(action: string, data: Record<string, unknown> = {}, signal?: AbortSignal) {
        if (action !== 'close' && !await permitted()) throw new CourseSelectError('ACADEMIC_SESSION', '统一账号已到期、停用或无课程权限，任务已停止。');
        return checked(await call({ key, action, host: VPN_HOST, ...data }, signal));
      }
      function connected(value: BrokerReply) {
        if (value.state === 'challenge' && Number.isFinite(value.expiresAt) && value.expiresAt! > Date.now()) {
          pending = { method: 'workwechat', source: 'vpn', sent: true, canResend: false, resendAt: 0, expiresAt: value.expiresAt! };
          throw new CourseSelectError('ACADEMIC_MFA_REQUIRED', '请在账号页输入学校 VPN 要求的企业微信验证码。');
        }
        if (value.state !== 'connected') throw new CourseSelectError('ACADEMIC_VPN', 'VPN 尚未建立，未发出教务请求。');
        pending = undefined;
      }
      connection = {
        async login(username, password) {
          await closing;
          opened = true; pending = undefined;
          connected(await invoke('login', { username, password }));
        },
        challenge() {
          if (pending && pending.expiresAt <= Date.now()) pending = undefined;
          return pending ? { ...pending } : undefined;
        },
        async verify(code) {
          if (!pending || pending.expiresAt <= Date.now()) throw new CourseSelectError('ACADEMIC_VERIFICATION', 'VPN 验证已过期，请重新登录。');
          if (!/^\d{6}$/.test(code)) throw new CourseSelectError('ACADEMIC_VERIFICATION', '请输入六位企业微信验证码。');
          connected(await invoke('verify', { code }));
        },
        async close() {
          pending = undefined;
          if (closing) { await closing; return; }
          if (opened) {
            closing = invoke('close').then(() => { opened = false; }).finally(() => { closing = undefined; });
            await closing;
          }
        },
        async fetch(input, init) {
          const req = new Request(input, init);
          const url = new URL(req.url);
          if (![CAS, JW].includes(url.origin) || url.username || url.password) throw new CourseSelectError('ACADEMIC_REDIRECT', 'VPN 仅允许连接学校认证和教务系统。');
          const body = Buffer.from(await req.arrayBuffer());
          if (body.length > 2 * 1024 * 1024) throw new CourseSelectError('ACADEMIC_INPUT', 'VPN 请求内容过大。');
          const result = await invoke('request', { request: { url: url.href, method: req.method,
            headers: [...req.headers], body: body.toString('base64') } }, req.signal);
          const data = result.response;
          if (!data || !Number.isInteger(data.status) || data.status < 200 || data.status > 599 || !Array.isArray(data.headers) || typeof data.body !== 'string')
            throw new CourseSelectError('ACADEMIC_NETWORK', 'VPN 教务响应格式无效。');
          const response = new Response([204, 205, 304].includes(data.status) ? null : Buffer.from(data.body, 'base64'), { status: data.status, headers: data.headers });
          Object.defineProperty(response, 'url', { value: url.href });
          return response;
        },
      };
      accounts.set(id, connection);
      return connection;
    },
    async close() { await Promise.all([...accounts.values()].map(c => c.close())); accounts.clear(); },
  };
}

export class VpnAcademicClient extends AcademicClient {
  private credentials?: { username: string; password: string; expiresAt: number };
  private expiry?: ReturnType<typeof setTimeout>;
  constructor(private vpn: VpnConnection, cookies?: SerializedCookieJar) { super(vpn.fetch, cookies, 'direct'); }
  override challenge() { return this.vpn.challenge() ?? super.challenge(); }
  override async login(username: string, password: string) {
    this.forgetCredentials();
    this.credentials = { username, password, expiresAt: Date.now() + 5 * 60_000 };
    this.expiry = setTimeout(() => { this.forgetCredentials(); void this.vpn.close().catch(() => {}); }, 5 * 60_000);
    this.expiry.unref?.();
    try {
      await this.vpn.login(username, password);
      await super.login(username, password);
      this.forgetCredentials();
    } catch (error) {
      if (!(error instanceof CourseSelectError && error.code === 'ACADEMIC_MFA_REQUIRED')) this.forgetCredentials();
      throw error;
    }
  }
  override async sendLoginCode() {
    if (this.vpn.challenge()) throw new CourseSelectError('ACADEMIC_VERIFICATION', 'VPN 验证码由学校登录流程发送；需要重发时请取消后重新登录。');
    await super.sendLoginCode();
  }
  override async verifyLoginCode(code: string) {
    if (!this.vpn.challenge()) { await super.verifyLoginCode(code); return; }
    const credentials = this.credentials;
    if (!credentials || credentials.expiresAt <= Date.now()) { this.forgetCredentials(); throw new CourseSelectError('ACADEMIC_VERIFICATION', 'VPN 验证已过期，请重新登录。'); }
    await this.vpn.verify(code);
    try { await super.login(credentials.username, credentials.password); }
    finally { this.forgetCredentials(); }
  }
  private forgetCredentials() { this.credentials = undefined; clearTimeout(this.expiry); this.expiry = undefined; }
  override async close() { this.forgetCredentials(); await super.close(); await this.vpn.close(); }
}
