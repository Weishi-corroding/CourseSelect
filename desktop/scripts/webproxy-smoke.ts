// Read-only smoke check against an existing local Python probe session.
// No passwords, Cookie values, or student records are printed or written.
import { readFile, writeFile } from 'node:fs/promises';
import { CookieJar } from 'tough-cookie';
import { AcademicClient } from '../../typescript/src/client';
import { WEBPROXY } from '../../typescript/src/webproxy';
const directory = new URL('../../artifacts/webproxy/', import.meta.url);
const state = JSON.parse(await readFile(new URL('session.json', directory), 'utf8'));
const jar = new CookieJar();
for (const cookie of state.cookies) {
  if (cookie.domain.replace(/^\./, '') !== 'webproxy.dhu.edu.cn') throw new Error('Unexpected cookie domain');
  if (cookie.expires != null && cookie.expires * 1000 <= Date.now()) continue;
  jar.setCookieSync(`${cookie.name}=${cookie.value}; Domain=${cookie.domain}; Path=${cookie.path}; Secure`, WEBPROXY);
}
const targets = new Set<string>();
const client = new AcademicClient(async (input, init) => {
  const url = new URL(String(input));
  if (url.origin !== WEBPROXY) throw new Error('Request escaped WebProxy');
  targets.add(url.origin);
  return fetch(input, init);
}, jar.serializeSync());
try {
  const selected = await client.selected();
  const semester = 89;
  const timetable = await client.selectedSemester(state.username, semester);
  const result = { mode: 'live', transport: 'typescript-webproxy', readOnly: true,
    passed: true, targets: [...targets], selectionTermId: selected.termId,
    enrolledCount: selected.courses.length, timetableTermId: semester, timetableCount: timetable.length };
  await writeFile(new URL('typescript-result.json', directory), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} catch (error) {
  // Network errors may embed ticket URLs. Keep diagnostic output controlled.
  console.error('Read-only WebProxy smoke check failed:', error instanceof Error && 'code' in error ? String(error.code) : 'network or response error');
  process.exitCode = 1;
}
