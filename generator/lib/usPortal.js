"use strict";

const { US_THRESHOLDS, US_CATALOG } = require("../../api/_us");

// One shared, unlisted page for game and trading card stores in the USA. It
// starts with the same sign-up form as the new-customer portal, but has its
// own USD price list and tiers (api/_us.js), shows stock from the USA
// location, and is never emailed. It ignores the Pricing Sheet.

const US_PORTAL = {
  businessName: "US Wholesale Portal",
  contactFirstName: "",
  contactEmail: "",
  logoUrl: "",
  priceOverridesRaw: "",
  intake: true,
  region: "us"
};

module.exports = { US_PORTAL, US_THRESHOLDS, usCatalog: () => US_CATALOG };
