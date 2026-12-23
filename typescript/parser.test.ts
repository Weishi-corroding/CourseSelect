import { describe, expect, it } from 'vitest';
import { parseSections, parseSelected, selectionMessage, selectionResult } from './src/parser';

describe('academic selection response messages', () => {
  it.each([
    [{ success: false, msg: ['未开放选课任务！'] }, '未开放选课任务！'],
    [{ msg: '  未开放选课任务！  ' }, '未开放选课任务！'],
    [{ message: ['选课未开放', '请稍后重试'] }, '选课未开放；请稍后重试'],
    [{ msg: [null, '', {}], message: '选课未开放' }, '选课未开放'],
    [{ msg: [['选课未开放'], '请稍后重试'] }, '选课未开放；请稍后重试'],
    [false, ''],
  ])('reads string and array messages from %j', (response, expected) => {
    expect(selectionMessage(response)).toBe(expected);
  });
  it('keeps CAPTCHA, duplicate selection and uncertain result handling for array messages', () => {
    expect(selectionResult({ success: false, msg: ['F'] })).toBe('captcha');
    expect(selectionResult({ success: false, msg: ['已经选了该课程'] })).toBe('already');
    expect(selectionResult({ success: false, msg: ['未开放选课任务！'] })).toBe('rejected');
    expect(selectionResult({ msg: ['未开放选课任务！'] })).toBe('uncertain');
  });
});

it('preserves selected course aliases, categories and display fields without credential fields', () => {
  const [course] = parseSelected({ enrollCourses: [{ crCode: 'C1', crName: '测试', courseId: 123, teacherName: '教师', classNum: 2, catetory: '必修', teachingClass: '教学班', remark: '<script>text</script>', password: 'never-expose', token: 'private-token' }] });
  expect(course).toMatchObject({ courseCode: 'C1', courseName: '测试', cttId: '123', teacher: '教师', classNo: '2', category: '必修', className: '教学班' });
  expect(course.details?.remark).toBe('<script>text</script>'); expect(JSON.stringify(course)).not.toContain('never-expose'); expect(JSON.stringify(course)).not.toContain('private-token');
});

const row = (id: string, classNo: string) => `<tr><td>C001</td><td>测试课程</td><td>学院</td><td>${id}</td><td>${classNo}</td><td>30</td><td>29</td><td>0</td><td>松江</td><td>教师</td><td><table><tr><td>1-16周</td><td>周一.1.2节</td><td>松1101</td></tr><tr><td>1-16周</td><td>周三.3.4节</td><td>松1102</td></tr></table></td></tr>`;
const rows = row('1001', '1') + row('1002', '2');

describe('course section HTML responses', () => {
  it.each([
    ['bare table rows', rows],
    ['table body fragment', `<tbody>${rows}</tbody>`],
    ['complete table', `<table><tr><th>课程</th></tr>${rows}</table>`],
    ['complete document', `<html><body><table>${rows}</table></body></html>`],
  ])('preserves all sections and nested schedules in %s', (_, html) => {
    const sections = parseSections(html, 'C001');
    expect(sections).toHaveLength(2);
    expect(sections.map(section => [section.cttId, section.classNo])).toEqual([['1001', '1'], ['1002', '2']]);
    expect(sections[0]).toMatchObject({
      courseCode: 'C001', courseName: '测试课程', teacher: '教师',
      capacity: 30, enrolled: 0, applied: 29, scope: '松江', campus: '松江',
      schedule: [
        { weeks: '1-16周', time: '周一.1.2节', classroom: '松1101' },
        { weeks: '1-16周', time: '周三.3.4节', classroom: '松1102' },
      ],
    });
  });

  it('reads admissions after applications in the public query HTML', () => {
    const html = row('294277', '1').replace('<td>30</td><td>29</td><td>0</td>', '<td>95</td><td>0</td><td>89</td>');
    expect(parseSections(html, 'C001')[0]).toMatchObject({ capacity: 95, applied: 0, enrolled: 89 });
  });

  it.each(['', '<tr><td colspan="11">暂无开课班级</td></tr>'])('keeps an empty response empty', html => {
    expect(parseSections(html, 'C001')).toEqual([]);
  });
});
