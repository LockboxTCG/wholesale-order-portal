"use strict";

// Sends a reminder reply, in the same Gmail thread as the original monthly
// email, for the current month. Run on the third Monday of the month (see
// generator/lib/emailSchedule.js for the exact rule and this cycle's
// transition dates). Reads the state file send-monthly-emails.js wrote
// earlier that month; customers with no entry there (e.g. added to the
// directory after the send) are skipped, not emailed a standalone
// reminder.

const fs = require("fs");
const path = require("path");

const { getAccessToken, buildRawEmail, sendEmail } = require("./lib/gmailSend");
const { isRemindDay, isOneTimeRemindDate, findStateKey, monthKey } = require("./lib/emailSchedule");
const { buildReminderSubject, buildReminderBody } = require("./lib/reminderEmail");
const { sendInBatches } = require("./lib/batchSend");
const { customerSlug } = require("./lib/slug");
const { readState, writeState } = require("./lib/threadState");

const ROOT = path.join(__dirname, "..");
const BATCH_SIZE = 5;
const BATCH_DELAY_MS = 10 * 60 * 1000;

async function main() {
  const now = new Date();

  if (!isRemindDay(now)) {
    console.log(
      `Today (${now.toISOString()}) is not a scheduled reminder day — nothing to remind, ` +
        "regardless of how this run was triggered. See generator/lib/emailSchedule.js for the rule."
    );
    return;
  }

  const SITE_ORIGIN = process.env.SITE_ORIGIN || "https://wholesale.lockboxtcg.com";
  const PORTAL_SLUG_SECRET = requireEnv("PORTAL_SLUG_SECRET");
  const STATE_SECRET = requireEnv("GMAIL_CLIENT_SECRET");

  const stateDir = path.join(ROOT, "state", "email-threads");
  const existing = fs.existsSync(stateDir)
    ? fs.readdirSync(stateDir).filter((f) => /^\d{4}-\d{2}\.json$/.test(f)).map((f) => f.replace(".json", ""))
    : [];
  const key = findStateKey(existing, monthKey(now));
  if (!key) {
    throw new Error(
      `No monthly email was recorded as sent on or before ${monthKey(now)} (looked in ${stateDir}), so there's nothing to remind.`
    );
  }
  if (key !== monthKey(now)) {
    // Only the one-time Oct 12 transition reminder may reply to an earlier
    // month's send. Any other month with no send of its own must not reply
    // into last month's threads (that would tell customers "your December
    // page is ready" inside a November conversation).
    if (!isOneTimeRemindDate(now)) {
      console.log(
        `No ${monthKey(now)} monthly send is recorded (latest is ${key}), so there is nothing to remind. ` +
          "Send the monthly email first; this month's reminder is skipped."
      );
      return;
    }
    console.log(`No ${monthKey(now)} state file; replying to the ${key} send instead.`);
  }
  const statePath = path.join(stateDir, `${key}.json`);
  const state = readState(statePath, STATE_SECRET);
  const slugs = Object.keys(state);
  console.log(`Loaded ${slugs.length} threads from ${statePath}.`);

  const monthLabel = now.toLocaleDateString("en-CA", { month: "long", year: "numeric", timeZone: "America/Toronto" });

  // Record of who has already been reminded this month. Lets a catch-up run
  // (or any re-run) skip everyone already done, so nobody gets two reminders.
  const remindedPath = path.join(stateDir, `${monthKey(now)}.reminded.json`);
  const reminded = fs.existsSync(remindedPath) ? readState(remindedPath, STATE_SECRET) : {};
  const pending = process.env.FORCE ? slugs : slugs.filter((slug) => !reminded[slug]);
  if (pending.length === 0) {
    console.log(`Reminders for ${monthKey(now)} were already sent (${remindedPath}); nothing to do.`);
    return;
  }
  function persistReminded() {
    writeState(remindedPath, reminded, STATE_SECRET);
  }

  const accessToken = await getAccessToken({
    clientId: requireEnv("GMAIL_CLIENT_ID"),
    clientSecret: requireEnv("GMAIL_CLIENT_SECRET"),
    refreshToken: requireEnv("GMAIL_REFRESH_TOKEN")
  });
  const from = process.env.GMAIL_SEND_FROM || "management@lockboxtcg.com";

  console.log(
    `Sending to ${pending.length} customers in batches of ${BATCH_SIZE}, ${BATCH_DELAY_MS / 60000} min apart…`
  );

  await sendInBatches(pending, {
    batchSize: BATCH_SIZE,
    delayMs: BATCH_DELAY_MS,
    sendOne: async (slug) => {
      const entry = state[slug];
      // Recomputed, not taken from the state key: if PORTAL_SLUG_SECRET was
      // replaced since the send, the recorded slug is a dead link.
      const url = `${SITE_ORIGIN}/c/${customerSlug(entry.businessName, PORTAL_SLUG_SECRET)}/`;
      const logLabel = `customer ${slugs.indexOf(slug) + 1}`;
      const firstName = entry.contactFirstName || "there";

      const raw = buildRawEmail({
        to: entry.contactEmail,
        from,
        subject: buildReminderSubject(entry.subject),
        body: buildReminderBody({ firstName, monthLabel, url, businessName: entry.businessName })
      });

      try {
        await sendEmail({ accessToken, raw, threadId: entry.threadId });
        console.log(`Reminded ${logLabel}`);
        reminded[slug] = new Date().toISOString();
        persistReminded();
      } catch (err) {
        console.error(`Failed to remind ${logLabel}: ${err.message}`);
      }
    }
  });
}

function requireEnv(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
