export interface Schedule { weeks: string; time: string; classroom: string }
export interface Section { cttId: string; classNo: string; courseCode: string; courseName: string; teacher: string; capacity: number; enrolled: number; applied: number; scope: string; campus: string; schedule: Schedule[] }
export interface Course { code: string; name: string; credit: string; department: string }
export interface SelectedCourse { courseCode: string; courseName: string; classNo: string; cttId: string; teacher: string; credit: string; schedule: Schedule[]; category?: string; className?: string; details?: Record<string, string> }
export interface ApplicationSnapshot { termId: number | null; checkedAt: number; courses: SelectedCourse[]; pendingWithdrawals?: string[] }
export interface SavedTimetable { termId: number | null; checkedAt: number; anchorMonday: string | null; anchorWeek: number; courses: SelectedCourse[]; source?: 'selection' | 'student-table' }
export interface SelectedSemesterView { accountId: string; termId: number; timetable: SavedTimetable; cached: boolean; readOnly: boolean; catalogMatch?: { matched: number; ambiguous: number; unmatched: number; warning?: string } }
export interface StudentExam { date: string; time: string; courseName: string; room: string; id?: string; manual?: boolean }
export interface SavedExamList { termId: number; checkedAt: number; exams: StudentExam[] }
export interface ExamListResult extends SavedExamList { accountId: string }
export interface LoginChallenge { method: 'workwechat'; expiresAt: number; resendAt: number; sent: boolean }
export type ConnectionMode = 'direct' | 'webproxy';
export interface AccountView { id: string; username: string; connectionMode?: ConnectionMode; signedIn: boolean; savedPassword: boolean; selected: SelectedCourse[]; applications?: ApplicationSnapshot; timetable?: SavedTimetable; exams?: Record<string, SavedExamList>; loginChallenge?: LoginChallenge }
export type TaskState = 'watching' | 'pending' | 'captcha' | 'done' | 'paused' | 'uncertain' | 'failed' | 'upgrade-ready';
export interface SelectionTask { once?: boolean; id: string; accountId: string; section: Section; kind: 'select' | 'upgrade'; current?: SelectedCourse; dropConfirmed?: boolean; state: TaskState; interval: number; nextAt: number; message: string; attempts: number; updatedAt: number }
export interface CourseSelectView { features?: { mode?: 'client' | 'server'; directLogin?: boolean; vpn?: boolean; minInterval?: number }; accounts: AccountView[]; currentAccount: string; termId: number; catalogInfo?: { termId: number; termName: string; recordedAt: string }; courses: Course[]; sections: Record<string, Section[]>; tasks: SelectionTask[]; background: boolean }
export interface SecureStore { read(): Promise<unknown | undefined>; write(value: unknown): Promise<void> }
export interface Host { storage: SecureStore; fetch: typeof fetch; notify(value: { id: string; title: string; body: string; route: string }): Promise<void>; now?: () => number }
