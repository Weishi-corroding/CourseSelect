import forge from 'node-forge';
import makeFetchCookie from 'fetch-cookie';
import { CookieJar, type SerializedCookieJar } from 'tough-cookie';
import { parseSections, parseSelected, parseApplications, selectionMessage } from './parser';
import { parseTeachingPlan, type TeachingPlan } from './teaching-plan';
import { parseStudentCourseTable } from './student-table';
import { semesterCode, semesterName, semesters } from './semester';
import type { Course, Section, SelectedCourse } from './types';
import type { LoginChallenge, ConnectionMode } from './types';
import { CAS, JW, WEBPROXY, supportedUrl, webproxyUrl } from './webproxy';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
export class CourseSelectError extends Error { constructor(public code: string, message: string, readonly timedOut = false) { super(message); } }
export function isRequestTimeout(error: unknown): boolean {
  const seen = new Set<unknown>();
  while (error && typeof error === 'object' && !seen.has(error)) {
    seen.add(error);
    const value = error as { name?: string; code?: string; timedOut?: boolean; cause?: unknown };
    if (value.timedOut === true || value.name === 'TimeoutError' || value.name === 'AbortError'
      || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(value.code ?? '')) return true;
    error = value.cause;
  }
  return false;
}
export function officialUrl(value: string) {
  try { return supportedUrl(value).href; }
  catch { throw new CourseSelectError('ACADEMIC_REDIRECT', '教务系统返回了不支持的跳转。'); }
}
export class AcademicClient {
  private jar: CookieJar;
  private wire: typeof fetch;
  private routing?: { key: string; iv: string };
  private academicStudentNo?: string;
  private authReferrer = WEBPROXY + '/';
  private mfa?: { username: string; appId: string; appUrl: string; expiresAt: number; resendAt: number; sent: boolean };
  constructor(fetcher: typeof fetch, snapshot?: SerializedCookieJar, readonly connectionMode: ConnectionMode = 'webproxy') {
    this.authReferrer = connectionMode === 'direct' ? CAS + '/' : WEBPROXY + '/';
    this.jar = snapshot ? CookieJar.deserializeSync({ ...snapshot, cookies: snapshot.cookies.filter(c => connectionMode === 'webproxy'
      ? c.domain === 'webproxy.dhu.edu.cn' : ['cas.dhu.edu.cn', 'jwgl.dhu.edu.cn'].includes(String(c.domain ?? ''))) }) : new CookieJar();
    this.wire = makeFetchCookie(fetcher, this.jar);
  }
  snapshot() { const value = this.jar.serializeSync(); if (!value) throw new CourseSelectError('ACADEMIC_STORAGE', '无法保存教务会话。'); return value; }
  challenge(): LoginChallenge | undefined {
    if (!this.mfa) return;
    if (Date.now() >= this.mfa.expiresAt) { this.mfa = undefined; return; }
    return { method: 'workwechat', expiresAt: this.mfa.expiresAt, resendAt: this.mfa.resendAt, sent: this.mfa.sent };
  }
  private pending() {
    if (!this.challenge() || !this.mfa) throw new CourseSelectError('ACADEMIC_VERIFICATION', '登录验证已过期，请重新输入密码登录。');
    return this.mfa;
  }
  private proxy(value: string) {
    officialUrl(value);
    if (this.connectionMode === 'direct') {
      if (![CAS, JW].includes(new URL(value).origin)) throw new CourseSelectError('ACADEMIC_REDIRECT', '直连模式仅支持学校认证与教务地址。');
      return value;
    }
    try { return webproxyUrl(value, this.routing?.key, this.routing?.iv); }
    catch { throw new CourseSelectError('ACADEMIC_REDIRECT', 'WebProxy 地址或路由参数无效。'); }
  }
  private async request(value: string, init: RequestInit = {}, follow = true) {
    let url = this.proxy(value), verb = init.method ?? 'GET', body = init.body;
    for (let redirects = 0; redirects < 16; redirects++) {
      let response: Response;
      try {
        response = await this.wire(url, { ...init, method: verb, body, redirect: 'manual', signal: AbortSignal.timeout(65000),
          headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'zh-CN,zh;q=0.9', Origin: this.connectionMode === 'direct' ? CAS : WEBPROXY, Referer: this.authReferrer, ...init.headers } });
      } catch (error) {
        if (error instanceof CourseSelectError) throw error;
        const cause = error instanceof Error ? (error as Error & { cause?: { code?: string } }).cause : undefined;
        const reasons: Record<string, string> = { ECONNRESET: '连接被重置', ECONNREFUSED: '连接被拒绝', ENOTFOUND: '域名解析失败', EAI_AGAIN: '域名解析暂时失败', ETIMEDOUT: '连接超时', UND_ERR_CONNECT_TIMEOUT: '连接超时' };
        const code = cause?.code;
        const timeout = isRequestTimeout(error);
        if (error instanceof TypeError || timeout || code && reasons[code]) {
          const host = new URL(url).hostname;
          const target = this.connectionMode === 'webproxy' ? 'WebProxy' : host === new URL(JW).hostname ? '直连教务' : '直连统一认证';
          const reason = timeout ? '请求超时' : code && reasons[code] || '网络请求失败';
          throw new CourseSelectError('ACADEMIC_NETWORK', `${target}${reason}（${host}${code && reasons[code] ? '，' + code : ''}），请检查当前网络、VPN或代理。`, timeout);
        }
        throw error;
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (!follow) return response;
        const location = response.headers.get('location'); if (!location) throw new CourseSelectError('ACADEMIC_REDIRECT', '教务系统跳转缺少地址。');
        url = this.proxy(new URL(location, url).href);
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
    this.mfa = undefined;
    this.academicStudentNo = undefined;
    await this.jar.removeAllCookies();
    if (this.connectionMode === 'webproxy') this.authReferrer = (await this.request(WEBPROXY + '/login')).url;
    const app = this.connectionMode === 'direct' ? 'gateway' : 'webproxy443';
    const policy = await (await this.request(`${CAS}/esc-sso/authn/policy?${new URLSearchParams({ _: String(Date.now()), app })}`)).json();
    const parameter = policy?.data?.param;
    if (typeof parameter?.publicKey !== 'string' || typeof parameter.publicKeyId !== 'string') throw new CourseSelectError('ACADEMIC_LOGIN_PROTOCOL', '无法读取统一认证登录策略。');
    const pem = `-----BEGIN PUBLIC KEY-----\n${parameter.publicKey.match(/.{1,64}/g)?.join('\n')}\n-----END PUBLIC KEY-----`;
    const encrypted = forge.util.encode64(forge.pki.publicKeyFromPem(pem).encrypt(forge.util.encodeUtf8(password), 'RSAES-PKCS1-V1_5'));
    const result = await (await this.request(`${CAS}/esc-sso/authn/login?_=${Date.now()}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authType: 'webLocalAuth', dataField: { username, password: encrypted, publicKeyId: parameter.publicKeyId }, extendField: { app } }) })).json();
    this.authResult(result);
    if (this.connectionMode === 'direct') {
      await this.finishLogin();
      return;
    }
    const handoff = await this.followAuth(result?.data?.redirect);
    this.authReferrer = handoff.url;
    if (handoff.url.includes('/login/mfaLogin.html')) {
      const policy = await (await this.request(CAS + '/esc-sso/authn/policy/enhance')).json();
      const mfa = policy?.data?.config?.mfaAuth;
      if (!mfa?.auths?.some((a: { type?: string }) => a.type === 'webWorkWechatMsgAuth') || !mfa.app?.appId || !mfa.app?.appUrl)
        throw new CourseSelectError('ACADEMIC_VERIFICATION', '学校要求的二次验证方式暂不支持，请在官方入口处理。');
      this.mfa = { username, appId: mfa.app.appId, appUrl: mfa.app.appUrl, expiresAt: Date.now() + 5 * 60_000, resendAt: 0, sent: false };
      throw new CourseSelectError('ACADEMIC_MFA_REQUIRED', '密码已验证，请发送并输入企业微信验证码完成 WebProxy 登录。');
    }
    await this.finishLogin();
  }
  private authResult(result: any) {
    if (result?.code === 'IAM031006') throw new CourseSelectError('ACADEMIC_LOGIN', '统一认证账号或密码错误。');
    if (result?.success === false || result?.success === 'false') throw new CourseSelectError('ACADEMIC_VERIFICATION', '统一认证未完成，请在学校官方入口完成所需验证后重试。');
    if (String(result?.code) !== '0') throw new CourseSelectError('ACADEMIC_VERIFICATION', '认证未通过，请检查验证码或重新登录。');
  }
  private followAuth(redirect: unknown) {
    if (typeof redirect !== 'string' || !redirect) throw new CourseSelectError('ACADEMIC_LOGIN_PROTOCOL', '统一认证未返回登录跳转。');
    const value = /^https?%3a/i.test(redirect) ? decodeURIComponent(redirect) : redirect;
    return this.request(new URL(value, CAS).href);
  }
  async sendLoginCode() {
    const mfa = this.pending();
    if (Date.now() < mfa.resendAt) throw new CourseSelectError('ACADEMIC_VERIFICATION', '验证码发送过于频繁，请稍候重试。');
    // Reserve the cooldown before awaiting so concurrent clicks cannot send twice.
    mfa.resendAt = Date.now() + 30_000;
    const result = await (await this.request(CAS + '/esc-sso/message/code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: mfa.username, type: 'workwechat' }) })).json();
    this.authResult(result);
    mfa.sent = true;
    const resend = Math.max(30, Math.min(300, Number(result?.data?.resend) || 30));
    mfa.resendAt = Date.now() + resend * 1000;
  }
  async verifyLoginCode(code: string) {
    const mfa = this.pending();
    if (!/^\d{6}$/.test(code) || !mfa.sent) throw new CourseSelectError('ACADEMIC_INPUT', '请先发送并输入六位企业微信验证码。');
    const result = await (await this.request(CAS + '/esc-sso/app/enhance/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authType: 'webWorkWechatMsgAuth', dataField: { username: mfa.username, password: '', msgCode: code, vcode: '', appId: mfa.appId, appUrl: mfa.appUrl }, redirectUri: '' }) })).json();
    this.authResult(result);
    await this.followAuth(result?.data?.redirect);
    await this.finishLogin();
    this.mfa = undefined;
  }
  private async finishLogin() {
    if (this.connectionMode === 'webproxy') {
      const info = await (await this.request(WEBPROXY + '/user/info')).json();
      if (typeof info.username !== 'string' || !info.username.trim() || typeof info.wrdvpnKey !== 'string' || typeof info.wrdvpnIV !== 'string') throw new CourseSelectError('ACADEMIC_LOGIN', 'WebProxy 门户会话未建立。');
      this.routing = { key: info.wrdvpnKey, iv: info.wrdvpnIV };
    }
    const handoff = await this.request(CAS + '/esc-sso/login?' + new URLSearchParams({ service: JW + '/dhu/casLogin' }));
    if (this.connectionMode === 'direct' && handoff.url.includes('/login/')) throw new CourseSelectError('ACADEMIC_VERIFICATION', '直连认证需要额外验证，请在学校官方入口完成后重试，或选择 WebProxy 登录。');
    await this.readStudentIdentity();
  }
  private async readStudentIdentity() {
    const student = await this.post('/dhu/studentui/initstudinfo', new URLSearchParams(), false, '/dhu/index');
    if (student?.success !== true) throw new CourseSelectError('ACADEMIC_LOGIN', '教务会话未建立，请重新登录。');
    const value = student.studBasis?.basisNo;
    this.academicStudentNo = typeof value === 'string' || typeof value === 'number' ? String(value).trim() || undefined : undefined;
  }
  async studentNumber(): Promise<string> {
    if (!this.academicStudentNo) await this.readStudentIdentity();
    if (!this.academicStudentNo) throw new CourseSelectError('ACADEMIC_FORMAT', '教务未返回实际学号，暂时无法查询课表或教学计划。');
    return this.academicStudentNo;
  }
  protected async post(path: string, fields: URLSearchParams, mutation = false, referrerPath?: string, headers?: Record<string, string>) {
    const response = await this.request(JW + path, { method: 'POST', body: fields,
      headers: { Origin: this.connectionMode === 'direct' ? JW : WEBPROXY, Referer: this.proxy(JW + (referrerPath ?? (path.includes('cancelSC') || path.includes('initSelCourses') ? '/dhu/selectcourse/toSSC' : '/dhu/selectcourse/toSCC'))), 'X-Requested-With': 'XMLHttpRequest', ...headers } }, !mutation);
    if (mutation && [301, 302, 303, 307, 308].includes(response.status)) throw new CourseSelectError('ACADEMIC_UNCERTAIN', '提交后返回跳转，结果尚未确认；请先查询已选课程。');
    const text = await response.text();
    if (/cas\.dhu\.edu\.cn|\/dhu\/casLogin|^\s*(?:<!doctype html|<html)/i.test(text)) throw new CourseSelectError('ACADEMIC_SESSION', '教务登录已过期，请重新登录。');
    try { return JSON.parse(text); } catch { throw new CourseSelectError(mutation ? 'ACADEMIC_UNCERTAIN' : 'ACADEMIC_FORMAT', mutation ? '提交结果无法识别，请先查询已选课程。' : '教务响应格式无法识别。'); }
  }
  async selected(): Promise<{ courses: SelectedCourse[]; termId: number | null; applications?: SelectedCourse[] }> {
    const data = await this.post('/dhu/selectcourse/initSelCourses', new URLSearchParams());
    return { courses: parseSelected(data), applications: parseApplications(data), termId: Number(data?.sct?.selectSemester?.id) || null };
  }
  async selectedSemester(studentCode: string, termId: number): Promise<SelectedCourse[]> {
    if (!/^\d{1,20}$/.test(studentCode) || !semesters.some(([id]) => id === termId)) throw new CourseSelectError('ACADEMIC_INPUT', '请提供有效学号和教务学期。');
    const data = await this.post('/dhu/StudentCourseTable/getData', new URLSearchParams({ studentCode, yearTermId: String(termId), yearTermName: semesterCode(termId) }), false, '/dhu/StudentCourseTable/toPage');
    try { return parseStudentCourseTable(data); }
    catch (error) { throw new CourseSelectError('ACADEMIC_FORMAT', error instanceof Error ? error.message : '学生课表无法读取。'); }
  }
  async teachingPlan(studNo: string, scSemester: string): Promise<TeachingPlan> {
    const semester = /^(\d{4})(\d{4})[as]$/.exec(scSemester);
    if (!/^\d{1,20}$/.test(studNo) || !semester || Number(semester[2]) !== Number(semester[1]) + 1)
      throw new CourseSelectError('ACADEMIC_INPUT', '请提供有效学号和学期代码（例如 20262027s），不能使用 termID 代替。');
    const data = await this.post('/dhu/selectcourse/initTSCourses',
      new URLSearchParams({ studNo, scSemester, type: 'selectCourse' }), false, '/dhu/selectcourse/toSH');
    try { return parseTeachingPlan(data); }
    catch (error) { throw new CourseSelectError('ACADEMIC_FORMAT', error instanceof Error ? error.message : '教学计划响应格式无效。'); }
  }
  async catalog(termId: number): Promise<Course[]> {
    const all: Course[] = []; let total = Infinity;
    for (let page = 1; all.length < total && page <= 200; page++) {
      const fields = new URLSearchParams({ sEcho: String(page), iColumns: '6', sColumns: '', iDisplayStart: String(all.length), iDisplayLength: '200', termId: String(termId), course: '', iSortCol_0: '0', sSortDir_0: 'asc', iSortingCols: '1' });
      ['kcmc', 'kcbh', 'xf', 'jxdg_url', 'jxrl_url', 'orgname'].forEach((name, i) => { fields.set(`mDataProp_${i}`, name); fields.set(`bSortable_${i}`, 'false'); });
      const data = await this.post('/dhu/PublicQuery/getSelectCourseTermList', fields);
      if (data.success !== true || !Array.isArray(data.aaData)) throw new CourseSelectError('ACADEMIC_FORMAT', '学期开课列表无法读取，已保留旧数据。');
      if (page === 1) { total = Number(data.iTotalDisplayRecords ?? data.iTotalRecords ?? data.aaData.length); if (!Number.isSafeInteger(total) || total < 0 || total > 40000) throw new CourseSelectError('ACADEMIC_FORMAT', '课程总数无效。'); }
      if (total === 0) {
        if (data.aaData.length) throw new CourseSelectError('ACADEMIC_FORMAT', '课程总数与返回记录不一致，已保留旧数据。');
        throw new CourseSelectError('ACADEMIC_EMPTY_CATALOG', `教务未返回${semesterName(termId)}（termID ${termId}）的开课目录，请核对学期或导入该学期课程快照，已保留原数据。`);
      }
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
    if (data?.success !== true || !Array.isArray(data.aaData)) throw new CourseSelectError('ACADEMIC_QUERY', selectionMessage(data) || '无法查询选课班级余量。');
    return data.aaData as Array<{ cttId: string | number; maxCnt: number; enrollCnt: number }>;
  }
  access(courseCode: string) { return this.post('/dhu/selectcourse/accessJudge', new URLSearchParams({ courseCode })); }
  select(cttId: string, captcha = '') { return this.post('/dhu/selectcourse/scSubmit', new URLSearchParams({ cttId, needMaterial: 'false', ...(captcha ? { capCode: captcha } : {}) }), true); }
  // Match the school's two tables: enrollCourses=1, selectedCourses=2.
  drop(courseCode: string, classNo: string) { return this.cancel(courseCode, classNo, '1'); }
  withdrawApplication(courseCode: string, classNo: string) { return this.cancel(courseCode, classNo, '2'); }
  private cancel(courseCode: string, classNo: string, cancelType: '1' | '2') { return this.post('/dhu/selectcourse/cancelSC', new URLSearchParams({ courseCode, classNo, cancelType }), true); }
  async captcha() { return (await this.request(JW + '/dhu/captcha/code?_=' + Date.now())).arrayBuffer(); }
}
