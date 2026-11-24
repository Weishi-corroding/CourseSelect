import forge from 'node-forge';
import makeFetchCookie from 'fetch-cookie';
import { CookieJar, type SerializedCookieJar } from 'tough-cookie';
import { parseSections, parseSelected } from './parser';
import type { Course, Section, SelectedCourse } from './types';

const CAS = 'https://cas.dhu.edu.cn', JW = 'https://jwgl.dhu.edu.cn';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
export class CourseSelectError extends Error { constructor(public code: string, message: string) { super(message); } }
export function officialUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443' || ![CAS, JW].includes(url.origin)) throw new CourseSelectError('ACADEMIC_REDIRECT', '教务系统返回了不支持的跳转。');
  return url.href;
}
export class AcademicClient {
  private jar: CookieJar;
  private wire: typeof fetch;
  constructor(fetcher: typeof fetch, snapshot?: SerializedCookieJar) {
    this.jar = snapshot ? CookieJar.deserializeSync(snapshot) : new CookieJar();
    this.wire = makeFetchCookie(fetcher, this.jar);
  }
  snapshot() { const value = this.jar.serializeSync(); if (!value) throw new CourseSelectError('ACADEMIC_STORAGE', '无法保存教务会话。'); return value; }
  private async request(value: string, init: RequestInit = {}, follow = true) {
    let url = officialUrl(value), verb = init.method ?? 'GET', body = init.body;
    for (let redirects = 0; redirects < 8; redirects++) {
      const response = await this.wire(url, { ...init, method: verb, body, redirect: 'manual', signal: AbortSignal.timeout(65000),
        headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'zh-CN,zh;q=0.9', ...init.headers } });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (!follow) return response;
        const location = response.headers.get('location'); if (!location) throw new CourseSelectError('ACADEMIC_REDIRECT', '教务系统跳转缺少地址。');
        url = officialUrl(new URL(location, url).href);
        if (response.status === 303 || [301, 302].includes(response.status) && verb === 'POST') { verb = 'GET'; body = undefined; }
        continue;
      }
      if ([401, 403].includes(response.status)) throw new CourseSelectError('ACADEMIC_SESSION', '教务登录已失效或当前网络访问受限，请重新登录。');
      if (!response.ok) throw new CourseSelectError('ACADEMIC_HTTP', `教务系统暂时不可用（HTTP ${response.status}）。`);
      return response;
    }
    throw new CourseSelectError('ACADEMIC_REDIRECT', '教务系统跳转次数过多。');
  }
  async login(username: string, password: string) {
    const policy = await (await this.request(`${CAS}/esc-sso/authn/policy?${new URLSearchParams({ _: String(Date.now()), app: 'gateway' })}`)).json();
    const parameter = policy?.data?.param;
    if (typeof parameter?.publicKey !== 'string' || typeof parameter.publicKeyId !== 'string') throw new CourseSelectError('ACADEMIC_LOGIN_PROTOCOL', '无法读取统一认证登录策略。');
    const pem = `-----BEGIN PUBLIC KEY-----\n${parameter.publicKey.match(/.{1,64}/g)?.join('\n')}\n-----END PUBLIC KEY-----`;
    const encrypted = forge.util.encode64(forge.pki.publicKeyFromPem(pem).encrypt(forge.util.encodeUtf8(password), 'RSAES-PKCS1-V1_5'));
    const result = await (await this.request(`${CAS}/esc-sso/authn/login?_=${Date.now()}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authType: 'webLocalAuth', dataField: { username, password: encrypted, publicKeyId: parameter.publicKeyId }, extendField: { app: 'gateway' } }) })).json();
    if (result.code === 'IAM031006') throw new CourseSelectError('ACADEMIC_LOGIN', '统一认证账号或密码错误。');
    if (result.success === false || result.success === 'false') throw new CourseSelectError('ACADEMIC_VERIFICATION', '统一认证未完成，账号可能要求额外验证，请在学校官方入口完成。');
    const handoff = await this.request(`${CAS}/esc-sso/login?${new URLSearchParams({ service: JW + '/dhu/casLogin' })}`, {}, false);
    const location = handoff.headers.get('location');
    if (!location) throw new CourseSelectError('ACADEMIC_VERIFICATION', '未取得教务登录票据，请先在学校官方入口完成额外验证。');
    await this.request(officialUrl(new URL(location, CAS).href), {}, false);
    const cookies = await this.jar.getCookies(JW + '/dhu/');
    if (!cookies.some(c => c.key === 'JSESSIONID') || !cookies.some(c => c.key === 'newjwgl')) throw new CourseSelectError('ACADEMIC_LOGIN', '教务系统未建立有效会话。');
  }
  private async post(path: string, fields: URLSearchParams, mutation = false) {
    const response = await this.request(JW + path, { method: 'POST', body: fields,
      headers: { Origin: JW, Referer: JW + (path.includes('cancelSC') || path.includes('initSelCourses') ? '/dhu/selectcourse/toSSC' : '/dhu/selectcourse/toSCC'), 'X-Requested-With': 'XMLHttpRequest' } }, !mutation);
    if (mutation && [301, 302, 303, 307, 308].includes(response.status)) throw new CourseSelectError('ACADEMIC_UNCERTAIN', '提交后返回跳转，结果尚未确认；请先查询已选课程。');
    const text = await response.text();
    if (/cas\.dhu\.edu\.cn|\/dhu\/casLogin|^\s*(?:<!doctype html|<html)/i.test(text)) throw new CourseSelectError('ACADEMIC_SESSION', '教务登录已过期，请重新登录。');
    try { return JSON.parse(text); } catch { throw new CourseSelectError(mutation ? 'ACADEMIC_UNCERTAIN' : 'ACADEMIC_FORMAT', mutation ? '提交结果无法识别，请先查询已选课程。' : '教务响应格式无法识别。'); }
  }
  async selected(): Promise<{ courses: SelectedCourse[]; termId: number | null }> {
    const data = await this.post('/dhu/selectcourse/initSelCourses', new URLSearchParams());
    return { courses: parseSelected(data), termId: Number(data?.sct?.selectSemester?.id) || null };
  }
  async catalog(termId: number): Promise<Course[]> {
    const all: Course[] = []; let total = Infinity;
    for (let page = 1; all.length < total && page <= 200; page++) {
      const fields = new URLSearchParams({ sEcho: String(page), iColumns: '6', sColumns: '', iDisplayStart: String(all.length), iDisplayLength: '200', termId: String(termId), course: '', iSortCol_0: '0', sSortDir_0: 'asc', iSortingCols: '1' });
      ['kcmc', 'kcbh', 'xf', 'jxdg_url', 'jxrl_url', 'orgname'].forEach((name, i) => { fields.set(`mDataProp_${i}`, name); fields.set(`bSortable_${i}`, 'false'); });
      const data = await this.post('/dhu/PublicQuery/getSelectCourseTermList', fields);
      if (data.success !== true || !Array.isArray(data.aaData)) throw new CourseSelectError('ACADEMIC_FORMAT', '学期开课列表无法读取，已保留旧数据。');
      if (page === 1) { total = Number(data.iTotalDisplayRecords ?? data.iTotalRecords ?? data.aaData.length); if (!Number.isSafeInteger(total) || total < 0 || total > 40000) throw new CourseSelectError('ACADEMIC_FORMAT', '课程总数无效。'); }
      if (total === 0) return [];
      if (!data.aaData.length) throw new CourseSelectError('ACADEMIC_INCOMPLETE', '课程列表分页提前结束，已保留旧数据。');
      all.push(...data.aaData.map((row: any) => ({ code: String(row.kcbh ?? row.courseCode ?? ''), name: String(row.kcmc ?? row.courseName ?? ''), credit: String(row.xf ?? ''), department: String(row.orgname ?? '') })));
    }
    if (all.length < total) throw new CourseSelectError('ACADEMIC_INCOMPLETE', '课程列表未完整取得。');
    return all.slice(0, total);
  }
  async sections(courseCode: string, termId: number, name = '') {
    const data = await this.post('/dhu/PublicQuery/getCourseTimeTableInfo', new URLSearchParams({ kcbh: courseCode, termId: String(termId) }));
    if (data.success !== true || typeof data.content !== 'string') throw new CourseSelectError('ACADEMIC_FORMAT', '开课班级详情无法读取。');
    return parseSections(data.content, courseCode, name);
  }
  async available(courseCode: string) {
    const fields = new URLSearchParams({ sEcho: '1', iColumns: '10', sColumns: '', iDisplayStart: '0', iDisplayLength: '-1', courseCode, iSortCol_0: '0', sSortDir_0: 'asc', iSortingCols: '1' });
    ['cttId', 'classNo', 'maxCnt', 'applyCnt', 'enrollCnt', 'priorMajors', 'techName', 'cttId', 'cttId', 'cttId'].forEach((name, i) => { fields.set(`mDataProp_${i}`, name); fields.set(`bSortable_${i}`, 'false'); });
    const data = await this.post('/dhu/selectcourse/initACC', fields);
    if (data.success !== true || !Array.isArray(data.aaData)) throw new CourseSelectError('ACADEMIC_QUERY', '无法查询选课班级余量。');
    return data.aaData as Array<{ cttId: string | number; maxCnt: number; enrollCnt: number }>;
  }
  access(courseCode: string) { return this.post('/dhu/selectcourse/accessJudge', new URLSearchParams({ courseCode })); }
  select(cttId: string, captcha = '') { return this.post('/dhu/selectcourse/scSubmit', new URLSearchParams({ cttId, needMaterial: 'false', ...(captcha ? { capCode: captcha } : {}) }), true); }
  drop(courseCode: string, classNo: string) { return this.post('/dhu/selectcourse/cancelSC', new URLSearchParams({ courseCode, classNo, cancelType: '2' }), true); }
  async captcha() { return (await this.request(JW + '/dhu/captcha/code?_=' + Date.now())).arrayBuffer(); }
}
