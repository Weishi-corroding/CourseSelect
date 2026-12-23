// Read-only verification of the installed SOCKS5/TLS transport; no account,
// password, Cookie, OTP, page contents, or redirects are logged.
import { createSocksTransport } from '../server/vpn';
import { CAS, JW } from '../../typescript/src/webproxy';
const transport = createSocksTransport(31080);
try {
  for (const url of [CAS + '/', JW + '/dhu/index']) {
    const response = await transport.fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(25_000) });
    await response.arrayBuffer();
    console.log(JSON.stringify({ host: new URL(url).hostname, status: response.status, tlsVerified: true, via: 'socks5' }));
  }
} catch {
  console.error('VPN 只读连通性验证未完成。'); process.exitCode = 1;
} finally { await transport.close(); }
