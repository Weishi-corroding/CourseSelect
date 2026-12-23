import type { SavedTimetable } from "./types";

export interface SelectionHistory {
  timetable?: SavedTimetable;
  selectedSemesters?: Record<string, SavedTimetable>;
}
export function savedSelection(account: SelectionHistory, termId: number) {
  return (
    account.selectedSemesters?.[String(termId)] ??
    (account.timetable?.termId === termId ? account.timetable : undefined)
  );
}
export function rememberSelection(
  account: SelectionHistory,
  snapshot: SavedTimetable,
) {
  if (snapshot.termId === null) return;
  if (
    !Number.isInteger(snapshot.termId) ||
    snapshot.termId < 1 ||
    snapshot.termId > 10000
  )
    throw new Error("已选课程学期无效。");
  (account.selectedSemesters ??= {})[String(snapshot.termId)] = snapshot;
}
