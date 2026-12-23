import forge from 'node-forge';

export const WEBPROXY = 'https://webproxy.dhu.edu.cn';
export const WEBPROXY_COOKIE = 'wengine_vpn_ticketwebproxy_dhu_edu_cn';
// Public routing parameters advertised by /user/info; these are not credentials.
const ROUTING = 'DjPa!@#202211DhU';
export const CAS = 'https://cas.dhu.edu.cn';
export const JW = 'https://jwgl.dhu.edu.cn';
export function supportedUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443'
      || ![CAS, JW, WEBPROXY].includes(url.origin)) throw new Error('Unsupported school URL');
  return url;
}
export function webproxyUrl(value: string, key = ROUTING, iv = ROUTING) {
  const url = supportedUrl(value);
  if (url.origin === WEBPROXY) return url.href;
  if (forge.util.encodeUtf8(key).length !== 16 || forge.util.encodeUtf8(iv).length !== 16) throw new Error('Invalid WebProxy routing parameters');
  const cipher = forge.cipher.createCipher('AES-CFB', forge.util.encodeUtf8(key));
  cipher.start({ iv: forge.util.encodeUtf8(iv) });
  cipher.update(forge.util.createBuffer(forge.util.encodeUtf8(url.hostname)));
  cipher.finish();
  const host = forge.util.bytesToHex(forge.util.encodeUtf8(iv)) + cipher.output.toHex().slice(0, url.hostname.length * 2);
  // URL normalizes explicit :443 away. The port-free /https route is equivalent.
  return `${WEBPROXY}/https/${host}${url.pathname === '/' ? '' : url.pathname}${url.search}${url.hash}`;
}
export function hasWebProxySession(snapshot?: { cookies?: Array<{ key?: string; domain?: string }> }) {
  return !!snapshot?.cookies?.some(c => c.domain === 'webproxy.dhu.edu.cn' && c.key === WEBPROXY_COOKIE);
}
