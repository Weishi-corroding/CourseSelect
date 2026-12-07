import { it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer, request } from 'node:http';
import { createBackend } from '../server/app';

it('requires the CAS gateway and persists separate users with separate CSRF tokens', async () => {
  const root = await mkdtemp(join(tmpdir(), 'course-cas-'));
  await mkdir(join(root, 'dist'));
  await writeFile(join(root, 'dist/index.html'), '<html>fixture</html>');
  await writeFile(join(root, 'dist/workbench.json'), JSON.stringify({ architecture: 'http', version: 1 }));
  let allowed = true, unavailable = false;
  const policy = createServer((req,res) => { res.setHeader('content-type','application/json');res.statusCode=unavailable?503:200;res.end(JSON.stringify({allowed:!unavailable&&allowed&&req.headers['x-course-gateway']==='a'.repeat(64)})); });
  await new Promise<void>(r=>policy.listen(0,'127.0.0.1',r));
  const policyUrl=`http://127.0.0.1:${(policy.address() as {port:number}).port}/internal/cas/access`;
  const options = { root, directory: join(root, 'state'), port: 0, publicOrigin: 'https://course.wishsite.test', gatewayKey: 'a'.repeat(64),policyUrl };
  let service = await createBackend(options), url = await service.listen();
  const call = (path: string, user = '', body?: object, token = '', extra = {}) => new Promise<Response>((resolve, reject) => {
    const req = request(url + path, {
    method: body ? 'POST' : 'GET', headers: { host: 'course.wishsite.test',
      'x-course-gateway': options.gatewayKey, 'x-course-owner':createHash('sha256').update('wishsite\0'+user).digest('hex'), 'x-course-principal': Buffer.from(user).toString('base64url'),
      ...(body ? { origin: options.publicOrigin, 'content-type': 'application/json', 'x-csrf-token': token } : {}), ...extra },
    }, res => {
      const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('error', reject);
      res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })));
    }); req.on('error', reject); req.end(body ? JSON.stringify(body) : undefined);
  });
  try {
    expect((await call('/api/health')).status).toBe(200);
    expect((await call('/api/state')).status).toBe(401);
    expect((await call('/', 'alice', undefined, '', { 'x-course-gateway': 'b'.repeat(64) })).status).toBe(401);
    expect((await call('/', 'alice', undefined, '', { host: 'evil.test' })).status).toBe(403);
    const a = await (await call('/api/bootstrap', 'alice')).json(), b = await (await call('/api/bootstrap', 'bob')).json();
    expect(a.csrf).not.toBe(b.csrf);
    expect((await call('/api/desktop/account-save', 'alice', { username: 'fixture-student', password: 'fixture-only', name: 'Alice account' }, b.csrf)).status).toBe(403);
    expect((await call('/api/desktop/account-save', 'alice', { username: 'fixture-student', password: 'fixture-only', name: 'Alice account' }, a.csrf)).status).toBe(200);
    expect((await call('/api/desktop/account-save', 'alice', {}, a.csrf, { origin: 'https://evil.test' })).status).toBe(403);
    const privateState = await (await call('/api/state', 'alice')).json();
    expect(privateState.accounts).toHaveLength(1);
    expect(JSON.stringify(privateState)).not.toContain('fixture-only');
    expect((await (await call('/api/state', 'bob')).json()).accounts).toHaveLength(0);
    expect(await readdir(join(options.directory, 'users'))).toHaveLength(1);
    allowed=false;expect((await call('/api/state','alice')).status).toBe(403);
    allowed=true;unavailable=true;expect((await call('/api/state','alice')).status).toBe(403);
    unavailable=false;expect((await call('/api/state','alice',undefined,'',{'x-course-owner':'forged'})).status).toBe(401);
    await service.close();
    service = await createBackend(options); url = await service.listen();
    expect((await (await call('/api/state', 'alice')).json()).accounts).toHaveLength(1);
    expect((await (await call('/api/state', 'bob')).json()).accounts).toHaveLength(0);
  } finally { await service.close();policy.closeAllConnections();await new Promise<void>(r=>policy.close(()=>r())); await rm(root, { recursive: true, force: true }); }
});
