import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcademicClient, CourseSelectError } from '../../typescript/src/client';
import { CAS, JW } from '../../typescript/src/webproxy';
import { DesktopRuntime } from '../server/runtime';
import type { DesktopView } from '../shared/types';
import { createVpnProvider, VpnAcademicClient, VPN_HOST, type BrokerCall, type BrokerReply } from '../server/vpn';

const publicKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
function fixture(mfa = false) {
  const connected = new Set<string>();
  const calls: Record<string, any>[] = [];
  const call = vi.fn<BrokerCall>(async value => {
    const data = value as Record<string, any>;
    calls.push(structuredClone(data));
    expect(data.host).toBe(VPN_HOST);
    if (data.action === 'close') { connected.delete(data.key); return { ok: true, state: 'idle' }; }
    if (data.action === 'login') {
      if (mfa) return { ok: true, state: 'challenge', expiresAt: Date.now() + 300_000 };
      connected.add(data.key); return { ok: true, state: 'connected' };
    }
    if (data.action === 'verify') {
      if (data.code !== '123456') return { ok: false, error: 'VERIFY' };
      connected.add(data.key); return { ok: true, state: 'connected' };
    }
    if (!connected.has(data.key)) return { ok: false, error: 'DOWN' };
    const url = new URL(data.request.url);
    let status = 200; let headers: [string, string][] = []; let body: unknown = { success: true, enrollCourses: [], selectedCourses: [], sct: { selectSemester: { id: 89 } } };
    if (url.pathname.endsWith('/authn/policy')) {
      expect(url.searchParams.get('app')).toBe('gateway');
      body = { data: { param: { publicKey, publicKeyId: 'fictional-key' } } };
    } else if (url.pathname.endsWith('/authn/login')) {
      const fields = JSON.parse(Buffer.from(data.request.body, 'base64').toString());
      expect(fields.extendField.app).toBe('gateway');
      body = { code: 0 }; headers = [['Set-Cookie', 'CASTGC=fixture-' + data.key.slice(0, 6) + '; Path=/; Secure']];
    } else if (url.pathname === '/esc-sso/login') {
      status = 302; headers = [['Location', JW + '/dhu/casLogin?ticket=fictional-ticket']]; body = '';
    } else if (url.pathname === '/dhu/casLogin') {
      status = 302; headers = [['Location', '/dhu/index'], ['Set-Cookie', 'JSESSIONID=fixture-' + data.key.slice(0, 6) + '; Path=/dhu; Secure']]; body = '';
    } else if (url.pathname.endsWith('/initstudinfo')) body = { success: true, studBasis: { basisNo: '202500001' } };
    return { ok: true, response: { status, headers, body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)).toString('base64') } };
  });
  let saved: any;
  const fetch = vi.fn<typeof globalThis.fetch>(async () => { throw new Error('Public network forbidden'); });
  const vpn = createVpnProvider('owner-a', call);
  const host = { vpn, fetch, storage: { read: async () => structuredClone(saved), write: async (v: unknown) => { saved = structuredClone(v); } }, notify: vi.fn(async () => {}) };
  return { calls, call, connected, vpn, host, saved: () => saved };
}

