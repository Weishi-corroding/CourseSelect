// Shapes ported from CourseSelect source/tests; every account and course is fictional.
const { createServer } = require('http');
const { generateKeyPairSync, privateDecrypt, constants, createCipheriv } = require('crypto');
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const teachingPlan = require('./teaching-plan.json');
const studentTable = require('./student-table.json');
const read = async (key, fallback) => (await pm.state.get(`academic.${key}`)) ?? fallback;
const write = (key, value) => pm.state.set(`academic.${key}`, value);
const initial = () => [{ courseCode: 'C001', courseName: '虚构课程', classNo: 1, jxbdm: '1001', teachName: '测试教师', credit: 2, useWeek1: '1-16周', classTime1: '周一.1.2节', classRoom1: '松1101' }];
const initialApplications = () => [{ ...initial()[0], courseCode: 'C002', courseName: '虚构申请课程', classNo: 3, jxbdm: '1003', teachName: '申请教师' }];
const routing = 'DjPa!@#202211DhU';
const proxy = host => {
 const c = createCipheriv('aes-128-cfb', Buffer.from(routing), Buffer.from(routing));
 return '/https/' + Buffer.from(routing).toString('hex') + Buffer.concat([c.update(host), c.final()]).toString('hex');
};
const casPrefix = proxy('cas.dhu.edu.cn'), jwPrefix = proxy('jwgl.dhu.edu.cn');
createServer(async (req, res) => {
 const url = new URL(req.url, 'http://localhost');
 const wirePath = url.pathname;
 if (url.pathname.startsWith(casPrefix + '/')) url.pathname = url.pathname.slice(casPrefix.length);
 else if (url.pathname.startsWith(jwPrefix + '/')) url.pathname = url.pathname.slice(jwPrefix.length);
 const reply = (status, value, type = 'application/json') => { res.writeHead(status, { 'Content-Type': type }); res.end(typeof value === 'string' ? value : JSON.stringify(value)); };
 let body = req.body;
 if (typeof body === 'string' || Buffer.isBuffer(body)) { try { body = JSON.parse(String(body)); } catch { body = Object.fromEntries(new URLSearchParams(String(body))); } }
 body ||= {};
 if (url.pathname === '/__control') {
   if (body.reset) { await write('calls', {}); await write('selected', initial()); await write('applications', initialApplications()); await write('mode', 'normal'); await write('lastPlan', null); await write('lastStudentTable', null); await write('lastSubmit', null); await write('lastCancel', null); await write('username', '202500001'); await write('authenticated', true); await write('mfaVerified', false); await write('codeSent', false); }
   if (body.mode) await write('mode', body.mode);
   return reply(200, { contract: 'dhu-academic-contract', calls: await read('calls', {}), selected: await read('selected', initial()), applications: await read('applications', initialApplications()), lastPlan: await read('lastPlan', null), lastStudentTable: await read('lastStudentTable', null), lastSubmit: await read('lastSubmit', null), lastCancel: await read('lastCancel', null) });
 }
 const calls = await read('calls', {}); calls[url.pathname] = (calls[url.pathname] || 0) + 1; await write('calls', calls);
 const mode = await read('mode', 'normal');
 const redirect = location => { res.setHeader('Location', location); return reply(302, ''); };
 const ticket = () => res.setHeader('Set-Cookie', 'wengine_vpn_ticketwebproxy_dhu_edu_cn=fixture-vpn-session; Path=/; HttpOnly; Secure');
 if (url.pathname === '/login') {
   if (url.searchParams.get('cas_login') === 'true') return redirect('/token-login?token=fixture-only');
   ticket(); return redirect(casPrefix + '/identity/login');
 }
 if (url.pathname === '/identity/login' || url.pathname === '/login/mfaLogin.html') return reply(200, '<html>Fictional school login</html>', 'text/html');
 if (url.pathname === '/token-login') { await write('authenticated', true); ticket(); return redirect('/'); }
 if (url.pathname === '/') return reply(200, '<html>Fictional VPN portal</html>', 'text/html');
 if (url.pathname === '/user/info') {
   if (!(await read('authenticated', false)) || !req.headers.cookie?.includes('fixture-vpn-session')) return reply(401, { success: false });
   return reply(200, { username: mode === 'wrong-portal-account' ? 'different-fixture-account' : String(await read('username', '')), wrdvpnKey: routing, wrdvpnIV: routing });
 }
 if (url.pathname === '/esc-sso/authn/policy') return reply(200, { code: '0', data: { param: { publicKey, publicKeyId: 'fixture-key' } } });
 if (url.pathname === '/esc-sso/authn/policy/enhance') return reply(200, { code: '0', data: { config: { mfaAuth: { auths: [{ type: 'webWorkWechatMsgAuth' }], app: { appId: 'fixture-app', appUrl: encodeURIComponent('https://cas.dhu.edu.cn/esc-sso/login?service=https%3A%2F%2Fwebproxy.dhu.edu.cn%3A443') } } } } });
 if (url.pathname === '/esc-sso/message/code') {
   if (body.type !== 'workwechat' || body.username !== String(await read('username', ''))) return reply(422, { code: 'FIXTURE_CHANNEL' });
   await write('codeSent', true); return reply(200, { code: '0', data: { resend: 30 } });
 }
 if (url.pathname === '/esc-sso/app/enhance/login') {
   if (!await read('codeSent', false) || body.authType !== 'webWorkWechatMsgAuth' || body.dataField?.msgCode !== '123456' || body.dataField?.password !== '' || body.dataField?.username !== String(await read('username', ''))) return reply(200, { code: 'IAM037001' });
   await write('mfaVerified', true); return reply(200, { code: '0', data: { redirect: encodeURIComponent('https://cas.dhu.edu.cn/esc-sso/login?service=https%3A%2F%2Fwebproxy.dhu.edu.cn%3A443') } });
 }
 if (url.pathname === '/esc-sso/authn/login') {
   try {
     const raw = privateDecrypt({ key: pair.privateKey, padding: constants.RSA_NO_PADDING }, Buffer.from(body.dataField.password, 'base64'));
     const password = raw.subarray(raw.indexOf(0, 2) + 1).toString('utf8');
     if (body.authType !== 'webLocalAuth' || body.extendField?.app !== 'webproxy443' || !['fixture-student', '202500001'].includes(body.dataField.username) || password !== 'fixture-password') return reply(200, { success: false, code: 'IAM031006' });
     await write('username', body.dataField.username); await write('authenticated', false); await write('mfaVerified', false); await write('codeSent', false);
     ticket(); return reply(200, { code: '0', data: { redirect: '/esc-sso/login?app=webproxy443' } });
   } catch { return reply(400, { success: false }); }
 }
 if (url.pathname === '/esc-sso/login') {
   if (mode === 'external-redirect') return redirect('https://evil.test/ticket');
   if (url.searchParams.get('service')?.startsWith('https://jwgl.dhu.edu.cn')) return redirect(jwPrefix + '/dhu/casLogin?ticket=fixture-only');
   if (mode === 'mfa' && !await read('mfaVerified', false)) return redirect(casPrefix + '/login/mfaLogin.html');
   return redirect('/login?cas_login=true');
 }
 if (url.pathname === '/dhu/casLogin') {
   return reply(200, '<html>Academic CAS handoff complete</html>', 'text/html');
 }
 if (!wirePath.startsWith(jwPrefix + '/') || !String(req.headers.cookie).includes('fixture-vpn-session') || mode === 'expired') return reply(200, '<html>https://cas.dhu.edu.cn/esc-sso/login</html>', 'text/html');
 if (mode === 'mfa-session-once') { await write('mode', 'mfa'); return reply(200, '<html>WebProxy login required</html>', 'text/html'); }
 if (url.pathname === '/dhu/studentui/initstudinfo') return reply(200, { success: true, studBasis: { basisNo: await read('username', '') } });
 if (url.pathname === '/dhu/StudentCourseTable/getData') {
   await write('lastStudentTable', { method: req.method, body, headers: { referer: req.headers.referer, origin: req.headers.origin, cookie: req.headers.cookie } });
   if (req.method !== 'POST') return reply(405, { success: false });
   const semesters = { 85: '20252026s', 88: '20262027a', 89: '20262027s' };
   if (body.studentCode !== '202500001' || semesters[body.yearTermId] !== body.yearTermName) return reply(422, { success: false });
   if (mode === 'student-table-error') return reply(503, { success: false });
   if (mode === 'student-table-invalid') return reply(200, { success: true, list: [], content: '<table></table>' });
   return reply(200, studentTable);
 }
 if (url.pathname === '/dhu/selectcourse/initTSCourses') {
   await write('lastPlan', { method: req.method, body, headers: { cookie: req.headers.cookie, referer: req.headers.referer, origin: req.headers.origin, contentType: req.headers['content-type'], xhr: req.headers['x-requested-with'] } });
   if (req.method !== 'POST') return reply(405, { success: false });
   if (body.studNo !== '202500001' || body.scSemester !== '20262027s' || body.type !== 'selectCourse') return reply(422, { success: false });
   if (mode === 'plan-session-once') { await write('mode', 'normal'); return reply(200, '<html>https://cas.dhu.edu.cn/esc-sso/login</html>', 'text/html'); }
   if (mode === 'plan-http-error') return reply(503, { success: false });
   if (mode === 'plan-invalid-json') return reply(200, 'not json', 'text/plain');
   if (mode === 'plan-rejected') return reply(200, { success: false, message: 'fixture rejection' });
   if (mode === 'plan-invalid-shape') return reply(200, { success: true, tsCourses: {} });
   return reply(200, teachingPlan);
 }
 if (url.pathname === '/dhu/selectcourse/initSelCourses') return reply(200, { success: true,
   ...(mode === 'applications-missing' ? {} : { selectedCourses: await read('applications', initialApplications()) }),
   enrollCourses: mode === 'enrollment-empty' ? [] : await read('selected', initial()), sct: { selectSemester: { id: 88 } } });
 if (url.pathname === '/dhu/PublicQuery/getSelectCourseTermList') {
   const start = Number(body.iDisplayStart || 0), rows = [1, 2, 3].slice(start, start + 2).map(i => ({ kcbh: `C00${i}`, kcmc: `虚构课程${i}`, xf: 2, orgname: '虚构学院' }));
   return reply(200, { success: true, iTotalDisplayRecords: 3, aaData: mode === 'empty-page' && start > 0 ? [] : rows });
 }
 if (url.pathname === '/dhu/PublicQuery/getCourseTimeTableInfo') return reply(200, { success: true, content: `<table><tr><th>课程</th></tr><tr><td>${body.kcbh}</td><td>虚构课程</td><td>学院</td><td>1002</td><td>2</td><td>2</td><td>${mode === 'full' ? 2 : 1}</td><td>0</td><td>松江校区</td><td>测试教师</td><td><table><tr><td>1-16周</td><td>周一.1.2节</td><td>松1102</td></tr></table></td></tr></table>` });
 if (url.pathname === '/dhu/selectcourse/initACC') return reply(200, { success: true, aaData: [{ cttId: 1002, maxCnt: 2, enrollCnt: mode === 'full' ? 2 : 1 }] });
 if (url.pathname === '/dhu/selectcourse/accessJudge') return reply(200, { success: true });
 if (url.pathname === '/dhu/selectcourse/scSubmit') {
   await write('lastSubmit', body);
   if (mode === 'slow-select') await new Promise(resolve => setTimeout(resolve, 400));
   if (mode === 'accepted-unconfirmed') return reply(200, { success: true });
   if (mode === 'application-submit') { const applications = await read('applications', initialApplications()); applications.push({ ...initial()[0], jxbdm: body.cttId, classNo: 2 }); await write('applications', applications); return reply(200, { success: true }); }
   if (mode === 'captcha' && body.capCode !== 'fixture') return reply(200, { success: false, msg: 'F' });
   if (mode === 'false-with-true') return reply(200, { success: false, msg: 'not true' });
   if (mode === 'full') return reply(200, { success: false, msg: 'Full' });
   if (mode === 'unknown') return reply(503, 'unknown', 'text/plain');
   const selected = await read('selected', initial());
   if (!selected.some(c => String(c.jxbdm) === '1002')) selected.push({ ...initial()[0], jxbdm: '1002', classNo: 2 });
   await write('selected', selected); return reply(200, { success: true });
 }
 if (url.pathname === '/dhu/captcha/code') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=', 'base64')); }
 if (url.pathname === '/dhu/selectcourse/cancelSC') {
   await write('lastCancel', body);
   if (body.cancelType === '2') {
     if (mode === 'application-drop-rejected') return reply(200, { success: false });
     if (mode === 'application-drop-unconfirmed') return reply(200, { success: true });
     if (mode === 'application-drop-unknown') return reply(503, 'unknown', 'text/plain');
     if (mode === 'application-drop-slow') await new Promise(resolve => setTimeout(resolve, 400));
     const applications = await read('applications', initialApplications());
     await write('applications', applications.filter(c => !(c.courseCode === body.courseCode && String(c.classNo) === String(body.classNo))));
     if (mode === 'application-drop-lost-response') return reply(503, 'unknown', 'text/plain');
     return reply(200, { success: true });
   }
   if (body.cancelType !== '1') return reply(422, { success: false });
   if (mode === 'drop-unknown') return reply(503, 'unknown', 'text/plain');
   if (mode === 'drop-unconfirmed') return reply(200, { success: true });
   const selected = await read('selected', initial()); await write('selected', selected.filter(c => !(c.courseCode === body.courseCode && String(c.classNo) === String(body.classNo)))); return reply(200, { success: true });
 }
 return reply(501, { error: 'Not modeled in this contract fixture' });
}).listen(process.env.PORT || 4904);
