import { z } from "zod";
import { subject } from "./schemas.ts";

const week = z.enum(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]);
const pattern = z.discriminatedUnion("frequency", [
  z.object({ frequency: z.literal("daily") }),
  z.object({ frequency: z.literal("weekly"), days_of_week: z.array(week).min(1).max(7) }),
  z.object({ frequency: z.literal("monthly"), day_of_month: z.number().int().min(1).max(31) }),
  z.object({
    frequency: z.literal("yearly"),
    month: z.number().int().min(1).max(12),
    day_of_month: z.number().int().min(1).max(31),
  }),
]);
const repeat = z
  .object({
    pattern,
    interval: z.number().int().min(1).max(99).default(1),
    start_date: z.iso.date(),
    end_date: z.iso.date().optional(),
    occurrences: z.number().int().min(1).max(999).optional(),
  })
  .refine(
    ({ start_date, end_date, occurrences }) =>
      !end_date || (!occurrences && end_date >= start_date),
    "Use either an end date on or after the start date, or a number of occurrences.",
  );

export const calendarOptions = z.object({
  location: subject.nullable().optional(),
  attendees: z.array(z.email()).max(50).optional(),
  reminder_minutes: z.number().int().min(0).max(40_320).nullable().optional(),
  recurrence: repeat.nullable().optional(),
});
const attendee = z.object({
  emailAddress: z.object({ address: z.string(), name: z.string().nullish() }),
  type: z.enum(["required", "optional", "resource"]),
});
type Attendee = z.infer<typeof attendee>;
export const eventAttendees = z.object({ attendees: z.array(attendee) });
export const requiredAttendee = (address: string): Attendee => ({
  emailAddress: { address },
  type: "required",
});
export const appendAttendees = (existing: Attendee[], addresses: string[]) => {
  const seen = new Set(existing.map(({ emailAddress }) => emailAddress.address.toLowerCase()));
  const merged = [...existing];
  for (const address of addresses) {
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(requiredAttendee(address));
  }
  return merged;
};

type CalendarOptions = z.infer<typeof calendarOptions>;
export type EventChanges = CalendarOptions & {
  subject?: string;
  time?: { start: string; end: string };
};

const patternBody = (r: z.infer<typeof repeat>) => {
  const { pattern: p, interval } = r;
  switch (p.frequency) {
    case "daily":
      return { type: "daily", interval };
    case "weekly":
      return { type: "weekly", interval, daysOfWeek: p.days_of_week, firstDayOfWeek: "monday" };
    case "monthly":
      return { type: "absoluteMonthly", interval, dayOfMonth: p.day_of_month };
    case "yearly":
      return { type: "absoluteYearly", interval, month: p.month, dayOfMonth: p.day_of_month };
  }
};

const rangeBody = ({ end_date, start_date, occurrences }: z.infer<typeof repeat>) => ({
  type: end_date ? "endDate" : occurrences ? "numbered" : "noEnd",
  startDate: start_date,
  endDate: end_date,
  numberOfOccurrences: occurrences,
  recurrenceTimeZone: "UTC",
});
const toUtc = (value: string) => ({
  dateTime: new Date(value).toISOString().slice(0, -1),
  timeZone: "UTC",
});

export const eventBody = (
  { subject, time, location, attendees, reminder_minutes, recurrence }: EventChanges,
  mergedAttendees?: Attendee[],
) =>
  JSON.stringify({
    subject,
    start: time && toUtc(time.start),
    end: time && toUtc(time.end),
    location: location === undefined ? undefined : { displayName: location ?? "" },
    attendees: mergedAttendees ?? attendees?.map(requiredAttendee),
    isReminderOn: reminder_minutes === undefined ? undefined : reminder_minutes !== null,
    reminderMinutesBeforeStart: reminder_minutes ?? undefined,
    recurrence: recurrence
      ? { pattern: patternBody(recurrence), range: rangeBody(recurrence) }
      : recurrence,
  });
