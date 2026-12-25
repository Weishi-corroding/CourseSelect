// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import ExamList from '../../typescript/src/ExamList';
import ExamCalendar from '../../typescript/src/ExamCalendar';
import type { AccountView } from '../../typescript/src/types';

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function render(element: React.ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
  return host;
}

it('switches between list and calendar view for cached exams and persists view mode', async () => {
  const account: AccountView = {
    id: 'acc-1',
    username: 'student-1',
    signedIn: false,
    savedPassword: false,
    selected: [],
    exams: {
      '88': {
        termId: 88,
        checkedAt: 1_700_000_000_000,
        exams: [
          { date: '2027-01-08', time: '09:00–11:00', courseName: '数据结构', room: '松1101' },
        ],
      },
    },
  };
  const request = vi.fn();
  const host = await render(
    React.createElement(ExamList, {
      account,
      initialTermId: 88,
      disabled: false,
      request,
    }),
  );

  // Cached exam list is immediately visible even when signed out.
  expect(host.querySelector('table.cs-exams')?.textContent).toContain('数据结构');
  expect(request).not.toHaveBeenCalled();

  const calendarButton = [...host.querySelectorAll<HTMLButtonElement>('.cs-view-switch button')]
    .find(button => button.textContent === '日历')!;
  await act(async () => calendarButton.click());

  expect(calendarButton.getAttribute('aria-pressed')).toBe('true');
  expect(localStorage.getItem('course-select:exam-mode')).toBe('calendar');
  expect(host.querySelector('table.cs-exams')).toBeNull();
  const dayCell = host.querySelector<HTMLElement>('.cs-exam-day[data-date="2027-01-08"]')!;
  expect(dayCell).not.toBeNull();
  expect(dayCell.textContent).toContain('数据结构');
});

it('renders exams on calendar dates, shows full details on hover, switches months, and lists unplaced dates', async () => {
  const host = await render(
    React.createElement(ExamCalendar, {
      termId: 88,
      exams: [
        { date: '2027-01-08', time: '09:00–11:00', courseName: '数据结构', room: '松1101' },
        { date: '2027-01-08', time: '14:00–16:00', courseName: '计算机网络', room: '松2202' },
        { date: '2027-02-02', time: '09:00–11:00', courseName: '编译原理', room: '延安路301' },
        { date: '待定', time: '', courseName: '课程设计', room: '' },
      ],
    }),
  );

  // Starts on earliest exam month (2027-01) and renders both exams under 2027-01-08.
  const janDay = host.querySelector<HTMLElement>('.cs-exam-day[data-date="2027-01-08"]')!;
  expect(janDay).not.toBeNull();
  const wraps = [...janDay.querySelectorAll<HTMLElement>('.cs-exam-event-wrap')];
  expect(wraps).toHaveLength(2);
  expect(wraps[0].textContent).toContain('数据结构');
  expect(wraps[1].textContent).toContain('计算机网络');

  // Hovering an exam item reveals the tooltip with complete details.
  expect(host.querySelector('[role="tooltip"]')).toBeNull();
  await act(async () => {
    wraps[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  });
  const tooltip = host.querySelector<HTMLElement>('[role="tooltip"]')!;
  expect(tooltip).not.toBeNull();
  expect(tooltip.textContent).toContain('数据结构');
  expect(tooltip.textContent).toContain('2027-01-08（周五）');
  expect(tooltip.textContent).toContain('09:00–11:00');
  expect(tooltip.textContent).toContain('松1101');

  await act(async () => {
    wraps[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
  });
  expect(host.querySelector('[role="tooltip"]')).toBeNull();

  // Clicking reveals details below and Escape dismisses them.
  const button = wraps[0].querySelector<HTMLButtonElement>('.cs-exam-event')!;
  await act(async () => button.click());
  expect(host.querySelector('.cs-calendar-details')?.textContent).toContain('松1101');
  await act(async () => {
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(host.querySelector('.cs-calendar-details')).toBeNull();

  // Switching to next month shows February exam.
  const nextMonth = host.querySelector<HTMLButtonElement>('button[aria-label="下一月"]')!;
  await act(async () => nextMonth.click());
  const febDay = host.querySelector<HTMLElement>('.cs-exam-day[data-date="2027-02-02"]')!;
  expect(febDay).not.toBeNull();
  expect(febDay.textContent).toContain('编译原理');

  // Unparseable exam date is listed under unplaced section.
  const unplaced = host.querySelector('.cs-calendar-unplaced')!;
  expect(unplaced).not.toBeNull();
  expect(unplaced.textContent).toContain('课程设计');
});

it('lets users manually add and remove an exam even when signed out', async () => {
  const account: AccountView = {
    id: 'acc-2',
    username: 'student-2',
    signedIn: false,
    savedPassword: false,
    selected: [],
  };
  const request = vi.fn(async (path: string, body: Record<string, unknown>) => {
    if (path === '/exams/add') {
      return {
        accountId: account.id,
        termId: Number(body.termId),
        checkedAt: 1_700_000_010_000,
        exams: [{
          id: 'manual-1',
          manual: true,
          date: String(body.date),
          time: String(body.time),
          courseName: String(body.courseName),
          room: String(body.room),
        }],
      };
    }
    if (path === '/exams/remove') {
      return {
        accountId: account.id,
        termId: Number(body.termId),
        checkedAt: 1_700_000_020_000,
        exams: [],
      };
    }
    throw new Error(`Unexpected path: ${path}`);
  });
  const onResult = vi.fn();
  const host = await render(
    React.createElement(ExamList, {
      account,
      initialTermId: 88,
      disabled: false,
      request,
      onResult,
    }),
  );

  const openAdd = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '手动添加')!;
  expect(openAdd.disabled).toBe(false);
  await act(async () => openAdd.click());

  const setInput = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  await setInput('考试课程名称', '离散数学');
  await setInput('考试日期', '2027-01-15');
  await setInput('考试时间', '09:00–11:00');
  await setInput('考场', '松1302');

  const form = host.querySelector<HTMLFormElement>('form[aria-label="手动添加考试"]')!;
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

  expect(request).toHaveBeenCalledWith('/exams/add', {
    accountId: 'acc-2',
    termId: 88,
    courseName: '离散数学',
    date: '2027-01-15',
    time: '09:00–11:00',
    room: '松1302',
  });
  expect(onResult).toHaveBeenCalledTimes(1);
  expect(host.querySelector('table.cs-exams')?.textContent).toContain('离散数学');
  expect(host.querySelector('.cs-exam-manual-tag')?.textContent).toBe('手动');

  const removeButton = host.querySelector<HTMLButtonElement>('button[aria-label="删除手动考试 离散数学"]')!;
  await act(async () => removeButton.click());
  expect(request).toHaveBeenCalledWith('/exams/remove', { accountId: 'acc-2', termId: 88, id: 'manual-1' });
  expect(host.querySelector('table.cs-exams')).toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toContain('该学期暂无考试安排。');
});
