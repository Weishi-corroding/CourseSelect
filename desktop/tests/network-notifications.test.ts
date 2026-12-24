import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopRuntime } from '../server/runtime';
import { createDesktopVpn, type DesktopVpn } from '../server/vpn';
import type { DesktopView } from '../shared/types';
import { CAS } from '../../typescript/src/webproxy';

const services: DesktopVpn[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function environment(mode: 'direct' | 'webproxy' = 'direct', configured = true) {
  let saved: unknown, now = 1_000;
  const timeout = new TypeError('private error details', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
  const push = vi.fn(async () => Response.json({ code: 200 }));
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.href === 'https://www.pushplus.plus/send') return push();
    throw timeout;
  });
  const runtime = new DesktopRuntime({
    fetch, notify: async () => {}, now: () => now,
    storage: { read: async () => saved, write: async value => { saved = structuredClone(value); } },
  });
  await runtime.dispatch('/desktop/account-save', { username: 'fixture', name: '测试账号', connectionMode: mode });
  if (configured) await runtime.dispatch('/desktop/settings', { pushToken: 'fixture-push-token' });
  const messages = () => fetch.mock.calls.filter(([input]) => String(input) === 'https://www.pushplus.plus/send')
    .map(([, init]) => JSON.parse(String(init?.body)));
  return { runtime, fetch, push, messages, advance: (ms: number) => { now += ms; } };
}

async function vpnEnvironment() {
  vi.useFakeTimers();
  let status = 'connected', saved: unknown;
  const control = vi.fn<typeof fetch>(async () => Response.json({
    status, connected: status === 'connected', gost: status === 'connected' ? 'RUNNING' : 'DOWN',
  }));
  const direct = vi.fn<typeof fetch>(async () => Response.json({ code: 200 }));
  const wire = vi.fn<typeof fetch>(async () => { throw new DOMException('Timed out', 'TimeoutError'); });
  const vpn = createDesktopVpn({ control, direct, transport: () => ({ fetch: wire, close: async () => {} }), monitorMs: 50 });
  services.push(vpn);
  const runtime = new DesktopRuntime({
    vpn, fetch: vpn.fetch, notify: async () => {},
    storage: { read: async () => saved, write: async value => { saved = structuredClone(value); } },
  });
  await runtime.dispatch('/desktop/settings', { pushToken: 'fixture-push-token' });
  await vpn.login('fixture', 'fixture', 'fixture-password');
  const tick = async () => { await runtime.tick(); await runtime.drain(); };
  const drop = async () => {
    status = 'idle'; await vi.advanceTimersByTimeAsync(50);
    expect(vpn.view().status).toBe('failed');
    await tick();
  };
  return { runtime, vpn, direct, tick, drop, reconnect: async () => {
    status = 'connected'; await vpn.login('fixture', 'fixture', 'fixture-password'); await tick();
  } };
}

