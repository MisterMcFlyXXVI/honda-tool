// Vercel serverless function: reads our own store's public inventory pages
// (Ourisman Honda of Frederick) and returns clean JSON for the app.
// No customer data passes through here. Host is hard-coded; only whitelisted filters are forwarded.
const HOST = "https://www.ourismanhondaoffrederick.com";
const money = (s) => { const n = parseFloat(String(s || "").replace(/[^0-9.]/g, "")); return isNaN(n) ? null : n; };
const range = (lo, hi) => (lo || hi) ? `${lo || 0}-${hi || 999999}` : "";

module.exports = async (req, res) => {
  try {
    const q = req.query || {};
    const used = q.cond === "used";
    const p = new URLSearchParams();
    if (used) p.set("make", "Honda");                       // used lot also holds other brands
    if (q.model) p.set("model", String(q.model).slice(0, 40));
    if (q.trim) p.set("trim", String(q.trim).slice(0, 40));
    const yr = (q.yMin || q.yMax) ? `${q.yMin || q.yMax}-${q.yMax || q.yMin}` : "";
    if (/^\d{4}-\d{4}$/.test(yr)) p.set("year", yr);
    const pr = range(parseInt(q.pMin, 10) || 0, parseInt(q.pMax, 10) || 0);
    if (pr) p.set("internetPrice", pr);
    if (["AWD", "FWD"].includes(q.drive)) p.set("normalDriveLine", q.drive);
    if (q.lot === "1") p.set("status", "1-1");              // on the lot only
    if (["internetPrice asc", "internetPrice desc"].includes(q.sort)) p.set("sortBy", q.sort);
    const start = Math.max(0, parseInt(q.start, 10) || 0);
    if (start) p.set("start", String(start));

    const url = `${HOST}/${used ? "used" : "new"}-inventory/index.htm?${p}`;
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; StoreInventoryTool)", Accept: "text/html" } });
    if (!r.ok) throw new Error("Store site returned " + r.status);
    const html = await r.text();
    const i = html.indexOf('"WIS":{');
    if (i < 0) throw new Error("Inventory data not found on page (site layout may have changed)");
    const { value: w } = readJson(html, i + 6);

    const items = (w.inventory || []).map((v) => {
      const d = (v.pricing && v.pricing.dprice) || [];
      const by = (c) => money((d.find((x) => x.typeClass === c) || {}).value);
      const allIn = by("internetPrice") ?? money(v.pricing && v.pricing.retailPrice);
      const doc = by("documentFee") || 0;
      const attr = (n) => ((v.attributes || []).find((a) => a.name === n) || {}).value || "";
      const tr = (n) => ((v.trackingAttributes || []).find((a) => a.name === n) || {}).value || "";
      return {
        year: v.year, model: v.model, trim: v.trim, body: v.bodyStyle, cond: v.condition,
        stock: v.stockNumber, msrp: by("msrp"), allIn, doc,
        price: allIn != null ? allIn - doc : null,           // before the processing fee (app adds its own)
        ext: attr("exteriorColor"), int: attr("interiorColor"), engine: attr("engine"),
        drive: attr("normalDriveLine"), mpg: attr("fuelEconomy"), miles: tr("odometer"),
        onLot: v.status === "live" && (v.statusInt === 1 || v.statusInt === undefined),
        img: v.images && v.images[0] ? v.images[0].uri : "",
        link: v.link ? HOST + v.link : "",
      };
    });
    const f = {};
    (w.facets || []).forEach((x) => { f[x.id] = x; });
    const vals = (id) => ((f[id] && f[id].values) || []).map((x) => ({ v: x.value, n: x.count }));
    const rng = (id) => { const x = f[id] && f[id].values && f[id].values[0]; return x ? { min: x.min, max: x.max } : null; };

    res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
    res.status(200).json({
      total: w.pageInfo.totalCount, pageSize: w.pageInfo.pageSize, start: w.pageInfo.pageStart, items,
      facets: { trims: vals("trim"), years: rng("year"), prices: rng("internetPrice"), drives: vals("normalDriveLine") },
      source: url,
    });
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
};

// Parse one JSON value starting at index i (balanced braces, string-aware).
function readJson(s, i) {
  let depth = 0, inStr = false, esc = false;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return { value: JSON.parse(s.slice(i, j + 1)) };
  }
  throw new Error("Could not read inventory data");
}
