import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CookieJar } from 'tough-cookie';
import { AcademicClient } from '../../typescript/src/client';
import { WEBPROXY, WEBPROXY_COOKIE, webproxyUrl } from '../../typescript/src/webproxy';
import { DesktopRuntime } from '../server/runtime';
import { CourseSelectManager } from '../../typescript/src/manager';
import { createBackend } from '../server/app';
import type { DesktopView } from '../shared/types';
import type { CourseSelectView } from '../../typescript/src/types';
const base = process.env.ACADEMIC_TEST_BASE || 'http://127.0.0.1:4900/academic';
const transport: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  expect(url.origin).toBe(WEBPROXY);
  const response = await fetch(base + url.pathname + url.search, init);
  Object.defineProperty(response, 'url', { value: url.href });
  return response;
};
async function control(mode = 'normal', reset = false) {
  return (await fetch(base + '/__control', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode, reset }) })).json();
}
beforeEach(async () => { await control('normal', true); });
function host() {
  let state: unknown;
  return { fetch: transport, notify: async () => {}, storage: {
    read: async () => structuredClone(state), write: async (value: unknown) => { state = structuredClone(value); },
  } };
}
describe('WebProxy-only transport and verification', () => {
  it('matches captured AES-CFB routes and excludes old direct cookies', async () => {
    expect(webproxyUrl('https://cas.dhu.edu.cn')).toBe(WEBPROXY + '/https/446a50612140233230323231314468551c396b0a0faca42deda1bb464c2c');
    expect(webproxyUrl('https://jwgl.dhu.edu.cn/dhu/index')).toBe(WEBPROXY + '/https/446a5061214023323032323131446855152f7f4845a0b976a6a0aa1d0121c0/dhu/index');
    const jar = new CookieJar();
    jar.setCookieSync('JSESSIONID=old-direct; Path=/; Secure', 'https://jwgl.dhu.edu.cn');
    const client = new AcademicClient(transport, jar.serializeSync());
    expect(client.snapshot().cookies).toEqual([]);
    await expect(client.selected()).rejects.toMatchObject({ code: 'ACADEMIC_SESSION' });
  });
  it('establishes both portal and academic identity before accepting login', async () => {
    const client = new AcademicClient(transport);
    await client.login('202500001', 'fixture-password');
    expect(client.snapshot().cookies.some(c => c.key === WEBPROXY_COOKIE)).toBe(true);
    expect(client.snapshot().cookies.every(c => c.domain === 'webproxy.dhu.edu.cn')).toBe(true);
    expect((await client.selected()).courses).toHaveLength(1);
    const calls = (await control()).calls;
    expect(calls['/token-login']).toBe(1);
    expect(calls['/user/info']).toBe(1);
    expect(calls['/dhu/studentui/initstudinfo']).toBe(1);
    expect(calls['/esc-sso/message/code']).toBeUndefined();
  });
  it('requires explicit code sending, throttles duplicate sends and retains a challenge after a wrong code', async () => {
    await control('mfa');
    const client = new AcademicClient(transport);
    await expect(client.login('202500001', 'fixture-password')).rejects.toMatchObject({ code: 'ACADEMIC_MFA_REQUIRED' });
    expect(client.challenge()).toMatchObject({ method: 'workwechat', sent: false });
    expect((await control()).calls['/esc-sso/message/code']).toBeUndefined();
    await expect(client.verifyLoginCode('123456')).rejects.toMatchObject({ code: 'ACADEMIC_INPUT' });
    await client.sendLoginCode();
    await expect(client.sendLoginCode()).rejects.toMatchObject({ code: 'ACADEMIC_VERIFICATION' });
    await expect(client.verifyLoginCode('000000')).rejects.toMatchObject({ code: 'ACADEMIC_VERIFICATION' });
    expect(client.challenge()?.sent).toBe(true);
    await client.verifyLoginCode('123456');
    expect(client.challenge()).toBeUndefined();
    expect((await client.selected()).courses).toHaveLength(1);
    expect((await control()).calls['/esc-sso/message/code']).toBe(1);
  });
  it('does not silently authenticate when password or redirects are rejected', async () => {
    await expect(new AcademicClient(transport).login('202500001', 'wrong')).rejects.toMatchObject({ code: 'ACADEMIC_LOGIN' });
    await control('external-redirect');
    await expect(new AcademicClient(transport).login('202500001', 'fixture-password')).rejects.toMatchObject({ code: 'ACADEMIC_REDIRECT' });
  });
  it('accepts a portal identifier that differs from the submitted login identifier', async () => {
    await control('wrong-portal-account');
    // Portal identity can be canonicalized when the login identifier is an alias.
    const client = new AcademicClient(transport);
    await client.login('202500001', 'fixture-password');
    expect(await client.studentNumber()).toBe('202500001');
  });
  it('expires pending verification without another upstream request', async () => {
    await control('mfa');
    const client = new AcademicClient(transport);
    await expect(client.login('202500001', 'fixture-password')).rejects.toMatchObject({ code: 'ACADEMIC_MFA_REQUIRED' });
    const expiresAt = client.challenge()!.expiresAt;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(expiresAt + 1);
    try { await expect(client.sendLoginCode()).rejects.toMatchObject({ code: 'ACADEMIC_VERIFICATION' }); }
    finally { clock.mockRestore(); }
    expect((await control()).calls['/esc-sso/message/code']).toBeUndefined();
  });
  it('supports the same MFA flow in the portable manager', async () => {
    await control('mfa');
    const manager = new CourseSelectManager(host());
    const state = await manager.dispatch<CourseSelectView>('/login', { username: '202500001', password: 'fixture-password' });
    expect(state.accounts[0].signedIn).toBe(false);
    expect(state.accounts[0].loginChallenge?.sent).toBe(false);
    await manager.dispatch('/login/code');
    const verified = await manager.dispatch<CourseSelectView>('/login/verify', { code: '123456' });
    expect(verified.accounts[0].signedIn).toBe(true);
    expect(verified.accounts[0].loginChallenge).toBeUndefined();
  });
  it('pauses a background task at MFA and waits without sending codes or enrollment writes', async () => {
    const runtime = new DesktopRuntime(host());
    await runtime.dispatch('/login', { username: '202500001', password: 'fixture-password', remember: true });
    await runtime.dispatch('/catalog', { termId: 88 });
    await runtime.dispatch('/sections', { courseCode: 'C001' });
    await runtime.dispatch('/plan', { cttId: '1002' });
    const state = () => runtime.dispatch<DesktopView>('/state');
    const task = (await state()).tasks[0];
    await runtime.dispatch('/desktop/start-many', { ids: [task.id], mode: 'pickup', confirm: true });
    await control('mfa-session-once');
    await runtime.tick(); await runtime.drain();
    const waiting = await state();
    expect(waiting.tasks[0].state).toBe('paused');
    expect(waiting.accounts[0]).toMatchObject({ signedIn: false, loginChallenge: { sent: false } });
    const calls = (await control()).calls;
    await runtime.tick(); await runtime.drain();
    expect((await control()).calls).toEqual(calls);
    expect(calls['/esc-sso/message/code']).toBeUndefined();
    expect(calls['/dhu/selectcourse/scSubmit']).toBeUndefined();
    await runtime.dispatch('/login/cancel');
    expect((await state()).accounts[0].loginChallenge).toBeUndefined();
  });
  it('serves the protected HTTP MFA flow without exposing credentials and forgets pending sessions on restart', async () => {
    await control('mfa');
    const sharedHost = host();
    const runtime = new DesktopRuntime(sharedHost);
    const directory = await mkdtemp(join(tmpdir(), 'webproxy-http-'));
    const backend = await createBackend({ directory, port: 0, runtime });
    try {
      const url = await backend.listen();
      const csrf = (await (await fetch(url + '/api/bootstrap')).json()).csrf;
      const post = (path: string, body = {}, token = csrf) => fetch(url + '/api' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': token }, body: JSON.stringify(body) });
      expect((await post('/login/code', {}, '')).status).toBe(403);
      const state = await (await post('/login', { username: '202500001', password: 'fixture-password', remember: false })).json() as DesktopView;
      expect(state.accounts[0]).toMatchObject({ signedIn: false, savedPassword: false, loginChallenge: { sent: false } });
      const restarted = await new DesktopRuntime(sharedHost).dispatch<DesktopView>('/state');
      expect(restarted.accounts[0].loginChallenge).toBeUndefined();
      expect(restarted.accounts[0].signedIn).toBe(false);
      expect((await post('/login/code')).status).toBe(200);
      expect((await post('/login/verify', { code: '000000' })).status).toBe(400);
      const verified = await (await post('/login/verify', { code: '123456' })).json();
      expect(verified.accounts[0].signedIn).toBe(true);
      expect(verified.accounts[0].loginChallenge).toBeUndefined();
      const exposed = JSON.stringify([state, verified]);
      for (const secret of ['fixture-password', 'fixture-vpn-session', 'fixture-app', '123456']) expect(exposed).not.toContain(secret);
      expect((await control()).calls['/dhu/selectcourse/scSubmit']).toBeUndefined();
    } finally { await backend.close(); await rm(directory, { recursive: true, force: true }); }
  });
});
