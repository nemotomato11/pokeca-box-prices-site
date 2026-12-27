"use strict";
const CFG = window.SHARE_SITE_CONFIG || {};
const DATA_URL = new URLSearchParams(location.search).get("data") || CFG.dataUrl || "data/latest.json";
const REFRESH_MS = (CFG.refreshMinutes || 3) * 60 * 1000;
const COLORS = ["#1565c0","#c62828","#2e7d32","#6a1b9a","#ef6c00","#00838f","#ad1457","#4527a0","#558b2f","#795548","#0277bd","#d84315"];

let data = null;          // 現在表示中のJSON
let pendingData = null;   // 反映待ちの新しいJSON
const state = {
  q: "", mailOnly: false, noDedOnly: false, source: "", shop: "",
  sort: "release", density: localStorage.getItem("share-density") || "standard",
  open: new Set(JSON.parse(localStorage.getItem("share-open") || "[]")),
  graph: {}, // boxId -> {period, mode, hidden:Set}
};
let holdings = JSON.parse(localStorage.getItem("share-holdings") || "[]"); // {id, shrink:bool, qty}
let sellMailOnly = false;

const $ = (id) => document.getElementById(id);
const yen = (n) => n == null ? "—" : n.toLocaleString("ja-JP") + "円";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const shopBySlug = () => Object.fromEntries((data.shops || []).map(s => [s.slug, s]));

function fmtDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}/${d.getMonth()+1}/${d.getDate()} ${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`;
}
function elapsed(iso) {
  if (!iso) return null;
  const h = (Date.now() - new Date(iso).getTime()) / 3600000;
  if (h < 1) return {text: "1時間以内", cls: "f6", hours: h};
  const label = h < 24 ? `${Math.floor(h)}時間前` : `${Math.floor(h/24)}日${Math.floor(h%24)}時間前`;
  return {text: label, cls: h <= 6 ? "f6" : h <= 24 ? "f24" : "f36", hours: h};
}
function diffHtml(cur, base, compact) {
  if (cur == null || base == null) return "";
  const d = cur - base;
  if (d === 0) return compact ? "" : ` <span class="diff flat">前夜比 ▶︎ 0円</span>`;
  const cls = d > 0 ? "up" : "down", mark = d > 0 ? "▲" : "▼";
  return ` <span class="diff ${cls}">前夜比 ${mark} ${Math.abs(d).toLocaleString("ja-JP")}円</span>`;
}
function badges(o) {
  const shops = shopBySlug();
  const s = shops[o.shopSlug] || {};
  let h = "";
  if (o.mailBuyback === "mail") h += `<span class="badge mail">郵送対応</span>`;
  if (s.noDeduction === "full") h += `<span class="badge noded">減額なし</span>`;
  if (s.noDeduction === "target") h += `<span class="badge noded">対象商品のみ減額なし</span>`;
  h += o.sourceType === "official_site"
    ? `<span class="badge">公式サイト</span>` : `<span class="badge">𝕏 X投稿</span>`;
  if (o.viaChatGpt) h += `<span class="badge">ChatGPTで特定</span>`;
  return h;
}
function filteredOffers(box) {
  const shops = shopBySlug();
  return box.offers.filter(o =>
    (!state.mailOnly || o.mailBuyback === "mail") &&
    (!state.noDedOnly || (shops[o.shopSlug] || {}).noDeduction) &&
    (!state.source || o.sourceType === state.source) &&
    (!state.shop || o.shopSlug === state.shop));
}
function bestOf(offers, key) {
  const priced = offers.filter(o => o[key] != null);
  if (!priced.length) return null;
  const max = Math.max(...priced.map(o => o[key]));
  const tops = priced.filter(o => o[key] === max);
  const rest = priced.filter(o => o[key] < max).sort((a,b) => b[key]-a[key]);
  return {price: max, offer: tops[0], tieCount: tops.length,
          nextDiff: rest.length ? max - rest[0][key] : null};
}
function bestCol(box, offers, key, baseKey, label) {
  const compact = state.density === "compact";
  const best = bestOf(offers, key);
  if (!best) return `<div class="best-col"><div class="best-label">${label}</div>
    <div class="no-price">${compact ? "掲載なし" : "価格なし"}</div>
    ${compact ? "" : `<div class="best-sub">掲載中の価格はありません</div>`}</div>`;
  const o = best.offer;
  const base = (!state.mailOnly && !state.noDedOnly && !state.source && !state.shop && key === "price")
    ? box.baselineBestPrice : o[baseKey];
  const el = elapsed(o.infoAt || o.updatedAt);
  const tie = best.tieCount > 1 ? ` ほか${best.tieCount - 1}店` : "";
  const next = best.nextDiff != null ? `<div class="best-sub">（次点との差 ${best.nextDiff.toLocaleString("ja-JP")}円）</div>` : "";
  const dateLabel = o.sourceType === "official_site"
    ? `${fmtDateTime(o.infoAt || o.updatedAt)}時点` : `投稿日 ${o.postDate || (o.infoAt || "").slice(0,10)}`;
  const warn = el && el.hours >= 24 ? `<div class="warn">最高値は24時間以上前の情報です</div>` : "";
  return `<div class="best-col">
    <div class="best-label">${label}</div>
    <div class="best-price">${best.price.toLocaleString("ja-JP")}<span class="yen">円</span>${diffHtml(best.price, base, compact)}</div>
    <div class="best-shop">${esc(o.shop)}${tie}</div>${next}
    <div class="badges">${badges(o)}<span class="offer-meta">${esc(dateLabel)}</span>
    ${el ? `<span class="fresh ${el.cls}">● ${el.text}</span>` : ""}</div>${warn}</div>`;
}
function offerRows(box, offers) {
  const rows = [];
  for (const o of offers) {
    if (o.price != null) rows.push({o, price: o.price, shrink: true, base: o.baselinePrice, qty: o.remainingQty, url: o.sourceUrl});
    if (o.priceNoShrink != null) rows.push({o, price: o.priceNoShrink, shrink: false, base: o.baselinePriceNoShrink, qty: o.remainingQtyNoShrink, url: o.sourceUrlNoShrink || o.sourceUrl});
  }
  rows.sort((a,b) => b.price - a.price);
  const bestShrink = bestOf(offers, "price"), bestNo = bestOf(offers, "priceNoShrink");
  return rows.map(r => {
    const o = r.o, el = elapsed(o.infoAt || o.updatedAt);
    const isBest = r.shrink ? bestShrink && r.price === bestShrink.price
                            : bestNo && r.price === bestNo.price;
    const link = r.url ? ` <a href="${esc(r.url)}" target="_blank" rel="noopener">出典</a>` : "";
    return `<div class="offer-row">
      <div class="offer-main">
        <span class="offer-shop">${esc(o.shop)}</span>
        <span class="badge">${r.shrink ? "シュリンク有り" : "シュリンク無し"}</span>
        ${r.qty != null ? `<span class="offer-meta">残り${r.qty}点</span>` : ""}
        <div class="badges">${badges(o)}
          <span class="offer-meta">${o.sourceType === "official_site" ? fmtDateTime(o.infoAt || o.updatedAt) + "時点" : "投稿日 " + esc(o.postDate || "")}</span>
          ${el ? `<span class="fresh ${el.cls}">● ${el.text}</span>` : ""}${link}</div>
      </div>
      <div class="offer-price${isBest ? " best" : ""}">${yen(r.price)}<div>${diffHtml(r.price, r.base, false)}</div></div>
    </div>`;
  }).join("");
}

/* ---------- グラフ ---------- */
const PERIODS = [["1d","1日",1],["1w","1週間",7],["1m","1ヶ月",30],["3m","3ヶ月",90],["6m","半年",180],["1y","1年",365]];
function graphState(boxId) {
  return state.graph[boxId] ||= {period: "1w", mode: "top6", hidden: new Set()};
}
function visibleSeries(box) {
  const g = graphState(box.id);
  const all = (box.history?.series || []).filter(s => s.points.length);
  let chosen;
  if (g.mode === "all") chosen = all;
  else {
    const live = all.filter(s => !s.stale)
      .sort((a,b) => (b.points.at(-1)[1] || 0) - (a.points.at(-1)[1] || 0)).slice(0, 6);
    chosen = [...live, ...all.filter(s => s.stale)];
  }
  return chosen.map((s, i) => ({...s, color: COLORS[i % COLORS.length],
                                shown: !g.hidden.has(s.shopSlug)}));
}
function graphHtml(box) {
  const g = graphState(box.id);
  const series = visibleSeries(box);
  const totalPoints = series.reduce((n,s) => n + s.points.length, 0);
  if (totalPoints <= 1) return `<div class="graph-box"><div class="best-label">価格推移</div>
    <p class="offer-meta">変動はまだ記録されていません</p></div>`;
  return `<div class="graph-box" data-graph="${box.id}">
    <div class="best-label">価格推移（シュリンク有り）</div>
    <div class="graph-readout" id="readout-${box.id}">線をタップ／ドラッグで価格を表示</div>
    <canvas class="graph" id="canvas-${box.id}"></canvas>
    <div class="graph-controls">
      ${PERIODS.map(([k,label]) => `<button type="button" data-period="${k}" class="${g.period===k?"on":""}">${label}</button>`).join("")}
      <button type="button" data-mode="top6" class="${g.mode==="top6"?"on":""}">上位6店舗＋破線</button>
      <button type="button" data-mode="all" class="${g.mode==="all"?"on":""}">全店舗</button>
    </div>
    <div class="legend">${series.map(s =>
      `<button type="button" data-legend="${esc(s.shopSlug)}" class="${s.shown?"":"off"}">
       <span class="sw" style="background:${s.color}"></span>${esc(s.shop)}${s.stale ? "（36時間経過）" : ""}</button>`).join("")}
    </div></div>`;
}
function drawGraph(box) {
  const canvas = $(`canvas-${box.id}`);
  if (!canvas) return;
  const g = graphState(box.id);
  const days = PERIODS.find(p => p[0] === g.period)[2];
  const now = Date.now() / 1000, from = now - days * 86400;
  const series = visibleSeries(box).filter(s => s.shown)
    .map(s => ({...s, pts: s.points.filter(p => p[0] >= from && p[1] != null)}))
    .filter(s => s.pts.length);
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const ctx = canvas.getContext("2d"); ctx.scale(dpr, dpr);
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  ctx.strokeStyle = dark ? "#3a3a36" : "#dcdcd6"; ctx.fillStyle = dark ? "#a8a8a2" : "#5c5c58";
  ctx.font = "11px sans-serif";
  const padL = 64, padR = 10, padT = 10, padB = 24;
  const allPts = series.flatMap(s => s.pts);
  if (!allPts.length) { ctx.fillText("この期間の記録はありません", padL, H/2); return; }
  let min = Math.min(...allPts.map(p => p[1])), max = Math.max(...allPts.map(p => p[1]));
  if (min === max) { min *= 0.95; max *= 1.05; }
  const x = t => padL + (t - from) / (now - from) * (W - padL - padR);
  const y = v => padT + (max - v) / (max - min) * (H - padT - padB);
  for (let i = 0; i <= 4; i++) {
    const v = min + (max - min) * i / 4, yy = y(v);
    ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(W - padR, yy); ctx.stroke();
    ctx.fillText(Math.round(v).toLocaleString("ja-JP"), 4, yy + 4);
  }
  const fmtT = t => { const d = new Date(t * 1000);
    return days <= 1 ? `${d.getHours()}:${String(d.getMinutes()).padStart(2,"0")}`
                     : `${d.getMonth()+1}/${d.getDate()}`; };
  for (let i = 0; i <= 4; i++) {
    const t = from + (now - from) * i / 4;
    ctx.fillText(fmtT(t), x(t) - 14, H - 6);
  }
  for (const s of series) {
    ctx.strokeStyle = s.color; ctx.fillStyle = s.color; ctx.lineWidth = 2;
    ctx.setLineDash(s.stale ? [5,4] : []);
    ctx.beginPath();
    s.pts.forEach((p, i) => i ? ctx.lineTo(x(p[0]), y(p[1])) : ctx.moveTo(x(p[0]), y(p[1])));
    ctx.stroke(); ctx.setLineDash([]);
    for (const p of s.pts) { ctx.beginPath(); ctx.arc(x(p[0]), y(p[1]), 3, 0, 7); ctx.fill(); }
  }
  canvas._geom = {series, from, now, padL, padR, W};
}
function graphPointer(box, ev) {
  const canvas = $(`canvas-${box.id}`), readout = $(`readout-${box.id}`);
  if (!canvas?._geom) return;
  const rect = canvas.getBoundingClientRect();
  const {series, from, now, padL, padR, W} = canvas._geom;
  const t = from + (ev.clientX - rect.left - padL) / (W - padL - padR) * (now - from);
  let best = null;
  for (const s of series) for (const p of s.pts)
    if (!best || Math.abs(p[0] - t) < Math.abs(best.p[0] - t)) best = {s, p};
  if (best) readout.textContent =
    `${fmtDateTime(new Date(best.p[0]*1000).toISOString())}　${best.s.shop}　${yen(best.p[1])}` +
    (best.s.stale ? "（36時間経過・最終取得時点）" : "");
}

/* ---------- 一覧 ---------- */
function visibleBoxes() {
  const q = state.q.trim().toLowerCase();
  let boxes = data.boxes.map(box => ({box, offers: filteredOffers(box)}))
    .filter(({box, offers}) => offers.length &&
      (!q || box.name.toLowerCase().includes(q) || (box.code || "").toLowerCase().includes(q)));
  const best = ({offers}) => bestOf(offers, "price")?.price ?? -1;
  if (state.sort === "release") boxes.sort((a,b) => (b.box.releaseDate || "").localeCompare(a.box.releaseDate || ""));
  if (state.sort === "priceDesc") boxes.sort((a,b) => best(b) - best(a));
  if (state.sort === "priceAsc") boxes.sort((a,b) => best(a) - best(b));
  if (state.sort === "name") boxes.sort((a,b) => a.box.name.localeCompare(b.box.name, "ja"));
  return boxes;
}
function render() {
  if (!data) return;
  document.body.classList.toggle("compact", state.density === "compact");
  $("updatedAt").textContent = fmtDateTime(data.lastUpdated || data.updatedAt);
  const boxes = visibleBoxes();
  const conds = [state.mailOnly, state.noDedOnly, state.source, state.shop].filter(Boolean).length;
  $("condCount").textContent = conds ? `${conds} ` : "";
  $("condInfo").textContent = `${boxes.length}件表示`;
  $("listMeta").textContent =
    `${boxes.length}件表示・${state.density === "compact" ? "コンパクト" : "標準"}・シュリンク有り・無し最高値・前夜23:59比`;
  $("emptyMsg").hidden = boxes.length > 0;
  $("cards").innerHTML = boxes.map(({box, offers}, i) => {
    const open = state.open.has(box.id);
    const shopCount = new Set(offers.map(o => o.shopSlug)).size;
    const thumb = box.imageUrl && !box.imageUrl.startsWith("./blobs/")
      ? `<img class="thumb" src="${esc(box.imageUrl)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=thumb-none>画像なし</div>'">`
      : `<div class="thumb-none">画像なし</div>`;
    return `<article class="card" data-box="${box.id}">
      <div class="card-head">${thumb}
        <div class="card-title">
          <div><span class="rank">${i+1}</span><span class="box-name">${esc(box.name)}</span></div>
          <div class="box-sub">${esc(box.code || "")}${box.code && box.releaseDate ? " ・ " : ""}${box.releaseDate ? box.releaseDate.replaceAll("-","/") + "発売" : ""}</div>
        </div>
        <button type="button" class="toggle-btn" data-toggle="${box.id}" aria-expanded="${open}">${shopCount}店で買取 ${open ? "▴" : "▾"}</button>
      </div>
      <div class="best-cols">
        ${bestCol(box, offers, "price", "baselinePrice", "シュリンク有り最高値")}
        ${bestCol(box, offers, "priceNoShrink", "baselinePriceNoShrink", "シュリンク無し最高値")}
      </div>
      ${open ? `<div class="detail">${offerRows(box, offers)}${graphHtml(box)}</div>` : ""}
    </article>`;
  }).join("");
  for (const {box} of boxes) if (state.open.has(box.id)) drawGraph(box);
  renderBigMoves(); renderGuide(); renderSell();
}
function renderBigMoves() {
  const moves = data.bigMovements || [];
  $("bigMoves").innerHTML = moves.length ? `<div class="bigmove"><h2>大きな価格変動（前夜23:59比）</h2><ul>${
    moves.map(m => `<li>${esc(m.boxName)}：${yen(m.baselineBestPrice)} → ${yen(m.currentBestPrice)}
      <span class="diff ${m.diff > 0 ? "up" : "down"}">${m.diff > 0 ? "▲" : "▼"} ${Math.abs(m.diff).toLocaleString("ja-JP")}円（${m.diffPercent}%）</span>
      ${esc(m.bestShopName || "")}</li>`).join("")}</ul></div>` : "";
}
function renderGuide() {
  const shops = [...(data.shops || [])].sort((a,b) => a.displayName.localeCompare(b.displayName, "ja"));
  $("guidePanel").innerHTML = `<div style="width:100%">
    <p class="offer-meta">対象${shops.length}店舗。価格は情報から36時間で消えます（アヴィリール郵送は投稿日の23:59まで）。
    減額なし＝条件付きで減額なしと明記のある店舗、対象商品のみ減額なし＝対象商品だけ減額なしの店舗です。</p>
    <table class="shop-list"><tr><th>店舗</th><th>郵送</th><th>減額なし</th><th>掲載</th><th>最新</th></tr>
    ${shops.map(s => `<tr><td>${s.officialUrl ? `<a href="${esc(s.officialUrl)}" target="_blank" rel="noopener">${esc(s.displayName)}</a>` : esc(s.displayName)}
      <div class="offer-meta">${esc(s.formalName || "")}</div></td>
      <td>${s.mailBuyback === "mail" ? "郵送対応" : s.mailBuyback === "mail_window" ? "郵送窓口あり" : "不明"}</td>
      <td>${s.noDeduction === "full" ? "減額なし" : s.noDeduction === "target" ? "対象商品のみ" : "—"}</td>
      <td>${s.offerCount ?? 0}件</td><td>${esc(s.latestDate || "—")}</td></tr>`).join("")}
    </table></div>`;
}

/* ---------- 一括売却シミュレーション ---------- */
function saveHoldings() { localStorage.setItem("share-holdings", JSON.stringify(holdings)); }
function renderSell() {
  const panel = $("sellPanel");
  if (panel.hidden || !data) return;
  const boxById = Object.fromEntries(data.boxes.map(b => [b.id, b]));
  const options = [...data.boxes].sort((a,b) => a.name.localeCompare(b.name, "ja"))
    .map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("");
  const lines = holdings.map((h, i) => ({h, i, box: boxById[h.id]})).filter(x => x.box);
  // 店舗ごとの合計
  const shopTotals = new Map(); let bestTotal = 0; const breakdown = []; const unassessed = [];
  for (const {h, box} of lines) {
    const key = h.shrink ? "price" : "priceNoShrink";
    const offers = box.offers.filter(o => o[key] != null &&
      (!sellMailOnly || o.mailBuyback === "mail"));
    if (!offers.length) { unassessed.push(`${box.name}（シュリンク${h.shrink ? "有り" : "無し"}）`); continue; }
    const best = offers.reduce((a,b) => b[key] > a[key] ? b : a);
    bestTotal += best[key] * h.qty;
    breakdown.push(`${box.name}（シュリンク${h.shrink ? "有り" : "無し"}）×${h.qty}：${best.shop} ${yen(best[key])}`);
    for (const o of offers) {
      const t = shopTotals.get(o.shop) || {total: 0, count: 0};
      t.total += o[key] * h.qty; t.count++; shopTotals.set(o.shop, t);
    }
  }
  const ranked = [...shopTotals.entries()].sort((a,b) => b[1].total - a[1].total);
  panel.innerHTML = `<div style="width:100%">
    <h2 style="margin:4px 0">一括売却シミュレーション</h2>
    <p class="offer-meta">保有BOXはこのブラウザ内にだけ保存されます。価格が掲載されていない商品は未査定として分け、0円では計算しません。</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <select id="sellBox" style="flex:1;min-width:200px;border:1px solid var(--line);border-radius:8px;padding:10px;background:var(--card)">${options}</select>
      <button type="button" id="addShrink">シュリンク有りで追加</button>
      <button type="button" id="addNoShrink">シュリンク無しで追加</button>
      <label class="check"><input type="checkbox" id="sellMail" ${sellMailOnly ? "checked" : ""}> 郵送対応のみで比較</label>
    </div>
    ${lines.length ? `<table class="sell-table"><tr><th>保有BOX</th><th>区分</th><th>数量</th><th></th></tr>
      ${lines.map(({h, i, box}) => `<tr><td>${esc(box.name)}</td><td>シュリンク${h.shrink ? "有り" : "無し"}</td>
        <td><input class="qty" type="number" min="1" value="${h.qty}" data-qty="${i}"></td>
        <td><button type="button" data-del="${i}">削除</button></td></tr>`).join("")}</table>
      <p><strong>商品ごとに一番高い店舗で売った場合の合計：${yen(bestTotal)}</strong></p>
      <ul>${breakdown.map(b => `<li>${esc(b)}</li>`).join("")}</ul>
      ${ranked.length ? `<p><strong>1店舗にまとめて売った場合の最高合計：${esc(ranked[0][0])} ${yen(ranked[0][1].total)}</strong></p>
      <table class="sell-table"><tr><th>店舗</th><th class="num">合計</th><th class="num">査定できた商品</th></tr>
      ${ranked.map(([name,t]) => `<tr><td>${esc(name)}</td><td class="num">${yen(t.total)}</td><td class="num">${t.count}/${lines.length - unassessed.length}</td></tr>`).join("")}</table>` : ""}
      ${unassessed.length ? `<p class="offer-meta">未査定：${unassessed.map(esc).join("、")}</p>` : ""}`
    : `<p class="offer-meta">保有BOXを追加してください。</p>`}
  </div>`;
  const add = (shrink) => {
    const id = Number($("sellBox").value);
    const found = holdings.find(h => h.id === id && h.shrink === shrink);
    if (found) found.qty++; else holdings.push({id, shrink, qty: 1});
    saveHoldings(); renderSell();
  };
  $("addShrink").onclick = () => add(true);
  $("addNoShrink").onclick = () => add(false);
  $("sellMail").onchange = (e) => { sellMailOnly = e.target.checked; renderSell(); };
  panel.querySelectorAll("[data-qty]").forEach(inp => inp.onchange = () => {
    holdings[Number(inp.dataset.qty)].qty = Math.max(1, Number(inp.value) || 1);
    saveHoldings(); renderSell();
  });
  panel.querySelectorAll("[data-del]").forEach(btn => btn.onclick = () => {
    holdings.splice(Number(btn.dataset.del), 1); saveHoldings(); renderSell();
  });
}

/* ---------- データ取得・更新 ---------- */
async function fetchData() {
  const res = await fetch(DATA_URL, {cache: "no-cache"});
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
async function init() {
  try {
    data = await fetchData();
  } catch (e) {
    $("updatedAt").textContent = "価格データを読み込めませんでした";
    $("cards").innerHTML = `<p class="empty">データ（${esc(DATA_URL)}）を取得できませんでした。時間をおいて再読み込みしてください。</p>`;
    return;
  }
  const shopSel = $("shopSel");
  for (const s of [...(data.shops || [])].sort((a,b) => a.displayName.localeCompare(b.displayName, "ja"))) {
    const opt = document.createElement("option");
    opt.value = s.slug; opt.textContent = s.displayName; shopSel.appendChild(opt);
  }
  $("densitySel").value = state.density;
  render();
  setInterval(async () => {
    try {
      const fresh = await fetchData();
      if (fresh.updatedAt !== data.updatedAt) {
        pendingData = fresh;
        $("newDataBtn").hidden = false;
      }
    } catch { /* 次回に再試行 */ }
  }, REFRESH_MS);
}
$("newDataBtn").onclick = () => {
  if (!pendingData) return;
  const y = scrollY;
  data = pendingData; pendingData = null;
  $("newDataBtn").hidden = true;
  render();           // 開閉・検索・条件はstateに保持したまま描き直す
  scrollTo(0, y);
};

/* ---------- 操作 ---------- */
$("search").addEventListener("input", e => { state.q = e.target.value; render(); });
$("condBtn").onclick = () => {
  const p = $("condPanel"); p.hidden = !p.hidden;
  $("condBtn").setAttribute("aria-expanded", String(!p.hidden));
};
$("guideBtn").onclick = () => {
  const p = $("guidePanel"); p.hidden = !p.hidden;
  $("guideBtn").setAttribute("aria-expanded", String(!p.hidden));
  if (!p.hidden) p.scrollIntoView({block: "start"});
};
$("sellBtn").onclick = () => {
  const p = $("sellPanel"); p.hidden = !p.hidden;
  if (!p.hidden) { renderSell(); p.scrollIntoView({block: "start"}); }
};
$("mailOnly").onchange = e => { state.mailOnly = e.target.checked; render(); };
$("noDedOnly").onchange = e => { state.noDedOnly = e.target.checked; render(); };
$("sourceSel").onchange = e => { state.source = e.target.value; render(); };
$("shopSel").onchange = e => { state.shop = e.target.value; render(); };
$("sortSel").onchange = e => { state.sort = e.target.value; render(); };
$("densitySel").onchange = e => {
  state.density = e.target.value;
  localStorage.setItem("share-density", state.density); render();
};
$("condReset").onclick = () => {
  Object.assign(state, {mailOnly: false, noDedOnly: false, source: "", shop: "", sort: "release"});
  $("mailOnly").checked = $("noDedOnly").checked = false;
  $("sourceSel").value = $("shopSel").value = ""; $("sortSel").value = "release";
  render();
};
$("cards").addEventListener("click", e => {
  const toggle = e.target.closest("[data-toggle]");
  if (toggle) {
    const id = Number(toggle.dataset.toggle);
    state.open.has(id) ? state.open.delete(id) : state.open.add(id);
    localStorage.setItem("share-open", JSON.stringify([...state.open]));
    render(); return;
  }
  const card = e.target.closest("[data-box]");
  if (!card) return;
  const box = data.boxes.find(b => b.id === Number(card.dataset.box));
  const g = graphState(box.id);
  const period = e.target.closest("[data-period]");
  const mode = e.target.closest("[data-mode]");
  const legend = e.target.closest("[data-legend]");
  if (period) { g.period = period.dataset.period; render(); }
  else if (mode) { g.mode = mode.dataset.mode; render(); }
  else if (legend) {
    const slug = legend.dataset.legend;
    g.hidden.has(slug) ? g.hidden.delete(slug) : g.hidden.add(slug);
    render();
  }
});
$("cards").addEventListener("pointerdown", e => {
  const card = e.target.closest("[data-box]");
  if (card && e.target.tagName === "CANVAS")
    graphPointer(data.boxes.find(b => b.id === Number(card.dataset.box)), e);
});
$("cards").addEventListener("pointermove", e => {
  if (e.buttons && e.target.tagName === "CANVAS") {
    const card = e.target.closest("[data-box]");
    if (card) graphPointer(data.boxes.find(b => b.id === Number(card.dataset.box)), e);
  }
});
addEventListener("scroll", () => { $("toTopBtn").hidden = scrollY < 600; }, {passive: true});
$("toTopBtn").onclick = () => scrollTo({top: 0, behavior: "smooth"});
addEventListener("resize", () => { if (data) render(); });
init();
