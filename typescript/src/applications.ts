import type { ApplicationSnapshot, SelectedCourse } from './types';
import { CourseSelectError } from './client';
import { selectionResult } from './parser';

export type ApplicationDropLedger = Record<string, 'pending' | 'done'>;
interface ApplicationAccount { id: string; applications?: ApplicationSnapshot }
export const applicationId = (course: Pick<SelectedCourse, 'courseCode' | 'classNo'>) => `${course.courseCode}:${course.classNo}`;
const prefix = (account: ApplicationAccount) => `${account.id}:${account.applications?.termId ?? 'unknown'}:`;
const key = (account: ApplicationAccount, course: SelectedCourse) => prefix(account) + applicationId(course);

export function rememberApplications(account: ApplicationAccount, result: { termId: number | null; applications?: SelectedCourse[] }, now: number, ledger: ApplicationDropLedger) {
  if (result.applications === undefined) return;
  account.applications = { termId: result.termId, checkedAt: now, courses: structuredClone(result.applications) };
  const current = new Set(account.applications.courses.map(course => key(account, course)));
  for (const [id, status] of Object.entries(ledger)) if (status === 'pending' && id.startsWith(prefix(account)) && !current.has(id)) ledger[id] = 'done';
}

export function applicationView(account: ApplicationAccount, ledger: ApplicationDropLedger = {}) {
  if (!account.applications) return undefined;
  return { ...account.applications, pendingWithdrawals: account.applications.courses.filter(course => ledger[key(account, course)] === 'pending').map(applicationId) };
}

export async function withdrawApplication(account: ApplicationAccount, body: Record<string, unknown>, ledger: ApplicationDropLedger,
  io: { refresh(): Promise<void>; save(): Promise<void>; submit(code: string, classNo: string): Promise<unknown> }) {
  const fail = (message: string): never => { throw new CourseSelectError('ACADEMIC_INPUT', message); };
  if (body.confirm !== true) fail('请确认撤销这门课程的申请。');
  const courseCode = String(body.courseCode ?? ''), classNo = String(body.classNo ?? '');
  if (!courseCode || !classNo || courseCode.length > 32 || classNo.length > 16 || !Object.hasOwn(body, 'termId')) fail('请选择有效的已申请课程。');
  await io.refresh();
  if (!account.applications || body.termId !== account.applications.termId) fail('当前选课学期已变化，请刷新申请列表后重试。');
  const course = account.applications!.courses.find(course => course.courseCode === courseCode && course.classNo === classNo) ?? fail('该班级不在当前申请列表中。');
  const id = key(account, course);
  if (ledger[id] === 'pending') fail('该申请的退选结果待确认，请先刷新或到教务系统核对，不能重复提交。');
  ledger[id] = 'pending';
  await io.save();
  try {
    const result = selectionResult(await io.submit(courseCode, classNo));
    if (result === 'rejected' || result === 'captcha') { delete ledger[id]; throw new CourseSelectError('ACADEMIC_REJECTED', '教务未接受退选申请，请刷新列表后重试。'); }
    if (result !== 'accepted') throw new Error('Unconfirmed response');
    await io.refresh();
    if ((ledger[id] as 'pending' | 'done') !== 'done') throw new Error('Application still present');
  } catch (error) {
    if (error instanceof CourseSelectError && error.code === 'ACADEMIC_REJECTED') throw error;
    throw new CourseSelectError('ACADEMIC_UNCERTAIN', '退选申请结果尚未确认，请刷新申请列表或到教务系统核对；不会自动重发。');
  } finally { await io.save(); }
}
