import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CookieJar } from 'tough-cookie';
import { AcademicClient } from '../../typescript/src/client';
import { CAS, JW, WEBPROXY } from '../../typescript/src/webproxy';
import { DesktopRuntime } from '../server/runtime';
import type { DesktopView } from '../shared/types';

const publicKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
afterEach(() => vi.restoreAllMocks());
function environment() {
  const calls: URL[] = [];
  let stored: any, identity = '202500001', expire = false, redirect = false;
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)); calls.push(url);
    expect([CAS, JW]).toContain(url.origin);
    let response: Response;
    if (url.pathname.endsWith('/authn/policy')) {
      expect(url.searchParams.get('app')).toBe('gateway');
      response = Response.json({ data: { param: { publicKey, publicKeyId: 'fixture-key' } } });
    } else if (url.pathname.endsWith('/authn/login')) {
      expect(JSON.parse(String(init?.body)).extendField.app).toBe('gateway');
      response = Response.json({ code: 0 }, { headers: { 'Set-Cookie': 'CASTGC=fixture; Path=/; Secure' } });
    } else if (url.pathname === '/esc-sso/login') {
      expect(url.searchParams.get('service')).toBe(JW + '/dhu/casLogin');
      response = new Response(null, { status: 302, headers: { Location: JW + '/dhu/casLogin?ticket=fixture' } });
    } else if (url.pathname === '/dhu/casLogin') {
      response = new Response(null, { status: 302, headers: { Location: '/dhu/index', 'Set-Cookie': 'JSESSIONID=fixture; Path=/dhu; Secure' } });
    } else if (url.pathname === '/dhu/index') response = new Response('index');
    else {
      expect(url.origin).toBe(JW);
      expect(new Headers(init?.headers).get('origin')).toBe(JW);
      expect(new Headers(init?.headers).get('referer')).toMatch(/^https:\/\/jwgl\.dhu\.edu\.cn\/dhu\//);
      if (url.pathname.endsWith('/initstudinfo')) response = Response.json({ success: true, studBasis: { basisNo: identity } });
      else if (expire) { expire = false; response = new Response('<html>login</html>'); }
      else if (redirect) response = new Response(null, { status: 302, headers: { Location: CAS + '/login' } });
      else response = Response.json({ success: true, sct: { selectSemester: { id: 89 } }, enrollCourses: [], selectedCourses: [] });
    }
    Object.defineProperty(response, 'url', { value: url.href });
    return response;
  };
  const host = { fetch: fetcher, notify: async () => {}, storage: { read: async () => structuredClone(stored), write: async (value: unknown) => { stored = structuredClone(value); } } };
  return { host, calls, stored: () => stored, mismatch: () => { identity = 'other'; }, expire: () => { expire = true; }, redirect: () => { redirect = true; } };
}

