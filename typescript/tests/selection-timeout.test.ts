import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcademicClient, CourseSelectError, isRequestTimeout } from '../src/client';
import { CourseSelectManager } from '../src/manager';
import type { CourseSelectView } from '../src/types';

afterEach(() => vi.restoreAllMocks());

describe('selection request timeouts', () => {
  it.each([
    new DOMException('Timed out', 'TimeoutError'),
    new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }),
    new TypeError('fetch failed', { cause: { code: 'ETIMEDOUT' } }),
  ])('preserves timeout classification through the academic transport', async failure => {
    const client = new AcademicClient(async () => { throw failure; }, undefined, 'direct');
    await expect(client.select('101')).rejects.toMatchObject({ code: 'ACADEMIC_NETWORK', timedOut: true });
  });
  it('keeps a connection reset distinct from a timeout', async () => {
    const client = new AcademicClient(async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }); }, undefined, 'direct');
    await expect(client.select('101')).rejects.toMatchObject({ code: 'ACADEMIC_NETWORK', timedOut: false });
  });
  it('recognizes a selection response body that times out after the headers arrive', async () => {
    const body = new ReadableStream({ start(controller) {
      controller.error(new DOMException('Timed out while reading the body', 'TimeoutError'));
    } });
    const client = new AcademicClient(async () => new Response(body), undefined, 'direct');
    const failure = await client.select('101').catch(error => error);
    expect(failure).toBeInstanceOf(Error);
    expect(isRequestTimeout(failure)).toBe(true);
  });
  it.each(['headers', 'body'])('retries the portable monitor after the selection %s times out', async phase => {
    let time = 1000;
    vi.spyOn(AcademicClient.prototype, 'login').mockResolvedValue();
    vi.spyOn(AcademicClient.prototype, 'available').mockResolvedValue([{ cttId: '101', maxCnt: 30, enrollCnt: 20 }]);
    const select = vi.spyOn(AcademicClient.prototype, 'select').mockRejectedValueOnce(phase === 'headers'
      ? new CourseSelectError('ACADEMIC_NETWORK', '请求超时', true)
      : new TypeError('terminated', { cause: { code: 'UND_ERR_BODY_TIMEOUT' } })).mockResolvedValue({ success: false, msg: 'Full' });
    const manager = new CourseSelectManager({
      storage: { read: async () => undefined, write: async () => {} },
      fetch: async () => { throw new Error('Real HTTP forbidden'); }, notify: async () => {}, now: () => time,
    });
    await manager.dispatch('/login', { username: 'fictional', password: 'fixture' });
    // Use an actual bundled teaching class without querying the school.
    const view = await manager.dispatch<CourseSelectView>('/state');
    const section = Object.values(view.sections).flat()[0];
    vi.mocked(AcademicClient.prototype.available).mockResolvedValue([{ cttId: section.cttId, maxCnt: 30, enrollCnt: 20 }]);
    const planned = await manager.dispatch<CourseSelectView>('/plan', { cttId: section.cttId });
    await manager.dispatch('/start', { id: planned.tasks[0].id, confirm: true, interval: 5 });
    await manager.tick();
    expect((await manager.dispatch<CourseSelectView>('/state')).tasks[0].state).toBe('watching');
    time += 4999; await manager.tick(); expect(select).toHaveBeenCalledTimes(1);
    time += 1; await manager.tick(); expect(select).toHaveBeenCalledTimes(2);
  });
});
