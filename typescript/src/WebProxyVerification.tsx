import { useEffect, useState } from 'react';
import type { AccountView } from './types';

export default function WebProxyVerification({ accounts, act }: {
  accounts: AccountView[];
  act(path: string, body: Record<string, unknown>): Promise<unknown>;
}) {
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const pending = accounts.filter(a => a.loginChallenge);
  const hasPending = pending.length > 0;
  useEffect(() => {
    if (!hasPending) { setCodes({}); return; }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasPending]);
  async function submit(path: string, id: string) {
    if (busy) return;
    setBusy(true);
    const code = codes[id] ?? '';
    if (path !== '/login/code') setCodes(old => ({ ...old, [id]: '' }));
    try { await act(path, { accountId: id, ...(path === '/login/verify' ? { code } : {}) }); }
    finally { setBusy(false); setNow(Date.now()); }
  }
  return <>{pending.map(account => {
    const challenge = account.loginChallenge!;
    const name = challenge.source === 'vpn' ? 'VPN' : 'WebProxy';
    const expired = now >= challenge.expiresAt;
    const wait = Math.max(0, Math.ceil((challenge.resendAt - now) / 1000));
    return <form className="work-card cs-login-verification" key={account.id} aria-label={account.username + ' 企业微信验证'}
      onSubmit={event => { event.preventDefault(); void submit('/login/verify', account.id); }}>
      <h3>{account.username} · {name} 登录验证</h3>
      <p>{expired ? '本次验证已过期，请取消后重新输入密码登录。' : challenge.source === 'vpn' ? '请查看企业微信消息，输入学校 VPN 要求的验证码以继续登录。' : '密码已验证。请发送企业微信验证码，收到后输入以完成登录。'}</p>
      <div className="work-row cs-actions">
        {challenge.canResend !== false && <button type="button" disabled={busy || expired || wait > 0} onClick={() => void submit('/login/code', account.id)}>
          {wait ? `${wait} 秒后可重发` : challenge.sent ? '重新发送企业微信验证码' : '发送企业微信验证码'}
        </button>}
        <label>企业微信验证码
          <input aria-label={account.username + ' 企业微信验证码'} type="password" inputMode="numeric" autoComplete="one-time-code"
            maxLength={6} value={codes[account.id] ?? ''} disabled={busy || expired || !challenge.sent}
            onChange={event => setCodes(old => ({ ...old, [account.id]: event.target.value.replace(/\D/g, '').slice(0, 6) }))} />
        </label>
        <button type="submit" disabled={busy || expired || !challenge.sent || !/^\d{6}$/.test(codes[account.id] ?? '')}>完成 {name} 登录</button>
        <button type="button" disabled={busy} onClick={() => void submit('/login/cancel', account.id)}>取消验证</button>
      </div>
    </form>;
  })}</>;
}
