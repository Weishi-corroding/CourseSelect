import type { CSSProperties } from "react";
export type IconName =
  | "catalog"
  | "tasks"
  | "settings"
  | "logs"
  | "sun"
  | "moon"
  | "stop"
  | "chevron"
  | "arrow"
  | "user"
  | "menu"
  | "close";
const paths: Record<IconName, string[]> = {
  catalog: ["M4 5h6v6H4zM14 5h6v6h-6zM4 15h6v5H4zM14 15h6v5h-6z"],
  tasks: ["M4 7h4m4 0h8M4 12h4m4 0h8M4 17h4m4 0h8"],
  settings: ["M4 7h9m4 0h3M4 17h3m4 0h9", "M13 4v6M7 14v6"],
  logs: ["M6 3h9l4 4v14H6z", "M14 3v5h5M9 12h7M9 16h5"],
  sun: [
    "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8",
    "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  ],
  moon: ["M20 14a8.5 8.5 0 0 1-10-10A8.5 8.5 0 1 0 20 14Z"],
  stop: ["M7 7h10v10H7z"],
  chevron: ["m9 5 7 7-7 7"],
  arrow: ["M5 12h14m-5-5 5 5-5 5"],
  user: ["M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M5 21v-2a7 7 0 0 1 14 0v2"],
  menu: ["M4 6h16M4 12h16M4 18h16"],
  close: ["m6 6 12 12M6 18 18 6"],
};
export default function Icon({
  name,
  size = 20,
  style,
}: {
  name: IconName;
  size?: number;
  style?: CSSProperties;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={style}
    >
      {paths[name].map((path, i) => (
        <path d={path} key={i} />
      ))}
    </svg>
  );
}
