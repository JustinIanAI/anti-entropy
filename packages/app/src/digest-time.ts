import { InputError } from "./errors.js";

const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

export function rfc3339Millis(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = RFC3339.exec(value);
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second, , zone] = match;
  const monthNumber = Number(month);
  const dayNumber = Number(day);
  if (monthNumber < 1 || monthNumber > 12 || dayNumber < 1 || dayNumber > daysInMonth(Number(year), monthNumber)) return undefined;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return undefined;
  if (zone !== "Z") {
    const [offsetHour, offsetMinute] = zone.slice(1).split(":").map(Number);
    if (offsetHour! > 23 || offsetMinute! > 59) return undefined;
  }
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? millis : undefined;
}

export function requiredTime(value: unknown, code = "invalid_time_range"): number {
  const millis = rfc3339Millis(value);
  if (millis === undefined) throw new InputError(code, `${code}: invalid RFC3339 time: ${String(value)}`);
  return millis;
}

export function resolveTimeRange(input: {
  as_of?: unknown;
  since?: unknown;
}, options: { now?: string; asOf?: string; since?: string }): {
  asOf: string;
  asOfMs: number;
  since?: string;
  sinceMs?: number;
} {
  const asOfValue = options.asOf !== undefined
    ? options.asOf
    : input.as_of !== undefined
      ? input.as_of
      : options.now !== undefined
        ? options.now
        : new Date().toISOString();
  const asOf = String(asOfValue);
  const asOfMs = requiredTime(asOf);
  const sinceValue = options.since !== undefined ? options.since : input.since;
  if (sinceValue === undefined) return { asOf, asOfMs };
  if (typeof sinceValue !== "string") {
    throw new InputError("invalid_time_range", "invalid_time_range: since must be an RFC3339 timestamp or duration");
  }
  const since = sinceValue;
  if (typeof since !== "string") throw new InputError("invalid_time_range", "since must be an RFC3339 timestamp or duration");
  let sinceMs: number;
  const duration = /^(\d+)(d|h)$/.exec(since);
  if (duration) {
    const amount = Number(duration[1]);
    if (!Number.isSafeInteger(amount) || amount < 1) {
      throw new InputError("invalid_time_range", `invalid since duration: ${since}`);
    }
    sinceMs = asOfMs - amount * (duration[2] === "d" ? 86_400_000 : 3_600_000);
  } else {
    sinceMs = requiredTime(since);
  }
  if (!Number.isFinite(sinceMs) || Number.isNaN(new Date(sinceMs).getTime())) {
    throw new InputError("invalid_time_range", `invalid_time_range: since is outside the supported RFC3339 range: ${since}`);
  }
  if (sinceMs > asOfMs) throw new InputError("invalid_time_range", "since must not be later than as_of");
  return { asOf, asOfMs, since, sinceMs };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
