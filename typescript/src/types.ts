export interface Schedule { weeks: string; time: string; classroom: string }
export interface Section { cttId: string; classNo: string; courseCode: string; courseName: string; teacher: string; capacity: number; enrolled: number; applied: number; scope: string; campus: string; schedule: Schedule[] }
export interface Course { code: string; name: string; credit: string; department: string }
export interface SelectedCourse { courseCode: string; courseName: string; classNo: string; cttId: string; teacher: string; credit: string; schedule: Schedule[] }
export interface SavedTimetable { termId: number | null; checkedAt: number; anchorMonday: string | null; anchorWeek: number; courses: SelectedCourse[] }
export interface AccountView { id: string; username: string; signedIn: boolean; savedPassword: boolean; selected: SelectedCourse[]; timetable?: SavedTimetable }
export type TaskState = 'watching' | 'pending' | 'captcha' | 'done' | 'paused' | 'uncertain' | 'failed' | 'upgrade-ready';
export interface SelectionTask { id: string; accountId: string; section: Section; kind: 'select' | 'upgrade'; current?: SelectedCourse; dropConfirmed?: boolean; state: TaskState; interval: number; nextAt: number; message: string; attempts: number; updatedAt: number }
export interface CourseSelectView { accounts: AccountView[]; currentAccount: string; termId: number; courses: Course[]; sections: Record<string, Section[]>; tasks: SelectionTask[]; background: boolean }
export interface SecureStore { read(): Promise<unknown | undefined>; write(value: unknown): Promise<void> }
export interface Host { storage: SecureStore; fetch: typeof fetch; notify(value: { id: string; title: string; body: string; route: string }): Promise<void>; now?: () => number }
