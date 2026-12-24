import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDesktopVpn, createSocksTransport, type DesktopVpn } from '../server/vpn';
import { SocksClient, SocksClientError } from 'socks';
import { isRequestTimeout } from '../../typescript/src/client';
import { DesktopRuntime } from '../server/runtime';
import type { DesktopView } from '../shared/types';
import { CAS, JW, WEBPROXY } from '../../typescript/src/webproxy';

const services: DesktopVpn[] = [];
afterEach(async () => { for (const service of services.splice(0)) await service.close(); vi.useRealTimers(); });
function fixture() {
  let status = 'idle';
  const calls: { path: string; body?: any }[] = [];
  const control = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body });
    if (path.endsWith('/connect')) status = 'waiting_input';
    if (path.endsWith('/input')) status = body.value === '123456' ? 'connected' : 'failed';
    if (path.endsWith('/off')) status = 'idle';
    return Response.json({ status, connected: status === 'connected', gost: status === 'connected' ? 'RUNNING' : 'DOWN',
      pending_prompt: status === 'waiting_input' ? 'Verification Code:' : undefined });
  });
  const direct = vi.fn<typeof fetch>(async () => new Response('direct'));
  const wire = vi.fn<typeof fetch>(async input => new Response(new Request(input).headers.get('cookie') ?? 'tunnel'));
  const destroy = vi.fn(async () => {}), factory = vi.fn(() => ({ fetch: wire, close: destroy }));
  const vpn = createDesktopVpn({ control, direct, transport: factory, pollMs: 1, monitorMs: 50 });
  services.push(vpn);
  return { vpn, calls, control, direct, wire, destroy, factory, drop: () => { status = 'idle'; } };
}
describe('shared desktop VPN', () => {
  it('uses existing routes until connected, requests manual MFA without storing credentials in the VPN config', async () => {
    const e = fixture();
    await e.vpn.fetch(JW + '/dhu/index'); expect(e.direct).toHaveBeenCalledOnce();
    await e.vpn.login('account-a', 'fixture-user', 'private-fixture-password');
    expect(e.vpn.view()).toMatchObject({ status: 'verification', routing: false, accountId: 'account-a' });
    expect(e.calls.find(c => c.path.endsWith('/connect'))?.body).toEqual({ host: 'vvpn.dhu.edu.cn', user: 'fixture-user', password: 'private-fixture-password' });
    expect(JSON.stringify(e.vpn.view())).not.toContain('private-fixture-password');
    expect(e.calls.every(c => c.path.startsWith('/api/vpn/'))).toBe(true);
    await e.vpn.verify('123456');
    expect(e.vpn.view()).toMatchObject({ status: 'connected', routing: true });
  });
  it('shares one tunnel and one pool across accounts while keeping their cookies separate and allowing ten parallel requests', async () => {
    const e = fixture(); await e.vpn.login('a', 'a', 'secret'); await e.vpn.verify('123456');
    await e.vpn.login('b', 'b', 'another-secret');
    const replies = await Promise.all(Array.from({ length: 10 }, (_, i) => e.vpn.fetch(new Request([CAS, JW, WEBPROXY][i % 3] + '/', { headers: { Cookie: `session=account-${i}` } })).then(r => r.text())));
    expect(e.calls.filter(c => c.path.endsWith('/connect'))).toHaveLength(1);
    expect(e.factory).toHaveBeenCalledOnce();
    expect(replies).toEqual(Array.from({ length: 10 }, (_, i) => `session=account-${i}`));
    expect(e.direct).not.toHaveBeenCalled();
  });
  it('keeps verification pending for malformed codes and duplicate login clicks', async () => {
    const e = fixture(); await e.vpn.login('a', 'fixture', 'secret');
    await expect(e.vpn.verify('bad')).rejects.toMatchObject({ code: 'ACADEMIC_VERIFICATION' });
    await expect(e.vpn.login('b', 'other', 'secret')).rejects.toMatchObject({ code: 'ACADEMIC_VPN' });
    expect(e.vpn.view().status).toBe('verification');
    expect(e.calls.filter(c => c.path.endsWith('/off'))).toHaveLength(0);
  });
  it('fails closed on a dropped tunnel and resumes normal routes only after explicit disconnect', async () => {
    const e = fixture(); await e.vpn.login('a', 'fixture', 'secret'); await e.vpn.verify('123456');
    e.drop(); await vi.waitFor(() => expect(e.vpn.view().status).toBe('failed'));
    await expect(e.vpn.fetch(JW + '/dhu/index')).rejects.toMatchObject({ code: 'ACADEMIC_NETWORK' });
    expect(e.direct).not.toHaveBeenCalled();
    await e.vpn.disconnect(); await e.vpn.fetch(JW + '/dhu/index');
    expect(e.direct).toHaveBeenCalledOnce();
  });
  it('does not replay a failed course POST through the public route', async () => {
    const e = fixture(); await e.vpn.login('a', 'fixture', 'secret'); await e.vpn.verify('123456');
    e.wire.mockRejectedValueOnce(new Error('socket reset with a private ticket'));
    await expect(e.vpn.fetch(JW + '/dhu/selectcourse/scSubmit', { method: 'POST', body: 'fixture' })).rejects.toMatchObject({ code: 'ACADEMIC_NETWORK' });
    expect(e.wire).toHaveBeenCalledOnce(); expect(e.direct).not.toHaveBeenCalled();
    expect(e.vpn.view().error).not.toContain('private ticket');
  });
  it('keeps non-school notification traffic on the existing network', async () => {
    const e = fixture(); await e.vpn.login('a', 'fixture', 'secret'); await e.vpn.verify('123456');
    await e.vpn.fetch('https://notification.example/');
    expect(e.direct).toHaveBeenCalledOnce(); expect(e.wire).not.toHaveBeenCalled();
  });
  it('keeps the shared tunnel available after a request timeout so the next attempt can use it', async () => {
    const e = fixture(); await e.vpn.login('a', 'fixture', 'secret'); await e.vpn.verify('123456');
    e.wire.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
    await expect(e.vpn.fetch(JW + '/dhu/selectcourse/scSubmit', { method: 'POST', body: 'fixture' }))
      .rejects.toMatchObject({ code: 'ACADEMIC_NETWORK', timedOut: true });
    expect(e.vpn.view()).toMatchObject({ status: 'connected', routing: true });
    await e.vpn.fetch(JW + '/dhu/selectcourse/scSubmit', { method: 'POST', body: 'fixture' });
    expect(e.wire).toHaveBeenCalledTimes(2);
    expect(e.direct).not.toHaveBeenCalled();
  });
  it('recognizes the SOCKS connection deadline as a retryable request timeout', async () => {
    const connect = vi.spyOn(SocksClient, 'createConnection').mockRejectedValue(new SocksClientError('Proxy connection timed out', {
      proxy: { host: '127.0.0.1', port: 31080, type: 5 }, command: 'connect', destination: { host: 'jwgl.dhu.edu.cn', port: 443 },
    }));
    const transport = createSocksTransport(31080);
    try {
      const failure = await transport.fetch(JW + '/dhu/selectcourse/scSubmit', { method: 'POST', body: 'fixture' }).catch(error => error);
      expect(failure).toBeInstanceOf(Error);
      expect(isRequestTimeout(failure)).toBe(true);
      expect(connect).toHaveBeenCalledOnce();
    } finally { await transport.close(); connect.mockRestore(); }
  });
  it('expires the shared MFA session and cancels the native login', async () => {
    vi.useFakeTimers();
    const e = fixture(); await e.vpn.login('a', 'fixture', 'secret');
    await vi.advanceTimersByTimeAsync(300_001);
    expect(e.vpn.view()).toMatchObject({ status: 'failed', routing: false });
    expect(e.calls.at(-1)?.path).toBe('/api/vpn/off');
  });
  it('uses a separate global entry without changing account modes or running monitoring tasks', async () => {
    const e = fixture(); let saved: any;
    const host = { vpn: e.vpn, fetch: e.vpn.fetch, notify: async () => {},
      storage: { read: async () => saved, write: async (v: unknown) => { saved = structuredClone(v); } } };
    let runtime = new DesktopRuntime(host);
    let view = await runtime.dispatch<DesktopView>('/desktop/account-save', { name: 'VPN login person', username: 'fixture-a', password: 'saved-secret', connectionMode: 'direct' });
    await runtime.dispatch('/desktop/account-save', { name: 'Another person', username: 'fixture-b', connectionMode: 'webproxy' });
    const id = view.people[0].id;
    const section = { cttId: 'fixture', courseCode: 'course', classNo: '1', courseName: 'Fixture', teacher: '',
      capacity: 10, enrolled: 10, applied: 0, scope: '', campus: '', schedule: [] };
    saved.tasks = [{ id: 'watching-task', accountId: id, state: 'watching', mode: 'pickup', kind: 'select',
      interval: 0.5, updatedAt: 0, nextAt: 0, attempts: 0, failures: 0, message: '', candidates: [section], section, prerequisites: [] }];
    runtime = new DesktopRuntime(host);
    view = await runtime.dispatch('/desktop/vpn/login', { accountId: id });
    expect(view.vpn?.status).toBe('verification');
    view = await runtime.dispatch('/desktop/vpn/verify', { code: '123456' });
    expect(view.people.map(a => a.connectionMode)).toEqual(['direct', 'webproxy']);
    expect(view.vpn?.status).toBe('connected');
    expect(JSON.stringify(view)).not.toContain('saved-secret');
    expect(saved.accounts[0].password).toBe('saved-secret');
    expect(view.tasks[0]).toMatchObject({ id: 'watching-task', state: 'watching', attempts: 0 });
  });
  it('rejects non-local control endpoints', () => {
    expect(() => createDesktopVpn({ apiUrl: 'http://remote.example/' })).toThrow();
    expect(() => createDesktopVpn({ apiUrl: 'http://127.0.0.1:31081/other' })).toThrow();
  });
});