describe('PushPlus network alerts', () => {
  it('reports direct request timeouts, limits repeated alerts per account to five minutes, and redacts raw errors', async () => {
    const e = await environment();
    await Promise.all(Array.from({ length: 3 }, () => e.runtime.dispatch('/selected').catch(error => {
      expect(error).toMatchObject({ code: 'ACADEMIC_NETWORK', timedOut: true });
    })));
    await e.runtime.drain();
    expect(e.messages()).toHaveLength(1);
    expect(e.messages()[0]).toMatchObject({ title: '直连请求超时', template: 'txt' });
    expect(e.messages()[0].content).toContain('测试账号');
    expect(e.messages()[0].content).toContain('jwgl.dhu.edu.cn');
    e.advance(299_999);
    await expect(e.runtime.dispatch('/selected')).rejects.toMatchObject({ timedOut: true });
    await e.runtime.drain(); expect(e.messages()).toHaveLength(1);
    e.advance(1);
    await expect(e.runtime.dispatch('/selected')).rejects.toMatchObject({ timedOut: true });
    await e.runtime.drain(); expect(e.messages()).toHaveLength(2);
    const view = JSON.stringify(await e.runtime.dispatch('/state'));
    expect(view).not.toMatch(/private error details|fixture-push-token/);
    expect(JSON.stringify(e.messages())).not.toContain('private error details');
  });

  it('also reports authentication timeouts without waiting for PushPlus to finish', async () => {
    const e = await environment();
    let finish!: (response: Response) => void;
    e.push.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await expect(e.runtime.dispatch('/login', {
      username: 'fixture', password: 'fixture-password', connectionMode: 'direct',
    })).rejects.toMatchObject({ timedOut: true });
    expect(e.messages()).toHaveLength(1);
    expect(e.messages()[0].content).toContain(new URL(CAS).hostname);
    finish(Response.json({ code: 200 })); await e.runtime.drain();
  });

  it('isolates notification failure from the original timeout and does not recurse or expose transport errors', async () => {
    const e = await environment();
    e.push.mockRejectedValue(new DOMException('private push failure', 'TimeoutError'));
    await expect(e.runtime.dispatch('/selected')).rejects.toMatchObject({ timedOut: true });
    await e.runtime.drain();
    expect(e.push).toHaveBeenCalledOnce();
    const view = await e.runtime.dispatch<DesktopView>('/state');
    expect(view.logs.some(log => log.message.includes('网络告警推送未成功'))).toBe(true);
    expect(JSON.stringify(view)).not.toMatch(/private push failure|fixture-push-token/);
  });

  it('also reports a timeout while reading the academic response body', async () => {
    const e = await environment();
    e.fetch.mockImplementation(async input => {
      if (String(input) === 'https://www.pushplus.plus/send') return e.push();
      return new Response(new ReadableStream({ start(controller) {
        controller.error(new DOMException('private body timeout', 'TimeoutError'));
      } }));
    });
    await expect(e.runtime.dispatch('/selected')).rejects.toMatchObject({ name: 'TimeoutError' });
    await e.runtime.drain();
    expect(e.messages()).toHaveLength(1);
    expect(e.messages()[0].title).toBe('直连请求超时');
    expect(JSON.stringify(e.messages())).not.toContain('private body timeout');
  });

  it.each([
    ['direct', false], ['webproxy', true],
  ] as const)('does not send direct-timeout alerts for mode=%s, configured=%s', async (mode, configured) => {
    const e = await environment(mode, configured);
    await expect(e.runtime.dispatch('/selected')).rejects.toThrow();
    await e.runtime.drain(); expect(e.push).not.toHaveBeenCalled();
  });

  it('detects tunnel loss without running tasks and sends once per outage, including a second outage after reconnect', async () => {
    const e = await vpnEnvironment();
    await e.drop(); await e.tick(); await e.tick();
    expect(e.direct).toHaveBeenCalledOnce();
    expect(e.direct.mock.calls[0][0]).toBe('https://www.pushplus.plus/send');
    expect(JSON.parse(String(e.direct.mock.calls[0][1]?.body)).title).toBe('VPN 已断开');
    await e.reconnect(); await e.drop();
    expect(e.direct).toHaveBeenCalledTimes(2);
  });

  it('does not report an intentional disconnect or a single timeout over a healthy VPN as tunnel loss or direct timeout', async () => {
    const e = await vpnEnvironment();
    await e.runtime.dispatch('/desktop/account-save', { username: 'fixture', connectionMode: 'direct' });
    await expect(e.runtime.dispatch('/selected')).rejects.toMatchObject({ timedOut: true });
    await e.tick(); expect(e.direct).not.toHaveBeenCalled();
    expect(e.vpn.view().status).toBe('connected');
    await e.runtime.dispatch('/desktop/vpn/disconnect'); await e.tick();
    expect(e.direct).not.toHaveBeenCalled();
  });
});
