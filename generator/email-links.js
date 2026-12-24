"use strict";

// Emails every customer's portal link to our own inbox. Run by hand from
// Actions -> Monthly customer emails -> mode "email-links". Links are never
// written to the site, the workflow log or a build artifact, because each
// link is the only thing protecting that customer's page.

const { google } = require("googleapis");

const { loadAuth, getGrid } = require("./lib/sheets");
const { parseCustomers } = require("./lib/parseCustomers");
const { customerSlug } = require("./lib/slug");
const { getAccessToken, buildRawEmail, sendEmail } = require("./lib/gmailSend");
const { NEW_CUSTOMER_PORTAL } = require("./lib/newCustomerPortal");
const { SPECIAL_PORTALS } = require("./lib/specialPortals");
const { VENDOR_PORTAL } = require("./lib/vendorPortal");
const { US_PORTAL } = require("./lib/usPortal");
const { TEST_PORTALS } = require("./lib/testPortals");

async function main() {
  const CUSTOMER_SHEET_ID = requireEnv("CUSTOMER_SHEET_ID");
  const PORTAL_SLUG_SECRET = requireEnv("PORTAL_SLUG_SECRET");
  const SITE_ORIGIN = process.env.SITE_ORIGIN || "https://wholesale.lockboxtcg.com";
  const inbox = process.env.GMAIL_SEND_FROM || "management@lockboxtcg.com";

  const sheets = google.sheets({ version: "v4", auth: loadAuth() });
  const customers = parseCustomers(await getGrid(sheets, CUSTOMER_SHEET_ID));
  const others = [NEW_CUSTOMER_PORTAL, VENDOR_PORTAL, US_PORTAL, ...SPECIAL_PORTALS, ...TEST_PORTALS];
  const line = (c) => `${c.businessName}\n${SITE_ORIGIN}/c/${customerSlug(c.businessName, PORTAL_SLUG_SECRET)}/`;

  const accessToken = await getAccessToken({
    clientId: requireEnv("GMAIL_CLIENT_ID"),
    clientSecret: requireEnv("GMAIL_CLIENT_SECRET"),
    refreshToken: requireEnv("GMAIL_REFRESH_TOKEN")
  });
  await sendEmail({
    accessToken,
    raw: buildRawEmail({
      to: inbox,
      from: inbox,
      subject: "Wholesale portal links (keep private)",
      body: [
        "Each link opens that customer's page without a login, so only send a link to the customer it belongs to.",
        "CUSTOMERS",
        ...customers.map(line),
        "OTHER PAGES",
        ...others.map(line)
      ].join("\n\n")
    })
  });
  console.log(`Emailed ${customers.length + others.length} links to our own inbox.`);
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
