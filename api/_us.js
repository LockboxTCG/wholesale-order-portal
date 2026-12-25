"use strict";

// The US wholesale price list, in USD: the only place to change a US price,
// tier or minimum. The US page is built from it (generator/lib/usPortal.js)
// and api/submit-order.js checks every US order against it. Re-run the
// "Generate & deploy" workflow after editing.
//
// As on the Canadian portals, the tier comes from the order's value at MSRP,
// and nothing below the Starter threshold can be sent.
//
// Names must match api/shopifyVariants.json.

const US_THRESHOLDS = { Starter: 500, Growth: 1001, Volume: 2000 };

const product = (name, msrp, Starter, Growth, Volume) => ({ name, msrp, tiers: { Starter, Growth, Volume } });

const US_CATALOG = [
  {
    category: "Competitive Play",
    products: ["White", "Black", "Pink", "Green", "Purple"].map((color) =>
      product(`Single Matte Sleeves (100 pcs) – ${color}`, 8.99, 5.99, 5.99, 5.99)
    )
  },
  {
    category: "Card Protector Products",
    products: [
      product("Standard Penny Sleeves (100 pcs)", 1.49, 1.04, 1.0, 0.96),
      product("Perfect-Fit Sleeves (100 pcs)", 2.75, 1.93, 1.86, 1.79),
      product("Toploader (25 pcs)", 3.99, 2.79, 2.69, 2.59),
      product("Single Acrylic Display Case", 7.5, 6.5, 5.9, 5.5)
    ]
  }
];

const PRODUCT_BY_NAME = new Map(US_CATALOG.flatMap((c) => c.products).map((p) => [p.name, p]));

const cents = (n) => Math.round(n * 100) / 100;

// Reprice a submitted US cart from the list above (never from what the browser
// sent). Returns { items, tier, grossValue, netSubtotal, saved } or { error }.
function priceUsItems(items) {
  const wanted = [];
  for (const i of items) {
    const qty = Number(i.qty) || 0;
    if (qty === 0) continue;
    const found = PRODUCT_BY_NAME.get(String(i.name));
    if (!found) return { error: `"${i.name}" is not on the US price list.` };
    if (!Number.isInteger(qty) || qty < 0) return { error: `Enter a whole number for ${found.name}.` };
    wanted.push({ product: found, qty });
  }

  const grossValue = cents(wanted.reduce((n, w) => n + w.qty * w.product.msrp, 0));
  const tier = ["Volume", "Growth", "Starter"].find((t) => grossValue >= US_THRESHOLDS[t]);
  if (!tier) return { error: `US orders start at $${US_THRESHOLDS.Starter} USD (at MSRP).` };

  const priced = wanted.map((w) => ({ name: w.product.name, qty: w.qty, unitPrice: w.product.tiers[tier] }));
  const netSubtotal = cents(priced.reduce((n, p) => n + p.qty * p.unitPrice, 0));
  return { items: priced, tier, grossValue, netSubtotal, saved: cents(grossValue - netSubtotal) };
}

module.exports = { US_THRESHOLDS, US_CATALOG, priceUsItems };
