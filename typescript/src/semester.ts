/** Official /dhu/common/semesterSS snapshot, verified 2026-12-05.
 * IDs are opaque: 88 follows 85, and 72 follows 27. Keep chronological order.
 */
export const semesters = [
  [89, '20262027s'], [88, '20262027a'],
  [85, '20252026s'], [84, '20252026a'],
  [83, '20242025s'], [82, '20242025a'],
  [81, '20232024s'], [80, '20232024a'],
  [79, '20222023s'], [78, '20222023a'],
  [77, '20212022s'], [76, '20212022a'],
  [75, '20202021s'], [74, '20202021a'],
  [73, '20192020s'], [72, '20192020a'],
  [27, '20182019s'], [26, '20182019a'],
  [71, '20172018s'], [70, '20172018a'],
  [67, '20162017s'], [66, '20162017a'],
  [65, '20152016s'], [64, '20152016a'],
  [32, '20142015s'], [31, '20142015a'],
  [29, '20132014s'], [25, '20132014a'],
  [45, '20122013s'], [44, '20122013a'],
  [43, '20112012s'], [42, '20112012a'],
  [41, '20102011s'], [40, '20102011a'],
  [39, '20092010s'], [38, '20092010a'],
  [37, '20082009s'], [36, '20082009a'],
  [57, '20072008s'], [56, '20072008a'],
  [55, '20062007s'], [54, '20062007a'],
  [53, '20052006s'], [52, '20052006a'],
  [51, '20042005s'], [50, '20042005a'],
  [49, '20032004s'], [48, '20032004a'],
  [47, '20022003s'], [46, '20022003a'],
  [61, '20012002s'], [60, '20012002a'],
  [59, '20002001s'], [58, '20002001a'],
] as const;

export function semesterName(termId: number): string {
  if (!Number.isInteger(termId) || termId < 1 || termId > 10000) return '未知学期';
  const code = semesters.find(([id]) => id === termId)?.[1];
  if (!code) return `学期 ${termId}`;
  return `${code.endsWith('s') ? code.slice(4, 8) : code.slice(0, 4)}${code.endsWith('s') ? '春' : '秋'}`;
}

export function semesterCode(termId: number): string {
  const code = semesters.find(([id]) => id === termId)?.[1];
  if (!code) throw new Error('学期编号不在教务学期表中，请选择有效学期。');
  return code;
}

export function adjacentSemester(termId: number, step: 1 | -1): number | undefined {
  const index = semesters.findIndex(([id]) => id === termId);
  // Let users leave an invalid ID saved by older versions without guessing its date.
  if (index < 0) return semesters[0][0];
  return semesters[index - step]?.[0];
}
