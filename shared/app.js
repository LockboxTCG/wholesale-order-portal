(() => {
  "use strict";

  const DATA = window.__PORTAL_DATA__;
  const TIER_ORDER = ["Starter", "Growth", "Volume"];
  const TIER_THRESHOLDS = DATA.tierThresholds;
  const CATALOG = DATA.catalog;
  // The vendor page: one price per product, no tiers or minimum spend, and
  // each product is ordered in fixed batches (p.batch).
  const VENDOR = Boolean(DATA.vendor);
  // The US page: its own list and tiers, priced in USD, stock from the USA.
  const US = DATA.region === "us";
  const CURRENCY = US ? " USD" : "";

  const fmt = (n) => "$" + n.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const IS_TOUCH = window.matchMedia("(pointer: coarse)").matches;

  // Same name matching as api/_variants.js, so a product lines up with its
  // stock entry whatever dash or spacing the Pricing Sheet uses.
  function normalizeName(name) {
    return String(name || "")
      .replace(/\s*[\u2013\u2014-]\s*/g, " - ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  // Live stock from /api/inventory: normalized product name -> most that can
  // be ordered (null or missing = no limit). Empty until it loads, and stays
  // empty if the lookup fails; the server checks stock again on submit.
  let stock = {};
  // "Low stock" is flagged when fewer than this many are left, and the cut-off
  // depends on the kind of product (matched on the product name, so a new
  // product just falls into "everything else"):
  //   50  sleeves, toploaders, matte sleeves, single acrylics (not the PSA ones)
  //   20  sealed-product cases (booster box, ETB, UPC, One Piece, Riftbound)
  //   10  everything else
  function lowStockThreshold(name) {
    const n = normalizeName(name);
    if (/booster box|\betb\b|\bupc\b|one piece|riftbound/.test(n)) return 20;
    if (/\bpsa\b/.test(n)) return 10;
    if (/sleeves|toploader|single acrylic/.test(n)) return 50;
    return 10;
  }

  // Product names ending in "– <Color>" (e.g. "Single Matte Sleeves – White")
  // get a small swatch dot next to the title. Unrecognized/absent colors
  // just render with no swatch, same as before this existed.
  const COLOR_SWATCHES = {
    white: "#ffffff",
    black: "#111111",
    pink: "#f472b6",
    green: "#2f9e5b",
    red: "#dc3b2f",
    blue: "#2f6fdc",
    yellow: "#f2c53d",
    purple: "#8e5cd9",
    orange: "#e8792c",
    grey: "#9aa0a6",
    gray: "#9aa0a6",
    clear: "transparent"
  };

  function colorSwatchFor(name) {
    const m = String(name).match(/[–-]\s*([A-Za-z]+)\s*$/);
    if (!m) return null;
    return COLOR_SWATCHES[m[1].toLowerCase()] || null;
  }

  // qty: Record<productKey, number> — sparse map, default 0.
  // Everything else (gross value, tier, net subtotal, savings, line totals,
  // active chip, progress label/%) is derived on render, never stored, so the
  // displayed math can't drift out of sync with the inputs.
  const state = {
    qty: {},
    submitting: false,
    submitted: false,
    error: null,
    // The order most recently sent, and a fingerprint of the cart it was sent
    // from. The Submit button stays on "Order placed" until the cart changes,
    // so an unchanged order can't be sent twice by accident.
    lastOrder: null,
    sentSignature: null
  };

  function resolveTier(grossValue) {
    if (VENDOR) return "Vendor";
    // A portal can be pinned to one tier (priced that way from the first item).
    if (DATA.lockedTier) return DATA.lockedTier;
    if (grossValue >= TIER_THRESHOLDS.Volume) return "Volume";
    if (grossValue >= TIER_THRESHOLDS.Growth) return "Growth";
    if (grossValue >= TIER_THRESHOLDS.Starter) return "Starter";
    return null;
  }

  // ---------- one-time DOM build ----------

  const els = {
    customerSlot: document.getElementById("customerSlot"),
    monthLabel: document.getElementById("monthLabel"),
    tierBadge: document.getElementById("tierBadge"),
    progressLabel: document.getElementById("progressLabel"),
    progressFill: document.getElementById("progressFill"),
    statGross: document.getElementById("statGross"),
    statSaved: document.getElementById("statSaved"),
    catalog: document.getElementById("catalog"),
    footerSubtotal: document.getElementById("footerSubtotal"),
    footerDiscount: document.getElementById("footerDiscount"),
    footerTier: document.getElementById("footerTier"),
    submitBtn: document.getElementById("submitBtn"),
    submitLabel: document.getElementById("submitLabel"),
    submitNote: document.getElementById("submitNote"),
    orderBanner: document.getElementById("orderBanner"),
    orderBannerDetail: document.getElementById("orderBannerDetail"),
    orderBannerView: document.getElementById("orderBannerView"),
    orderBannerNew: document.getElementById("orderBannerNew"),
    orderModal: document.getElementById("orderModal"),
    orderModalBackdrop: document.getElementById("orderModalBackdrop"),
    orderModalLead: document.getElementById("orderModalLead"),
    orderModalSummary: document.getElementById("orderModalSummary"),
    orderModalClose: document.getElementById("orderModalClose")
  };

  if (DATA.logoPath) {
    const img = document.createElement("img");
    img.className = "customer-logo";
    img.src = DATA.logoPath;
    img.alt = DATA.customerName;
    els.customerSlot.replaceWith(img);
  } else {
    els.customerSlot.textContent = "Customer logo here";
  }

  els.monthLabel.textContent = DATA.monthLabel;

  if (US) {
    document.title = "Lockbox TCG \u2014 US Wholesale Portal";
    document.getElementById("orderKind").textContent = "US wholesale order";
    const tagline = document.getElementById("tagline");
    tagline.textContent = "Wholesale portal for LGS and trading card stores based in the USA \u00b7 All prices in USD";
    tagline.hidden = false;
    document.getElementById("intakeLead").textContent =
      "Wholesale ordering for LGS and trading card stores based in the USA. Tell us who you are to open the order form.";
    document.getElementById("grossLabel").textContent = "Order value (USD)";
    document.getElementById("subtotalLabel").textContent = "Subtotal (USD)";
  }

  if (VENDOR) {
    document.title = "Lockbox TCG \u2014 Vendor Order";
    document.getElementById("orderKind").textContent = "Vendor order";
    document.getElementById("intakeLead").textContent = "Tell us who you are and we'll open the vendor order form.";
    document.getElementById("intakeCompany").parentNode.querySelector(".field__label").textContent = "Vendor name";
    ["tierBar", "figureDiscount", "figureTier"].forEach((id) => {
      document.getElementById(id).hidden = true;
    });
  }

  // rowRefs[key] = { totalEl, chipEls: { Starter, Growth, Volume }, msrp, tiers, name }
  const rowRefs = {};

  CATALOG.forEach((cat, ci) => {
    const card = document.createElement("section");
    card.className = "category-card";

    const strap = document.createElement("div");
    strap.className = "gold-strap";
    card.appendChild(strap);

    const inner = document.createElement("div");
    inner.className = "category-card__inner";

    const title = document.createElement("h2");
    title.className = "category-title";
    title.textContent = cat.category;
    inner.appendChild(title);

    cat.products.forEach((p, pi) => {
      const key = ci + "-" + pi;

      const row = document.createElement("div");
      row.className = VENDOR ? "row row--vendor" : "row";

      const nameBlock = document.createElement("div");
      nameBlock.className = "row__name";
      const nameTitle = document.createElement("div");
      nameTitle.className = "row__name-title";
      const swatchColor = colorSwatchFor(p.name);
      if (swatchColor) {
        const swatch = document.createElement("span");
        swatch.className = "color-swatch";
        swatch.style.backgroundColor = swatchColor;
        swatch.setAttribute("aria-hidden", "true");
        nameTitle.appendChild(swatch);
        nameBlock.classList.add("row__name--swatch");
      }
      if (p.url) {
        const link = document.createElement("a");
        link.className = "row__name-link";
        link.href = p.url;
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = p.name;
        nameTitle.appendChild(link);
      } else {
        nameTitle.appendChild(document.createTextNode(p.name));
      }
      const msrp = document.createElement("div");
      msrp.className = "row__msrp";
      msrp.textContent = VENDOR
        ? "Minimum " + p.batch + " " + p.unit + "s, in multiples of " + p.batch
        : "MSRP " + fmt(p.msrp);
      const stockBadge = document.createElement("div");
      stockBadge.className = "stock-badge";
      stockBadge.hidden = true;
      const stockNote = document.createElement("div");
      stockNote.className = "row__stock-note";
      stockNote.setAttribute("role", "status");
      nameBlock.appendChild(nameTitle);
      nameBlock.appendChild(msrp);
      nameBlock.appendChild(stockBadge);
      nameBlock.appendChild(stockNote);

      const chips = document.createElement("div");
      chips.className = "row__chips";
      const chipEls = {};
      if (VENDOR) {
        const chip = document.createElement("div");
        chip.className = "chip is-active";
        chip.innerHTML = '<div class="chip__tier"></div><div class="chip__price"></div>';
        chip.firstChild.textContent = "Per " + p.unit;
        chip.lastChild.textContent = fmt(p.price);
        chips.appendChild(chip);
      }
      (VENDOR ? [] : TIER_ORDER).forEach((t) => {
        const chip = document.createElement("div");
        chip.className = "chip";

        const tierEl = document.createElement("div");
        tierEl.className = "chip__tier";
        tierEl.textContent = t;

        const priceEl = document.createElement("div");
        priceEl.className = "chip__price";
        priceEl.textContent = fmt(p.tiers[t]);

        const discountEl = document.createElement("div");
        discountEl.className = "chip__discount";
        discountEl.textContent = "-" + Math.round((1 - p.tiers[t] / p.msrp) * 100) + "%";

        chip.appendChild(tierEl);
        chip.appendChild(priceEl);
        chip.appendChild(discountEl);
        chips.appendChild(chip);
        chipEls[t] = chip;
      });

      const qtyWrap = document.createElement("div");
      qtyWrap.className = "row__qty";
      const input = document.createElement("input");
      input.type = "number";
      input.min = "0";
      input.value = "0";
      input.setAttribute("aria-label", "Quantity for " + p.name);
      input.inputMode = "numeric";
      if (IS_TOUCH) {
        // Tapping the pre-filled "0" would otherwise leave you typing "05".
        input.addEventListener("focus", () => {
          if (input.value === "0") input.value = "";
        });
        input.addEventListener("blur", () => {
          if (input.value === "") input.value = "0";
        });
      }
      input.addEventListener("input", (e) => {
        let v = Math.max(0, parseInt(e.target.value, 10) || 0);
        const cap = capFor(p.name, p.batch);
        if (cap !== null && v > cap) {
          v = cap;
          e.target.value = String(cap);
          stockNote.textContent = "Only " + cap + " in stock";
        } else if (cap !== 0) {
          stockNote.textContent = "";
        }
        state.qty[key] = v;
        render();
      });
      qtyWrap.appendChild(input);
      if (VENDOR) addStepper(qtyWrap, input, key, p, stockNote);

      const total = document.createElement("div");
      total.className = "row__total";
      total.textContent = fmt(0);

      row.appendChild(nameBlock);
      row.appendChild(chips);
      row.appendChild(qtyWrap);
      row.appendChild(total);
      inner.appendChild(row);

      rowRefs[key] = { totalEl: total, chipEls, msrp: p.msrp, tiers: p.tiers, name: p.name, batch: p.batch || 1, input, stockNote, stockBadge, row };
    });

    card.appendChild(inner);
    els.catalog.appendChild(card);
  });

  buildFeedbackCard();

  // ---------- stock limits ----------

  // The most that can be ordered: the stock level, cut down to whole batches
  // on the vendor page.
  function capFor(name, batch) {
    const n = stock[normalizeName(name)];
    if (typeof n !== "number") return null;
    return batch ? n - (n % batch) : n;
  }

  // Vendor quantity box: minus and plus move one batch at a time, and a typed
  // number that is not a full batch is rounded up to the next one.
  function addStepper(wrap, input, key, p, stockNote) {
    input.step = String(p.batch);
    const set = (v) => {
      const cap = capFor(p.name, p.batch);
      v = Math.max(0, v);
      if (cap !== null && v > cap) {
        v = cap;
        stockNote.textContent = cap ? "Only " + cap + " available" : "";
      }
      input.value = String(v);
      state.qty[key] = v;
      render();
    };
    const button = (label, text, direction) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "step";
      b.textContent = text;
      b.setAttribute("aria-label", label + " " + p.batch + " " + p.name);
      b.addEventListener("click", () => {
        stockNote.textContent = "";
        const q = state.qty[key] || 0;
        const n = direction > 0 ? Math.floor(q / p.batch) + 1 : Math.ceil(q / p.batch) - 1;
        set(n * p.batch);
      });
      return b;
    };
    wrap.insertBefore(button("Remove", "\u2212", -1), input);
    wrap.appendChild(button("Add", "+", 1));
    input.addEventListener("change", () => {
      const q = state.qty[key] || 0;
      if (q % p.batch === 0) return;
      const up = Math.ceil(q / p.batch) * p.batch;
      stockNote.textContent = "Rounded up to " + up + " (sold in " + p.batch + "s)";
      set(up);
    });
  }

  // Apply the current stock to every row: sold-out items are disabled, and any
  // quantity already above what's available is brought down to it.
  function applyStock() {
    let changed = false;
    Object.keys(rowRefs).forEach((key) => {
      const ref = rowRefs[key];
      const cap = capFor(ref.name, VENDOR ? ref.batch : 0);
      ref.row.querySelectorAll(".step").forEach((b) => {
        b.disabled = cap === 0;
      });
      if (cap === null) {
        ref.input.disabled = false;
        ref.input.removeAttribute("max");
        ref.stockNote.textContent = "";
        ref.stockBadge.hidden = true;
        ref.row.classList.remove("row--soldout");
        return;
      }
      ref.input.max = String(cap);
      ref.input.disabled = cap === 0;
      ref.row.classList.toggle("row--soldout", cap === 0);
      // Badge beside the product: sold out, or running low.
      if (cap === 0) {
        ref.stockBadge.textContent = "Out of stock";
        ref.stockBadge.className = "stock-badge stock-badge--out";
        ref.stockBadge.hidden = false;
      } else if (cap < lowStockThreshold(ref.name)) {
        ref.stockBadge.textContent = "Low stock: " + cap + " left";
        ref.stockBadge.className = "stock-badge stock-badge--low";
        ref.stockBadge.hidden = false;
      } else {
        ref.stockBadge.hidden = true;
      }
      if (cap === 0) {
        ref.stockNote.textContent = "";
      } else if (ref.stockNote.textContent === "Out of stock") {
        ref.stockNote.textContent = "";
      }
      if ((state.qty[key] || 0) > cap) {
        state.qty[key] = cap;
        ref.input.value = String(cap);
        ref.stockNote.textContent = cap === 0 ? "" : "Only " + cap + " in stock";
        changed = true;
      }
    });
    if (changed) render();
  }

  async function loadStock() {
    try {
      const res = await fetch("/api/inventory" + (US ? "?region=us" : ""), { cache: "no-store" });
      const data = await res.json();
      if (res.ok && data.ok && data.stock) {
        stock = data.stock;
        applyStock();
      }
    } catch (e) {
      /* no limits shown; the server still checks on submit */
    }
  }

  loadStock();
  // A page left open all day: refresh when the tab comes back into view.
  let lastStockAt = Date.now();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - lastStockAt > 5 * 60 * 1000) {
      lastStockAt = Date.now();
      loadStock();
    }
  });

  els.submitBtn.addEventListener("click", submitOrder);

  // ---------- feedback ----------

  // A last card under the catalog where a customer can write to us. Posts to
  // /api/submit-feedback, which forwards it to Slack and email.
  function buildFeedbackCard() {
    const card = document.createElement("section");
    card.className = "category-card feedback";
    card.innerHTML =
      '<div class="gold-strap"></div>' +
      '<div class="category-card__inner feedback__inner">' +
      '<h2 class="category-title">Feedback</h2>' +
      '<p class="feedback__lead">Missing a product, a pricing question, or an idea to make this easier? Tell us and it goes straight to the LockboxTCG team.</p>' +
      '<textarea class="feedback__input" id="feedbackInput" rows="4" maxlength="2000" placeholder="Write your message here" aria-label="Your feedback"></textarea>' +
      '<input class="feedback__trap" id="feedbackTrap" type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">' +
      '<div class="feedback__actions">' +
      '<span class="feedback__status" id="feedbackStatus" role="status"></span>' +
      '<button type="button" class="btn btn--primary" id="feedbackSend" disabled>Send feedback</button>' +
      "</div>" +
      "</div>";
    els.catalog.appendChild(card);

    const input = card.querySelector("#feedbackInput");
    const trap = card.querySelector("#feedbackTrap");
    const send = card.querySelector("#feedbackSend");
    const status = card.querySelector("#feedbackStatus");
    let sending = false;

    function setStatus(text, isError) {
      status.textContent = text;
      status.classList.toggle("is-error", Boolean(isError));
    }

    input.addEventListener("input", () => {
      send.disabled = sending || !input.value.trim();
      if (status.textContent) setStatus("");
    });

    send.addEventListener("click", async () => {
      const message = input.value.trim();
      if (!message || sending) return;
      sending = true;
      send.disabled = true;
      send.textContent = "Sending…";
      setStatus("");
      try {
        const res = await fetch("/api/submit-feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            slug: DATA.slug,
            customerName: DATA.customerName,
            customerEmail: DATA.customerEmail,
            contactName: DATA.contactName || null,
            monthLabel: DATA.monthLabel,
            message,
            website: trap.value
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) throw new Error(data.error || "Could not send your feedback. Please try again.");
        input.value = "";
        setStatus("Thanks, we got your message.");
        send.textContent = "Send feedback";
      } catch (err) {
        setStatus(err.message || "Could not send your feedback. Please try again.", true);
        send.textContent = "Send feedback";
        send.disabled = !input.value.trim();
      } finally {
        sending = false;
      }
    });
  }

  // ---------- submit ----------

  async function submitOrder() {
    if (els.submitBtn.disabled || state.submitting) return;

    let grossValue = 0;
    Object.keys(rowRefs).forEach((key) => {
      grossValue += (state.qty[key] || 0) * rowRefs[key].msrp;
    });
    const tier = resolveTier(grossValue);

    let netSubtotal = 0;
    const items = [];
    Object.keys(rowRefs).forEach((key) => {
      const ref = rowRefs[key];
      const q = state.qty[key] || 0;
      if (q <= 0) return;
      const unitPrice = tier ? ref.tiers[tier] : ref.msrp;
      const lineTotal = q * unitPrice;
      netSubtotal += lineTotal;
      items.push({ name: ref.name, qty: q, msrp: ref.msrp, unitPrice, lineTotal });
    });
    const saved = Math.max(0, grossValue - netSubtotal);

    const signature = cartSignature();

    state.submitting = true;
    state.error = null;
    render();

    try {
      const res = await fetch("/api/submit-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: DATA.slug,
          customerName: DATA.customerName,
          customerEmail: DATA.customerEmail,
          contactName: DATA.contactName || null,
          companyName: DATA.companyName || null,
          newCustomer: Boolean(DATA.intake),
          vendor: VENDOR,
          region: DATA.region,
          monthLabel: DATA.monthLabel,
          tier,
          items,
          grossValue,
          netSubtotal,
          saved
        })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.ok) {
        throw new Error(body.error || "Something went wrong sending your order.");
      }
      state.submitted = true;
      state.sentSignature = signature;

      const order = { at: Date.now(), monthLabel: DATA.monthLabel, tier, grossValue, netSubtotal, saved, items };
      state.lastOrder = order;
      rememberOrder(order);
      showOrderBanner(order);
      openOrderModal(order);
    } catch (err) {
      state.error = err.message || "Something went wrong sending your order.";
      // Rejected for stock: pull the latest levels so the quantity boxes catch up.
      if (/not enough stock/i.test(state.error)) loadStock();
    } finally {
      state.submitting = false;
      render();
    }
  }

  // ---------- order placed: confirmation dialog + banner ----------

  const ORDER_KEY = "lockbox-last-order:" + DATA.slug;
  let lastFocus = null;

  // Fingerprint of the cart (which products, how many). Used to keep the
  // Submit button on "Order placed" until the quantities actually change.
  function cartSignature() {
    return Object.keys(state.qty)
      .filter((k) => state.qty[k] > 0)
      .sort()
      .map((k) => k + ":" + state.qty[k])
      .join("|");
  }

  function formatWhen(ms) {
    return new Date(ms).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" });
  }

  // Remembered on this device only, so coming back to the page later in the
  // month still shows that an order went through. Storage can be blocked
  // (private mode etc.); the on-screen confirmation works without it.
  function rememberOrder(order) {
    try {
      localStorage.setItem(ORDER_KEY, JSON.stringify(order));
    } catch (e) {
      /* ignore */
    }
  }

  function recallOrder() {
    try {
      const order = JSON.parse(localStorage.getItem(ORDER_KEY) || "null");
      return order && order.monthLabel === DATA.monthLabel ? order : null;
    } catch (e) {
      return null;
    }
  }

  function orderLine(label, amount, extraClass) {
    const line = document.createElement("div");
    line.className = "order-line" + (extraClass ? " " + extraClass : "");
    const l = document.createElement("span");
    l.textContent = label;
    const a = document.createElement("span");
    a.className = "order-line__amount";
    a.textContent = amount;
    line.appendChild(l);
    line.appendChild(a);
    return line;
  }

  function showOrderBanner(order) {
    if (!els.orderBanner) return;
    els.orderBannerDetail.textContent =
      formatWhen(order.at) + " · " + fmt(order.netSubtotal) + CURRENCY + (order.tier && !VENDOR ? " · " + order.tier + " tier" : "") +
      ". We'll follow up by email with your invoice and timeline.";
    els.orderBanner.hidden = false;
  }

  function openOrderModal(order) {
    if (!els.orderModal) return;
    els.orderModalLead.textContent = "Thanks, " + DATA.customerName + ". We've received your " + order.monthLabel + " order.";

    const box = els.orderModalSummary;
    box.textContent = "";
    order.items.forEach((it) => box.appendChild(orderLine(it.name + " × " + it.qty, fmt(it.lineTotal))));

    const totals = document.createElement("div");
    totals.className = "order-totals";
    totals.appendChild(orderLine("Placed", formatWhen(order.at)));
    if (order.tier && !VENDOR) totals.appendChild(orderLine("Tier", order.tier));
    if (order.saved > 0) totals.appendChild(orderLine("You saved", fmt(order.saved), "order-line--saving"));
    totals.appendChild(orderLine("Subtotal", fmt(order.netSubtotal) + CURRENCY, "order-line--total"));
    box.appendChild(totals);

    lastFocus = document.activeElement;
    els.orderModal.hidden = false;
    document.body.style.overflow = "hidden";
    els.orderModalClose.focus();
  }

  function closeOrderModal() {
    if (!els.orderModal || els.orderModal.hidden) return;
    els.orderModal.hidden = true;
    document.body.style.overflow = "";
    if (lastFocus && lastFocus.focus) lastFocus.focus();
    // The banner sits near the top of the page; bring it into view.
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function startNewOrder() {
    state.qty = {};
    state.submitted = false;
    state.sentSignature = null;
    state.error = null;
    document.querySelectorAll(".row__qty input").forEach((input) => {
      input.value = "0";
    });
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  if (els.orderModal) {
    els.orderModalClose.addEventListener("click", closeOrderModal);
    els.orderModalBackdrop.addEventListener("click", closeOrderModal);
    els.orderBannerView.addEventListener("click", () => {
      if (state.lastOrder) openOrderModal(state.lastOrder);
    });
    els.orderBannerNew.addEventListener("click", startNewOrder);
    document.addEventListener("keydown", (e) => {
      if (els.orderModal.hidden) return;
      if (e.key === "Escape") closeOrderModal();
      // One focusable control in the dialog, so keep focus on it.
      if (e.key === "Tab") {
        e.preventDefault();
        els.orderModalClose.focus();
      }
    });
  }

  // ---------- derived render ----------

  function render() {
    // Tier is resolved from list-price (MSRP) order value, then that tier's
    // wholesale rates are applied to compute the actual amount owed — this
    // avoids the price/tier circularity that using net value would create.
    let grossValue = 0;
    Object.keys(rowRefs).forEach((key) => {
      grossValue += (state.qty[key] || 0) * rowRefs[key].msrp;
    });
    const tier = resolveTier(grossValue);

    let netSubtotal = 0;
    Object.keys(rowRefs).forEach((key) => {
      const ref = rowRefs[key];
      const q = state.qty[key] || 0;
      const unit = tier ? ref.tiers[tier] : ref.msrp;
      const lineTotal = q * unit;
      netSubtotal += lineTotal;
      ref.totalEl.textContent = fmt(lineTotal);
      ref.totalEl.classList.toggle("is-zero", lineTotal === 0);
      TIER_ORDER.forEach((t) => {
        if (ref.chipEls[t]) ref.chipEls[t].classList.toggle("is-active", t === tier);
      });
    });

    const saved = Math.max(0, grossValue - netSubtotal);

    let progressLabel, pct;
    if (!tier) {
      const toGo = TIER_THRESHOLDS.Starter - grossValue;
      progressLabel = toGo > 0 ? fmt(toGo) + " to unlock Starter pricing" : "Starter pricing unlocked";
      pct = Math.min(100, (grossValue / TIER_THRESHOLDS.Starter) * 100);
    } else if (DATA.lockedTier) {
      progressLabel = DATA.lockedTier + " pricing on every order";
      pct = 100;
    } else if (tier === "Volume") {
      progressLabel = "Top tier unlocked";
      pct = 100;
    } else {
      const next = TIER_ORDER[TIER_ORDER.indexOf(tier) + 1];
      const span = TIER_THRESHOLDS[next] - TIER_THRESHOLDS[tier];
      progressLabel = fmt(TIER_THRESHOLDS[next] - grossValue) + " to " + next + " tier";
      pct = Math.min(100, Math.max(0, ((grossValue - TIER_THRESHOLDS[tier]) / span) * 100));
    }

    els.tierBadge.textContent = tier ? tier + " tier" : "Below minimum";
    if (tier) {
      els.tierBadge.setAttribute("data-tier", tier);
    } else {
      els.tierBadge.removeAttribute("data-tier");
    }

    els.progressLabel.textContent = progressLabel;
    els.progressFill.style.width = pct + "%";

    els.statGross.textContent = fmt(grossValue);
    els.statSaved.textContent = fmt(saved);

    els.footerSubtotal.textContent = fmt(netSubtotal);
    els.footerDiscount.textContent = fmt(saved);
    els.footerTier.textContent = tier || "—";

    const belowMinimum = !tier || grossValue <= 0;
    // Only possible while a vendor is still typing in a box.
    const partBatch = VENDOR
      ? rowRefs[Object.keys(rowRefs).find((k) => (state.qty[k] || 0) % rowRefs[k].batch !== 0)]
      : null;
    // True while the cart is exactly what was just sent; changing any
    // quantity makes it a different order again.
    const alreadySent = state.submitted && cartSignature() === state.sentSignature;
    els.submitBtn.disabled = belowMinimum || Boolean(partBatch) || state.submitting || alreadySent;
    if (els.submitLabel) {
      els.submitLabel.textContent = state.submitting ? "Sending…" : alreadySent ? "Order placed" : "Submit order";
    }
    if (els.orderBannerNew) els.orderBannerNew.hidden = grossValue <= 0;

    els.submitNote.classList.toggle("submit-note--error", !!state.error);
    if (state.error) {
      els.submitNote.textContent = state.error;
    } else if (state.submitting) {
      els.submitNote.textContent = "Sending…";
    } else if (alreadySent) {
      els.submitNote.textContent = "Sent to LockboxTCG. Change your quantities to place another order.";
    } else if (partBatch) {
      els.submitNote.textContent = partBatch.name + " is sold in batches of " + partBatch.batch;
    } else if (belowMinimum && (DATA.lockedTier || VENDOR)) {
      els.submitNote.textContent = "Add items to place an order";
    } else if (belowMinimum) {
      els.submitNote.textContent = "Add at least $" + TIER_THRESHOLDS.Starter + CURRENCY + " (MSRP) to submit an order";
    } else {
      els.submitNote.textContent = "Sends your order straight to LockboxTCG";
    }
  }

  // ---------- new-customer sign-up ----------

  // The shared portal for stores that are not in the directory starts with a
  // short form. What they enter becomes the customer on their order (and on
  // feedback). It is remembered on this device so a return visit goes
  // straight to the order form; the sign-up alert is sent once, on first entry.
  function initIntake() {
    const INTAKE_KEY = "lockbox-intake:" + DATA.slug;
    const modal = document.getElementById("intakeModal");
    const form = document.getElementById("intakeForm");
    const fName = document.getElementById("intakeName");
    const fEmail = document.getElementById("intakeEmail");
    const fCompany = document.getElementById("intakeCompany");
    const fTrap = document.getElementById("intakeTrap");
    const errorEl = document.getElementById("intakeError");
    const cancel = document.getElementById("intakeCancel");
    const submit = document.getElementById("intakeSubmit");
    const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
    let info = null;
    let busy = false;

    try {
      const saved = JSON.parse(localStorage.getItem(INTAKE_KEY) || "null");
      if (saved && saved.name && saved.email && saved.company) info = saved;
    } catch (e) {
      /* storage blocked: they just fill it in again */
    }

    function showSlot() {
      els.customerSlot.textContent = "";
      const label = document.createElement("span");
      label.textContent = info.company;
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "customer-slot__edit";
      edit.textContent = "Edit";
      edit.addEventListener("click", openForm);
      els.customerSlot.appendChild(label);
      els.customerSlot.appendChild(edit);
    }

    function apply() {
      DATA.customerName = info.company;
      DATA.customerEmail = info.email;
      DATA.contactName = info.name;
      showSlot();
    }

    function openForm() {
      fName.value = info ? info.name : "";
      fEmail.value = info ? info.email : "";
      fCompany.value = info ? info.company : "";
      errorEl.textContent = "";
      cancel.hidden = !info;
      modal.hidden = false;
      document.body.style.overflow = "hidden";
      fName.focus();
    }

    function closeForm() {
      modal.hidden = true;
      document.body.style.overflow = "";
    }

    cancel.addEventListener("click", closeForm);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy) return;
      const next = { name: fName.value.trim(), email: fEmail.value.trim(), company: fCompany.value.trim() };
      if (!next.name || !next.company) {
        errorEl.textContent = "Please enter your name and your " + (VENDOR ? "vendor name." : "store or company.");
        return;
      }
      if (!EMAIL_RE.test(next.email)) {
        errorEl.textContent = "Please enter a valid email address.";
        return;
      }
      errorEl.textContent = "";
      const firstTime = !info;
      info = next;
      try {
        localStorage.setItem(INTAKE_KEY, JSON.stringify(info));
      } catch (err) {
        /* ignore */
      }
      apply();
      closeForm();
      if (firstTime) {
        // Alert to the team; never blocks the visitor.
        fetch("/api/new-customer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug: DATA.slug, ...info, vendor: VENDOR, region: DATA.region, website: fTrap.value })
        }).catch(() => {});
      }
    });

    if (info) apply();
    else {
      els.customerSlot.textContent = "New customer";
      openForm();
    }
  }

  if (DATA.intake) initIntake();

  const remembered = recallOrder();
  if (remembered) {
    state.lastOrder = remembered;
    showOrderBanner(remembered);
  }

  render();
})();
