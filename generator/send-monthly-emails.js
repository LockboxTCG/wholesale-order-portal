"use strict";

// Sends each customer their monthly ordering-page link. Run on the first
// Monday of the month (see generator/lib/emailSchedule.js for the exact
// rule and this cycle's transition dates), an hour after generate.js has
// already redeployed the site with that month's pages (see
// .github/workflows/monthly-emails.yml).
//
// Records each sent message's Gmail threadId + exact subject line to
// state/email-threads/<YYYY-MM>.json (encrypted), committed back to the repo — the
// reminder script reads that file to reply into the same thread. Refuses
// to run twice for the same month (guards against an accidental
// double-send to every customer on a manual re-run) unless FORCE=1 is set.

const fs = require("fs");
const path = require("path");
const { google } = require("googleapis");

const { loadAuth, getGrid } = require("./lib/sheets");
const { parseCustomers } = require("./lib/parseCustomers");
const { customerSlug } = require("./lib/slug");
const { getAccessToken, buildRawEmail, sendEmail } = require("./lib/gmailSend");
const { isSendDay, monthKey } = require("./lib/emailSchedule");
const { rewriteEmailBody } = require("./lib/rewriteEmail");
const { buildMonthlySubject, buildTokenizedBody, fillTokens } = require("./lib/monthlyEmail");
const { sendInBatches } = require("./lib/batchSend");
const { writeState } = require("./lib/threadState");
const { WINDOW_DAYS, fetchRecentActivity, splitByActivity, describeRows } = require("./lib/recentActivity");

const ROOT = path.join(__dirname, "..");
const BATCH_SIZE = 5;
const BATCH_DELAY_MS = 10 * 60 * 1000;

