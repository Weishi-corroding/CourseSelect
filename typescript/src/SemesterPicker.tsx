import { adjacentSemester, semesterName } from "./semester";

export default function SemesterPicker({
  termId,
  disabled,
  label,
  onChange,
}: {
  termId: number;
  disabled: boolean;
  label: string;
  onChange(termId: number): void;
}) {
  const next = adjacentSemester(termId, 1);
  const previous = adjacentSemester(termId, -1);
  return (
    <div className="cs-semester-picker">
      <span>学期</span>
      <div
        className="cs-semester-value"
        role="spinbutton"
        aria-label={label}
        aria-valuenow={termId}
        aria-valuetext={semesterName(termId)}
        aria-disabled={disabled}
        tabIndex={disabled ? -1 : 0}
        onKeyDown={(event) => {
          const step =
            event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
          if (step) {
            event.preventDefault();
            const target = adjacentSemester(termId, step);
            if (!disabled && target !== undefined) onChange(target);
          }
        }}
      >
        {semesterName(termId)}
      </div>
      <div className="cs-semester-arrows">
        <button
          type="button"
          aria-label="下一学期"
          disabled={disabled || next === undefined}
          onClick={() => next !== undefined && onChange(next)}
        >
          ▴
        </button>
        <button
          type="button"
          aria-label="上一学期"
          disabled={disabled || previous === undefined}
          onClick={() => previous !== undefined && onChange(previous)}
        >
          ▾
        </button>
      </div>
    </div>
  );
}
