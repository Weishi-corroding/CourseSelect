// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import CourseSelectPanel, { type CourseSelectPanelProps } from '../../typescript/src/CourseSelectPanel';
import type { CourseSelectView, SelectionTask, TaskState } from '../../typescript/src/types';

let root: Root | undefined;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; document.body.replaceChildren(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const section = { cttId: '101', classNo: '1', courseCode: 'C1', courseName: '测试课程', teacher: '教师', capacity: 30, enrolled: 20, applied: 0, scope: '', campus: '松江', schedule: [] };
const base: CourseSelectView = { accounts: [{ id: 'a', username: 'fixture', signedIn: true, savedPassword: true, selected: [] }], currentAccount: 'a', termId: 89, courses: [{ code: 'C1', name: '测试课程', credit: '2', department: '' }], sections: { C1: [section, { ...section, cttId: '102', classNo: '2' }] }, tasks: [], background: true };
function response(state: TaskState, message: string) {
  const task: SelectionTask = { id: 'submission', accountId: 'a', section, once: true, kind: 'select', state, interval: 1, nextAt: 0, message, attempts: 1, updatedAt: 1 };
  return { ...structuredClone(base), tasks: [task] };
}
async function render(select: () => Promise<CourseSelectView>, verify = () => Promise.resolve(response('done', '选课成功，已回读确认。'))) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const onError = vi.fn();
  let current = structuredClone(base);
  const request = vi.fn(async (path: string) => {
    if (path === '/select') { current = await select(); return current; }
    if (path === '/captcha') return { image: 'data:image/png;base64,AA==' };
    if (path === '/captcha-submit') { current = await verify(); return current; }
    return structuredClone(current);
  });
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(React.createElement(CourseSelectPanel, { request: request as CourseSelectPanelProps['request'], onError, platform: 'desktop' })));
  await act(async () => host.querySelector<HTMLButtonElement>('.cs-course-title')!.click());
  const card = host.querySelector<HTMLElement>('[data-section-id="101"]')!;
  await act(async () => card.querySelector<HTMLButtonElement>('.primary')!.click());
  return { host, card, onError };
}

it.each([['done', '选课成功，已回读确认。'], ['paused', '未开放选课任务！']] as const)('shows %s feedback only on the submitted teaching-class card', async (state, message) => {
  const { host, card, onError } = await render(async () => response(state, message));
  expect(card.querySelector('.cs-selection-feedback')?.textContent).toBe(message);
  expect(host.querySelector('[data-section-id="102"] .cs-selection-feedback')).toBeNull();
  expect(host.querySelector('.cs-notice')).toBeNull();
  expect(onError).not.toHaveBeenCalled();
  expect(card.querySelector('[role="' + (state === 'done' ? 'status' : 'alert') + '"]')).not.toBeNull();
});
it('keeps request failures out of the page-level error handler', async () => {
  const { host, card, onError } = await render(async () => { throw new Error('网络连接失败'); });
  expect(card.querySelector('[role="alert"]')?.textContent).toBe('网络连接失败');
  expect(host.querySelector('.cs-notice')).toBeNull();
  expect(onError).not.toHaveBeenCalled();
});
it('shows the CAPTCHA submission result on the original teaching-class card', async () => {
  const { host, card, onError } = await render(async () => response('captcha', '需要人工输入图片验证码。'));
  const input = host.querySelector<HTMLInputElement>('[aria-label="验证码"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'fixture');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('.cs-captcha button')].find(button => button.textContent === '确认提交')!.click());
  expect(host.querySelector('.cs-captcha')).toBeNull();
  expect(card.querySelector('.cs-selection-feedback')?.textContent).toBe('选课成功，已回读确认。');
  expect(host.querySelector('.cs-notice')).toBeNull();
  expect(onError).not.toHaveBeenCalled();
});
it.each(['success', 'rejected', 'network'] as const)('dismisses %s feedback after five seconds without reviving it on refresh', async kind => {
  vi.useFakeTimers();
  const { card } = await render(async () => {
    if (kind === 'network') throw new Error('网络失败');
    return response(kind === 'success' ? 'done' : 'paused', kind === 'success' ? '选课成功' : '未开放选课任务！');
  });
  await act(async () => { vi.advanceTimersByTime(4999); });
  expect(card.querySelector('.cs-selection-feedback')).not.toBeNull();
  await act(async () => { vi.advanceTimersByTime(1); });
  expect(card.querySelector('.cs-selection-feedback')).toBeNull();
  await act(async () => { vi.advanceTimersByTime(10000); });
  expect(card.querySelector('.cs-selection-feedback')).toBeNull();
});
it('restarts the five-second timer for a new submission on the same card', async () => {
  vi.useFakeTimers();
  const { card } = await render(async () => response('paused', '未开放选课任务！'));
  await act(async () => { vi.advanceTimersByTime(3000); });
  await act(async () => card.querySelector<HTMLButtonElement>('.primary')!.click());
  await act(async () => { vi.advanceTimersByTime(4999); });
  expect(card.querySelector('.cs-selection-feedback')).not.toBeNull();
  await act(async () => { vi.advanceTimersByTime(1); });
  expect(card.querySelector('.cs-selection-feedback')).toBeNull();
});