async function main() {
  const now = new Date();

  if (!process.env.DRY_RUN && !isSendDay(now)) {
    console.log(
      `Today (${now.toISOString()}) is not a scheduled send day — not sending anything, ` +
        "regardless of how this run was triggered. See generator/lib/emailSchedule.js for the rule."
    );
    return;
  }

  const CUSTOMER_SHEET_ID = requireEnv("CUSTOMER_SHEET_ID");
  const PORTAL_SLUG_SECRET = requireEnv("PORTAL_SLUG_SECRET");
  const SITE_ORIGIN = process.env.SITE_ORIGIN || "https://wholesale.lockboxtcg.com";

  const key = monthKey(now);
  const statePath = path.join(ROOT, "state", "email-threads", `${key}.json`);

  if (fs.existsSync(statePath) && !process.env.FORCE && !process.env.DRY_RUN) {
    // A scheduled run that finds the month already sent is the normal case
    // when several runs are queued for the same day: exit quietly. A manual
    // run stays loud so nobody thinks it sent twice.
    if (process.env.GITHUB_EVENT_NAME === "schedule") {
      console.log(`Monthly emails for ${key} were already sent (${statePath} exists); nothing to do.`);
      return;
    }
    throw new Error(
      `${statePath} already exists — monthly emails for ${key} appear to have already been sent. ` +
        "Set FORCE=1 to send again anyway (this will email every customer a second time)."
    );
  }

  const auth = loadAuth();
  const sheets = google.sheets({ version: "v4", auth });

  console.log("Fetching customer directory…");
  const customerGrid = await getGrid(sheets, CUSTOMER_SHEET_ID);
  const customers = parseCustomers(customerGrid);
  console.log(`Parsed ${customers.length} customers.`);

  const accessToken = await getAccessToken({
    clientId: requireEnv("GMAIL_CLIENT_ID"),
    clientSecret: requireEnv("GMAIL_CLIENT_SECRET"),
    refreshToken: requireEnv("GMAIL_REFRESH_TOKEN")
  });
  const from = process.env.GMAIL_SEND_FROM || "management@lockboxtcg.com";

  const monthLabel = now.toLocaleDateString("en-CA", { month: "long", year: "numeric", timeZone: "America/Toronto" });
  const subject = buildMonthlySubject(monthLabel);
  const tokenizedBody = buildTokenizedBody();

  const rewritten = await rewriteEmailBody(tokenizedBody, process.env.ANTHROPIC_API_KEY);
  const bodyTemplate = rewritten || tokenizedBody;
  console.log(
    rewritten
      ? "Using an AI-rewritten email template for this send."
      : "Using the base email template (rewrite unavailable, invalid, or ANTHROPIC_API_KEY not set)."
  );

  const state = {};

  // Batching stretches a real run to tens of minutes with idle gaps between
  // batches (see BATCH_DELAY_MS) — persist progress after every send rather
  // than once at the very end, so an interrupted run (cancelled, runner
  // issue, timeout) still leaves an accurate record of who was actually
  // emailed instead of losing it all.
  function persistState() {
    writeState(statePath, state, requireEnv("GMAIL_CLIENT_SECRET"));
  }

  // Workflow logs can be public, so they only get counts and positions in
  // the directory. Names go to Slack/Discord.
  customers.forEach((c, i) => (c.logLabel = `customer ${i + 1}`));

  const withEmail = customers.filter((c) => {
    if (!c.contactEmail) {
      console.warn(`Skipping ${c.logLabel} — no contact email on file.`);
      return false;
    }
    return true;
  });

  // Anyone who ordered, or has a draft order going, in the last 14 days is
  // left out. If the check can't be done the run fails (the hourly cron or a
  // manual rerun tries again) rather than emailing people who should be
  // skipped. SKIP_ACTIVITY_CHECK=1 turns it off for a deliberate manual send.
  let emailableCustomers = withEmail;
  if (process.env.SKIP_ACTIVITY_CHECK) {
    console.warn("SKIP_ACTIVITY_CHECK is set: NOT skipping recent orderers.");
  } else {
    const activity = await fetchRecentActivity({
      siteOrigin: SITE_ORIGIN,
      clientSecret: requireEnv("GMAIL_CLIENT_SECRET"),
      days: WINDOW_DAYS
    });
    console.log(
      `Recent activity (last ${WINDOW_DAYS} days): ${activity.activity.length} orders/drafts` +
        (activity.ordersChecked ? "." : ` — plain orders NOT checked (${activity.ordersError}); drafts only.`)
    );
    const { send, skipped } = splitByActivity(withEmail, activity.activity, PORTAL_SLUG_SECRET);
    emailableCustomers = send;
    console.log(`Skipping ${skipped.length} with recent activity.`);
    await notifySkipped(skipped, activity.ordersChecked);
  }

  if (process.env.DRY_RUN) {
    console.log(`\nDRY RUN: would send to ${emailableCustomers.length}. Who would be skipped is in Slack/Discord.`);
    return;
  }

  console.log(
    `Sending to ${emailableCustomers.length} customers in batches of ${BATCH_SIZE}, ` +
      `${BATCH_DELAY_MS / 60000} min apart…`
  );

  await sendInBatches(emailableCustomers, {
    batchSize: BATCH_SIZE,
    delayMs: BATCH_DELAY_MS,
    sendOne: async (c) => {
      const slug = customerSlug(c.businessName, PORTAL_SLUG_SECRET);
      const url = `${SITE_ORIGIN}/c/${slug}/`;

      const body = fillTokens(bodyTemplate, {
        name: c.contactFirstName || "there",
        month: monthLabel,
        link: url,
        business: c.businessName
      });

      const raw = buildRawEmail({ to: c.contactEmail, from, subject, body });

      try {
        const sent = await sendEmail({ accessToken, raw });
        state[slug] = {
          businessName: c.businessName,
          contactFirstName: c.contactFirstName,
          contactEmail: c.contactEmail,
          threadId: sent.threadId,
          subject
        };
        persistState();
        console.log(`Sent to ${c.logLabel}`);
      } catch (err) {
        console.error(`Failed to send to ${c.logLabel}: ${err.message}`);
      }
    }
  });

  persistState();
  console.log(`\nWrote ${statePath} (${Object.keys(state).length} threads recorded).`);
}

// Tell Slack who was left out and why, so nobody wonders. Never blocks the send.
async function notifySkipped(skipped, ordersChecked) {
  const slackUrl = process.env.SLACK_WEBHOOK_URL;
  const discordUrl = process.env.DISCORD_WEBHOOK_URL;
  if (!slackUrl && !discordUrl) return;
  const lines = skipped.length
    ? skipped.map((s) => `• ${s.customer.businessName} - ${describeRows(s.rows)}`).join("\n")
    : "Nobody - no one in the directory had recent activity.";
  const body =
    (process.env.DRY_RUN ? "PREVIEW, nothing sent. " : "") +
    `Monthly email: skipped ${skipped.length} customer(s) with an order or draft order in the last ${WINDOW_DAYS} days\n` +
    lines +
    (ordersChecked ? "" : "\n(Plain Shopify orders couldn't be checked, only draft orders.)");
  const post = async (url, payload, where) => {
    try {
      await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    } catch (err) {
      console.error(`Could not post the skipped list to ${where}:`, err.message);
    }
  };
  if (slackUrl) await post(slackUrl, { text: `:email: *${body.replace("\n", "*\n")}` }, "Slack");
  if (discordUrl) await post(discordUrl, { content: `:email: **${body.replace("\n", "**\n")}` }, "Discord");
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
