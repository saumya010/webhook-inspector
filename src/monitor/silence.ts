import type { ActiveWindow, ActivitySchedule, Weekday } from "../types/models.js";

export interface SilenceInput {
  now: Date;
  lastSeenAt: Date | null;
  schedule: ActivitySchedule;
}

export interface SilenceResult {
  period: "active" | "off_hours";
  thresholdMin: number | null; // null = this period isn't monitored
  silenceS: number;
  isGap: boolean;
  muted: boolean;
}

const MINUTE_MS = 60_000;
// shortcut: the period-start search steps back one minute at a time (Intl per
// step), capped at 8 days; fine for tens of endpoints a minute — switch to
// computing window-edge instants directly if endpoint counts grow large.
const MAX_LOOKBACK_MINUTES = 8 * 24 * 60;

/**
 * The gap rule (wayfinder ticket 04), pure so it can be tested with any
 * `now`: silence = now − max(Last Seen, start of the current threshold
 * period, schedule set, mute end). A Gap is silence beyond the threshold
 * that applies right now. Used by both the gap check and the monitor view,
 * so the two can never disagree.
 */
export function evaluateSilence({ now, lastSeenAt, schedule }: SilenceInput): SilenceResult {
  const muteEnd = schedule.muted_until;
  const muted = muteEnd !== undefined && now < muteEnd;

  let clockStart = Math.max(
    lastSeenAt?.getTime() ?? -Infinity,
    schedule.since.getTime(),
    muteEnd && !muted ? muteEnd.getTime() : -Infinity,
  );

  const active = isActive(now, schedule);
  const periodStart = findPeriodStart(now, active, schedule, clockStart);
  if (periodStart !== undefined) clockStart = Math.max(clockStart, periodStart);

  const thresholdMin = active ? schedule.active_threshold_min : schedule.off_hours_threshold_min;
  const silenceS = Math.max(0, Math.floor((now.getTime() - clockStart) / 1000));
  return {
    period: active ? "active" : "off_hours",
    thresholdMin,
    silenceS,
    isGap: !muted && thresholdMin !== null && silenceS > thresholdMin * 60,
    muted,
  };
}

// The minute at which the current period (active / off-hours) began, if that
// is later than `notBefore`; undefined when it began earlier (then it can't
// move the clock).
function findPeriodStart(now: Date, active: boolean, schedule: ActivitySchedule, notBefore: number): number | undefined {
  let t = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
  for (let i = 0; i < MAX_LOOKBACK_MINUTES && t > notBefore; i++) {
    if (isActive(new Date(t - MINUTE_MS), schedule) !== active) return t;
    t -= MINUTE_MS;
  }
  return undefined;
}

export function isActive(at: Date, schedule: Pick<ActivitySchedule, "timezone" | "windows">): boolean {
  if (schedule.windows.length === 0) return true;
  const { day, minutes } = localTime(at, schedule.timezone);
  return schedule.windows.some((w) => inWindow(w, day, minutes));
}

function inWindow(window: ActiveWindow, day: Weekday, minutes: number): boolean {
  const start = toMinutes(window.start);
  const end = toMinutes(window.end);
  if (start < end) return window.days.includes(day) && minutes >= start && minutes < end;
  // Crosses midnight: the late part belongs to the listed day, the early
  // part to the day after it.
  return (window.days.includes(day) && minutes >= start) || (window.days.includes(previousDay(day)) && minutes < end);
}

const WEEKDAYS: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const previousDay = (day: Weekday): Weekday => WEEKDAYS[(WEEKDAYS.indexOf(day) + 6) % 7] as Weekday;

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

const formatters = new Map<string, Intl.DateTimeFormat>();

// Wall-clock weekday and minute-of-day in the endpoint's timezone. Matching
// on wall-clock time is what makes DST need no special arithmetic.
export function localTime(at: Date, timezone: string): { day: Weekday; minutes: number } {
  let fmt = formatters.get(timezone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timezone, fmt);
  }
  const parts = Object.fromEntries(fmt.formatToParts(at).map((p) => [p.type, p.value]));
  return {
    day: (parts.weekday as string).slice(0, 3).toLowerCase() as Weekday,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}
