import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function parseDate(value?: string): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
  ) return null;
  return date;
}

function formatValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function sameDay(a: Date, b: Date | null): boolean {
  if (!b) return false;
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate();
}

function addDays(date: Date, amount: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount);
}

function addMonths(date: Date, amount: number): Date {
  const targetMonth = new Date(date.getFullYear(), date.getMonth() + amount, 1);
  const lastDay = new Date(targetMonth.getFullYear(), targetMonth.getMonth() + 1, 0).getDate();
  return new Date(targetMonth.getFullYear(), targetMonth.getMonth(), Math.min(date.getDate(), lastDay));
}

function clampDate(date: Date, minimum: Date | null, maximum: Date | null): Date {
  if (minimum && date < minimum) return minimum;
  if (maximum && date > maximum) return maximum;
  return date;
}

function Chevron({ direction }: { direction: "left" | "right" | "down" }) {
  const path = direction === "left"
    ? "m15 18-6-6 6-6"
    : direction === "right"
      ? "m9 6 6 6-6 6"
      : "m6 9 6 6 6-6";
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d={path}
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CalendarGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="5" width="18" height="16" rx="3" stroke="currentColor" strokeWidth="1.8" />
      <path d="M7 3v4M17 3v4M3 10h18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function DatePicker({
  id,
  value,
  onChange,
  min,
  max,
  placeholder = "Select date",
  dialogLabel = "Choose expense date",
  clearable = false,
  inline = false,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  placeholder?: string;
  dialogLabel?: string;
  clearable?: boolean;
  inline?: boolean;
}) {
  const selected = useMemo(() => parseDate(value), [value]);
  const minimum = useMemo(() => parseDate(min), [min]);
  const maximum = useMemo(() => parseDate(max), [max]);
  const [open, setOpen] = useState(false);
  const [focusedDate, setFocusedDate] = useState<Date>(() => selected ?? minimum ?? new Date());
  const year = focusedDate.getFullYear();
  const month = focusedDate.getMonth();
  const visibleMonth = useMemo(() => new Date(year, month, 1), [year, month]);
  const rootRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const moveFocusToDay = useRef(false);
  const today = useMemo(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }, []);

  function closePicker(returnFocus = false) {
    setOpen(false);
    if (returnFocus) window.requestAnimationFrame(() => triggerRef.current?.focus());
  }

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePicker(true);
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !moveFocusToDay.current) return;
    const frame = window.requestAnimationFrame(() => {
      moveFocusToDay.current = false;
      popoverRef.current
        ?.querySelector<HTMLButtonElement>(`[data-date="${formatValue(focusedDate)}"]`)
        ?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusedDate, open]);

  useEffect(() => {
    if (!open || !inline) return;
    const frame = window.requestAnimationFrame(() => {
      popoverRef.current?.scrollIntoView({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [inline, open]);

  const days = useMemo(() => {
    const startOffset = visibleMonth.getDay();
    const count = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 0).getDate();
    const calendarDays = [
      ...Array.from({ length: startOffset }, () => null),
      ...Array.from({ length: count }, (_, index) => new Date(
        visibleMonth.getFullYear(),
        visibleMonth.getMonth(),
        index + 1,
      )),
    ];
    const trailingDays = (7 - (calendarDays.length % 7)) % 7;
    return [...calendarDays, ...Array.from({ length: trailingDays }, () => null)];
  }, [visibleMonth]);
  const weeks = useMemo(
    () => Array.from({ length: days.length / 7 }, (_, index) => days.slice(index * 7, index * 7 + 7)),
    [days],
  );

  const displayDate = selected
    ? new Intl.DateTimeFormat("en-CA", {
        weekday: "short",
        month: "long",
        day: "numeric",
        year: "numeric",
      }).format(selected)
    : placeholder;
  const monthLabel = new Intl.DateTimeFormat("en-CA", {
    month: "long",
    year: "numeric",
  }).format(visibleMonth);

  function monthButtonTarget(offset: number) {
    const target = clampDate(addMonths(focusedDate, offset), minimum, maximum);
    return target.getMonth() !== month || target.getFullYear() !== year ? target : null;
  }
  const previousMonth = monthButtonTarget(-1);
  const nextMonth = monthButtonTarget(1);

  function choose(date: Date) {
    onChange(formatValue(date));
    closePicker(true);
  }

  function isUnavailable(date: Date) {
    return Boolean(
      (minimum && date < minimum)
      || (maximum && date > maximum),
    );
  }

  function moveDateFocus(date: Date) {
    const nextDate = clampDate(date, minimum, maximum);
    if (sameDay(nextDate, focusedDate)) return;
    moveFocusToDay.current = true;
    setFocusedDate(nextDate);
  }

  function handleDayKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, date: Date) {
    let nextDate: Date | null = null;
    if (event.key === "ArrowLeft") nextDate = addDays(date, -1);
    else if (event.key === "ArrowRight") nextDate = addDays(date, 1);
    else if (event.key === "ArrowUp") nextDate = addDays(date, -7);
    else if (event.key === "ArrowDown") nextDate = addDays(date, 7);
    else if (event.key === "Home") nextDate = addDays(date, -date.getDay());
    else if (event.key === "End") nextDate = addDays(date, 6 - date.getDay());
    else if (event.key === "PageUp") nextDate = addMonths(date, -1);
    else if (event.key === "PageDown") nextDate = addMonths(date, 1);
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(date);
      return;
    }
    if (!nextDate) return;
    event.preventDefault();
    moveDateFocus(nextDate);
  }

  return (
    <div className={`date-picker ${inline ? "date-picker-inline" : ""}`} ref={rootRef}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className="date-picker-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            closePicker();
            return;
          }
          moveFocusToDay.current = true;
          setFocusedDate(clampDate(selected ?? today, minimum, maximum));
          setOpen(true);
        }}
      >
        <CalendarGlyph />
        <span className={selected ? undefined : "date-picker-placeholder"}>{displayDate}</span>
        <span className={`date-picker-chevron ${open ? "open" : ""}`}><Chevron direction="down" /></span>
      </button>
      {open && (
        <div ref={popoverRef} className="date-picker-popover" role="dialog" aria-label={dialogLabel}>
          <header>
            <button type="button" aria-label="Previous month" aria-disabled={!previousMonth} onClick={() => { if (previousMonth) setFocusedDate(previousMonth); }}><Chevron direction="left" /></button>
            <strong aria-live="polite">{monthLabel}</strong>
            <button type="button" aria-label="Next month" aria-disabled={!nextMonth} onClick={() => { if (nextMonth) setFocusedDate(nextMonth); }}><Chevron direction="right" /></button>
          </header>
          <div className="date-picker-grid" role="grid" aria-label={monthLabel}>
            <div className="date-picker-weekdays" role="row">
              {WEEKDAYS.map((day) => <span key={day} role="columnheader" aria-label={day}>{day.slice(0, 1)}</span>)}
            </div>
            <div className="date-picker-days">
              {weeks.map((week, weekIndex) => (
                <div className="date-picker-week" role="row" key={`week-${weekIndex}`}>
                  {week.map((day, dayIndex) => day ? (
                    <button
                      key={formatValue(day)}
                      type="button"
                      role="gridcell"
                      data-date={formatValue(day)}
                      className={`${sameDay(day, selected) ? "selected" : ""} ${sameDay(day, today) ? "today" : ""}`}
                      aria-label={new Intl.DateTimeFormat("en-CA", { dateStyle: "full" }).format(day)}
                      aria-selected={sameDay(day, selected)}
                      tabIndex={!isUnavailable(day) && sameDay(day, focusedDate) ? 0 : -1}
                      disabled={isUnavailable(day)}
                      onFocus={() => { if (!sameDay(day, focusedDate)) setFocusedDate(day); }}
                      onKeyDown={(event) => handleDayKeyDown(event, day)}
                      onClick={() => choose(day)}
                    >
                      {day.getDate()}
                    </button>
                  ) : <span key={`empty-${weekIndex}-${dayIndex}`} role="gridcell" />)}
                </div>
              ))}
            </div>
          </div>
          <footer className={clearable && selected ? "has-clear" : undefined}>
            {clearable && selected && <button type="button" onClick={() => { onChange(""); closePicker(true); }}>Clear</button>}
            <button type="button" disabled={isUnavailable(today)} onClick={() => choose(today)}>Today</button>
          </footer>
        </div>
      )}
    </div>
  );
}
