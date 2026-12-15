"use strict";

const { VENDOR_CATALOG } = require("../../api/_vendor");

// One shared, unlisted page for vendors. It starts with the same sign-up form
// as the new-customer portal, but has its own short product list
// (api/_vendor.js): one price each, no tiers, no minimum spend, ordered in
// fixed batches. It ignores the Pricing Sheet and is never emailed.

const VENDOR_PORTAL = {
  businessName: "Vendor Portal",
  contactFirstName: "",
  contactEmail: "",
  logoUrl: "",
  priceOverridesRaw: "",
  intake: true,
  vendor: true
};

// Shaped like the parsed Pricing Sheet so the same page script can render it:
// the one price stands in for both list price and the only "tier".
function vendorCatalog() {
  return VENDOR_CATALOG.map((c) => ({
    category: c.category,
    products: c.products.map((p) => ({ ...p, msrp: p.price, tiers: { Vendor: p.price } }))
  }));
}

module.exports = { VENDOR_PORTAL, vendorCatalog };