describe('isolated VPN direct login', () => {
  it('logs into vvpn with the supplied academic credentials before using native CAS and academic URLs', async () => {
    const e = fixture(), runtime = new DesktopRuntime(e.host);
    const state = await runtime.dispatch<DesktopView>('/login', { username: '13800000000', password: 'fictional-password', connectionMode: 'vpn' });
    await runtime.dispatch('/selected');
    expect(e.calls[0]).toMatchObject({ action: 'login', host: 'vvpn.dhu.edu.cn', username: '13800000000', password: 'fictional-password' });
    expect(e.calls.filter(c => c.action === 'request').every(c => [CAS, JW].includes(new URL(c.request.url).origin))).toBe(true);
    expect(e.host.fetch).not.toHaveBeenCalled();
    expect(state.accounts[0]).toMatchObject({ connectionMode: 'vpn', signedIn: true, savedPassword: true });
    expect(state.vpnAvailable).toBe(true);
    expect(JSON.stringify(state)).not.toContain('fictional-password');
    expect(JSON.stringify(state)).not.toContain('CASTGC');
    expect(e.saved().accounts[0].password).toBe('fictional-password');
  });
  it('retains school cookies and native headers inside the matching account tunnel', async () => {
    const e = fixture(), connection = e.vpn.account('a'), client = new VpnAcademicClient(connection);
    await client.login('fictional', 'fixture-secret'); await client.selected();
    const last = e.calls.at(-1)!;
    const headers = new Headers(last.request.headers);
    expect(headers.get('origin')).toBe(JW);
    expect(headers.get('referer')).toBe(JW + '/dhu/selectcourse/toSSC');
    expect(headers.get('cookie')).toContain('JSESSIONID=fixture-');
    expect(client.snapshot().cookies.map(c => c.domain)).toEqual(['cas.dhu.edu.cn', 'jwgl.dhu.edu.cn']);
    await client.close();
  });
  it('isolates sessions for different accounts and different owners, including identical account IDs', async () => {
    const e = fixture();
    const a = e.vpn.account('same-id'), b = e.vpn.account('another-id');
    const c = createVpnProvider('owner-b', e.call).account('same-id');
    await Promise.all([a.login('a', 'secret-a'), b.login('b', 'secret-b'), c.login('c', 'secret-c')]);
    const keys = e.calls.map(c => c.key);
    expect(new Set(keys).size).toBe(3);
    expect(keys.every(k => /^[a-f0-9]{64}$/.test(k))).toBe(true);
    await a.close();
    await b.fetch(JW + '/dhu/index'); await c.fetch(JW + '/dhu/index');
    expect(e.connected.size).toBe(2);
  });
  it('waits for user-supplied VPN MFA and then logs into the academic system with the same credentials', async () => {
    const e = fixture(true), runtime = new DesktopRuntime(e.host);
    const waiting = await runtime.dispatch<DesktopView>('/login', { username: 'fictional', password: 'do-not-persist', remember: false, connectionMode: 'vpn' });
    expect(waiting.accounts[0]).toMatchObject({ signedIn: false, savedPassword: false, loginChallenge: { source: 'vpn', sent: true, canResend: false } });
    expect(e.calls.filter(c => c.action === 'request')).toHaveLength(0);
    expect(e.saved().accounts[0].password).toBeUndefined();
    await expect(runtime.dispatch('/login/verify', { code: '000000' })).rejects.toMatchObject({ code: 'ACADEMIC_VERIFICATION' });
    expect((await runtime.dispatch<DesktopView>('/state')).accounts[0].loginChallenge?.source).toBe('vpn');
    const complete = await runtime.dispatch<DesktopView>('/login/verify', { code: '123456' });
    expect(complete.accounts[0]).toMatchObject({ signedIn: true, savedPassword: false });
    expect(complete.accounts[0].loginChallenge).toBeUndefined();
    expect(e.calls.some(c => c.action === 'request')).toBe(true);
  });
  it('cancels pending VPN login and releases only that account', async () => {
    const e = fixture(true), runtime = new DesktopRuntime(e.host);
    const state = await runtime.dispatch<DesktopView>('/login', { username: 'fictional', password: 'fixture', connectionMode: 'vpn' });
    await runtime.dispatch('/login/cancel', { accountId: state.currentAccount });
    expect(e.calls.at(-1)).toMatchObject({ action: 'close', key: e.calls[0].key });
    expect((await runtime.dispatch<DesktopView>('/state')).accounts[0].loginChallenge).toBeUndefined();
  });
  it('expires transient MFA credentials and closes the tunnel after five minutes', async () => {
    vi.useFakeTimers();
    const e = fixture(true), client = new VpnAcademicClient(e.vpn.account('a'));
    await expect(client.login('fixture', 'temporary-secret')).rejects.toMatchObject({ code: 'ACADEMIC_MFA_REQUIRED' });
    await vi.advanceTimersByTimeAsync(300_001);
    expect(e.calls.at(-1)?.action).toBe('close');
    expect(client.challenge()).toBeUndefined();
    await expect(client.verifyLoginCode('123456')).rejects.toMatchObject({ code: 'ACADEMIC_VERIFICATION' });
    expect(e.calls.every(c => c.action !== 'request')).toBe(true);
  });
  it('closes a VPN session when academic authentication fails after the tunnel is established', async () => {
    const e = fixture(), runtime = new DesktopRuntime(e.host);
    vi.spyOn(AcademicClient.prototype, 'login').mockRejectedValue(new CourseSelectError('ACADEMIC_LOGIN', '认证未通过。'));
    await expect(runtime.dispatch('/login', { username: 'fixture', password: 'secret', connectionMode: 'vpn' })).rejects.toMatchObject({ code: 'ACADEMIC_LOGIN' });
    expect(e.calls.map(c => c.action)).toEqual(['login', 'close']);
    expect(e.connected.size).toBe(0);
  });
  it('clears pending credentials and timers when the runtime shuts down', async () => {
    vi.useFakeTimers();
    const e = fixture(true), runtime = new DesktopRuntime(e.host);
    await runtime.dispatch('/login', { username: 'fixture', password: 'secret', connectionMode: 'vpn' });
    expect(vi.getTimerCount()).toBe(1);
    await runtime.close();
    expect(vi.getTimerCount()).toBe(0);
    expect(e.calls.filter(c => c.action === 'close')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(300_001);
    expect(e.calls.filter(c => c.action === 'close')).toHaveLength(1);
  });
  it('disposes an expired pending login before starting a replacement attempt', async () => {
    vi.useFakeTimers();
    const e = fixture(true), runtime = new DesktopRuntime(e.host);
    const state = await runtime.dispatch<DesktopView>('/login', { username: 'fixture', password: 'secret', connectionMode: 'vpn' });
    vi.setSystemTime(Date.now() + 300_001);
    await runtime.dispatch('/desktop/login-many', { accountIds: [state.currentAccount], connectionMode: 'vpn' });
    expect(e.calls.map(c => c.action)).toEqual(['login', 'close', 'login']);
    expect(vi.getTimerCount()).toBe(1);
    await runtime.close();
  });
  it('releases native cookies and the tunnel when switching an account back to WebProxy', async () => {
    const e = fixture(), runtime = new DesktopRuntime(e.host);
    const state = await runtime.dispatch<DesktopView>('/login', { username: 'fixture', password: 'secret', connectionMode: 'vpn' });
    const updated = await runtime.dispatch<DesktopView>('/desktop/account-save', { id: state.currentAccount, username: 'fixture', connectionMode: 'webproxy' });
    expect(updated.people[0]).toMatchObject({ connectionMode: 'webproxy', signedIn: false });
    expect(e.saved().accounts[0].cookies.cookies).toEqual([]);
    expect(e.calls.at(-1)?.action).toBe('close');
  });
  it('requires a fresh account VPN login after restoring saved academic cookies', async () => {
    const e = fixture();
    await new DesktopRuntime(e.host).dispatch('/login', { username: 'fixture', password: 'secret', connectionMode: 'vpn' });
    e.calls.length = 0;
    const runtime = new DesktopRuntime(e.host);
    expect((await runtime.dispatch<DesktopView>('/state')).accounts[0].signedIn).toBe(false);
    await runtime.dispatch('/selected');
    expect(e.calls.map(c => c.action)).toContain('login');
    expect(e.host.fetch).not.toHaveBeenCalled();
  });
  it('fails closed on a disconnected tunnel and never falls back to public fetch', async () => {
    const e = fixture(), client = new VpnAcademicClient(e.vpn.account('a'));
    await client.login('fixture', 'secret'); e.connected.clear();
    await expect(client.select('123')).rejects.toMatchObject({ code: 'ACADEMIC_SESSION' });
    expect(e.host.fetch).not.toHaveBeenCalled();
  });
  it.each(['https://evil.test/', 'https://jwgl.dhu.edu.cn.evil.test/', 'http://jwgl.dhu.edu.cn/', 'https://user:secret@jwgl.dhu.edu.cn/'])('rejects VPN fetch target %s before contacting the broker', async url => {
    const e = fixture();
    await expect(e.vpn.account('a').fetch(url)).rejects.toBeInstanceOf(Error);
    expect(e.calls).toHaveLength(0);
  });
  it('checks central account permission before sending VPN credentials or requests', async () => {
    const call = vi.fn<BrokerCall>();
    const provider = createVpnProvider('owner', call, async () => false);
    await expect(provider.account('a').login('fixture', 'secret')).rejects.toMatchObject({ code: 'ACADEMIC_SESSION' });
    expect(call).not.toHaveBeenCalled();
  });
  it('redacts unexpected helper errors instead of exposing credentials', async () => {
    const provider = createVpnProvider('owner', async () => ({ ok: false, error: 'secret-password' }));
    await expect(provider.account('a').login('fixture', 'secret-password')).rejects.toThrow('VPN 服务暂时不可用');
  });
  it('supports parallel requests and passes cancellation to the IPC transport', async () => {
    const e = fixture(), conn = e.vpn.account('a'); await conn.login('fixture', 'secret');
    const controller = new AbortController();
    await Promise.all(Array.from({ length: 10 }, () => conn.fetch(JW + '/dhu/index', { signal: controller.signal })));
    expect(e.calls.filter(c => c.action === 'request')).toHaveLength(10);
    expect(e.call.mock.calls.at(-1)?.[1]).toBeInstanceOf(AbortSignal);
  });
  it('keeps WebProxy as the default and rejects unisolated direct mode', async () => {
    const e = fixture(), runtime = new DesktopRuntime({ ...e.host, vpn: undefined });
    await expect(runtime.dispatch('/login', { username: 'fixture', password: 'secret', connectionMode: 'direct' })).rejects.toMatchObject({ code: 'ACADEMIC_INPUT' });
    await expect(runtime.dispatch('/login', { username: 'fixture', password: 'secret', connectionMode: 'vpn' })).rejects.toThrow('尚未启用 VPN');
    const state = await runtime.dispatch<DesktopView>('/desktop/account-save', { username: 'fixture', password: 'secret' });
    expect(state.people[0].connectionMode).toBe('webproxy'); expect(state.vpnAvailable).toBe(false);
    expect(e.calls).toHaveLength(0);
  });
});
