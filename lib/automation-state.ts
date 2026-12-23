export interface PauseState {
  is_automation_paused: boolean;
  automation_paused_until?: string | null;
  needs_human?: boolean;
}

/** A pause with an end time lifts itself; one without lasts until someone resumes it. */
export function isAutomationPaused(conversation: PauseState, now = Date.now()): boolean {
  if (!conversation.is_automation_paused) return false;
  const until = conversation.automation_paused_until;
  return !until || new Date(until).getTime() > now;
}

/**
 * Column values for "a person just replied; keep the bot quiet for a while".
 * A pause someone set by hand stays until they lift it; one waiting for a
 * person (handoff) turns into a normal timed pause now that somebody answered.
 */
export function pauseAfterHumanReply(hours: number, current: PauseState, now = Date.now()) {
  const indefinite =
    current.is_automation_paused && !current.automation_paused_until && !current.needs_human;
  return {
    is_automation_paused: true,
    automation_paused_until:
      indefinite || hours <= 0 ? null : new Date(now + hours * 3_600_000).toISOString(),
    needs_human: false,
  };
}

export interface BusinessHours {
  timezone: string;
  /** "HH:MM", 24h */
  start: string;
  end: string;
  /** ISO weekdays, 1 = Monday */
  days: number[];
}

/** Without configured hours the business counts as always open. */
export function isWithinBusinessHours(hours: BusinessHours | null | undefined, now = new Date()) {
  if (!hours?.start || !hours.end || !hours.days?.length) return true;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: hours.timezone || "UTC",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
  } catch {
    return true; // Unknown timezone name
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday")) + 1;
  const time = `${get("hour")}:${get("minute")}`;
  if (hours.start <= hours.end) {
    return hours.days.includes(day) && time >= hours.start && time < hours.end;
  }
  // Overnight shift: the early hours belong to the day before.
  const previousDay = day === 1 ? 7 : day - 1;
  return (
    (hours.days.includes(day) && time >= hours.start) ||
    (hours.days.includes(previousDay) && time < hours.end)
  );
}
