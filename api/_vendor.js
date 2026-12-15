"use strict";

// The vendor price list: the only place to change a vendor price or batch
// size. The vendor page is built from it (generator/lib/vendorPortal.js) and
// api/submit-order.js checks every vendor order against it. Re-run the
// "Generate & deploy" workflow after editing.
//
//   price  CAD per unit (a pack, or one case)
//   batch  both the minimum order and the step: 40 means 40, 80, 120…
//
// Names must match api/shopifyVariants.json.

const matte = (color) => ({ name: `Single Matte Sleeves (100 pcs) – ${color}`, price: 7.49, batch: 5, unit: "pack" });

const VENDOR_CATALOG = [
  {
    category: "Sleeves & Toploaders",
    products: [
      { name: "Toploader (25 pcs)", price: 3.09, batch: 40, unit: "pack" },
      { name: "Standard Penny Sleeves (100 pcs)", price: 1.15, batch: 50, unit: "pack" },
      { name: "Perfect-Fit Sleeves (100 pcs)", price: 2.15, batch: 50, unit: "pack" }
    ]
  },
  {
    category: "Relics Matte Sleeves",
    products: ["White", "Black", "Pink", "Green", "Purple"].map(matte)
  },
  {
    category: "Display Cases",
    products: [{ name: "Single Acrylic Display Case", price: 7.49, batch: 5, unit: "case" }]
  }
];

const PRODUCT_BY_NAME = new Map(VENDOR_CATALOG.flatMap((c) => c.products).map((p) => [p.name, p]));

// Reprice a submitted vendor cart from the list above (never from what the
// browser sent) and reject anything off the list or not in full batches.
// Returns { items, subtotal } or { error }.
function priceVendorItems(items) {
  const priced = [];
  let subtotal = 0;
  for (const i of items) {
    const qty = Number(i.qty) || 0;
    if (qty === 0) continue;
    const product = PRODUCT_BY_NAME.get(String(i.name));
    if (!product) return { error: `"${i.name}" is not on the vendor list.` };
    if (!Number.isInteger(qty) || qty < 0 || qty % product.batch !== 0) {
      return { error: `${product.name} is sold in batches of ${product.batch}.` };
    }
    priced.push({ name: product.name, qty, unitPrice: product.price });
    subtotal += qty * product.price;
  }
  return { items: priced, subtotal: Math.round(subtotal * 100) / 100 };
}

module.exports = { VENDOR_CATALOG, priceVendorItems };
