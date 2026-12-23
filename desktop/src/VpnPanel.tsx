import { useEffect, useState } from 'react';
import type { DesktopView } from '../shared/types';

export default function VpnPanel({ view, act }: {
  view: DesktopView;
  act(path: string, body?: Record<string, unknown>): Promise<boolean>;
}) {
  const [accountId, setAccountId] = useState(view.currentAccount || view.people[0]?.id || '');
  const [code, setCode] = useState(''), [busy, setBusy] = useState(false), [now, setNow] = useState(Date.now());
  const vpn = view.vpn;
  useEffect(() => { if (vpn?.accountId) setAccountId(vpn.accountId); }, [vpn?.accountId]);
  useEffect(() => {
    if (!view.people.some(account => account.id === accountId)) setAccountId(view.currentAccount || view.people[0]?.id || '');
  }, [view.people, view.currentAccount, accountId]);
  useEffect(() => {
    if (vpn?.status !== 'verification') { setCode(''); return; }
    const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer);
  }, [vpn?.status]);
  const pending = vpn?.status === 'verification', connecting = vpn?.status === 'connecting';
  const expired = pending && !!vpn?.expiresAt && now >= vpn.expiresAt;
  const account = view.people.find(person => person.id === accountId);
  async function submit(action: string) {
    if (busy) return;
    setBusy(true);
    try { await act('/desktop/vpn/' + action, action === 'login' ? { accountId } : action === 'verify' ? { code } : {}); }
    finally { setBusy(false); if (action === 'verify') setCode(''); }
  }
  return <section className="work-card" aria-label="共享 VPN 登录">
    <h3>VPN 登录</h3>
    <p>连接 vvpn.dhu.edu.cn 后，所有教务账号共用一条 VPN 隧道；各账号的教务登录仍独立。</p>
    <div className="work-row">
      <label>VPN 登录账号
        <select aria-label="VPN 登录账号" value={accountId} disabled={busy || pending || connecting || vpn?.status === 'connected'}
          onChange={event => setAccountId(event.target.value)}>
          {!view.people.length && <option value="">请先添加账号</option>}
          {view.people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
      </label>
      <button disabled={!vpn || busy || pending || connecting || vpn.status === 'connected' || !account?.savedPassword}
        onClick={() => void submit('login')}>{connecting ? '正在连接 VPN…' : '登录 VPN'}</button>
      {vpn && vpn.status !== 'idle' && <button disabled={busy} onClick={() => void submit('disconnect')}>
        {pending || connecting ? '取消 VPN 登录' : '断开 VPN'}
      </button>}
    </div>
    {!vpn && <p role="status">当前实例未启用本机 VPN 入口。</p>}
    {vpn?.status === 'idle' && <p role="status">VPN 未连接，当前使用原有连接方式。</p>}
    {vpn?.status === 'connected' && <p role="status">VPN 已连接 · 所有教务账号共用</p>}
    {vpn?.error && <p role="alert">{vpn.error}</p>}
    {pending && <form className="work-row" aria-label="VPN 企业微信验证" onSubmit={event => { event.preventDefault(); void submit('verify'); }}>
      <p>{expired ? '验证已过期，请取消后重新登录。' : '请查看企业微信消息，输入本次 VPN 登录验证码。'}</p>
      <label>企业微信验证码
        <input aria-label="VPN 企业微信验证码" type="password" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
          disabled={busy || expired} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} />
      </label>
      <button type="submit" disabled={busy || expired || !/^\d{6}$/.test(code)}>完成 VPN 登录</button>
    </form>}
  </section>;
}
