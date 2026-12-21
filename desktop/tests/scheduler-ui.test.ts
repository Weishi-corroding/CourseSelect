// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import SmartScheduler, { type SmartSchedulerProps } from '../../typescript/src/SmartScheduler';
import type { Section } from '../../typescript/src/types';

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined; document.body.replaceChildren(); vi.unstubAllGlobals();
});
const section = (code: string, day: string): Section => ({ courseCode: code, courseName: `课程${code}`, cttId: code, classNo: '1', teacher: '测试教师', capacity: 10, enrolled: 0, applied: 0, scope: '', campus: '松江', schedule: [{ time: `周${day}.3.4节`, weeks: '1-16周', classroom: '教室' }] });
const a = section('a', '一'), b = section('b', '二');
const props: SmartSchedulerProps = { termId: 89, courses: [a,b].map(value => ({ code: value.courseCode, name: value.courseName, credit: '2', department: '' })), sections: { a: [a], b: [b] } };
async function render(value: SmartSchedulerProps) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(React.createElement(SmartScheduler, value)));
  return host;
}
async function click(host: HTMLElement, text: string) {
  const button = [...host.querySelectorAll('button')].find(value => value.textContent === text);
  expect(button, text).toBeDefined(); await act(async () => button!.click());
}
async function generate(host: HTMLElement) {
  await act(async () => [...host.querySelectorAll<HTMLInputElement>('.cs-scheduler-courses input')].forEach(value => value.click()));
  await click(host, '生成课表方案');
}

it('generates a complete plan and lazily previews it with fixed courses', async () => {
  const fixed = { ...section('fixed', '三'), credit: '2' };
  const host = await render({ ...props, fixedCourses: [fixed] });
  await generate(host);
  expect(host.querySelectorAll('.cs-scheduler-plan')).toHaveLength(1);
  expect(host.querySelectorAll('.cs-scheduler-plan li')).toHaveLength(2);
  expect(host.querySelector('.cs-calendar')).toBeNull();
  await click(host, '展开课表预览');
  expect(host.querySelectorAll('.cs-calendar-card')).toHaveLength(3);
  await click(host, '收起课表');
  expect(host.querySelectorAll('.cs-calendar-card')).toHaveLength(0);
});
it('invalidates old plans when preferences or cached classes change', async () => {
  const host = await render(props); await generate(host);
  await act(async () => host.querySelector<HTMLInputElement>('.cs-scheduler-preferences input')!.click());
  expect(host.textContent).toContain('请重新生成方案'); expect(host.querySelectorAll('.cs-scheduler-plan')).toHaveLength(0);
  await click(host, '生成课表方案');
  expect(host.querySelectorAll('.cs-scheduler-plan')).toHaveLength(1);
  await act(async () => root!.render(React.createElement(SmartScheduler, { ...props, sections: { ...props.sections, a: [{ ...a, enrolled: 1 }] } })));
  expect(host.textContent).toContain('请重新生成方案'); expect(host.querySelectorAll('.cs-scheduler-plan')).toHaveLength(0);
});
it('reports callback failures and prevents duplicate whole-plan additions', async () => {
  let reject: (error: Error) => void = () => {};
  const onAddPlan = vi.fn((_sections: Section[]) => new Promise<void>((_, rejectPromise) => { reject = rejectPromise; }));
  const host = await render({ ...props, onAddPlan }); await generate(host);
  const button = [...host.querySelectorAll('button')].find(value => value.textContent === '整套加入待选')!;
  await act(async () => { button.click(); button.click(); });
  expect(onAddPlan).toHaveBeenCalledTimes(1); expect(onAddPlan.mock.calls[0]?.[0]).toEqual([a,b]);
  await act(async () => reject(new Error('部分加入失败，请核对待选列表')));
  expect(host.textContent).toContain('部分加入失败，请核对待选列表'); expect(host.textContent).not.toContain('方案已加入待选。');
});
