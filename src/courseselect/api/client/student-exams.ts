import { AcademicClient, CourseSelectError } from '../../../../typescript/src/client';
import { semesters } from '../../../../typescript/src/semester';
import type { StudentExam } from '../../../../typescript/src/types';

const columns = ['KSRQ', 'KSSJD', 'KCMC', 'KC'] as const;

function examText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

export class DesktopAcademicClient extends AcademicClient {
  async studentExams(termId: number): Promise<StudentExam[]> {
    const currentYerm = semesters.find(([id]) => id === termId)?.[1];
    if (!currentYerm) throw new CourseSelectError('ACADEMIC_INPUT', '请选择有效的考试学期。');

    const studentCode = await this.studentNumber();
    if (!/^\d{1,20}$/.test(studentCode))
      throw new CourseSelectError('ACADEMIC_FORMAT', '教务返回的学号格式无效，无法查询考试列表。');

    const fields = new URLSearchParams({
      sEcho: '1', iColumns: String(columns.length), sColumns: '',
      iDisplayStart: '0', iDisplayLength: '-1',
    });
    columns.forEach((column, index) => fields.set(`mDataProp_${index}`, column));
    fields.set('iSortCol_0', '0');
    fields.set('sSortDir_0', 'asc');
    fields.set('iSortingCols', '1');
    columns.forEach((_, index) => fields.set(`bSortable_${index}`, 'false'));
    fields.set('studentCode', studentCode);
    fields.set('currentYerm', currentYerm);

    const data = await this.post('/dhu/StudentExamQuery/getStudentExam', fields, false,
      '/dhu/StudentExamQuery/toPage', { Accept: 'application/json, text/javascript, */*; q=0.01' });
    if (data?.success === false || data?.success === 'false' || data?.error || data?.sError || !Array.isArray(data?.aaData))
      throw new CourseSelectError('ACADEMIC_FORMAT', '教务考试列表响应格式无法识别。');

    return data.aaData.map((row: Partial<Record<typeof columns[number], unknown>> | null) => {
      const exam = { date: examText(row?.KSRQ), time: examText(row?.KSSJD), courseName: examText(row?.KCMC), room: examText(row?.KC) };
      if (!Object.values(exam).some(Boolean))
        throw new CourseSelectError('ACADEMIC_FORMAT', '教务考试列表包含无法识别的记录。');
      return exam;
    });
  }
}
