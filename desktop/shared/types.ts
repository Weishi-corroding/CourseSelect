import type {
  CourseSelectView,
  Section,
  SelectionTask,
} from "../../typescript/src/types";
import type { TeachingPlan } from "../../typescript/src/teaching-plan";
export interface TeachingPlanResult {
  accountId: string;
  studentNo: string;
  scSemester: string;
  checkedAt: number;
  data: TeachingPlan;
}
export type Mode = "direct" | "pickup" | "upgrade" | "drop";
export interface DesktopTask extends SelectionTask {
  checks?: number;
  lastRoundAt?: number;
  pickupAfter?: string;
  once?: boolean;
  mode: Mode;
  candidates: Section[];
  scheduledAt?: number;
  prerequisites: string[];
  stopRequested?: boolean;
  groupedInto?: string;
  failures: number;
}
export interface Log {
  id: number;
  at: number;
  level: "info" | "error" | "success";
  message: string;
}
export interface RuntimeFeatureFlags {
  mode: "client" | "server";
  directLogin: boolean;
  vpn: boolean;
  minInterval: number;
}
export interface DesktopView extends CourseSelectView {
  features?: RuntimeFeatureFlags;
  vpn?: VpnView;
  catalogInfo: { termId: number; termName: string; recordedAt: string };
  tasks: DesktopTask[];
  people: {
    id: string;
    name: string;
    username: string;
    savedPassword: boolean;
    signedIn: boolean;
    connectionMode?: import("../../typescript/src/types").ConnectionMode;
  }[];
  settings: {
    interval: number;
    pickupInterval: number;
    theme: "dark" | "light";
    pushConfigured: boolean;
  };
  logs: Log[];
  running: number;
  fetchProgress: {
    running: boolean;
    current: number;
    total: number;
    message: string;
  };
}
export interface VpnView {
  status: "idle" | "connecting" | "verification" | "connected" | "failed";
  host: string;
  routing: boolean;
  accountId?: string;
  expiresAt?: number;
  error?: string;
}
export interface Notice {
  id: number;
  title: string;
  body: string;
}
