// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import Workspace from '../src/Workspace';
import type { DesktopView } from '../shared/types';
let root: Root | undefined;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; document.body.replaceChildren(); vi.unstubAllGlobals(); });
async function render(status: 'idle' | 'verification' | 'connected') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const el = document.createElement('div'); document.body.append(el); root = createRoot(el);
  const action = vi.fn(async () => true);
  const view: DesktopView = { people: [{ id: 'person', name: 'Fixture', username: 'fictional', savedPassword: true, signedIn: false }],
    accounts: [], currentAccount: 'person', termId: 89, courses: [], sections: {}, tasks: [], background: true,
    settings: { interval: 0.5, pickupInterval: 0.5, theme: 'light', pushConfigured: false }, logs: [], running: 0,
    catalogInfo: { termId: 89, termName: 'Fixture', recordedAt: '' }, fetchProgress: { running: false, current: 0, total: 0, message: '' },
    vpn: { status, host: 'vvpn.dhu.edu.cn', routing: status === 'connected', accountId: 'person', expiresAt: Date.now() + 300_000 } };
  await act(async () => root!.render(React.createElement(Workspace, { view, request: vi.fn(), act: action, page: 'settings' })));
  return { el, action, card: el.querySelector('[aria-label="共享 VPN 登录"]')! };
}
it('offers a standalone VPN login while leaving the connection-mode dropdown unchanged', async () => {
  const { el, card, action } = await render('idle');
  const choices = el.querySelector<HTMLSelectElement>('[aria-label="更新登录态使用的链路"]')!;
  expect([...choices.options].map(o => o.value)).toEqual(['webproxy', 'direct']);
  expect(card.querySelector('[aria-label="VPN 登录账号"]')).not.toBeNull();
  const button = [...card.querySelectorAll('button')].find(b => b.textContent === '登录 VPN')!;
  await act(async () => button.click());
  expect(action).toHaveBeenCalledWith('/desktop/vpn/login', { accountId: 'person' });
  expect(card.querySelector('input[type="password"]')).toBeNull();
});
it('renders a separate VPN MFA form and cancels only the global VPN login', async () => {
  const { card, action } = await render('verification');
  const input = card.querySelector<HTMLInputElement>('[aria-label="VPN 企业微信验证码"]')!;
  expect(input.type).toBe('password');
  expect(input.autocomplete).toBe('one-time-code');
  expect(card.querySelector('form[aria-label="VPN 企业微信验证"]')).not.toBeNull();
  const cancel = [...card.querySelectorAll('button')].find(b => b.textContent === '取消 VPN 登录')!;
  await act(async () => cancel.click());
  expect(action).toHaveBeenCalledWith('/desktop/vpn/disconnect', {});
});
it('clearly shows the tunnel is shared by all academic accounts', async () => {
  const { card } = await render('connected');
  expect(card.querySelector('[role="status"]')?.textContent).toContain('所有教务账号共用');
  expect(card.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true);
});