describe('desktop direct connection option', () => {
  it('logs in directly, validates identity, and uses direct headers for course requests', async () => {
    const e = environment(), client = new AcademicClient(e.host.fetch, undefined, 'direct');
    await client.login('fixture', 'fixture-password');
    await client.selected();
    expect(e.calls.some(url => url.origin === WEBPROXY)).toBe(false);
    expect(client.snapshot().cookies.map(cookie => cookie.domain)).toEqual(['cas.dhu.edu.cn', 'jwgl.dhu.edu.cn']);
  });
  it.each(['13800000000', '11010120000101001X'])('accepts login identifier %s and resolves the academic student number', async username => {
    const e = environment();
    const client = new AcademicClient(e.host.fetch, undefined, 'direct');
    await client.login(username, 'fixture-password');
    expect(await client.studentNumber()).toBe('202500001');
  });
  it('rejects a failed academic session response regardless of the login identifier', async () => {
    const e = environment();
    const fetcher: typeof fetch = async (input, init) => new URL(String(input)).pathname.endsWith('/initstudinfo') ? Response.json({ success: false }) : e.host.fetch(input, init);
    await expect(new AcademicClient(fetcher, undefined, 'direct').login('13800000000', 'fixture-password')).rejects.toMatchObject({ code: 'ACADEMIC_LOGIN' });
  });
  it('uses the academic student number for historical queries after restoring a phone login session', async () => {
    const e = environment();
    await new DesktopRuntime(e.host).dispatch('/login', { username: '13800000000', password: 'fixture-password', connectionMode: 'direct' });
    const query = vi.spyOn(AcademicClient.prototype, 'selectedSemester').mockResolvedValue([]);
    const runtime = new DesktopRuntime(e.host);
    await runtime.dispatch('/selected/semester', { termId: 85 });
    expect(query).toHaveBeenCalledWith('202500001', 85);
  });
  it('does not follow or resend a course submission redirect', async () => {
    const e = environment(), client = new AcademicClient(e.host.fetch, undefined, 'direct');
    await client.login('fixture', 'fixture-password'); e.redirect();
    const count = e.calls.length;
    await expect(client.select('101')).rejects.toMatchObject({ code: 'ACADEMIC_UNCERTAIN' });
    expect(e.calls.length).toBe(count + 1);
  });
  it('isolates cookies between connection modes', () => {
    const jar = new CookieJar();
    jar.setCookieSync('JSESSIONID=direct; Path=/; Secure', JW);
    jar.setCookieSync('vpn=proxy; Path=/; Secure', WEBPROXY);
    const e = environment();
    expect(new AcademicClient(e.host.fetch, jar.serializeSync(), 'direct').snapshot().cookies.map(c => c.key)).toEqual(['JSESSIONID']);
    expect(new AcademicClient(e.host.fetch, jar.serializeSync()).snapshot().cookies.map(c => c.key)).toEqual(['vpn']);
  });
  it('persists the choice and uses it for batch login and automatic relogin after restart', async () => {
    const e = environment(); let runtime = new DesktopRuntime(e.host);
    let view = await runtime.dispatch<DesktopView>('/desktop/account-save', { username: 'fixture', password: 'fixture-password', remember: true });
    await runtime.dispatch('/desktop/login-many', { accountIds: [view.people[0].id], connectionMode: 'direct' });
    expect(e.stored().accounts[0].connectionMode).toBe('direct');
    runtime = new DesktopRuntime(e.host);
    view = await runtime.dispatch<DesktopView>('/state');
    expect(view.people[0]).toMatchObject({ connectionMode: 'direct', signedIn: true });
    e.expire();
    await runtime.dispatch('/selected');
    expect(e.calls.filter(url => url.pathname.endsWith('/authn/login'))).toHaveLength(2);
  });
  it('clears the current session when changing mode and rejects invalid choices', async () => {
    const e = environment(), runtime = new DesktopRuntime(e.host);
    let view = await runtime.dispatch<DesktopView>('/login', { username: 'fixture', password: 'fixture-password', connectionMode: 'direct' });
    view = await runtime.dispatch<DesktopView>('/desktop/account-save', { id: view.people[0].id, username: 'fixture', connectionMode: 'webproxy' });
    expect(view.people[0]).toMatchObject({ connectionMode: 'webproxy', signedIn: false });
    expect(e.stored().accounts[0].cookies.cookies).toEqual([]);
    await expect(runtime.dispatch('/login', { username: 'fixture', password: 'fixture', connectionMode: 'unknown' })).rejects.toThrow();
  });
  it('changes only selected accounts and validates the whole batch before any changes', async () => {
    const e = environment(), runtime = new DesktopRuntime(e.host);
    await runtime.dispatch('/desktop/account-save', { username: 'fixture' });
    let view = await runtime.dispatch<DesktopView>('/desktop/account-save', { username: 'other' });
    const first = view.people[0].id;
    await expect(runtime.dispatch('/desktop/login-many', { accountIds: [first], connectionMode: 'invalid' })).rejects.toThrow();
    await expect(runtime.dispatch('/desktop/login-many', { accountIds: [first, 'unknown'], connectionMode: 'direct' })).rejects.toThrow();
    expect(e.calls).toHaveLength(0);
    expect(e.stored().accounts[0].connectionMode).toBe('webproxy');
    view = await runtime.dispatch('/desktop/login-many', { accountIds: [first], connectionMode: 'direct' });
    expect(view.people.map(a => a.connectionMode)).toEqual(['direct', 'webproxy']);
    expect(view.people[0].signedIn).toBe(false);
  });
  it('reports a reset during the academic ticket handoff without exposing the ticket or blaming credentials', async () => {
    const e = environment();
    const wire: typeof fetch = async (input, init) => {
      if (new URL(String(input)).pathname === '/dhu/casLogin') throw new TypeError('fetch failed: ticket=private-fixture-ticket', { cause: { code: 'ECONNRESET' } });
      return e.host.fetch(input, init);
    };
    const runtime = new DesktopRuntime({ ...e.host, fetch: wire });
    await runtime.dispatch('/desktop/account-save', { username: 'fixture', password: 'fixture-password' });
    const view = await runtime.dispatch<DesktopView>('/desktop/login-many', { connectionMode: 'direct' });
    const failure = view.logs.at(-1)!;
    expect(failure.message).toContain('直连教务连接被重置（jwgl.dhu.edu.cn，ECONNRESET）');
    expect(failure.message).not.toMatch(/private-fixture-ticket|fixture-password|检查密码/);
    expect(view.people[0].signedIn).toBe(false);
    expect(e.calls.filter(url => url.pathname.endsWith('/authn/login'))).toHaveLength(1);
  });
});
