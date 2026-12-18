"use strict";

// Send/remind scheduling: normally "first Monday of the month" (send) and
// "third Monday of the month" (remind). Both .github/workflows/*.yml cron
// on every Monday and rely on isSendDay()/isRemindDay() here to decide
// whether today is actually the day, since cron itself can't express
// "Nth weekday of the month" - a day 1-7 or 15-21 range always contains
// exactly one Monday, which is the standard idiom for this.
//
// A small set of one-time exceptions handles the transition onto this
// schedule for this cycle only, explicitly agreed with the business
// (first send Sept 28 2026, its reminder exactly 2 weeks later on Oct 12
// 2026 - both fall outside the normal day-of-month ranges above, so they
// need an explicit override - and the regular October 5/19 dates they
// replace are explicitly suppressed so the month doesn't double-send).
// Every month from November 2026 onward follows the plain recurring rule
// with no special-casing needed.
//
// TRANSITION_FLOOR is a hard safety net independent of all the date-range
// logic above: nothing fires before it, no matter what.

const TRANSITION_FLOOR = new Date("2026-09-28T00:00:00Z");

const TZ = "America/Toronto";
const ONE_TIME_SEND_DATES = ["2026-09-28", "2026-11-03", "2026-12-19", "2026-12-20"];
const ONE_TIME_REMIND_DATES = ["2026-10-12"];
// 2026-11-02 was the first Monday, but GitHub started the scheduled run
// about 9 hours late, so the send was moved to the next morning on purpose
// (agreed with the business) rather than going out in the evening.
const SUPERSEDED_DATES = ["2026-10-05", "2026-10-19", "2026-11-02"];
// A one-time send date that only opens at this UTC hour, so a late scheduled
// run can't send it early. 15:00 UTC is 10:00 ET in winter time.
// 2026-12-19 is the late December send (the Dec 7 run was missed), agreed with
// the business to go out Saturday morning from 10:00 ET. 2026-12-20 is a
// fallback in case GitHub never starts a Saturday run; the send script only
// sends once per month, so Sunday does nothing if Saturday already sent.
const ONE_TIME_SEND_NOT_BEFORE_UTC_HOUR = { "2026-11-03": 15, "2026-12-19": 15, "2026-12-20": 15 };

// Emails only go out between these Toronto-time hours, so a badly delayed
// GitHub run never sends at night; it waits for the next morning's window.
const SEND_WINDOW_START_HOUR = 9;
const SEND_WINDOW_END_HOUR = 17;
// GitHub can start a scheduled run many hours late (Dec 7 2026 started at
// 22:23 ET, Dec 14 a day late). If the scheduled Monday was missed, the same
// rule still applies on the following CATCH_UP_DAYS days. The send script
// refuses a month it already sent and the reminder script keeps its own
// "already reminded" record, so catching up can never double-send.
const CATCH_UP_DAYS = 2;

// Calendar parts of an instant as seen in Toronto, not UTC. The runner's
// clock is UTC, so a Monday-evening run was previously read as Tuesday.
function torontoParts(date) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date)) {
    parts[p.type] = p.value;
  }
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  return {
    year,
    month,
    day,
    hour: Number(parts.hour),
    key: `${parts.year}-${parts.month}-${parts.day}`,
    // Day of week of the Toronto calendar date (0 = Sunday).
    dow: new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  };
}

// "YYYY-MM" in Toronto time. Use this, not getMonth(), for state file names.
function monthKey(date = new Date()) {
  const t = torontoParts(date);
  return `${t.year}-${String(t.month).padStart(2, "0")}`;
}

// The Toronto calendar date `daysBack` days before `t`, as the same parts.
function shiftDays(t, daysBack) {
  const d = new Date(Date.UTC(t.year, t.month - 1, t.day - daysBack, 12));
  return {
    key: d.toISOString().slice(0, 10),
    day: d.getUTCDate(),
    dow: d.getUTCDay()
  };
}

// Is `date` the scheduled Monday (day-of-month range given) or one of the
// CATCH_UP_DAYS days after it? Superseded Mondays never count.
function inScheduleWindow(date, firstDay, lastDay) {
  const t = torontoParts(date);
  for (let back = 0; back <= CATCH_UP_DAYS; back++) {
    const c = shiftDays(t, back);
    if (SUPERSEDED_DATES.includes(c.key)) continue;
    if (c.dow === 1 && c.day >= firstDay && c.day <= lastDay) return true;
  }
  return false;
}

function inSendHours(date) {
  const h = torontoParts(date).hour;
  return h >= SEND_WINDOW_START_HOUR && h < SEND_WINDOW_END_HOUR;
}

function isSendDay(date = new Date(), { ignoreHours = false } = {}) {
  if (date < TRANSITION_FLOOR) return false;
  const key = dateKey(date);
  if (ONE_TIME_SEND_DATES.includes(key)) {
    const notBefore = ONE_TIME_SEND_NOT_BEFORE_UTC_HOUR[key];
    return notBefore === undefined || date.getUTCHours() >= notBefore;
  }
  if (!inScheduleWindow(date, 1, 7)) return false;
  return ignoreHours || inSendHours(date);
}

function isRemindDay(date = new Date()) {
  if (date < TRANSITION_FLOOR) return false;
  const key = dateKey(date);
  if (ONE_TIME_REMIND_DATES.includes(key)) return true;
  if (!inScheduleWindow(date, 15, 21)) return false;
  return inSendHours(date);
}

function isOneTimeRemindDate(date = new Date()) {
  return ONE_TIME_REMIND_DATES.includes(dateKey(date));
}

function dateKey(date) {
  return date.toISOString().slice(0, 10);
}

// The reminder replies to the most recent monthly send. Normally that is this
// month's state file; in the Sept 28 / Oct 12 transition the send was
// recorded under 2026-09 while the reminder runs in October, so fall back to
// the newest earlier file instead of failing. Never uses a later month's.
function findStateKey(existingKeys, currentKey) {
  if (existingKeys.includes(currentKey)) return currentKey;
  const earlier = existingKeys.filter((k) => k < currentKey).sort();
  return earlier.length ? earlier[earlier.length - 1] : null;
}

module.exports = { isSendDay, isRemindDay, isOneTimeRemindDate, findStateKey, monthKey, torontoParts, TRANSITION_FLOOR };
