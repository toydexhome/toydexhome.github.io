// ToyDex — phase 1
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, getDoc, getDocFromCache, collection, onSnapshot, setDoc, writeBatch,
  runTransaction, deleteField, arrayUnion
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const APP_VERSION = "7.0";
const EDITORS = ["rerk.th@gmail.com", "sasiporn.yanil@gmail.com"];
const CHUNK_SIZE = 1500;
const STATUS = { owned: "มีในคลัง", wish: "Wish list", sold: "ขายแล้ว" };
const BOX = { yes: "มีกล่อง", no: "ไม่มีกล่อง" };
const HAND = { sealed: "กล่องซีล", new: "แกะโชว์", used: "มือสอง" }; // "new" = เดิมคือ มือหนึ่ง (ซื้อใหม่ แกะแล้ว)
const LIST_KEYS = {
  series: "ซีรีส์", categories: "หมวดหมู่", lines: "ประเภท", brands: "ยี่ห้อ",
};
// storage places: ตู้ / กล่องโชว์ (fixed, may have shelves) and ลัง (movable crate with a "where it sits" note)
const PTYPE = { cab: { p: "C", t: "ตู้", i: "🗄" }, show: { p: "S", t: "กล่องโชว์", i: "🪟" }, crate: { p: "K", t: "ลัง", i: "🧺" }, spot: { p: "P", t: "จุดวาง", i: "🔖" } };
const PTYPE_BY_PFX = { C: "cab", S: "show", K: "crate", P: "spot" };

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
let db;
try {
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch (e) {
  db = initializeFirestore(app, {});
}

// ---------- state ----------
const S = {
  user: null,
  lists: { categories: [], types: [], lines: [], brands: [], series: [], seriesTotal: {}, prefix: "OT", places: {}, placeNext: {} },
  items: new Map(),           // id -> summary
  ready: false,
  view: (() => { try { return JSON.parse(localStorage.getItem("toydex.view")) || "grid"; } catch { return "grid"; } })(), f: { q: "", status: "all", cat: "", br: "", ser: "", ln: "", pl: "", ps: "", bx: "", hd: "", sort: "new" },
  unsub: [],
};
const thumbCache = new Map(); // id -> {v, d}
const V = { tok: null, f: {} }; // viewer mode (share link, read-only)
function isViewHash() { return /^#\/v\/[^/]+/.test(location.hash || ""); }

// ---------- helpers ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v) => (v === "" || v == null || isNaN(+v) ? null : +v);
const money = (v) => (v == null ? "-" : "฿" + Number(v).toLocaleString("th-TH"));
const fmtDate = (ms) => new Date(ms).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" });
const view = () => $("#view");
function toast(msg, ms = 2200) {
  const t = $("#toast"); t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add("hidden"), ms);
}
const NICK = { "rerk.th@gmail.com": "ฤกษ์", "sasiporn.yanil@gmail.com": "โอ๊ต" };
const nameOf = (email) => NICK[(email || "").toLowerCase()] || (email || "").split("@")[0];

// ---------- auth ----------
onAuthStateChanged(auth, async (u) => {
  if (isViewHash()) { if (!V.tok) startViewer(); return; }
  S.unsub.forEach((f) => f()); S.unsub = [];
  if (!u) { S.user = null; renderLogin(); return; }
  if (!EDITORS.includes((u.email || "").toLowerCase())) {
    renderLogin(`บัญชี ${esc(u.email)} ไม่มีสิทธิ์ใช้งาน`);
    await signOut(auth); return;
  }
  S.user = u;
  $("#who").textContent = "👤 " + nameOf(u.email);
  $("#nav").classList.remove("hidden");
  startSync();
});

function renderLogin(err = "") {
  $("#nav").classList.add("hidden");
  $("#who").textContent = "";
  view().innerHTML = `
    <div class="login card">
      <div class="logo">🧸</div>
      <h2>ToyDex</h2>
      <p class="muted">คลังของเล่น</p>
      ${err ? `<p style="color:var(--sold)">${err}</p>` : ""}
      <button class="btn pri block" id="loginBtn">ล็อกอินด้วย Google</button>
      <button class="btn block" id="helpBtn" style="margin-top:8px">❓ คู่มือการใช้งาน</button>
      <div class="muted small" style="text-align:center;margin-top:10px">เวอร์ชัน ${APP_VERSION}</div>
    </div>`;
  $("#helpBtn").onclick = () => renderHelp(true);
  $("#loginBtn").onclick = async () => {
    try { await signInWithPopup(auth, new GoogleAuthProvider()); }
    catch (e) { toast("ล็อกอินไม่สำเร็จ: " + (e.code || e.message)); }
  };
}

// ---------- sync ----------
function startSync() {
  S.unsub.push(onSnapshot(doc(db, "meta", "lists"), (snap) => {
    const d = snap.data() || {};
    for (const k of Object.keys(LIST_KEYS)) S.lists[k] = Array.isArray(d[k]) ? d[k].slice().sort((a, b) => a.localeCompare(b, "th")) : [];
    S.lists.seriesTotal = d.seriesTotal || {};
    S.lists.prefix = d.prefix || "OT";
    S.lists.seriesCodes = d.seriesCodes || {};
    S.lists.places = d.places || {}; S.lists.placeNext = d.placeNext || {};
    S.lists.shares = d.shares || {};
    if (S.ready && onListOrSettings() && !document.activeElement?.closest?.("#places")) route();
  }, (e) => toast("โหลดรายการตั้งค่าไม่ได้: " + e.code)));

  S.unsub.push(onSnapshot(collection(db, "index"), (snap) => {
    const m = new Map();
    snap.forEach((d) => { const it = d.data().items || {}; for (const [id, s] of Object.entries(it)) m.set(id, { id, ...s }); });
    S.items = m; S.ready = true;
    const h = location.hash || "#/";
    if (!S._routed) route();
    else if (onList()) { if (document.activeElement?.id === "q") drawGrid(); else renderList(true); }
    S._routed = true;
  }, (e) => { view().innerHTML = `<div class="center">โหลดข้อมูลไม่ได้ (${esc(e.code)})</div>`; }));
}

// ---------- router ----------
const onList = () => { const h = location.hash || "#/"; return h === "#/" || h === "#" || h === ""; };
const onListOrSettings = () => onList() || (location.hash || "").startsWith("#/settings");
window.addEventListener("hashchange", () => {
  if (V.tok) { if (isViewHash()) viewerRoute(); else location.reload(); return; }
  if (S.user && S.ready) route();
  else if (!S.user && (location.hash || "").startsWith("#/help")) renderHelp(true);
});
function route() {
  const h = location.hash || "#/";
  const [, p1raw, p2] = h.split("/"), p1 = (p1raw || "").split(/[?#]/)[0];
  document.querySelectorAll(".bottomnav a").forEach((a) => a.classList.remove("on"));
  const on = (t) => document.querySelector(`.bottomnav a[data-tab=${t}]`)?.classList.add("on");
  window.scrollTo(0, 0);
  stopScan();
  if ((p1 === "c" || p1 === "b") && p2) { let code = decodeURIComponent(p2).toUpperCase(); let isBox = p1 === "b" || /-B$/.test(code); if (/-B$/.test(code)) code = code.slice(0, -2);
    const it = [...S.items.values()].find((x) => (x.c || "").toUpperCase() === code) || [...S.items.values()].find((x) => (x.oc || []).includes(code));
    if (it) location.replace("#/item/" + it.id + (isBox ? "/box" : "")); else view().innerHTML = `<div class="center">ไม่พบรหัส ${esc(code)}<br><a href="#/">กลับหน้ารายการ</a></div>`; return; }
  if (p1 === "p" && p2) { on("list"); renderPlace(decodeURIComponent(p2).toUpperCase().split("?")[0]); return; }
  if (p1 === "l" || p1 === "loc") { location.replace("#/"); return; } // old location QR (before v4.0)
  if (p1 === "scan") { on("scan"); renderScan(); return; }
  if (p1 === "v") { location.reload(); return; }
  if (p1 === "help") { renderHelp(); return; }
  if (p1 === "share" && p2) { on("settings"); renderShareForm(decodeURIComponent(p2)); return; }
  if (p1 && p1.startsWith("labels")) { on("labels"); renderLabels(); return; }
  if (p1 === "new") { on("new"); renderForm(null); }
  else if (p1 === "item" && p2) { on("list"); renderDetail(p2, h.split("/")[3] === "box"); }
  else if (p1 === "edit" && p2) { on("list"); renderForm(p2); }
  else if (p1 === "settings") { on("settings"); renderSettings(); }
  else { on("list"); renderList(); }
}

// ---------- list ----------
function filtered() {
  const f = S.f, q = f.q.trim().toLowerCase();
  let arr = [...S.items.values()].filter((s) => {
    if (f.status !== "all" && s.st !== f.status) return false;
    for (const k of ["ser", "cat", "ln", "br"]) if (f[k] && s[k] !== f[k]) return false;
    if (f.pl === "-") { if (s.st !== "owned" || s.pl) return false; }
    else if (f.pl && !itemIn(s) && !boxIn(s)) return false;
    for (const k of ["bx", "hd"]) if (f[k] && (f[k] === "none" ? !!s[k] : s[k] !== f[k])) return false;
    if (q) {
      const hay = [s.c, s.n, s.br, s.ser, s.ln, s.cat, s.mn, s.yr, placeHay(s.pl), s.bw === 0 ? placeHay(s.bpl) : ""].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const by = {
    new: (a, b) => (b.seq || 0) - (a.seq || 0),
    code: (a, b) => (a.c || "").localeCompare(b.c || ""),
    name: (a, b) => (a.n || "").localeCompare(b.n || "", "th"),
    year: (a, b) => (b.yr || 0) - (a.yr || 0),
    price: (a, b) => (b.pr || 0) - (a.pr || 0),
  }[f.sort];
  return arr.sort(by);
}

// series → category → type (ประเภท) are related: lower levels only offer values that exist under the chosen upper level
const LVL = { ser: "series", cat: "categories", ln: "lines", br: "brands" };
function relatedVals(key, conds) {
  const c = Object.entries(conds).filter(([, v]) => v);
  if (!c.length) return S.lists[LVL[key]] || [];
  const set = new Set();
  for (const s of S.items.values()) if (s[key] && c.every(([k, v]) => s[k] === v)) set.add(s[key]);
  return [...set].sort((a, b) => a.localeCompare(b, "th"));
}
function opts(key, sel, label) {
  const f = S.f, conds = key === "cat" ? { ser: f.ser } : key === "ln" ? { ser: f.ser, cat: f.cat } : {};
  const vals = relatedVals(key, conds);
  if (sel && !vals.includes(sel)) vals.unshift(sel);
  return `<select data-f="${key}"><option value="">${label}: ทั้งหมด</option>` +
    vals.map((v) => `<option ${v === sel ? "selected" : ""}>${esc(v)}</option>`).join("") + `</select>`;
}

function renderList(keepScroll) {
  if (!S.ready) return;
  const f = S.f;
  const counts = { all: S.items.size, owned: 0, wish: 0, sold: 0 };
  S.items.forEach((s) => counts[s.st]++);
  const nf = ["ser", "cat", "ln", "br", "pl", "bx", "hd"].filter((k) => f[k]).length;
  const y = window.scrollY, vw = !!V.tok, vf = V.f, show = (k) => !vw || vf[k];
  const stKeys = ["all", "owned", ...(show("wish") ? ["wish"] : []), ...(show("sold") ? ["sold"] : [])];
  view().innerHTML = `${vw ? `<div class="muted small" style="text-align:center;margin-bottom:6px">👀 คลังของเล่น · ดูอย่างเดียว</div>` : ""}
    <div class="search">
      <input id="q" type="search" placeholder="🔍 ค้นหา รหัส ชื่อ ยี่ห้อ ซีรีส์…" value="${esc(f.q)}">
      <div class="strow">
        <button class="chip fbtn ${nf ? "on" : ""}" id="more">ตัวกรอง${nf ? " " + nf : ""} ▾</button>${nf ? `<button class="chip fbtn clrF" data-clrf aria-label="ล้างตัวกรอง">✕</button>` : ""}
        <div class="chipscroll"><div class="chips" id="stChips">
          ${stKeys.map((k) => `<button class="chip ${f.status === k ? "on" : ""}" data-st="${k}">${k === "all" ? "ทั้งหมด" : STATUS[k]} ${counts[k]}</button>`).join("")}
        </div><span class="morehint">›</span></div>
      </div>
      <div class="filters ${S._showF ? "" : "hidden"}" id="filters">
        ${show("cls") ? opts("ser", f.ser, "ซีรีส์") + opts("cat", f.cat, "หมวด") + opts("ln", f.ln, "ประเภท") : ""}${show("br") ? opts("br", f.br, "ยี่ห้อ") : ""}
        ${vw ? "" : `<select data-f="pl"><option value="">ที่เก็บ: ทั้งหมด</option><option value="-" ${f.pl === "-" ? "selected" : ""}>ยังไม่ระบุที่เก็บ</option>${placeCodes().map((c) => `<option value="${c}" ${f.pl === c ? "selected" : ""}>${esc(placeIcon(c) + " " + placeName(c))}</option>`).join("")}</select>`}
        ${f.pl && (placeOf(f.pl)?.sh || 0) > 0 ? `<select data-f="ps"><option value="">ทุกชั้น</option>${Array.from({ length: placeOf(f.pl).sh }, (_, i) => `<option value="${i + 1}" ${String(f.ps) === String(i + 1) ? "selected" : ""}>ชั้น ${i + 1}</option>`).join("")}</select>` : ""}
        ${show("bx") ? `<select data-f="bx"><option value="">กล่อง: ทั้งหมด</option>${[...Object.entries(BOX), ["none", "ไม่ระบุ"]].map(([v, t]) => `<option value="${v}" ${f.bx === v ? "selected" : ""}>${t}</option>`).join("")}</select>` : ""}
        ${show("hd") ? `<select data-f="hd"><option value="">สภาพ: ทั้งหมด</option>${[...Object.entries(HAND), ["none", "ไม่ระบุ"]].map(([v, t]) => `<option value="${v}" ${f.hd === v ? "selected" : ""}>${t}</option>`).join("")}</select>` : ""}
        <select data-f="sort">
          ${[["new", "ล่าสุด"], ["code", "รหัส"], ["name", "ชื่อ"], ...(show("yr") ? [["year", "ปีที่ออก"]] : []), ...(show("pr") ? [["price", "ราคา"]] : [])]
            .map(([v, t]) => `<option value="${v}" ${f.sort === v ? "selected" : ""}>เรียง: ${t}</option>`).join("")}
        </select>
        ${nf ? `<button type="button" class="btn clrAll" data-clrf>✕ ล้างตัวกรอง</button>` : ""}
      </div>
    </div>
    ${f.pl ? `<div class="banner"><span>${f.pl === "-" ? "📍 ยังไม่ระบุที่เก็บ" : esc(placeLabel(f.pl, f.ps))}</span>${f.pl !== "-" ? `<a class="btn" style="flex:none;padding:6px 10px" href="#/p/${f.pl}">เปิดหน้าที่เก็บ</a>` : ""}<button class="btn" style="flex:none;padding:6px 10px" id="clrLoc">ล้าง</button></div>` : ""}
    <div id="seriesBox"></div>
    <div class="stats" id="stats"></div>
    <div class="viewtg">${vw ? "" : `<button type="button" id="toQ" class="hidden"></button>`}<span style="margin-right:auto"></span><button type="button" data-view="rows" class="${S.view === "rows" ? "on" : ""}">☰ แถว</button><button type="button" data-view="grid" class="${S.view !== "rows" ? "on" : ""}">▦ ตาราง</button></div>
    <div class="grid ${S.view === "rows" ? "rows" : ""}" id="grid"></div>`;
  $("#q").oninput = (e) => { f.q = e.target.value; drawGrid(); };
  view().querySelectorAll("[data-st]").forEach((b) => (b.onclick = () => { f.status = b.dataset.st; renderList(); }));
  if ($("#toQ")) $("#toQ").onclick = () => { const ids = filtered().map((x) => x.id); if (!ids.length) return toast("ไม่มีรายการ"); if (ids.length > 30 && !confirm(`เพิ่ม ${ids.length} ชิ้นที่แสดงอยู่เข้าคิวพิมพ์?`)) return; location.hash = "#/labels?ids=" + ids.join(","); };
  view().querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => { S.view = b.dataset.view; lsSet("toydex.view", S.view); renderList(true); }));
  $("#clrLoc") && ($("#clrLoc").onclick = () => { f.pl = f.ps = ""; renderList(); });
  $("#more").onclick = () => { S._showF = !S._showF; $("#filters").classList.toggle("hidden"); };
  view().querySelectorAll("[data-clrf]").forEach((b) => (b.onclick = () => { ["ser", "cat", "ln", "br", "pl", "ps", "bx", "hd"].forEach((k) => (f[k] = "")); renderList(true); }));
  { const sc = $("#stChips"), box = sc.parentElement;
    const upd = () => { const more = sc.scrollWidth - sc.clientWidth - sc.scrollLeft > 4; box.classList.toggle("fadeR", more); box.classList.toggle("fadeL", sc.scrollLeft > 4); };
    sc.addEventListener("scroll", upd, { passive: true }); requestAnimationFrame(upd); }
  view().querySelectorAll("select[data-f]").forEach((s) => (s.onchange = () => { f[s.dataset.f] = s.value; if (s.dataset.f === "pl") { f.ps = ""; renderList(); } else if (s.dataset.f === "ser") { f.cat = f.ln = ""; renderList(); } else if (s.dataset.f === "cat") { f.ln = ""; renderList(); } else renderList(true); }));
  drawGrid();
  if (keepScroll) window.scrollTo(0, y);
}

// ---------- places (ที่เก็บ) ----------
const placeOf = (code) => (code ? (S.lists.places || {})[code] : null);
const placeType = (code) => placeOf(code)?.t || PTYPE_BY_PFX[(code || "")[0]];
const placeIcon = (code) => PTYPE[placeType(code)]?.i || "📍";
// "ตู้ 1 · ตู้กระจก"
function placeName(code) {
  if (!code) return "";
  const p = placeOf(code), T = PTYPE[placeType(code)];
  return `${T ? T.t : "ที่เก็บ"} ${parseInt(code.slice(1), 10) || code}${p?.name ? " · " + p.name : ""}`;
}
// "🗄 ตู้ 1 · ตู้กระจก ชั้น 2" / "🧺 ลัง 5 (ใต้เตียง)"
function placeLabel(code, shelf, withNote = true) {
  if (!code) return "";
  const p = placeOf(code);
  return `${placeIcon(code)} ${placeName(code)}${shelf ? " ชั้น " + shelf : ""}${withNote && p?.note ? ` (${p.note})` : ""}`;
}
const placeHay = (code) => (code ? placeName(code) + " " + code + " " + (placeOf(code)?.note || "") : "");
const placeCodes = (t) => Object.keys(S.lists.places || {}).filter((c) => !t || placeType(c) === t).sort((a, b) => a[0] === b[0] ? parseInt(a.slice(1)) - parseInt(b.slice(1)) : "CSKP".indexOf(a[0]) - "CSKP".indexOf(b[0]));
const itemIn = (s, f = S.f) => !!f.pl && s.pl === f.pl && (!f.ps || String(s.ps) === String(f.ps));
const boxIn = (s, f = S.f) => s.bx === "yes" && s.bw === 0 && !!f.pl && s.bpl === f.pl && (!f.ps || String(s.bps) === String(f.ps));
const itemPlaceText = (s) => (s.pl ? placeLabel(s.pl, s.ps) : "📍 ยังไม่ระบุที่เก็บ");
const boxLoc = (s) => (s.bw === 0 ? (s.bpl ? placeLabel(s.bpl, s.bps) : "ยังไม่ระบุที่เก็บกล่อง") : "อยู่คู่กับตัวสินค้า");
// items + product boxes stored in a place
const placeUsage = (code) => ({ items: [...S.items.values()].filter((s) => s.pl === code), boxes: [...S.items.values()].filter((s) => s.bx === "yes" && s.bw === 0 && s.bpl === code) });

async function newPlace(t, { name = "", sh = 0, note = "", demo = false } = {}) {
  if (t === "spot" && !name.trim()) throw new Error("จุดวาง ต้องพิมพ์ชื่อ เช่น โต๊ะทำงาน / ชั้นวางหน้าทีวี");
  const pfx = PTYPE[t].p, ref = doc(db, "meta", "lists");
  return runTransaction(db, async (tx) => {
    const d = (await tx.get(ref)).data() || {};
    const used = d.places || {};
    let n = (d.placeNext || {})[pfx] || 1;
    while (used[pfx + String(n).padStart(2, "0")]) n++;
    const code = pfx + String(n).padStart(2, "0");
    const obj = { t, name: name.trim(), sh: t === "crate" ? 0 : Math.max(0, Math.min(30, +sh || 0)), note: t === "crate" ? note.trim() : "", nu: note ? Date.now() : null, dm: demo ? 1 : 0, at: Date.now() };
    tx.set(ref, { places: { [code]: obj }, placeNext: { [pfx]: n + 1 } }, { merge: true });
    S.lists.places = { ...(S.lists.places || {}), [code]: obj };
    return code;
  });
}
async function updatePlace(code, patch) {
  if ("note" in patch) patch.nu = Date.now();
  await setDoc(doc(db, "meta", "lists"), { places: { [code]: patch } }, { merge: true });
}
async function deletePlace(code) {
  const u = placeUsage(code);
  if (u.items.length || u.boxes.length) throw new Error(`ยังมีของ ${u.items.length} ชิ้น และกล่อง ${u.boxes.length} ใบ อยู่ในที่นี้`);
  await setDoc(doc(db, "meta", "lists"), { places: { [code]: deleteField() } }, { merge: true });
}
// move a toy (what:"item") or its product box (what:"box") into a place; place "" = clear
async function moveTo(id, what, place, shelf) {
  const s = S.items.get(id); if (!s) throw new Error("ไม่พบรายการ");
  const sh = place && (placeOf(place)?.sh || 0) > 0 ? (+shelf || null) : null;
  const now = Date.now(), by = S.user.email, b = writeBatch(db);
  let data, sum, note;
  if (what === "box") {
    data = { box: "yes", boxWith: false, boxPlace: place || "", boxPlaceShelf: sh };
    sum = { bx: "yes", bw: 0, bpl: place || null, bps: sh };
    note = "ย้ายกล่อง: " + (place ? placeLabel(place, sh, false) : "ไม่ระบุ");
  } else {
    data = { place: place || "", placeShelf: sh };
    sum = { pl: place || null, ps: sh };
    // a toy put into a crate together with its box → box goes with it
    if (place && placeType(place) === "crate" && s.bx === "yes" && s.bw === 0 && s.bpl === place) { data.boxWith = true; data.boxPlace = ""; data.boxPlaceShelf = null; Object.assign(sum, { bw: 1, bpl: null, bps: null }); }
    note = "ย้ายที่เก็บ: " + (place ? placeLabel(place, sh, false) : "ไม่ระบุ");
  }
  b.set(doc(db, "items", id), { ...data, updatedAt: now, history: arrayUnion({ at: now, by, note }) }, { merge: true });
  b.set(doc(db, "index", "c" + (s.ch || 0)), { items: { [id]: { ...sum, u: now } } }, { merge: true });
  await b.commit();
}
function boxTag(s) {
  if (s.bx === "yes") return `<span class="tag">${s.bw === 0 ? "📦↗" : "📦"}</span>`;
  if (s.bx === "no") return `<span class="tag">ไม่มีกล่อง</span>`;
  return "";
}
function tileHtml(s) {
  const tg = `${s.q > 1 ? `<span class="tag">×${s.q}</span>` : ""}${s.lp ? `<span class="tag">🏷 พิมพ์แล้ว</span>` : ""}${boxTag(s)}${s.hd === "used" ? `<span class="tag">มือสอง</span>` : s.hd === "new" ? `<span class="tag">แกะโชว์</span>` : s.hd === "sealed" ? `<span class="tag">🆕 ซีล</span>` : ""}`;
  return `
    <a class="tile" href="${V.tok ? `#/v/${V.tok}/i/${s.id}` : `#/item/${s.id}`}">
      <span class="badge ${s.st}">${STATUS[s.st]}</span>
      ${tg ? `<span class="tags">${tg}</span>` : ""}
      <div class="ph" data-thumb="${s.id}" data-v="${s.pv || 0}">${s.pv ? "" : "🧸"}</div>
      <div class="meta">
        <div class="rtags"><span class="badge ${s.st}">${STATUS[s.st]}</span>${tg}</div>
        <div class="code">${esc(s.c)}</div>
        <div class="name">${esc(s.n)}</div>
        <div class="sub">${esc([s.br, s.yr].filter(Boolean).join(" · ") || "-")}</div>
        <div class="sub">${V.tok ? (s.st === "owned" ? (s.plt ? "📍 " + esc(s.plt) : "") : s.pr != null ? money(s.pr) : "") : s.st === "owned" ? esc(itemPlaceText(s)) : money(s.pr)}</div>
        ${s.val != null ? `<div class="sub">มูลค่าประเมิน ${money(s.val)}</div>` : ""}
      </div>
    </a>`;
}
function boxTileHtml(s) {
  const tid = s.bpv ? s.id + "_b" : s.id, tv = s.bpv || s.pv || 0;
  return `
    <a class="tile" href="#/item/${s.id}/box">
      <span class="badge box">📦 กล่อง</span>
      <div class="ph" data-thumb="${tid}" data-v="${tv}">${tv ? "" : "📦"}</div>
      <div class="meta">
        <div class="code">${esc(s.c)}-B</div>
        <div class="name">${esc(s.n)}</div>
        <div class="sub">ตัวสินค้าอยู่: ${esc(s.st === "owned" ? itemPlaceText(s) : STATUS[s.st])}</div>
      </div>
    </a>`;
}
function drawGrid() {
  const arr = filtered();
  const f = S.f;
  { const b = $("#toQ"); if (b) { const on = (f.q || "").trim() || ["ser", "cat", "ln", "br", "pl", "bx", "hd"].some((k) => f[k]);
    b.classList.toggle("hidden", !on || !arr.length); b.textContent = `🏷 ส่ง ${arr.length} ชิ้นไปหน้าฉลาก`; } }
  // series checklist
  const sb = $("#seriesBox");
  if (f.ser) {
    const all = [...S.items.values()].filter((s) => s.ser === f.ser);
    const ownL = all.filter((s) => s.st === "owned"), wish = all.filter((s) => s.st === "wish").length, sold = all.filter((s) => s.st === "sold").length;
    const v = ownL.reduce((t, s) => t + (s.val ?? s.pr ?? 0) * (s.q || 1), 0);
    sb.innerHTML = `<div class="card"><b>${esc(f.ser)}</b>
      <div class="small" style="margin-top:6px">มีแล้ว <b>${ownL.reduce((t, s) => t + (s.q || 1), 0)}</b> ตัว · Wish list <b>${wish}</b> · ขายแล้ว <b>${sold}</b> ${V.tok && !V.f.val && !V.f.pr ? "" : ` · มูลค่าในคลัง <b>${money(v)}</b>`}</div></div>`;
  } else sb.innerHTML = "";
  const val = arr.filter((s) => s.st === "owned").reduce((t, s) => t + (s.val ?? s.pr ?? 0) * (s.q || 1), 0);
  const pcs = arr.reduce((t, s) => t + (s.q || 1), 0);
  $("#stats").innerHTML = `<span>${arr.length} รายการ${pcs !== arr.length ? ` · ${pcs} ชิ้น` : ""}</span><span>${V.tok && !V.f.val && !V.f.pr ? "" : `มูลค่าในคลัง ${money(val)}`}</span>`;
  const g = $("#grid");
  if (!arr.length) { g.innerHTML = `<div class="center muted" style="grid-column:1/-1">ยังไม่มีของเล่น${S.items.size ? "ที่ตรงเงื่อนไข" : V.tok ? "" : " กด ＋ เพิ่ม ด้านล่างได้เลย"}</div>`; return; }
  if (f.pl && f.pl !== "-") {
    const items = arr.filter((s) => itemIn(s)), boxes = arr.filter((s) => boxIn(s));
    g.innerHTML = `<h3 style="grid-column:1/-1;margin:4px 0">🧸 ของเล่นที่นี่ (${items.length})</h3>` +
      (items.map(tileHtml).join("") || `<div class="muted small" style="grid-column:1/-1">-</div>`) +
      `<h3 style="grid-column:1/-1;margin:12px 0 4px">📦 กล่องที่นี่ (${boxes.length})</h3>` +
      (boxes.map(boxTileHtml).join("") || `<div class="muted small" style="grid-column:1/-1">-</div>`);
  } else g.innerHTML = arr.map(tileHtml).join("");
  observeThumbs();
}

let io;
function observeThumbs() {
  io?.disconnect();
  io = new IntersectionObserver((ents) => ents.forEach((e) => {
    if (!e.isIntersecting) return;
    io.unobserve(e.target);
    const el = e.target, id = el.dataset.thumb, v = +el.dataset.v;
    if (!v) return;
    loadThumb(id, v).then((d) => { if (d) el.innerHTML = `<img src="${d}" alt="">`; });
  }), { rootMargin: "300px" });
  document.querySelectorAll("[data-thumb]").forEach((el) => io.observe(el));
}

async function loadThumb(id, v) {
  const c = thumbCache.get(id);
  if (c && c.v === v) return c.d;
  const ref = doc(db, "thumbs", id);
  let data;
  try { const s = await getDocFromCache(ref); data = s.data(); } catch { }
  if (!data || data.v !== v) { try { data = (await getDoc(ref)).data(); } catch { return null; } }
  if (data) thumbCache.set(id, { v: data.v, d: data.d });
  return data?.d || null;
}

// ---------- place picker (used by the form) ----------
const PPSTATE = {};
const parsePlaceCode = (text) => { const m = String(text || "").match(/#\/p\/([A-Za-z]\d+)/) || String(text || "").trim().match(/^([CSKcsk]\d+)$/); return m ? m[1].toUpperCase() : null; };
const placeOptLabel = (c) => placeIcon(c) + " " + placeName(c) + (placeType(c) === "crate" && placeOf(c)?.note ? ` (${placeOf(c).note})` : "");
function placePicker(prefix, code, shelf) {
  PPSTATE[prefix]?.stop?.();
  PPSTATE[prefix] = { code: code && placeOf(code) ? code : "", shelf: shelf || null, adding: false, scanning: false, ntype: "cab", stop: null };
  return `<div class="pp" id="pp-${prefix}">${ppInner(prefix)}</div>`;
}
function ppInner(prefix) {
  const st = PPSTATE[prefix], p = placeOf(st.code), nt = st.ntype;
  return `
    <select data-pp="sel"><option value="">— ยังไม่ระบุ —</option>${placeCodes().map((c) => `<option value="${c}" ${c === st.code ? "selected" : ""}>${esc(placeOptLabel(c))}</option>`).join("")}</select>
    ${p && p.sh > 0 ? `<div class="seg" style="margin-top:6px;flex-wrap:wrap">${Array.from({ length: p.sh }, (_, i) => `<button type="button" class="pk ${+st.shelf === i + 1 ? "on" : ""}" data-pp="shelf" data-n="${i + 1}">ชั้น ${i + 1}</button>`).join("")}</div>` : ""}
    <div class="row" style="margin-top:6px">
      <button type="button" class="btn accent" data-pp="scan">📷 สแกน</button>
      <button type="button" class="btn" data-pp="new">＋ ใหม่</button>
    </div>
    <div data-pp="cam" style="margin-top:6px"></div>
    ${st.adding ? `<div class="card" style="background:#f5f6fa;margin-top:6px">
      <div class="seg">${Object.entries(PTYPE).map(([k, T]) => `<button type="button" class="pk ${nt === k ? "on" : ""}" data-pp="ntype" data-v="${k}">${T.t}</button>`).join("")}</div>
      <label>ชื่อเรียก <span class="muted">ไม่บังคับ</span></label><input data-pp="nname">
      ${nt === "crate" ? `<label>วางอยู่ที่</label><input data-pp="nnote" placeholder="เช่น ใต้เตียง">` : `<label>จำนวนชั้น</label><input data-pp="nsh" type="number" inputmode="numeric" min="0" max="30" value="0">`}
      <div class="row" style="margin-top:8px"><button type="button" class="btn pri" data-pp="create">สร้าง</button><button type="button" class="btn" data-pp="cancel">ยกเลิก</button></div>
    </div>` : ""}`;
}
function readPlacePicker(prefix) {
  const st = PPSTATE[prefix]; if (!st || !st.code) return { place: "", shelf: null };
  const n = placeOf(st.code)?.sh || 0;
  return { place: st.code, shelf: n > 0 && st.shelf && +st.shelf <= n ? +st.shelf : null };
}
function bindPlacePicker(prefix) {
  const root = $("#pp-" + prefix), st = PPSTATE[prefix]; if (!root || !st) return;
  const redraw = () => { st.stop?.(); st.stop = null; st.scanning = false; root.innerHTML = ppInner(prefix); };
  root.onchange = (e) => {
    if (e.target.dataset.pp === "sel") { st.code = e.target.value; st.shelf = null; redraw(); }
  };
  let lastWarn = 0;
  root.onclick = async (e) => {
    const b = e.target.closest("[data-pp]"); if (!b || b.tagName === "SELECT" || b.tagName === "INPUT") return;
    const a = b.dataset.pp;
    if (a === "shelf") { const n = +b.dataset.n; st.shelf = +st.shelf === n ? null : n; redraw(); }
    else if (a === "ntype") { st.ntype = b.dataset.v; redraw(); }
    else if (a === "new") { st.adding = !st.adding; redraw(); }
    else if (a === "cancel") { st.adding = false; redraw(); }
    else if (a === "create") {
      const q = (k) => root.querySelector(`[data-pp=${k}]`)?.value || "";
      b.disabled = true;
      try { st.code = await newPlace(st.ntype, { name: q("nname"), sh: +q("nsh") || 0, note: q("nnote") }); st.shelf = null; st.adding = false; redraw(); toast("สร้างที่เก็บแล้ว"); }
      catch (err) { b.disabled = false; toast("สร้างไม่สำเร็จ: " + (err.code || err.message)); }
    }
    else if (a === "scan") {
      if (st.scanning) { redraw(); return; }
      st.scanning = true; b.textContent = "✖ ปิดกล้อง";
      st.stop = await scanOnce(root.querySelector('[data-pp="cam"]'), (text) => {
        const c = parsePlaceCode(text);
        if (c && placeOf(c)) { navigator.vibrate?.(60); st.code = c; st.shelf = null; redraw(); }
        else if (Date.now() - lastWarn > 2500) { lastWarn = Date.now(); toast("ไม่พบที่เก็บนี้"); }
      });
    }
  };
}

// ---------- place page (#/p/CODE) ----------
const thDate = (ms) => new Date(ms).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
async function renderPlace(code) {
  const p = placeOf(code);
  if (!p) { view().innerHTML = `<div class="center">ไม่พบที่เก็บรหัส ${esc(code)}<br><a href="#/">กลับหน้ารายการ</a></div>`; return; }
  const t = placeType(code), crate = t === "crate", sh = crate ? 0 : p.sh || 0;
  const st = renderPlace.st && renderPlace.st.code === code ? renderPlace.st : (renderPlace.st = { code, shelf: null, log: [], recent: {} });
  let putaway = false, stopCam = null;
  const u = placeUsage(code);
  const secs = [];
  if (sh > 0) {
    for (let i = 1; i <= sh; i++) secs.push({ t: `ชั้น ${i}`, f: (x) => +x === i });
    secs.push({ t: "ไม่ระบุชั้น", f: (x) => !x || +x > sh, hideEmpty: true });
  } else secs.push({ t: "ของในที่นี้", f: () => true });
  const secHtml = secs.map((sc) => {
    const it = u.items.filter((s) => sc.f(s.ps)), bx = u.boxes.filter((s) => sc.f(s.bps));
    if (sc.hideEmpty && !it.length && !bx.length) return "";
    return `<h3 style="margin:14px 0 6px">${sc.t} (${it.length + bx.length})</h3>` +
      (it.length || bx.length ? `<div class="grid">${it.map(tileHtml).join("")}${bx.map(boxTileHtml).join("")}</div>` : `<div class="muted small">ยังไม่มีของในที่นี้</div>`);
  }).join("");
  const nu = p.nu ? `<div class="muted small">แก้ล่าสุด ${thDate(p.nu)}</div>` : "";
  view().innerHTML = `
    <div class="card">
      <div class="row" style="margin-bottom:6px"><a href="#/" style="flex:none">← กลับ</a><span></span></div>
      <h2 style="margin:0">${esc(placeLabel(code, null, false))}</h2>
      <div class="muted small">${esc(code)}${sh ? ` · ${sh} ชั้น` : ""} · ของ ${u.items.length} ชิ้น · กล่อง ${u.boxes.length} ใบ</div>
      ${crate ? `<div id="noteBox" style="margin-top:8px"></div>${nu}` : ""}
      <div class="row wrap" style="margin-top:10px">
        <button class="btn pri" id="putBtn">📥 เก็บของเข้าที่นี้</button>
        <a class="btn" href="#/new?place=${code}${st.shelf ? "&shelf=" + st.shelf : ""}">＋ เพิ่มของใหม่ที่นี่</a>
        <a class="btn" href="#/labels?place=${code}">🏷️ พิมพ์ QR</a>
        ${u.items.length ? `<a class="btn" href="#/labels?ids=${u.items.map((x) => x.id).join(",")}">🏷 ฉลากของในนี้</a>` : ""}
        <a class="btn" href="#/settings#places" style="flex:none">⚙️</a>
      </div>
      <div id="putPanel"></div>
    </div>
    <div class="card">${secHtml}</div>`;
  observeThumbs();

  if (crate) {
    const nb = $("#noteBox");
    const show = () => {
      nb.innerHTML = `📍 วางอยู่ที่: <b>${p.note ? esc(p.note) : `<span class="muted">ยังไม่ได้เขียน</span>`}</b> <button class="btn" style="padding:4px 10px" id="noteEdit">✏️ แก้</button>`;
      $("#noteEdit").onclick = () => {
        nb.innerHTML = `<div class="row"><input id="noteIn" value="${esc(p.note || "")}" placeholder="เช่น ใต้เตียง"><button class="btn pri" style="flex:none" id="noteSave">บันทึก</button></div>`;
        $("#noteIn").focus();
        const save = async () => { try { await updatePlace(code, { note: $("#noteIn").value.trim() }); toast("บันทึกแล้ว"); renderPlace(code); } catch (e) { toast("บันทึกไม่สำเร็จ: " + (e.code || e.message)); } };
        $("#noteSave").onclick = save; $("#noteIn").onkeydown = (e) => e.key === "Enter" && save();
      };
    };
    show();
  }

  const logHtml = () => st.log.map((l) => `<div class="small">${esc(l)}</div>`).join("");
  $("#putBtn").onclick = async () => {
    if (putaway) return;
    putaway = true; $("#putBtn").disabled = true;
    const panel = $("#putPanel");
    panel.innerHTML = `<div class="card" style="background:#f5f6fa;margin-top:10px">
      <b>📥 เก็บของเข้า ${esc(placeLabel(code, null, false))}</b>
      ${sh > 0 ? `<div class="muted small" style="margin-top:6px">เลือกชั้นก่อนสแกน</div><div class="seg" id="putShelf" style="flex-wrap:wrap">${Array.from({ length: sh }, (_, i) => `<button type="button" class="pk ${+st.shelf === i + 1 ? "on" : ""}" data-n="${i + 1}">ชั้น ${i + 1}</button>`).join("")}</div>` : ""}
      <div id="putCam" style="margin-top:8px"></div>
      <div class="row" style="margin-top:8px"><input id="putIn" placeholder="หรือพิมพ์รหัส เช่น OT-0001" autocapitalize="characters"><button class="btn" style="flex:none" id="putAdd">เพิ่ม</button></div>
      <div id="putLog" style="margin-top:8px">${logHtml()}</div>
      <button class="btn block" id="putDone" style="margin-top:10px">เสร็จ</button>
    </div>`;
    const done = () => { stopCam?.(); stopCam = null; stopScan(); renderPlace(code); };
    $("#putDone").onclick = done;
    document.querySelectorAll("#putShelf button").forEach((b) => (b.onclick = () => {
      st.shelf = +b.dataset.n;
      document.querySelectorAll("#putShelf button").forEach((x) => x.classList.toggle("on", +x.dataset.n === st.shelf));
    }));
    const addLog = (m) => { st.log.unshift(m); st.log = st.log.slice(0, 40); const el = $("#putLog"); if (el) el.innerHTML = logHtml(); };
    const handle = async (raw) => {
      const text = String(raw || "").trim(); if (!text) return;
      const key = text.toUpperCase(), now = Date.now();
      if (st.recent[key] && now - st.recent[key] < 3000) return;
      st.recent[key] = now;
      if (sh > 0 && !st.shelf) { addLog("⚠️ เลือกชั้นก่อน"); return; }
      let m = text.match(/#\/(c|b)\/([^/?#\s]+)/i), kind = null, c = null;
      if (m) { kind = m[1].toLowerCase() === "b" ? "box" : "item"; c = decodeURIComponent(m[2]).toUpperCase(); }
      else { c = key; kind = /-B$/.test(c) ? "box" : "item"; }
      if (/-B$/.test(c)) { c = c.slice(0, -2); kind = "box"; }
      const s = [...S.items.values()].find((x) => (x.c || "").toUpperCase() === c) || [...S.items.values()].find((x) => (x.oc || []).includes(c));
      if (!s) { addLog(`⚠️ ไม่พบ ${text.length > 30 ? c : text}`); return; }
      try {
        await moveTo(s.id, kind, code, st.shelf);
        navigator.vibrate?.(60);
        addLog(`✅ ${s.c}${kind === "box" ? "-B" : ""} ${s.n} → ${placeLabel(code, sh > 0 ? st.shelf : null, false)}`);
      } catch (e) { addLog(`⚠️ ${s.c}: ${e.message || e.code}`); }
    };
    $("#putAdd").onclick = () => { const i = $("#putIn"); const v = i.value; i.value = ""; handle(v); };
    $("#putIn").onkeydown = (e) => e.key === "Enter" && $("#putAdd").click();
    stopCam = await scanOnce($("#putCam"), handle);
  };
}

// ---------- detail ----------
async function renderDetail(id, focusBox) {
  const s = S.items.get(id);
  if (!s) { view().innerHTML = `<div class="center">ไม่พบรายการนี้ <br><a href="#/">กลับหน้ารายการ</a></div>`; return; }
  view().innerHTML = `<div class="center muted">กำลังโหลด…</div>`;
  let it = {};
  try { it = (await getDoc(doc(db, "items", id))).data() || {}; } catch (e) { toast("โหลดไม่ได้: " + e.code); }
  let photo = null;
  if (s.pv) { try { photo = (await getDoc(doc(db, "photos", id))).data()?.d; } catch { } }
  let boxPhoto = null;
  if (s.bpv) { try { boxPhoto = (await getDoc(doc(db, "photos", id + "_b"))).data()?.d; } catch { } }
  const hasBox = it.box === "yes";
  const plLink = (code, sh) => `<a href="#/p/${esc(code)}">${esc(placeLabel(code, sh))}</a>`;
  const bLocHtml = it.boxWith === false ? (it.boxPlace ? plLink(it.boxPlace, it.boxPlaceShelf) : "ยังไม่ระบุ") : "อยู่คู่กับตัวสินค้า";
  const locHtml = it.place ? plLink(it.place, it.placeShelf) : "📍 ยังไม่ระบุ";
  const row = (k, v) => (v == null || v === "" ? "" : `<dt>${k}</dt><dd>${v}</dd>`);
  view().innerHTML = `
    <div class="card">
      <div class="row" style="margin-bottom:10px"><a href="#/" style="flex:none">← กลับ</a><span></span>
        <span class="badge ${it.status}" style="flex:none">${STATUS[it.status] || ""}</span></div>
      ${photo ? `<img class="detail-photo" src="${photo}" alt="">` : `<div class="detail-photo" style="display:grid;place-items:center;font-size:64px">🧸</div>`}
      ${boxPhoto ? `<a href="#/item/${id}/box" class="small" style="display:block;text-align:center;margin-top:6px">📦 ดูรูปกล่อง ↓</a>` : ""}
      <div class="muted small" style="margin-top:12px;font-weight:700">${esc(it.code)}${(it.oldCodes || []).length ? ` <span style="font-weight:400">(รหัสเดิม ${esc(it.oldCodes.join(", "))})</span>` : ""}</div>
      <h2 style="margin-top:2px">${esc(it.name)}</h2>
      <dl class="kv">
        ${row("ซีรีส์", esc(it.series))}${row("หมวดหมู่", esc(it.category))}${row("ประเภท", esc(it.line))}${(it.qty || 1) > 1 ? row("จำนวน", `${it.qty} ชิ้น`) : ""}
        ${row("ยี่ห้อ", esc(it.brand))}${row("เลขรุ่น", esc(it.model))}${row("ปีที่ออก", esc(it.year))}
        ${row("กล่อง", BOX[it.box] || "ไม่ระบุ")}${row("สภาพ", HAND[it.hand] || "ไม่ระบุ")}
        ${it.status === "owned" ? row("ที่เก็บ", locHtml) : ""}
        ${hasBox && it.status !== "wish" ? row("ที่เก็บกล่อง", "📦 " + bLocHtml) : ""}
        ${row(it.status === "wish" ? "ราคาที่ตั้งใจ" : "ราคาซื้อ", it.price != null ? money(it.price) : "")}
        ${row("วันที่ซื้อ", esc(fmtPDate(it.buyDate)))}
        ${row("มูลค่าประเมิน", it.value != null ? money(it.value) : "")}
        ${it.status === "sold" ? row("วันที่ขาย", esc(fmtPDate(it.soldDate))) + row("ขายให้/ช่องทาง", esc(it.soldTo)) : ""}
        ${row("หมายเหตุ", esc(it.notes).replace(/\n/g, "<br>"))}
      </dl>
      <div class="row wrap" style="margin-top:14px">
        <a class="btn pri" href="#/edit/${id}">✏️ แก้ไข</a>
        ${it.status === "wish" ? `<button class="btn" id="toOwned">✅ ซื้อแล้ว</button>` : ""}
        ${it.status === "owned" ? `<button class="btn" id="toSold">💰 ขายแล้ว</button>` : ""}
      </div>
    </div>
    ${!hasBox && boxPhoto ? `<div class="card" id="boxCard"><h3 style="margin-top:0">📦 รูปกล่อง (อ้างอิง)</h3>
      <img class="detail-photo" src="${boxPhoto}" alt=""><div class="muted small" style="margin-top:6px">ไม่มีกล่องจริงในสต๊อก · เก็บรูปไว้ดูหน้าตากล่อง</div></div>` : ""}
    ${hasBox ? `<div class="card" id="boxCard">
      <h3 style="margin-top:0">📦 กล่อง · ${esc(it.code)}-B</h3>
      ${boxPhoto ? `<img class="detail-photo" src="${boxPhoto}" alt="">` : `<div class="muted small">ยังไม่มีรูปกล่อง (เพิ่มได้ที่ปุ่มแก้ไข)</div>`}
      <dl class="kv" style="margin-top:10px">
        <dt>ที่เก็บกล่อง</dt><dd>📦 ${bLocHtml}</dd>
        <dt>ตัวสินค้าอยู่</dt><dd>${it.status === "owned" ? locHtml : esc(STATUS[it.status])}</dd>
      </dl>
      <div class="qrbox" style="margin-top:10px">
        <img src="${qrDataUrl(itemUrl(it.code + "-B"), 4)}" alt="QR กล่อง">
        <div><b>${esc(it.code)}-B</b><div class="muted small">QR สำหรับติดกล่อง</div>
          <div class="small">${S.items.get(id)?.lpb ? "✅ พิมพ์ฉลากกล่องแล้ว" : "ยังไม่ได้พิมพ์ฉลากกล่อง"}</div>
          <a class="btn" style="margin-top:8px" href="#/labels?box=${id}">🏷️ พิมพ์ฉลากกล่อง</a></div>
      </div>
    </div>` : ""}
    <div class="card qrbox">
      <img src="${qrDataUrl(itemUrl(it.code), 4)}" alt="QR">
      <div><b>${esc(it.code)}</b><div class="muted small">สแกน QR นี้เพื่อเปิดหน้านี้</div>
        <div class="small">${S.items.get(id)?.lp ? "🏷 ฉลาก: พิมพ์แล้ว " + new Date(S.items.get(id).lp).toLocaleDateString("th-TH-u-ca-gregory", { day: "numeric", month: "short", year: "numeric" }) : "🏷 ฉลาก: ยังไม่เคยพิมพ์"}${hasBox ? `<br>🏷 ฉลากกล่อง: ${S.items.get(id)?.lpb ? "พิมพ์แล้ว " + new Date(S.items.get(id).lpb).toLocaleDateString("th-TH-u-ca-gregory", { day: "numeric", month: "short", year: "numeric" }) : "ยังไม่เคยพิมพ์"}` : ""}</div>
        <a class="btn" style="margin-top:8px" href="#/labels?ids=${id}">🏷 พิมพ์ฉลาก (เข้าคิว)</a></div>
    </div>
    <div class="card">
      <h3 style="margin-top:0">ประวัติ</h3>
      <ul class="timeline">
        ${(it.history || []).slice().sort((a, b) => b.at - a.at).map((h) => `<li><b>${esc(h.note)}</b><br><span class="muted small">${fmtDate(h.at)} · ${esc(nameOf(h.by))}</span></li>`).join("") || `<li class="muted">-</li>`}
      </ul>
    </div>
    <button class="btn danger block" id="del">🗑 ลบรายการนี้</button>`;
  if (focusBox && $("#boxCard")) { const bc = $("#boxCard"); bc.scrollIntoView({ block: "start" }); bc.style.outline = "3px solid var(--pri)"; }
  const go = (st) => { location.hash = `#/edit/${id}?status=${st}`; };
  $("#toOwned") && ($("#toOwned").onclick = () => go("owned"));
  $("#toSold") && ($("#toSold").onclick = () => go("sold"));
  $("#del").onclick = async () => {
    if (!confirm(`ลบ ${it.code} ${it.name} ?\nลบแล้วกู้คืนไม่ได้`)) return;
    try {
      const b = writeBatch(db);
      b.delete(doc(db, "items", id)); b.delete(doc(db, "photos", id)); b.delete(doc(db, "thumbs", id));
      b.delete(doc(db, "photos", id + "_b")); b.delete(doc(db, "thumbs", id + "_b"));
      b.update(doc(db, "index", "c" + (s.ch || 0)), { [`items.${id}`]: deleteField() });
      await b.commit(); toast("ลบแล้ว"); location.hash = "#/";
    } catch (e) { toast("ลบไม่สำเร็จ: " + e.code); }
  };
}

// ---------- partial dates: "", "YYYY", "YYYY-MM", "YYYY-MM-DD" (ค.ศ.) ----------
const TH_MON = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
function fmtPDate(v) {
  if (!v) return "";
  const [y, m, d] = String(v).split("-");
  if (!m) return y;
  if (!d) return `${TH_MON[+m - 1]} ${y}`;
  return `${+d} ${TH_MON[+m - 1]} ${y}`;
}
function pdateField(id, val) {
  const [y = "", m = "", d = ""] = String(val || "").split("-");
  const nowY = new Date().getFullYear();
  const years = []; for (let k = nowY; k >= 1960; k--) years.push(k);
  return `<div class="row pdate" id="${id}">
    <select data-p="y"><option value="">ปี (ค.ศ.)</option>${years.map((k) => `<option ${String(k) === y ? "selected" : ""}>${k}</option>`).join("")}</select>
    <select data-p="m"><option value="">เดือน</option>${TH_MON.map((t, i) => `<option value="${String(i + 1).padStart(2, "0")}" ${+m === i + 1 ? "selected" : ""}>${t}</option>`).join("")}</select>
    <select data-p="d" data-init="${d}"><option value="">วัน</option></select>
    <button type="button" class="btn" data-p="today" style="flex:none;padding:8px 10px">วันนี้</button>
  </div>`;
}
function bindPdate(id) {
  const w = $("#" + id); if (!w) return;
  const [Y, M, D] = ["y", "m", "d"].map((k) => w.querySelector(`[data-p=${k}]`));
  const fillDays = (keep) => {
    const n = Y.value && M.value ? new Date(+Y.value, +M.value, 0).getDate() : 31;
    const cur = keep ?? D.value;
    D.innerHTML = `<option value="">วัน</option>` + Array.from({ length: n }, (_, i) => `<option value="${String(i + 1).padStart(2, "0")}" ${+cur === i + 1 ? "selected" : ""}>${i + 1}</option>`).join("");
  };
  const sync = () => { M.disabled = !Y.value; if (!Y.value) M.value = ""; D.disabled = !M.value; if (!M.value) D.value = ""; };
  fillDays(D.dataset.init); sync();
  Y.onchange = () => { fillDays(); sync(); };
  M.onchange = () => { fillDays(); sync(); };
  w.querySelector("[data-p=today]").onclick = () => {
    const t = new Date(); Y.value = String(t.getFullYear()); M.value = String(t.getMonth() + 1).padStart(2, "0"); fillDays(String(t.getDate())); sync();
  };
}
function readPdate(id) {
  const w = $("#" + id); if (!w) return "";
  const [y, m, d] = ["y", "m", "d"].map((k) => w.querySelector(`[data-p=${k}]`).value);
  return !y ? "" : !m ? y : !d ? `${y}-${m}` : `${y}-${m}-${d}`;
}

// ---------- form ----------
// form suggestions: values found under the chosen series (and category) first, then the rest
function relDatalist() {
  const ser = $("#series")?.value.trim(), cat = $("#category")?.value.trim();
  const fill = (id, key, lk, conds) => {
    const el = document.getElementById(id); if (!el) return;
    const top = relatedVals(key, conds), rest = (S.lists[lk] || []).filter((v) => !top.includes(v));
    el.innerHTML = [...top, ...rest].map((v) => `<option value="${esc(v)}">`).join("");
  };
  fill("dlc", "cat", "categories", { ser });
  fill("dll", "ln", "lines", { ser, cat });
}
function dl(id, key) {
  return `<datalist id="${id}">${(S.lists[key] || []).map((v) => `<option value="${esc(v)}">`).join("")}</datalist>`;
}

async function renderForm(id) {
  const isNew = !id;
  const qs = new URLSearchParams((location.hash.split("?")[1]) || "");
  if (id && id.includes("?")) id = id.split("?")[0];
  let it = { status: "owned" };
  let photo = null;
  if (!isNew) {
    view().innerHTML = `<div class="center muted">กำลังโหลด…</div>`;
    try { it = (await getDoc(doc(db, "items", id))).data() || {}; } catch (e) { toast("โหลดไม่ได้: " + e.code); return; }
    if (S.items.get(id)?.pv) { try { photo = (await getDoc(doc(db, "photos", id))).data()?.d || null; } catch { } }
  }
  const prevStatus = it.status;
  if (isNew && qs.get("place") && placeOf(qs.get("place").toUpperCase())) { it.place = qs.get("place").toUpperCase(); it.placeShelf = +qs.get("shelf") || null; }
  if (qs.get("status")) it.status = qs.get("status");
  if (it.status === "sold" && !it.soldDate) it.soldDate = new Date().toISOString().slice(0, 10);
  if (it.status === "owned" && prevStatus === "wish" && !it.buyDate) it.buyDate = new Date().toISOString().slice(0, 10);
  let newPhoto = null; // {full, thumb}
  let newBoxPhoto = null, boxPhoto = null;
  if (!isNew && S.items.get(id)?.bpv) { try { boxPhoto = (await getDoc(doc(db, "photos", id + "_b"))).data()?.d || null; } catch { } }

  const v = (k) => esc(it[k] ?? "");
  view().innerHTML = `
    <div class="card">
      <div class="row" style="margin-bottom:6px"><a href="${isNew ? "#/" : "#/item/" + id}" style="flex:none">← ยกเลิก</a><span></span></div>
      <h2>${isNew ? "เพิ่มของเล่น" : "แก้ไข " + esc(it.code)}</h2>
      ${it.demo ? `<div class="demowarn">📌 นี่คือ<b>ข้อมูลตัวอย่าง</b> จะถูกลบเมื่อกด 🧹 ลบข้อมูลตัวอย่าง — ของจริงให้เพิ่มใหม่ด้วยปุ่ม ＋ เพิ่ม</div>` : ""}
      <div class="photo-pick" id="pp">${photo ? `<img src="${photo}">` : "ยังไม่มีรูป"}</div>
      <div class="row" style="margin-top:8px">
        <label class="btn" style="margin:0">📷 ถ่ายรูป<input type="file" accept="image/*" capture="environment" id="cam" hidden></label>
        <label class="btn" style="margin:0">🖼 เลือกรูป<input type="file" accept="image/*" id="gal" hidden></label>
      </div>

      <div class="panel">
      <label>สถานะ</label>
      <div class="seg" id="seg">
        ${Object.entries(STATUS).map(([k, t]) => `<button type="button" data-s="${k}" class="${k} ${it.status === k ? "on" : ""}">${t}</button>`).join("")}
      </div>

      <div class="row">
        <div><label>กล่อง</label><div class="seg" id="segBox">${Object.entries(BOX).map(([k, t]) => `<button type="button" data-v="${k}" class="pk ${it.box === k ? "on" : ""}">${t}</button>`).join("")}</div></div>
      </div>
      <div class="row">
        <div><label>สภาพ</label><div class="seg" id="segHand">${Object.entries(HAND).map(([k, t]) => `<button type="button" data-v="${k}" class="pk ${it.hand === k ? "on" : ""}">${t}</button>`).join("")}</div></div>
      </div>
      <div class="muted small" style="margin-top:4px">กดซ้ำเพื่อยกเลิกการเลือก (ไม่ระบุ)</div>
      </div>

      <div id="boxSec" class="panel">
        <b id="boxSecTitle">📦 ข้อมูลกล่อง</b>
        <div class="photo-pick" id="bpp" style="max-width:180px;margin-top:8px">${boxPhoto ? `<img src="${boxPhoto}">` : "ยังไม่มีรูปกล่อง"}</div>
        <div class="row" style="margin-top:8px">
          <label class="btn" style="margin:0">📷 ถ่ายรูปกล่อง<input type="file" accept="image/*" capture="environment" id="bcam" hidden></label>
          <label class="btn" style="margin:0">🖼 เลือกรูป<input type="file" accept="image/*" id="bgal" hidden></label>
        </div>
        <label id="boxWithRow" style="display:flex;align-items:center;gap:8px;color:var(--ink);font-size:14px;margin-top:12px">
          <input type="checkbox" id="boxWith" style="width:22px;height:22px" ${it.boxWith === false ? "" : "checked"}> กล่องอยู่คู่กับตัวสินค้า</label>
        <div id="boxLocBox">
          <label>กล่องเก็บที่</label>
          ${placePicker("bpl", it.boxPlace, it.boxPlaceShelf)}
        </div>
      </div>

      <div class="panel">
      <div class="row">
        <div><label>ซีรีส์</label><input id="series" list="dls" value="${v("series")}" placeholder="เช่น Transformers">${dl("dls", "series")}</div>
        <div><label>หมวดหมู่</label><input id="category" list="dlc" value="${v("category")}" placeholder="เช่น หุ่นยนต์">${dl("dlc", "categories")}</div>
      </div>
      <label>ประเภท <span class="muted">(ไลน์ย่อยของซีรีส์ ไม่บังคับ)</span></label><input id="line" list="dll" value="${v("line")}" placeholder="เช่น Masterpiece / Studio Series">${dl("dll", "lines")}
      <div class="codeprev" id="codePrev"></div>
      <label>ชื่อสินค้า *</label><input id="name" value="${v("name")}" placeholder="เช่น Masterpiece Optimus Prime">
      <div class="row">
        <div><label>ยี่ห้อ</label><input id="brand" list="dlb" value="${v("brand")}" placeholder="เช่น Takara Tomy">${dl("dlb", "brands")}</div>
        <div><label>เลขรุ่น</label><input id="model" value="${v("model")}" placeholder="เช่น MP-44" autocapitalize="characters"></div>
      </div>
      <label>ปีที่ออก</label><input id="year" type="number" inputmode="numeric" value="${v("year")}" placeholder="ค.ศ. เช่น 2019">
      </div>

      <div id="buyBox" class="panel">
        <h3 id="priceTitle">การซื้อ</h3>
        <div class="row">
          <div><label id="priceLabel">ราคาซื้อ (บาท)</label><input id="price" type="number" inputmode="decimal" value="${v("price")}"></div>
          <div style="flex:0 0 96px"><label>จำนวน (ชิ้น)</label><input id="qty" type="number" inputmode="numeric" min="1" value="${it.qty || 1}"></div>
        </div>
        <div class="ownOnly"><label>วันที่ซื้อ <span class="muted">(ใส่แค่ปี หรือปี+เดือนก็ได้)</span></label>${pdateField("buyDate", it.buyDate)}</div>
      </div>

      <div id="soldBox" class="panel">
        <h3>การขาย</h3>
        <label>วันที่ขาย <span class="muted">(ใส่แค่ปี หรือปี+เดือนก็ได้)</span></label>${pdateField("soldDate", it.soldDate)}
        <label>ขายให้ / ช่องทาง</label><input id="soldTo" value="${v("soldTo")}">
      </div>

      <div id="locBox" class="panel">
        <h3>ตัวของเล่นเก็บที่</h3>
        ${placePicker("pl", it.place, it.placeShelf)}
      </div>

      <div class="panel">
      <label>มูลค่าประเมิน (บาท) <span class="muted">ไม่บังคับ</span></label><input id="value" type="number" inputmode="decimal" value="${v("value")}">
      <label>หมายเหตุ</label><textarea id="notes">${v("notes")}</textarea>
      </div>

      <button class="btn pri block" id="save" style="margin-top:16px">💾 บันทึก</button>
    </div>`;

  bindPlacePicker("pl"); bindPlacePicker("bpl");
  let status = it.status;
  const sync = () => {
    $("#soldBox").classList.toggle("hidden", status !== "sold");
    $("#locBox").classList.toggle("hidden", status !== "owned");
    document.querySelectorAll(".ownOnly").forEach((e) => e.classList.toggle("hidden", status === "wish"));
    $("#priceLabel").textContent = status === "wish" ? "ราคาที่ตั้งใจซื้อ (บาท)" : "ราคาซื้อ (บาท)";
    $("#priceTitle").textContent = status === "wish" ? "งบที่ตั้งใจ" : "การซื้อ";
    document.querySelectorAll("#seg button").forEach((b) => b.classList.toggle("on", b.dataset.s === status));
  };
  document.querySelectorAll("#seg button").forEach((b) => (b.onclick = () => { status = b.dataset.s; sync(); }));
  let box = it.box || null, hand = it.hand || null;
  const pk = (sel, get, set) => document.querySelectorAll(sel + " button").forEach((b) => (b.onclick = () => {
    set(get() === b.dataset.v ? null : b.dataset.v);
    document.querySelectorAll(sel + " button").forEach((x) => x.classList.toggle("on", x.dataset.v === get()));
  }));
  const syncBox = () => {
    $("#boxSec").classList.toggle("hidden", !box); // shown for มีกล่อง and ไม่มีกล่อง (reference photo)
    $("#boxSecTitle").textContent = box === "yes" ? "📦 ข้อมูลกล่อง" : "📦 รูปกล่อง (อ้างอิง ไม่บังคับ) — ไม่มีกล่องจริง";
    $("#boxWithRow").classList.toggle("hidden", box !== "yes");
    $("#boxLocBox").classList.toggle("hidden", box !== "yes" || $("#boxWith").checked);
  };
  pk("#segBox", () => box, (v) => { box = v; syncBox(); }); pk("#segHand", () => hand, (v) => (hand = v));
  bindPdate("buyDate"); bindPdate("soldDate");
  let ctr = {};
  getDoc(doc(db, "meta", "counter")).then((d) => { ctr = d.data() || {}; showCodePrev(); }).catch(() => { });
  const showCodePrev = () => {
    const ser = $("#series").value.trim();
    const pfx = it.demo ? "EX" : prefixFor(ser) || (ser ? null : S.lists.prefix || "OT");
    const el = $("#codePrev"); if (!el) return;
    if (!isNew && it.code && pfx === it.code.split("-")[0]) { el.innerHTML = `รหัส: <b>${esc(it.code)}</b>`; return; }
    if (!pfx) { el.innerHTML = `ซีรีส์ใหม่ "${esc(ser)}" — จะถามตัวย่อรหัสตอนกดบันทึก`; return; }
    const nx = fmtCode(pfx, ctr["p_" + pfx] || 1);
    el.innerHTML = isNew ? `รหัสที่จะได้: <b>${nx}</b> <span class="muted">(ออกจริงตอนกดบันทึก)</span>`
      : `เปลี่ยนซีรีส์ → รหัสใหม่: <b>${nx}</b> <span class="muted">(รหัสเดิม ${esc(it.code)} ยังสแกนเจอ)</span>`;
  };
  $("#series").addEventListener("input", showCodePrev); showCodePrev();
  $("#series").addEventListener("change", relDatalist); $("#category").addEventListener("change", relDatalist); relDatalist();
  $("#boxWith").onchange = syncBox; syncBox();
  const onBoxFile = async (e) => {
    const file = e.target.files?.[0]; e.target.value = "";
    if (!file) return;
    try { const out = await cropper(file, 480); if (out) { newBoxPhoto = out; $("#bpp").innerHTML = `<img src="${out.full}">`; } }
    catch { toast("เปิดรูปไม่ได้"); }
  };
  $("#bcam").onchange = onBoxFile; $("#bgal").onchange = onBoxFile;
  sync();

  const onFile = async (e) => {
    const file = e.target.files?.[0]; e.target.value = "";
    if (!file) return;
    try {
      const out = await cropper(file);
      if (out) { newPhoto = out; $("#pp").innerHTML = `<img src="${out.full}">`; }
    } catch (err) { toast("เปิดรูปไม่ได้"); }
  };
  $("#cam").onchange = onFile; $("#gal").onchange = onFile;

  $("#save").onclick = async () => {
    const g = (k) => $("#" + k).value.trim();
    const rpp = readPlacePicker;
    const data = {
      name: g("name"), status, box, hand,
      boxWith: box === "yes" ? $("#boxWith").checked : null,
      boxPlace: box === "yes" && !$("#boxWith").checked ? rpp("bpl").place : "",
      boxPlaceShelf: box === "yes" && !$("#boxWith").checked ? rpp("bpl").shelf : null,
      category: g("category"), brand: g("brand"), series: g("series"), line: g("line"), qty: Math.max(1, parseInt(g("qty"), 10) || 1), model: g("model"),
      year: num(g("year")), price: num(g("price")), value: num(g("value")),
      buyDate: status === "wish" ? "" : readPdate("buyDate"),
      soldDate: status === "sold" ? readPdate("soldDate") : "", soldTo: status === "sold" ? g("soldTo") : "",
      place: status === "owned" ? rpp("pl").place : "", placeShelf: status === "owned" ? rpp("pl").shelf : null,
      notes: g("notes"), demo: !!it.demo,
    };
    if (!data.name) { toast("กรุณาใส่ชื่อสินค้า"); return; }
    if (data.series && !prefixFor(data.series)) { const p = await ensureSeriesCode(data.series); if (!p) return toast("ยกเลิก: ยังไม่ได้ตั้งตัวย่อของซีรีส์"); }
    const btn = $("#save"); btn.disabled = true; btn.textContent = "กำลังบันทึก…";
    try {
      const newId = await saveItem(isNew ? null : id, data, it, newPhoto, prevStatus, newBoxPhoto);
      await addToLists(data);
      toast("บันทึกแล้ว");
      location.hash = "#/item/" + newId;
    } catch (e) {
      console.error(e); toast("บันทึกไม่สำเร็จ: " + (e.code || e.message), 4000);
      btn.disabled = false; btn.textContent = "💾 บันทึก";
    }
  };
}

function summaryOf(d, code, seq, ch, pv, bpv, oc) {
  return {
    c: code, oc: oc || [], seq, ch, n: d.name, st: d.status,
    bx: d.box || null, hd: d.hand || null,
    bw: d.box === "yes" ? (d.boxWith === false ? 0 : 1) : null,
    bpl: d.box === "yes" && d.boxWith === false ? d.boxPlace || null : null, bps: d.box === "yes" && d.boxWith === false ? d.boxPlaceShelf || null : null, bpv: bpv || 0, cat: d.category || null, br: d.brand || null, ser: d.series || null, mn: d.model || null,
    yr: d.year ?? null, pr: d.price ?? null, val: d.value ?? null, ln: d.line || null, q: (d.qty || 1) > 1 ? d.qty : null,
    pl: d.status === "owned" ? d.place || null : null, ps: d.status === "owned" ? d.placeShelf || null : null, pv: pv || 0, u: Date.now(), dm: d.demo ? 1 : 0,
  };
}

// ---------- series-based codes ----------
const PFX_RE = /^[A-Z0-9]{2,3}$/;
function suggestPrefix(name) {
  const words = String(name).toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  let p = words.length > 1 ? words.map((w) => w[0]).join("").slice(0, 3) : (words[0] || "").slice(0, 2);
  if (!PFX_RE.test(p)) p = "";
  const used = new Set([...Object.values(S.lists.seriesCodes || {}), S.lists.prefix || "OT"]);
  if (p && used.has(p) && words[0]) { for (const c of words[0].slice(1)) { const q = (words[0][0] + c + (words[0].length > 2 ? "" : "")).slice(0, 2); if (!used.has(q)) { p = q; break; } } }
  return p;
}
const prefixFor = (series) => (series ? (S.lists.seriesCodes || {})[series] : S.lists.prefix || "OT");
async function ensureSeriesCode(series) {
  if (!series) return S.lists.prefix || "OT";
  const have = (S.lists.seriesCodes || {})[series];
  if (have) return have;
  const used = new Set([...Object.values(S.lists.seriesCodes || {}), S.lists.prefix || "OT"]);
  let sug = suggestPrefix(series);
  for (;;) {
    const ans = prompt(`ซีรีส์ใหม่ "${series}"\nตั้งตัวย่อรหัส 2–3 ตัว (A–Z, 0–9)\nเช่น Transformers → TF`, sug);
    if (ans === null) return null;
    const p = ans.trim().toUpperCase();
    if (!PFX_RE.test(p)) { alert("ตัวย่อต้องเป็น A–Z หรือ 0–9 จำนวน 2–3 ตัว"); sug = p; continue; }
    if (used.has(p)) { alert(`ตัวย่อ ${p} ถูกใช้แล้ว เลือกตัวอื่น`); sug = p; continue; }
    await setDoc(doc(db, "meta", "lists"), { seriesCodes: { [series]: p } }, { merge: true });
    S.lists.seriesCodes = { ...(S.lists.seriesCodes || {}), [series]: p };
    return p;
  }
}
const fmtCode = (p, n) => `${p}-${String(n).padStart(4, "0")}`;

async function saveItem(id, data, old, newPhoto, prevStatus, newBoxPhoto) {
  const by = S.user.email, now = Date.now();
  if (!id) {
    const ref = doc(collection(db, "items"));
    const newId = ref.id;
    const pv = newPhoto ? now : 0;
    const bpv = newBoxPhoto ? now : 0;
    await runTransaction(db, async (tx) => {
      const cRef = doc(db, "meta", "counter");
      const cs = await tx.get(cRef);
      const cd = cs.exists() ? cs.data() : {};
      const seq = cd.next || 1;
      const pfx = data.demo ? "EX" : prefixFor(data.series) || S.lists.prefix || "OT";
      const n = cd["p_" + pfx] || 1;
      const code = fmtCode(pfx, n);
      const ch = Math.floor((seq - 1) / CHUNK_SIZE);
      tx.set(cRef, { next: seq + 1, ["p_" + pfx]: n + 1 }, { merge: true });
      tx.set(ref, { ...data, code, seq, ch, createdAt: now, createdBy: by, updatedAt: now,
        history: [{ at: now, by, note: `เพิ่มรายการ (${STATUS[data.status]})` }] });
      tx.set(doc(db, "index", "c" + ch), { items: { [newId]: summaryOf(data, code, seq, ch, pv, bpv) } }, { merge: true });
      if (bpv) {
        tx.set(doc(db, "photos", newId + "_b"), { d: newBoxPhoto.full, v: bpv });
        tx.set(doc(db, "thumbs", newId + "_b"), { d: newBoxPhoto.thumb, v: bpv });
      }
      if (newPhoto) {
        tx.set(doc(db, "photos", newId), { d: newPhoto.full, v: pv });
        tx.set(doc(db, "thumbs", newId), { d: newPhoto.thumb, v: pv });
      }
    });
    if (newPhoto) thumbCache.set(newId, { v: pv, d: newPhoto.thumb });
    if (bpv) thumbCache.set(newId + "_b", { v: bpv, d: newBoxPhoto.thumb });
    return newId;
  }
  const s = S.items.get(id) || {};
  const pv = newPhoto ? now : (s.pv || 0);
  const bpv = newBoxPhoto ? now : (s.bpv || 0);
  const notes = [];
  if (prevStatus !== data.status) notes.push(`เปลี่ยนสถานะ: ${STATUS[prevStatus]} → ${STATUS[data.status]}`);
  else notes.push("แก้ไขข้อมูล");
  if (newPhoto) notes.push("เปลี่ยนรูป");
  if (newBoxPhoto) notes.push(data.box === "yes" ? "เปลี่ยนรูปกล่อง" : "เปลี่ยนรูปกล่อง (อ้างอิง)");
  const ob = [old.boxPlace || "", old.boxPlaceShelf || ""].join("|"), nb = [data.boxPlace || "", data.boxPlaceShelf || ""].join("|");
  if (data.box === "yes" && (ob !== nb || old.boxWith !== data.boxWith)) notes.push("ย้ายกล่อง: " + (data.boxWith === false ? (data.boxPlace ? placeLabel(data.boxPlace, data.boxPlaceShelf, false) : "ไม่ระบุ") : "อยู่คู่กับตัวสินค้า"));
  if ((old.place || "") + "|" + (old.placeShelf || "") !== (data.place || "") + "|" + (data.placeShelf || "")) notes.push("ย้ายที่เก็บ: " + (data.place ? placeLabel(data.place, data.placeShelf, false) : "ไม่ระบุ"));
  // series changed → new code, remember old one
  let code = old.code, oc = old.oldCodes || s.oc || [];
  const newPfx = data.demo ? "EX" : prefixFor(data.series) || S.lists.prefix || "OT";
  if (code && newPfx !== code.split("-")[0]) {
    await runTransaction(db, async (tx) => {
      const cRef = doc(db, "meta", "counter"); const cd = (await tx.get(cRef)).data() || {};
      const n = cd["p_" + newPfx] || 1; tx.set(cRef, { ["p_" + newPfx]: n + 1 }, { merge: true });
      notes.push(`เปลี่ยนรหัส: ${code} → ${fmtCode(newPfx, n)}`);
      oc = [...new Set([...oc, code])]; code = fmtCode(newPfx, n);
    });
  }
  const b = writeBatch(db);
  b.set(doc(db, "items", id), { ...data, code, oldCodes: oc, buyFrom: deleteField(), room: deleteField(), cabinet: deleteField(), shelf: deleteField(), boxRoom: deleteField(), boxCabinet: deleteField(), boxShelf: deleteField(), updatedAt: now, history: arrayUnion({ at: now, by, note: notes.join(" · ") }) }, { merge: true });
  b.set(doc(db, "index", "c" + (old.ch ?? s.ch ?? 0)), { items: { [id]: summaryOf(data, code, old.seq, old.ch ?? s.ch ?? 0, pv, bpv, oc) } }, { merge: true });
  if (newBoxPhoto) { // box photo is kept even when there is no box (reference picture)
    b.set(doc(db, "photos", id + "_b"), { d: newBoxPhoto.full, v: bpv });
    b.set(doc(db, "thumbs", id + "_b"), { d: newBoxPhoto.thumb, v: bpv });
  }
  if (newPhoto) {
    b.set(doc(db, "photos", id), { d: newPhoto.full, v: pv });
    b.set(doc(db, "thumbs", id), { d: newPhoto.thumb, v: pv });
  }
  await b.commit();
  if (newPhoto) thumbCache.set(id, { v: pv, d: newPhoto.thumb });
  if (bpv && newBoxPhoto) thumbCache.set(id + "_b", { v: bpv, d: newBoxPhoto.thumb });
  return id;
}

async function addToLists(d) {
  const map = { categories: [d.category], brands: [d.brand], series: [d.series], lines: [d.line] };
  const upd = {};
  for (const [k, vals] of Object.entries(map)) { const nv = [...new Set(vals.filter((v) => v && !S.lists[k].includes(v)))]; if (nv.length) upd[k] = arrayUnion(...nv); }
  if (Object.keys(upd).length) await setDoc(doc(db, "meta", "lists"), upd, { merge: true });
}

// ---------- cropper ----------
function loadImage(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = (e) => { URL.revokeObjectURL(url); rej(e); };
    img.src = url;
  });
}
function encode(canvas, q) {
  let u = canvas.toDataURL("image/webp", q);
  if (!u.startsWith("data:image/webp")) u = canvas.toDataURL("image/jpeg", q);
  return u;
}

async function cropper(file, outSize = 600) {
  const src = await loadImage(file);
  // downscale big photos for speed
  const maxSide = 1600, k = Math.min(1, maxSide / Math.max(src.width, src.height));
  let base = document.createElement("canvas");
  base.width = Math.round(src.width * k); base.height = Math.round(src.height * k);
  base.getContext("2d").drawImage(src, 0, 0, base.width, base.height);

  return new Promise((resolve) => {
    const m = $("#modal");
    m.innerHTML = `
      <div class="cropbox">
        <div class="cropstage" id="stage"><canvas id="cv"></canvas><div class="grid3"></div></div>
        <div class="muted small" style="margin:8px 0">เริ่มที่เห็นรูปทั้งรูป (ขอบขาว) · ลากเพื่อเลื่อน · ถ่างสองนิ้วหรือใช้แถบเพื่อซูม</div>
        <input type="range" id="zoom" min="1" max="4" step="0.01" value="1">
        <div class="row" style="margin-top:10px">
          <button class="btn" id="rot">⟳ หมุน</button>
          <button class="btn" id="cancel">ยกเลิก</button>
          <button class="btn pri" id="ok">ใช้รูปนี้</button>
        </div>
      </div>`;
    m.classList.remove("hidden");
    const stage = $("#stage"), cv = $("#cv"), ctx = cv.getContext("2d");
    const size = Math.round(stage.clientWidth * (window.devicePixelRatio || 1));
    cv.width = cv.height = size;
    let zoom = 1, ox = 0, oy = 0; // offset in stage px (canvas px)
    const cover = () => size / Math.min(base.width, base.height);
    const zMin = () => Math.min(base.width, base.height) / Math.max(base.width, base.height); // whole photo fits, white sides
    const fit = (o, w) => (w <= size ? (size - w) / 2 : Math.min(0, Math.max(size - w, o)));
    const clamp = () => {
      const sc = cover() * zoom;
      ox = fit(ox, base.width * sc); oy = fit(oy, base.height * sc);
    };
    const initZoom = () => { zoom = zMin(); $("#zoom").min = zoom; $("#zoom").value = zoom; };
    initZoom();
    const center = () => { const sc = cover() * zoom; ox = (size - base.width * sc) / 2; oy = (size - base.height * sc) / 2; };
    const draw = () => { clamp(); const sc = cover() * zoom; ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, size, size); ctx.drawImage(base, ox, oy, base.width * sc, base.height * sc); };
    center(); draw();

    const setZoom = (z, cx = size / 2, cy = size / 2) => {
      z = Math.max(zMin(), Math.min(4, z));
      const sc0 = cover() * zoom, sc1 = cover() * z;
      ox = cx - (cx - ox) * (sc1 / sc0); oy = cy - (cy - oy) * (sc1 / sc0);
      zoom = z; $("#zoom").value = z; draw();
    };
    $("#zoom").oninput = (e) => setZoom(+e.target.value);

    const pts = new Map(); let pinch0 = null;
    const ratio = () => size / stage.clientWidth;
    stage.onpointerdown = (e) => { stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); pinch0 = null; };
    stage.onpointermove = (e) => {
      if (!pts.has(e.pointerId)) return;
      const prev = pts.get(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) { ox += (e.clientX - prev.x) * ratio(); oy += (e.clientY - prev.y) * ratio(); draw(); }
      else if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const r = stage.getBoundingClientRect();
        const cx = ((a.x + b.x) / 2 - r.left) * ratio(), cy = ((a.y + b.y) / 2 - r.top) * ratio();
        if (!pinch0) pinch0 = { d, z: zoom }; else setZoom(pinch0.z * (d / pinch0.d), cx, cy);
      }
    };
    const up = (e) => { pts.delete(e.pointerId); pinch0 = null; };
    stage.onpointerup = up; stage.onpointercancel = up;

    $("#rot").onclick = () => {
      const r = document.createElement("canvas"); r.width = base.height; r.height = base.width;
      const c = r.getContext("2d"); c.translate(r.width, 0); c.rotate(Math.PI / 2); c.drawImage(base, 0, 0);
      base = r; initZoom(); center(); draw();
    };
    const close = (val) => { m.classList.add("hidden"); m.innerHTML = ""; resolve(val); };
    $("#cancel").onclick = () => close(null);
    $("#ok").onclick = () => {
      const out = (px, q) => {
        const c = document.createElement("canvas"); c.width = c.height = px;
        const f = px / size, sc = cover() * zoom * f;
        const x = c.getContext("2d"); x.imageSmoothingQuality = "high";
        x.fillStyle = "#fff"; x.fillRect(0, 0, px, px);
        x.drawImage(base, ox * f, oy * f, base.width * sc, base.height * sc);
        return encode(c, q);
      };
      let full = out(outSize, 0.72);
      if (full.length > 300000) full = out(outSize, 0.55);
      const thumb = out(160, 0.6);
      close({ full, thumb });
    };
  });
}

// ---------- settings ----------
// settings sections: icon, colour — each list gets its own colour so you always know which group you're in
const SEC = { shares: ["🔗", "ลิงก์แชร์", "#D9E8F5"], places: ["🗄", "ที่เก็บ", "#E8DEF8"], series: ["🎬", "ซีรีส์", "#EADDFF"], categories: ["🗂", "หมวดหมู่", "#FFD8E4"], lines: ["🏷", "ประเภท", "#E7E0EC"], brands: ["🏭", "ยี่ห้อ", "#F9DEDC"] };
function setupSections() {
  const secs = [...view().querySelectorAll(".sec")]; if (!secs.length) return;
  const tb = document.querySelector(".topbar"), top = tb ? tb.offsetHeight : 0;
  const openSec = (k, scroll) => {
    S._secOpen = k;
    secs.forEach((c) => c.classList.toggle("open", c.dataset.sec === k));
    const c = secs.find((x) => x.dataset.sec === k);
    if (c && scroll) window.scrollTo({ top: c.getBoundingClientRect().top + scrollY - top - 8, behavior: "smooth" });
    nav.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.go === k));
  };
  const nav = document.createElement("div"); nav.className = "secnav"; nav.style.top = top + "px";
  nav.innerHTML = secs.map((c) => { const [i, t, col] = SEC[c.dataset.sec]; return `<button type="button" data-go="${c.dataset.sec}" style="--sc:${col}">${i} ${t}</button>`; }).join("");
  secs[0].before(nav);
  nav.onclick = (e) => { const b = e.target.closest("button"); if (b) openSec(b.dataset.go, true); };
  secs.forEach((c) => {
    const h = c.querySelector("h3"); h.classList.add("sech"); h.style.top = top + nav.offsetHeight + "px";
    if (!h.querySelector(".chev")) h.insertAdjacentHTML("beforeend", `<span class="chev">▾</span>`);
    const body = document.createElement("div"); body.className = "secb";
    while (h.nextSibling) body.appendChild(h.nextSibling);
    c.appendChild(body);
    h.onclick = () => (c.classList.contains("open") ? (S._secOpen = null, c.classList.remove("open"), nav.querySelectorAll("button").forEach((b) => b.classList.remove("on"))) : openSec(c.dataset.sec, true));
  });
  if (S._secOpen) openSec(S._secOpen, false);
}
function renderSettings() {
  const L = S.lists;
  if ((location.hash || "").includes("#places")) S._secOpen = "places";
  const block = (k) => `
    <div class="card listedit sec" data-sec="${k}" style="--sc:${SEC[k][2]}">
      <h3 style="margin-top:0">${SEC[k][0]} ${LIST_KEYS[k]} <span class="small">(${L[k].length})</span></h3>
      <div>${L[k].map((v) => `<span class="chip">${esc(v)}${k === "series" ? ` <input data-pfx="${esc(v)}" value="${esc((L.seriesCodes || {})[v] || "")}" placeholder="ตัวย่อ" maxlength="3" style="width:64px;padding:4px 6px;text-transform:uppercase">` : ""} <b data-del="${k}" data-v="${esc(v)}">×</b></span>`).join("") || `<span class="muted small">ยังไม่มี</span>`}</div>
      <div class="row" style="margin-top:8px"><input placeholder="เพิ่ม${LIST_KEYS[k]}" data-addin="${k}"><button class="btn" style="flex:none" data-add="${k}">เพิ่ม</button></div>
    </div>`;
  view().innerHTML = `
    <div class="card">
      <h2>ตั้งค่า</h2>
      <div class="small muted">ล็อกอินเป็น</div><div>${esc(S.user.email)}</div>
      <div class="small muted" style="margin-top:6px">เวอร์ชันแอป v${APP_VERSION} · <a href="#" id="chkUpd">เช็กอัปเดต</a> · <a href="#/help">❓ คู่มือ</a></div>
      <label>ตัวย่อรหัสของที่ไม่ระบุซีรีส์ (2–3 ตัว)</label>
      <div class="row"><input id="prefix" value="${esc(L.prefix)}" maxlength="3"><button class="btn" style="flex:none" id="savePrefix">บันทึก</button></div>
      <div class="row" style="margin-top:12px">
        <button class="btn" id="csv">⬇️ Export CSV</button>
        <button class="btn danger" id="logout">ออกจากระบบ</button>
      </div>
      <button class="btn block" id="recode" style="margin-top:8px">🔁 ออกรหัสใหม่ตามซีรีส์ทั้งหมด</button>
      <button class="btn block" id="resetCtr" style="margin-top:8px">♻️ รีเซ็ตตัวนับรหัสให้เริ่ม 0001</button>
      <p class="muted small">ทั้งหมด ${S.items.size} ชิ้น · ตัวย่อซีรีส์ตั้ง/แก้ได้ในหัวข้อ "ซีรีส์" ด้านล่าง</p>
    </div>
    <div class="card sec" data-sec="shares" style="--sc:${SEC.shares[2]}">
      <h3 style="margin-top:0">🔗 ลิงก์แชร์ <span class="small">(ให้เพื่อนดูอย่างเดียว)</span></h3>
      <div id="shRows"></div>
      <a class="btn pri block" href="#/share/new" style="margin-top:10px">＋ สร้างลิงก์ใหม่</a>
    </div>
    <div class="card sec" id="places" data-sec="places" style="--sc:${SEC.places[2]}">
      <h3 style="margin-top:0">🗄 ที่เก็บ <span class="small">(ตู้ · กล่องโชว์ · ลัง · จุดวาง)</span></h3>
      <div id="placeRows"></div>
      <h3>＋ เพิ่มที่เก็บ</h3>
      <div class="seg" id="npType">${Object.entries(PTYPE).map(([k, T]) => `<button type="button" class="pk ${k === "cab" ? "on" : ""}" data-v="${k}">${T.t}</button>`).join("")}</div>
      <label>ชื่อเรียก <span class="muted">ไม่บังคับ</span></label><input id="npName">
      <div id="npShBox"><label>จำนวนชั้น</label><input id="npSh" type="number" inputmode="numeric" min="0" max="30" value="0"></div>
      <div id="npNoteBox" class="hidden"><label>วางอยู่ที่</label><input id="npNote" placeholder="เช่น ใต้เตียง"></div>
      <button class="btn pri block" id="npAdd" style="margin-top:10px">เพิ่ม</button>
    </div>
    ${Object.keys(LIST_KEYS).map(block).join("")}`;
  drawPlaceRows(); drawShareRows();
  let npT = "cab";
  document.querySelectorAll("#npType button").forEach((b) => (b.onclick = () => {
    npT = b.dataset.v;
    document.querySelectorAll("#npType button").forEach((x) => x.classList.toggle("on", x === b));
    $("#npShBox").classList.toggle("hidden", npT === "crate"); $("#npNoteBox").classList.toggle("hidden", npT !== "crate");
  }));
  $("#npAdd").onclick = async () => {
    try { await newPlace(npT, { name: $("#npName").value, sh: +$("#npSh").value || 0, note: $("#npNote").value }); toast("เพิ่มแล้ว"); renderSettings(); }
    catch (e) { toast("เพิ่มไม่สำเร็จ: " + (e.code || e.message)); }
  };
  setupSections();
  if ((location.hash || "").includes("#places")) $("#places").scrollIntoView();
  $("#logout").onclick = () => signOut(auth);
  $("#chkUpd").onclick = async (e) => { e.preventDefault(); const nv = await checkUpdate(); if (!nv) toast("เป็นเวอร์ชันล่าสุดแล้ว (v" + APP_VERSION + ")"); };
  $("#savePrefix").onclick = async () => {
    const p = $("#prefix").value.trim().toUpperCase();
    if (!PFX_RE.test(p)) return toast("ตัวย่อต้องเป็น A–Z/0–9 จำนวน 2–3 ตัว");
    if (Object.values(S.lists.seriesCodes || {}).includes(p)) return toast(`ตัวย่อ ${p} ซ้ำกับซีรีส์อื่น`);
    await setDoc(doc(db, "meta", "lists"), { prefix: p }, { merge: true }); toast("บันทึกแล้ว");
  };
  view().querySelectorAll("[data-add]").forEach((b) => (b.onclick = async () => {
    const k = b.dataset.add, inp = view().querySelector(`[data-addin=${k}]`), val = inp.value.trim();
    if (!val) return;
    await setDoc(doc(db, "meta", "lists"), { [k]: arrayUnion(val) }, { merge: true }); toast("เพิ่มแล้ว");
  }));
  view().querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    const k = b.dataset.del, val = b.dataset.v;
    const used = [...S.items.values()].filter((s) => s[{ categories: "cat", brands: "br", series: "ser", lines: "ln" }[k]] === val).length;
    if (!confirm(`ลบ "${val}" ออกจากรายการ?${used ? `\n(มีของเล่น ${used} ชิ้นใช้ค่านี้อยู่ ข้อมูลของชิ้นนั้นจะไม่ถูกลบ)` : ""}`)) return;
    await setDoc(doc(db, "meta", "lists"), { [k]: S.lists[k].filter((x) => x !== val) }, { merge: true });
  }));
  view().querySelectorAll("[data-pfx]").forEach((inp) => (inp.onchange = async () => {
    const ser = inp.dataset.pfx, p = inp.value.trim().toUpperCase();
    const used = new Set([...Object.entries(S.lists.seriesCodes || {}).filter(([k]) => k !== ser).map(([, v]) => v), S.lists.prefix || "OT"]);
    if (!PFX_RE.test(p)) { toast("ตัวย่อต้องเป็น A–Z/0–9 จำนวน 2–3 ตัว"); inp.value = (S.lists.seriesCodes || {})[ser] || ""; return; }
    if (used.has(p)) { toast(`ตัวย่อ ${p} ถูกใช้แล้ว`); inp.value = (S.lists.seriesCodes || {})[ser] || ""; return; }
    await setDoc(doc(db, "meta", "lists"), { seriesCodes: { [ser]: p } }, { merge: true });
    toast(`บันทึกแล้ว · ของที่เพิ่มใหม่ในซีรีส์นี้จะเป็น ${p}-xxxx`);
  }));
  $("#recode").onclick = recodeAll;
  $("#resetCtr").onclick = resetCounters;
  $("#csv").onclick = exportCsv;
}

function drawPlaceRows() {
  const box = $("#placeRows"); if (!box) return;
  const codes = placeCodes();
  box.innerHTML = codes.map((c) => {
    const p = placeOf(c), u = placeUsage(c), crate = placeType(c) === "crate";
    return `<div class="pick" data-pr="${c}" style="flex-wrap:wrap">
      <span class="t"><div><a href="#/p/${c}">${esc(placeIcon(c) + " " + placeName(c))}</a></div>
      <div class="muted small">${esc(crate ? (p.note ? "📍 " + p.note : "ยังไม่ได้เขียนที่วาง") : (p.sh ? p.sh + " ชั้น" : "ไม่มีชั้น"))} · ของ ${u.items.length} · กล่อง ${u.boxes.length}</div></span>
      <button class="btn" style="flex:none;padding:6px 10px" data-pe="${c}">✏️</button>
      <button class="btn danger" style="flex:none;padding:6px 10px" data-pd="${c}">🗑</button>
    </div>`;
  }).join("") || `<div class="muted small">ยังไม่มีที่เก็บ</div>`;
  box.querySelectorAll("[data-pe]").forEach((b) => (b.onclick = () => {
    const c = b.dataset.pe, p = placeOf(c), crate = placeType(c) === "crate", row = b.closest(".pick");
    row.innerHTML = `<div style="width:100%"><b>${esc(placeIcon(c) + " " + placeName(c))}</b>
      <label>ชื่อเรียก</label><input id="peName" value="${esc(p.name || "")}">
      ${crate ? `<label>วางอยู่ที่</label><input id="peNote" value="${esc(p.note || "")}">` : `<label>จำนวนชั้น</label><input id="peSh" type="number" inputmode="numeric" min="0" max="30" value="${p.sh || 0}">`}
      <div class="row" style="margin-top:8px"><button class="btn pri" id="peSave">บันทึก</button><button class="btn" id="peCancel">ยกเลิก</button></div></div>`;
    $("#peCancel").onclick = drawPlaceRows;
    $("#peSave").onclick = async () => {
      const patch = { name: $("#peName").value.trim() };
      if (crate) { const n = $("#peNote").value.trim(); if (n !== (p.note || "")) patch.note = n; }
      else patch.sh = Math.max(0, Math.min(30, +$("#peSh").value || 0));
      try { await updatePlace(c, patch); toast("บันทึกแล้ว"); } catch (e) { toast("บันทึกไม่สำเร็จ: " + (e.code || e.message)); }
    };
  }));
  box.querySelectorAll("[data-pd]").forEach((b) => (b.onclick = async () => {
    const c = b.dataset.pd;
    if (!confirm(`ลบ ${placeName(c)} ?`)) return;
    try { await deletePlace(c); toast("ลบแล้ว"); } catch (e) { toast(e.message || "ลบไม่สำเร็จ", 3500); }
  }));
}

// ---------- demo data ----------
function drawBoxPic(color, bg, kind) {
  const inner = drawToy(kind, color, "#ffffff");
  const c = document.createElement("canvas"); c.width = c.height = 480; const x = c.getContext("2d");
  x.fillStyle = bg; x.fillRect(0, 0, 480, 480);
  x.fillStyle = color; x.beginPath(); x.roundRect(70, 50, 340, 390, 18); x.fill();
  x.fillStyle = "rgba(255,255,255,.9)"; x.beginPath(); x.roundRect(110, 90, 260, 250, 14); x.fill();
  const im = new Image(); im.src = inner.full;
  return new Promise((res) => { im.onload = () => {
    x.drawImage(im, 120, 100, 240, 230);
    x.fillStyle = "#fff"; x.font = "bold 30px system-ui"; x.textAlign = "center"; x.fillText("TOY", 240, 395);
    const t = document.createElement("canvas"); t.width = t.height = 160; t.getContext("2d").drawImage(c, 0, 0, 160, 160);
    res({ full: encode(c, 0.72), thumb: encode(t, 0.6) });
  }; });
}
function drawToy(kind, color, bg) {
  const c = document.createElement("canvas"); c.width = c.height = 600;
  const x = c.getContext("2d");
  const g = x.createLinearGradient(0, 0, 0, 600); g.addColorStop(0, bg); g.addColorStop(1, "#ffffff");
  x.fillStyle = g; x.fillRect(0, 0, 600, 600);
  x.fillStyle = "rgba(0,0,0,.08)"; x.beginPath(); x.ellipse(300, 470, 210, 28, 0, 0, 7); x.fill();
  const rr = (X, Y, W, H, R, col) => { x.fillStyle = col; x.beginPath(); x.roundRect(X, Y, W, H, R); x.fill(); };
  const circ = (X, Y, R, col) => { x.fillStyle = col; x.beginPath(); x.arc(X, Y, R, 0, 7); x.fill(); };
  if (kind === "car") {
    rr(110, 300, 380, 110, 40, color); rr(190, 220, 210, 110, 50, color);
    rr(215, 240, 75, 60, 14, "#cfe8ff"); rr(305, 240, 75, 60, 14, "#cfe8ff");
    circ(195, 420, 52, "#222"); circ(405, 420, 52, "#222"); circ(195, 420, 22, "#bbb"); circ(405, 420, 22, "#bbb");
    rr(455, 330, 30, 20, 6, "#ffe066");
  } else if (kind === "robot") {
    rr(225, 110, 150, 120, 24, color); circ(265, 165, 18, "#fff"); circ(335, 165, 18, "#fff"); circ(265, 165, 8, "#222"); circ(335, 165, 8, "#222");
    rr(290, 75, 20, 40, 8, "#888"); circ(300, 70, 14, "#ff6b6b");
    rr(200, 240, 200, 170, 26, color); rr(245, 280, 110, 60, 12, "#ffe066");
    rr(150, 255, 40, 130, 18, "#888"); rr(410, 255, 40, 130, 18, "#888");
    rr(225, 410, 55, 60, 12, "#666"); rr(320, 410, 55, 60, 12, "#666");
  } else if (kind === "figure") {
    circ(300, 160, 70, "#ffd7b5"); rr(230, 85, 140, 50, 25, "#4a3b2a");
    circ(275, 165, 8, "#222"); circ(325, 165, 8, "#222");
    rr(225, 235, 150, 160, 40, color); rr(180, 250, 40, 120, 20, color); rr(380, 250, 40, 120, 20, color);
    rr(240, 390, 50, 80, 16, "#334"); rr(310, 390, 50, 80, 16, "#334");
  } else if (kind === "blocks") {
    const cols = [color, "#ffd43b", "#51cf66", "#339af0"];
    [[150, 330], [300, 330], [225, 200]].forEach(([X, Y], i) => {
      rr(X, Y, 150, 120, 14, cols[i % 4]); for (let k = 0; k < 3; k++) rr(X + 18 + k * 44, Y - 22, 28, 26, 6, cols[i % 4]);
    });
  } else if (kind === "doll") {
    rr(245, 300, 110, 150, 30, "#ffe3c4");
    x.fillStyle = color; x.beginPath(); x.moveTo(230, 210); x.lineTo(370, 210); x.lineTo(420, 430); x.lineTo(180, 430); x.closePath(); x.fill();
    circ(300, 150, 75, "#ffd7b5"); rr(225, 65, 150, 70, 40, "#8b4513");
    circ(275, 160, 9, "#222"); circ(325, 160, 9, "#222"); x.strokeStyle = "#c2255c"; x.lineWidth = 5; x.beginPath(); x.arc(300, 185, 18, 0.2, 2.9); x.stroke();
    rr(240, 410, 45, 40, 14, "#333"); rr(315, 410, 45, 40, 14, "#333");
  } else if (kind === "bear") {
    circ(220, 130, 38, color); circ(380, 130, 38, color); circ(220, 130, 18, "#ffe0b2"); circ(380, 130, 18, "#ffe0b2");
    circ(300, 190, 100, color); circ(300, 225, 46, "#ffe0b2"); circ(300, 205, 14, "#222");
    circ(262, 165, 11, "#222"); circ(338, 165, 11, "#222");
    rr(215, 275, 170, 160, 70, color); circ(185, 330, 42, color); circ(415, 330, 42, color);
    circ(245, 430, 42, color); circ(355, 430, 42, color);
  } else if (kind === "plane") {
    rr(120, 270, 360, 70, 35, color); x.fillStyle = color;
    x.beginPath(); x.moveTo(270, 290); x.lineTo(200, 160); x.lineTo(250, 160); x.lineTo(350, 290); x.fill();
    x.beginPath(); x.moveTo(270, 320); x.lineTo(200, 450); x.lineTo(250, 450); x.lineTo(350, 320); x.fill();
    x.beginPath(); x.moveTo(140, 280); x.lineTo(110, 210); x.lineTo(150, 210); x.lineTo(190, 280); x.fill();
    for (let k = 0; k < 4; k++) circ(330 + k * 32, 300, 9, "#cfe8ff");
  }
  const t = document.createElement("canvas"); t.width = t.height = 160; t.getContext("2d").drawImage(c, 0, 0, 160, 160);
  return { full: encode(c, 0.72), thumb: encode(t, 0.6) };
}

const DEMO = [
  ["ตุ๊กตาสาวน้อยชุดชมพู", "owned", "ตุ๊กตา", "DL-01", "Funko", "Dolls Collection", 2022, 450, "doll", "#f06595", "#fff0f6", ["C", 3]],
  ["ตุ๊กตาหมีสีน้ำตาล", "owned", "ตุ๊กตา", "BR-01", "Steiff", "Bear Friends", 2020, 890, "bear", "#a0522d", "#fff4e6", ["C", 2]],
  ["ตุ๊กตาหมีขาว", "wish", "ตุ๊กตา", "BR-02", "Steiff", "Bear Friends", 2023, 990, "bear", "#f8f9fa", "#e7f5ff", null],
  ["ตุ๊กตาสาวน้อยชุดฟ้า", "sold", "ตุ๊กตา", "DL-02", "Funko", "Dolls Collection", 2021, 450, "doll", "#339af0", "#e7f5ff", null],
  ["Skyline GT-R R34", "owned", "รถเหล็ก", "HW-JDM-01", "Hot Wheels", "JDM Legends", 2023, 120, "car", "#e03131", "#ffe3e3", ["S", 1]],
  ["รถดับเพลิง No.41", "owned", "รถเหล็ก", "No.41", "Tomica", "Tomica Classic", 2020, 199, "car", "#c92a2a", "#fff5f5", ["K"]],
  ["หุ่นยนต์ฮีโร่สีน้ำเงิน", "owned", "หุ่นยนต์", "HG-001", "Bandai", "HG Series", 2018, 850, "robot", "#4c6ef5", "#edf2ff", ["S", 2]],
  ["หุ่นยนต์นักรบสีแดง", "wish", "หุ่นยนต์", "HG-002", "Bandai", "HG Series", 2020, 900, "robot", "#e03131", "#fff5f5", null],
  ["ฟิกเกอร์นักบินอวกาศ", "owned", "ฟิกเกอร์", "SH-12", "Funko", "Space Heroes", 2021, 590, "figure", "#f8f9fa", "#e3fafc", ["S", 3]],
  ["ฟิกเกอร์นักผจญภัย", "sold", "ฟิกเกอร์", "SH-07", "Funko", "Space Heroes", 2020, 590, "figure", "#2f9e44", "#ebfbee", null],
  ["ชุดตัวต่อบ้านในเมือง", "owned", "ตัวต่อ", "60291", "LEGO", "City", 2022, 1290, "blocks", "#e03131", "#fff9db", ["K"]],
  ["เครื่องบินโดยสาร 1:400", "owned", "เครื่องบิน", "GJ-400-7", "Gemini Jets", "Airliners", 2019, 1500, "plane", "#1864ab", "#e7f5ff", ["C", 1]],
];

async function resetCounters() {
  const real = [...S.items.values()].filter((s) => !s.dm).length;
  if (real) return toast(`รีเซ็ตไม่ได้: มีของจริง ${real} ชิ้น (รีเซ็ตได้เฉพาะตอนยังไม่มีของจริง เพื่อไม่ให้รหัสซ้ำ)`, 4000);
  if (!confirm("รีเซ็ตตัวนับรหัสทุกซีรีส์และ OT ให้เริ่มที่ 0001?\n(ยังไม่มีของจริงในระบบ จึงไม่มีรหัสซ้ำ)")) return;
  try {
    const cd = (await getDoc(doc(db, "meta", "counter"))).data() || {};
    const upd = {};
    for (const k of Object.keys(cd)) if (k.startsWith("p_") && k !== "p_EX") upd[k] = deleteField();
    await setDoc(doc(db, "meta", "counter"), upd, { merge: true });
    toast("รีเซ็ตแล้ว ของชิ้นถัดไปจะเริ่มที่ 0001");
  } catch (e) { toast("ไม่สำเร็จ: " + (e.code || e.message), 4000); }
}

async function recodeAll() {
  const items = [...S.items.values()].filter((s) => !s.dm).sort((a, b) => (a.seq || 0) - (b.seq || 0));
  if (!items.length) return toast("ยังไม่มีของเล่น");
  // make sure every series has a prefix
  for (const ser of [...new Set(items.map((s) => s.ser).filter(Boolean))]) {
    if (!prefixFor(ser)) { const p = await ensureSeriesCode(ser); if (!p) return toast("ยกเลิก: ยังไม่ได้ตั้งตัวย่อของซีรีส์ " + ser); }
  }
  const counts = {}, plan = [];
  for (const s of items) {
    const p = prefixFor(s.ser) || S.lists.prefix || "OT";
    counts[p] = (counts[p] || 0) + 1;
    const nc = fmtCode(p, counts[p]);
    if (nc !== s.c) plan.push({ s, nc });
  }
  const summary = Object.entries(counts).map(([p, n]) => `${p}: ${n} ชิ้น`).join("\n");
  if (!confirm(`ออกรหัสใหม่ตามซีรีส์\n${summary}\n\nจะเปลี่ยนรหัส ${plan.length} ชิ้น รหัสเดิมยังสแกนเจอ (ฉลากเก่ายังใช้ได้)\nดำเนินการไหม?`)) return;
  const btn = $("#recode"); btn.disabled = true; btn.textContent = "กำลังออกรหัสใหม่…";
  try {
    const now = Date.now(), by = S.user.email;
    for (let i = 0; i < plan.length; i += 150) {
      const b = writeBatch(db);
      for (const { s, nc } of plan.slice(i, i + 150)) {
        const oc = [...new Set([...(s.oc || []), s.c])].filter((x) => x !== nc);
        b.set(doc(db, "items", s.id), { code: nc, oldCodes: oc, history: arrayUnion({ at: now, by, note: `เปลี่ยนรหัส: ${s.c} → ${nc}` }) }, { merge: true });
        b.update(doc(db, "index", "c" + (s.ch || 0)), { [`items.${s.id}.c`]: nc, [`items.${s.id}.oc`]: oc });
      }
      await b.commit();
    }
    const cnt = { next: (Math.max(0, ...items.map((s) => s.seq || 0)) + 1) };
    for (const [p, n] of Object.entries(counts)) cnt["p_" + p] = n + 1;
    await setDoc(doc(db, "meta", "counter"), cnt, { merge: true });
    toast(`ออกรหัสใหม่แล้ว ${plan.length} ชิ้น`); location.hash = "#/";
  } catch (e) { toast("ไม่สำเร็จ: " + (e.code || e.message), 4000); btn.disabled = false; btn.textContent = "🔁 ออกรหัสใหม่ตามซีรีส์ทั้งหมด"; }
}

async function seedDemo() {
  if (!confirm(`ใส่ข้อมูลตัวอย่าง ${DEMO.length} ชิ้น (มีรูป) เพื่อดูหน้าตาแอป?\nลบทิ้งได้ทีหลังด้วยปุ่ม "ลบข้อมูลตัวอย่าง"`)) return;
  const btn = $("#seed"); btn.disabled = true;
  try {
    const pC = await newPlace("cab", { name: "ตู้กระจก " + DEMO_TAG, sh: 4, demo: true });
    const pS = await newPlace("show", { name: "กล่องโชว์อะคริลิก " + DEMO_TAG, sh: 3, demo: true });
    const pK = await newPlace("crate", { name: "ลังพลาสติก " + DEMO_TAG, note: "ใต้เตียงห้องนอน " + DEMO_TAG, demo: true });
    const X = (v) => (v ? `${v} ${DEMO_TAG}` : "");
    let i = 0;
    for (const [name, status, category, model, brand, series, year, price, kind, col, bg, loc] of DEMO) {
      btn.textContent = `กำลังใส่… ${++i}/${DEMO.length}`;
      // placement spec: ["C",shelf] = ตู้ · ["S",shelf] = กล่องโชว์ · ["K"] = ลัง · null = none
      const inK = loc?.[0] === "K";
      const pl = !loc ? "" : loc[0] === "C" ? pC : loc[0] === "S" ? pS : pK;
      const plSh = loc && !inK ? loc[1] : null;
      const boxYes = i % 3 !== 0;
      let boxWith = boxYes ? i % 2 === 0 : null;
      if (boxYes && status === "owned") boxWith = inK; // owned + box: C/S → box stored in crate (false), K → box with toy (true)
      if (boxYes && status !== "owned") boxWith = true;
      const d = {
        name, status, category: X(category), model, brand: X(brand), series: X(series), year, price, value: Math.round(price * 1.25),
        buyDate: status === "wish" ? "" : (i % 3 === 0 ? `${year}` : i % 3 === 1 ? `${year}-0${(i % 9) + 1}` : `${year}-0${(i % 9) + 1}-15`),
        soldDate: status === "sold" ? "2026-11-20" : "", soldTo: status === "sold" ? "ขายออนไลน์ (ตัวอย่าง)" : "",
        place: status === "owned" ? pl : "", placeShelf: status === "owned" ? plSh : null,
        notes: "ข้อมูลตัวอย่าง", demo: true,
        box: boxYes ? "yes" : "no", hand: status === "sold" || i % 4 === 0 ? "used" : "new",
        boxWith, boxPlace: boxWith === false ? pK : "", boxPlaceShelf: null,
      };
      await saveItem(null, d, {}, drawToy(kind, col, bg), status, d.box === "yes" ? await drawBoxPic(col, bg, kind) : null);
      await addToLists(d);
    }
    toast("ใส่ข้อมูลตัวอย่างแล้ว"); location.hash = "#/";
  } catch (e) { toast("ใส่ไม่สำเร็จ: " + (e.code || e.message), 4000); btn.disabled = false; btn.textContent = "🧪 ใส่ข้อมูลตัวอย่าง"; }
}

const DEMO_TAG = "(ตัวอย่าง)";
// values used by demo data before v2.1 (no tag) — removed only if no real item uses them
const LEGACY_DEMO = {
  categories: ["รถเหล็ก", "หุ่นยนต์", "ฟิกเกอร์", "ตัวต่อ", "เครื่องบิน"],
  brands: ["Hot Wheels", "Tomica", "Bandai", "Funko", "LEGO", "Gemini Jets"],
  series: ["JDM Legends", "Tomica Classic", "HG Series", "Space Heroes", "City", "Airliners"],
  types: ["รถสปอร์ต", "รถบริการ", "โมเดลประกอบ", "ฟิกเกอร์", "ชุดตัวต่อ", "โมเดลเครื่องบิน"],
  rooms: ["ห้องนอน", "ห้องนั่งเล่น", "ห้องเก็บของ"],
  cabinets: ["ตู้ A", "ตู้ B", "ตู้ C", "ชั้นวางกล่อง"],
  shelves: ["ชั้น 1", "ชั้น 2", "ชั้น 3", "ชั้น 4"],
};
async function unseedDemo() {
  const demo = [...S.items.values()].filter((s) => s.dm);
  if (!confirm(`ลบข้อมูลตัวอย่างออกจากฐานข้อมูลถาวร?\n• ของเล่นตัวอย่าง ${demo.length} ชิ้น พร้อมรูปและรูปกล่อง\n• ค่า "${DEMO_TAG}" ในรายการ หมวด/ซีรีส์/ยี่ห้อ/ที่เก็บ\n• ตู้/กล่องโชว์/ลังตัวอย่าง และตัวนับรหัส EX\nของจริงไม่ถูกแตะ`)) return;
  try {
    for (let i = 0; i < demo.length; i += 80) {
      const b = writeBatch(db);
      for (const s of demo.slice(i, i + 80)) {
        b.delete(doc(db, "items", s.id)); b.delete(doc(db, "photos", s.id)); b.delete(doc(db, "thumbs", s.id));
        b.delete(doc(db, "photos", s.id + "_b")); b.delete(doc(db, "thumbs", s.id + "_b"));
        b.update(doc(db, "index", "c" + (s.ch || 0)), { [`items.${s.id}`]: deleteField() });
      }
      await b.commit();
    }
    // values still used by real items
    const real = [...S.items.values()].filter((s) => !s.dm);
    const usedBy = { categories: ["cat"], brands: ["br"], series: ["ser"], lines: ["ln"], types: ["typ"], rooms: [], cabinets: [], shelves: [] };
    const inUse = (k, v) => real.some((s) => usedBy[k].some((f) => s[f] === v));
    const isDemoVal = (k, v) => String(v).includes(DEMO_TAG) || ((LEGACY_DEMO[k] || []).includes(v) && !inUse(k, v));
    const L = JSON.parse(JSON.stringify(S.lists)), upd = {};
    for (const k of Object.keys(usedBy)) {
      const cur = Array.isArray(L[k]) ? L[k] : [];
      const keep = cur.filter((v) => !isDemoVal(k, v));
      if (keep.length !== cur.length) upd[k] = keep;
    }
    const sc = {};
    for (const [ser, code] of Object.entries(L.seriesCodes || {})) if (isDemoVal("series", ser)) sc[ser] = deleteField();
    if (Object.keys(sc).length) upd.seriesCodes = sc;
    // demo places (ตู้/กล่องโชว์/ลัง ตัวอย่าง) not used by real items; old pre-v4 room/cabinet/shelf lists are dropped
    const pc = {};
    for (const [code, p] of Object.entries(L.places || {})) if ((p.dm || String(p.name || "").includes(DEMO_TAG)) && !real.some((s) => s.pl === code || s.bpl === code)) pc[code] = deleteField();
    if (Object.keys(pc).length) upd.places = pc;
    for (const k of ["rooms", "cabinets", "shelves", "locCodes", "locNext"]) upd[k] = deleteField();
    if (Object.keys(upd).length) await setDoc(doc(db, "meta", "lists"), upd, { merge: true });
    const cnt = { p_EX: deleteField() };
    for (const [ser, code] of Object.entries(L.seriesCodes || {})) if (sc[ser] && !real.some((s) => (s.c || "").startsWith(code + "-"))) cnt["p_" + code] = deleteField();
    await setDoc(doc(db, "meta", "counter"), cnt, { merge: true });
    toast("ลบข้อมูลตัวอย่างออกจากฐานข้อมูลแล้ว");
  } catch (e) { toast("ลบไม่สำเร็จ: " + (e.code || e.message), 4000); }
}

function exportCsv() {
  const cols = [["c", "รหัส"], ["n", "ชื่อ"], ["st", "สถานะ"], ["ser", "ซีรีส์"], ["cat", "หมวดหมู่"], ["ln", "ประเภท"], ["q", "จำนวน"], ["br", "ยี่ห้อ"], ["mn", "เลขรุ่น"],
    ["yr", "ปีที่ออก"], ["bx", "กล่อง"], ["bloc", "ที่เก็บกล่อง"], ["hd", "สภาพ"], ["pr", "ราคาซื้อ/ตั้งใจ"], ["val", "มูลค่าประเมิน"], ["ploc", "ที่เก็บ"]];
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [...S.items.values()].sort((a, b) => a.seq - b.seq)
    .map((s) => cols.map(([k]) => q(k === "st" ? STATUS[s.st] : k === "bx" ? BOX[s.bx] : k === "bloc" ? (s.bx === "yes" ? boxLoc(s) : "") : k === "ploc" ? (s.pl ? placeLabel(s.pl, s.ps) : "") : k === "hd" ? HAND[s.hd] : s[k])).join(","));
  const csv = "﻿" + cols.map(([, t]) => q(t)).join(",") + "\n" + rows.join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `toydex-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
}


// =================== phase 2: QR / scan / labels ===================
const baseUrl = () => location.origin + location.pathname.replace(/index\.html$/, "");
const itemUrl = (code) => (/-B$/.test(code) ? `${baseUrl()}#/b/${code.slice(0, -2)}` : `${baseUrl()}#/c/${code}`);
const placeUrl = (code) => `${baseUrl()}#/p/${code}`;
function qrMatrix(text) {
  const q = window.qrcode(0, "M"); q.addData(text); q.make();
  return q;
}
function qrDataUrl(text, cell = 4) {
  const q = qrMatrix(text), n = q.getModuleCount(), m = 2, size = (n + m * 2) * cell;
  const c = document.createElement("canvas"); c.width = c.height = size;
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, size, size); x.fillStyle = "#000";
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) x.fillRect((k + m) * cell, (r + m) * cell, cell, cell);
  return c.toDataURL("image/png");
}
function drawQR(x, text, X, Y, side, quiet = 2) {
  const q = qrMatrix(text), n = q.getModuleCount(), cell = Math.max(1, Math.floor(side / (n + quiet * 2)));
  const used = cell * (n + quiet * 2), off = Math.floor((side - used) / 2);
  x.fillStyle = "#fff"; x.fillRect(X, Y, side, side); x.fillStyle = "#000";
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) x.fillRect(X + off + (k + quiet) * cell, Y + off + (r + quiet) * cell, cell, cell);
}

// ---------- scanner ----------
let scanStream = null, scanTimer = null;
function stopScan() {
  if (scanTimer) { cancelAnimationFrame(scanTimer); scanTimer = null; }
  if (scanStream) { scanStream.getTracks().forEach((t) => t.stop()); scanStream = null; }
}
function loadJsQR() {
  if (window.jsQR) return Promise.resolve();
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = "lib/jsQR.js"; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
function handleScan(text) {
  text = (text || "").trim();
  const m = text.match(/#\/(c|b|p)\/.+$/);
  if (m) { navigator.vibrate?.(60); location.hash = m[0]; return true; }
  if (/^[A-Z0-9]{1,6}-\d{1,6}(-B)?$/i.test(text)) { navigator.vibrate?.(60); location.hash = "#/c/" + text.toUpperCase(); return true; }
  toast("QR นี้ไม่ใช่ของ ToyDex");
  return false;
}
async function decodeQRFrom(src, w, h) {
  // try full image then centre crops (helps when the QR is small in a big photo)
  const cv = document.createElement("canvas"), cx = cv.getContext("2d", { willReadFrequently: true });
  let det = null;
  try { if ("BarcodeDetector" in window && (await BarcodeDetector.getSupportedFormats()).includes("qr_code")) det = new BarcodeDetector({ formats: ["qr_code"] }); } catch { }
  if (!det) await loadJsQR();
  for (const f of [1, 0.6, 0.4, 0.25]) {
    const cw = Math.round(w * f), ch = Math.round(h * f), max = det ? 2400 : 1400, k = Math.min(1, max / Math.max(cw, ch));
    cv.width = Math.round(cw * k); cv.height = Math.round(ch * k);
    cx.drawImage(src, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, cv.width, cv.height);
    try {
      if (det) { const r = await det.detect(cv); if (r[0]?.rawValue) return r[0].rawValue; }
      else { const r = window.jsQR(cx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height); if (r?.data) return r.data; }
    } catch { }
  }
  return null;
}

async function renderScan() {
  view().innerHTML = `
    <div class="card">
      <h2>สแกน QR</h2>
      <div class="scanwrap" id="scanWrap"><video id="vid" playsinline muted></video><div class="aim"></div><div class="focusring hidden" id="fring"></div>
        <button class="camtorch hidden" id="torch" aria-label="ไฟฉาย">🔦</button>
        <button class="camswitch hidden" id="camSw" aria-label="สลับกล้อง">🔄</button></div>
      <div class="zoomrow hidden" id="zoomRow"><span>🔍</span><input type="range" id="zoom" min="1" max="4" step="0.1" value="2"><b id="zoomVal">2.0×</b></div>
      <div class="caminfo" id="camInfo"></div>
      <p class="muted small" id="scanMsg">เล็งกล้องไปที่ฉลาก QR · ฉลากเล็กให้ถือห่าง 15–20 ซม. แล้วใช้ซูม · แตะภาพเพื่อโฟกัส</p>
      <label class="btn block" style="margin-bottom:10px">📸 ถ่ายรูปสแกน (ใช้กล้องมือถือ ละเอียดเต็ม)<input type="file" id="shot" accept="image/*" capture="environment" hidden></label>
      <div class="row"><input id="codeIn" placeholder="หรือพิมพ์รหัส เช่น OT-0001" autocapitalize="characters"><button class="btn pri" style="flex:none" id="goCode">ไป</button></div>
    </div>`;
  $("#goCode").onclick = () => { const v = $("#codeIn").value.trim(); if (v) location.hash = "#/c/" + v.toUpperCase(); };
  $("#codeIn").onkeydown = (e) => e.key === "Enter" && $("#goCode").click();
  $("#shot").onchange = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
    const msg = $("#scanMsg"); msg.textContent = "กำลังอ่าน QR จากรูป…";
    try {
      const bmp = await createImageBitmap(f);
      const text = await decodeQRFrom(bmp, bmp.width, bmp.height);
      if (text && handleScan(text)) { stopScan(); return; }
      msg.textContent = text ? "อ่านได้แต่ไม่ใช่ QR ของ ToyDex" : "อ่าน QR ในรูปไม่ได้ — ถ่ายใหม่ให้ QR ชัดและอยู่กลางภาพ";
    } catch { msg.textContent = "เปิดรูปไม่ได้"; }
  };

  const v = $("#vid");
  let track = null, caps = {}, focusModes = [], hwZoom = false, zoom = 2, cams = [], camId = "";
  const apply = (c) => (track ? track.applyConstraints({ advanced: [c] }).catch(() => { }) : Promise.resolve());
  const isBack = (d) => /back|rear|environment|หลัง/i.test(d.label);
  const camNo = (d) => { const m = d.label.match(/camera2?\s*(\d+)/i) || d.label.match(/(\d+)/); return m ? +m[1] : 99; };

  const open = async (deviceId) => {
    if (scanStream) scanStream.getTracks().forEach((t) => t.stop());
    const video = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    if (deviceId) video.deviceId = { exact: deviceId }; else video.facingMode = "environment";
    scanStream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    track = scanStream.getVideoTracks()[0];
    camId = track.getSettings?.().deviceId || deviceId || "";
    v.srcObject = scanStream; await v.play().catch(() => { });
    caps = (track.getCapabilities && track.getCapabilities()) || {};
    focusModes = caps.focusMode || [];
    if (focusModes.includes("continuous")) await apply({ focusMode: "continuous" });
    hwZoom = !!(caps.zoom && caps.zoom.max > 1);
    const zMax = hwZoom ? Math.min(4, caps.zoom.max) : 4, zMin = hwZoom ? Math.max(1, caps.zoom.min || 1) : 1;
    zoom = Math.max(zMin, Math.min(zMax, lsGet("toydex.zoom", 2)));
    const zr = $("#zoom"); zr.min = zMin; zr.max = zMax; zr.value = zoom; $("#zoomRow").classList.remove("hidden");
    v.style.transform = ""; setZoom(zoom);
    const tb = $("#torch"); tb.classList.toggle("hidden", !caps.torch); tb.classList.remove("on");
    const st = track.getSettings?.() || {};
    const label = (cams.find((d) => d.deviceId === camId) || {}).label || track.label || "กล้อง";
    $("#camInfo").textContent = `📷 ${label} · ${st.width || v.videoWidth}×${st.height || v.videoHeight} · โฟกัส: ${focusModes.length ? focusModes.join("/") : "ไม่รายงาน"} · ซูม: ${hwZoom ? "กล้อง" : "ขยายภาพ"}${cams.length > 1 ? ` · กล้อง ${cams.findIndex((d) => d.deviceId === camId) + 1}/${cams.length}` : ""}`;
  };
  const setZoom = (z) => {
    zoom = +z; $("#zoomVal").textContent = zoom.toFixed(1) + "×"; lsSet("toydex.zoom", zoom);
    if (hwZoom) apply({ zoom }); else v.style.transform = `scale(${zoom})`;
  };
  $("#zoom").oninput = (e) => setZoom(e.target.value);

  try {
    await open(lsGet("toydex.cam", "") || null).catch(() => open(null));
  } catch (e) { $("#scanMsg").textContent = "เปิดกล้องไม่ได้ กรุณาอนุญาตให้ใช้กล้อง หรือใช้ 📸 ถ่ายรูปสแกน / พิมพ์รหัสด้านล่าง"; return; }
  if (!location.hash.startsWith("#/scan")) { stopScan(); return; }

  // list cameras (labels are available after permission) and pick the main back camera
  try {
    const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    const back = all.filter(isBack);
    cams = (back.length ? back : all).sort((a, b) => camNo(a) - camNo(b));
    const saved = lsGet("toydex.cam", "");
    const want = cams.find((d) => d.deviceId === saved) || cams[0];
    if (want && want.deviceId && want.deviceId !== camId) await open(want.deviceId);
    else await open(camId || null);
    if (cams.length > 1) {
      const sw = $("#camSw"); sw.classList.remove("hidden");
      sw.onclick = async (e) => {
        e.stopPropagation();
        const i = cams.findIndex((d) => d.deviceId === camId), next = cams[(i + 1) % cams.length];
        try { await open(next.deviceId); lsSet("toydex.cam", next.deviceId); toast("สลับเป็น " + (next.label || "กล้องถัดไป")); }
        catch { toast("เปิดกล้องนี้ไม่ได้"); await open(camId).catch(() => { }); }
      };
    }
  } catch { }
  if (!location.hash.startsWith("#/scan")) { stopScan(); return; }

  $("#torch").onclick = (e) => { e.stopPropagation(); const tb = $("#torch"), on = !tb.classList.contains("on"); apply({ torch: on }); tb.classList.toggle("on", on); };
  $("#scanWrap").onclick = (e) => {
    const r = e.currentTarget.getBoundingClientRect(), px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
    const ring = $("#fring"); ring.style.left = px * 100 + "%"; ring.style.top = py * 100 + "%";
    ring.classList.remove("hidden"); ring.classList.remove("go"); void ring.offsetWidth; ring.classList.add("go");
    if (focusModes.includes("single-shot") || focusModes.includes("continuous")) {
      const c = { pointsOfInterest: [{ x: px, y: py }] };
      if (focusModes.includes("single-shot")) c.focusMode = "single-shot";
      apply(c).then(() => focusModes.includes("continuous") && setTimeout(() => apply({ focusMode: "continuous" }), 1500));
    }
  };

  let detector = null;
  try { if ("BarcodeDetector" in window && (await BarcodeDetector.getSupportedFormats()).includes("qr_code")) detector = new BarcodeDetector({ formats: ["qr_code"] }); } catch { }
  if (!detector) { try { await loadJsQR(); } catch { $("#scanMsg").textContent = "โหลดตัวอ่าน QR ไม่ได้"; return; } }
  const cv = document.createElement("canvas"), cx = cv.getContext("2d", { willReadFrequently: true });
  let busy = false, last = 0;
  const tick = async (t) => {
    if (!scanStream) return;
    scanTimer = requestAnimationFrame(tick);
    if (busy || t - last < 180 || v.readyState < 2) return;
    busy = true; last = t;
    try {
      const full = Math.min(v.videoWidth, v.videoHeight), s = Math.round(hwZoom ? full : full / zoom), d = Math.min(detector ? 1080 : 800, s);
      cv.width = cv.height = d; cx.drawImage(v, (v.videoWidth - s) / 2, (v.videoHeight - s) / 2, s, s, 0, 0, d, d);
      let text = null;
      if (detector) { const r = await detector.detect(cv); text = r[0]?.rawValue; }
      else { const img = cx.getImageData(0, 0, d, d); text = window.jsQR(img.data, d, d, { inversionAttempts: "dontInvert" })?.data; }
      if (text) { if (handleScan(text)) { stopScan(); return; } }
    } catch { }
    busy = false;
  };
  scanTimer = requestAnimationFrame(tick);
}

// small reusable camera: opens in `box`, calls onText for every decoded string, returns a stop function
async function scanOnce(box, onText) {
  stopScan();
  box.innerHTML = `<div class="scanwrap" style="max-width:320px"><video playsinline muted></video><div class="aim"></div></div><div class="muted small" style="text-align:center;margin-top:4px">เล็งกล้องไปที่ QR</div>`;
  const v = box.querySelector("video");
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }); }
  catch { box.innerHTML = `<div class="muted small">เปิดกล้องไม่ได้ กรุณาอนุญาตให้ใช้กล้อง</div>`; return () => { }; }
  if (!document.body.contains(box)) { stream.getTracks().forEach((t) => t.stop()); return () => { }; }
  stopScan(); scanStream = stream;
  v.srcObject = stream; await v.play().catch(() => { });
  try { const tr = stream.getVideoTracks()[0]; if ((tr.getCapabilities?.().focusMode || []).includes("continuous")) await tr.applyConstraints({ advanced: [{ focusMode: "continuous" }] }); } catch { }
  let detector = null, alive = true;
  try { if ("BarcodeDetector" in window && (await BarcodeDetector.getSupportedFormats()).includes("qr_code")) detector = new BarcodeDetector({ formats: ["qr_code"] }); } catch { }
  if (!detector) { try { await loadJsQR(); } catch { box.innerHTML = `<div class="muted small">โหลดตัวอ่าน QR ไม่ได้</div>`; stopScan(); return () => { }; } }
  const cv = document.createElement("canvas"), cx = cv.getContext("2d", { willReadFrequently: true });
  let busy = false, last = 0;
  const tick = async (t) => {
    if (!alive || scanStream !== stream) return;
    scanTimer = requestAnimationFrame(tick);
    if (busy || t - last < 180 || v.readyState < 2) return;
    busy = true; last = t;
    try {
      const s = Math.min(v.videoWidth, v.videoHeight), d = Math.min(detector ? 1080 : 800, s);
      cv.width = cv.height = d; cx.drawImage(v, (v.videoWidth - s) / 2, (v.videoHeight - s) / 2, s, s, 0, 0, d, d);
      let text = null;
      if (detector) text = (await detector.detect(cv))[0]?.rawValue;
      else text = window.jsQR(cx.getImageData(0, 0, d, d).data, d, d, { inversionAttempts: "dontInvert" })?.data;
      if (text && alive) onText(text);
    } catch { }
    busy = false;
  };
  scanTimer = requestAnimationFrame(tick);
  return () => { alive = false; if (scanStream === stream) stopScan(); else stream.getTracks().forEach((t) => t.stop()); box.innerHTML = ""; };
}

// ---------- labels ----------
const SIZES = [[40, 12], [30, 12], [30, 20], [40, 30], [50, 30], [50, 25], [40, 40], [25, 15]];
const isD11Size = (sz) => sz[1] === 12 && (sz[0] === 40 || sz[0] === 30);
const sizeName = ([w, h]) => (h === 12 ? `Niimbot D11 · 12 × ${w} มม.` : `${w} × ${h} มม.`);
const PXMM = 8; // 203 dpi
const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } };

function fitText(x, text, maxW, size, weight, minSize) {
  let s = size;
  do { x.font = `${weight} ${s}px system-ui, "Noto Sans Thai", sans-serif`; if (x.measureText(text).width <= maxW) return s; s -= 1; } while (s >= minSize);
  return s;
}
const segm = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter("th", { granularity: "word" }) : null;
function wrapLines(x, text, maxW, maxLines) {
  const out = []; let line = "";
  const parts = segm ? [...segm.segment(text)].map((p) => p.segment) : [...text];
  for (const ch of parts.flatMap((p) => (x.measureText(p).width > maxW ? [...p] : [p]))) {
    if (x.measureText(line + ch).width > maxW && line) { out.push(line); line = ch; if (out.length === maxLines) break; }
    else line += ch;
  }
  if (out.length < maxLines && line) out.push(line);
  if (out.length === maxLines && out.join("").length < text.length) { let l = out[maxLines - 1]; while (l && x.measureText(l + "…").width > maxW) l = l.slice(0, -1); out[maxLines - 1] = l + "…"; }
  return out;
}

function renderLabel(lab, wmm, hmm, pxmm = PXMM) {
  const W = Math.round(wmm * pxmm), H = Math.round(hmm * pxmm), pad = Math.round(1.5 * pxmm);
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, W, H);
  if (hmm <= 15) {
    // slim tape label (Niimbot D11): QR full height on the left, code + name on the right
    const n = qrMatrix(lab.url).getModuleCount(), cell = Math.max(1, Math.floor(H / (n + 2))), side = cell * (n + 2);
    const qx = Math.round(1 * pxmm);
    drawQR(x, lab.url, qx, Math.floor((H - side) / 2), side, 1);
    const tx = qx + side + Math.round(1.2 * pxmm), tw = W - tx - Math.round(1 * pxmm);
    x.fillStyle = "#000"; x.textBaseline = "top"; x.textAlign = "left";
    let y = Math.round(H * 0.05);
    const s1 = fitText(x, lab.title, tw, Math.round(H * 0.34), 800, Math.round(H * 0.2));
    x.fillText(lab.title, tx, y); y += Math.round(s1 * 1.12);
    const s2 = Math.round(H * 0.2);
    x.font = `600 ${s2}px system-ui, "Noto Sans Thai", sans-serif`;
    const room = Math.max(0, Math.floor((H - y) / (s2 * 1.18)));
    const lines = lab.sub ? wrapLines(x, lab.sub, tw, Math.min(2, room)) : [];
    lines.forEach((l) => { x.fillText(l, tx, y); y += Math.round(s2 * 1.18); });
    if (lab.foot && lines.length < room) { x.font = `500 ${s2}px system-ui, "Noto Sans Thai", sans-serif`; x.fillText(wrapLines(x, lab.foot, tw, 1)[0] || "", tx, y); }
    return c;
  }
  const square = Math.abs(wmm - hmm) < 6;
  if (square) {
    // QR on top, text below
    const textH = Math.round(H * 0.24), side = Math.min(W - pad * 2, H - pad * 2 - textH);
    drawQR(x, lab.url, Math.round((W - side) / 2), pad, side);
    x.fillStyle = "#000"; x.textAlign = "center"; x.textBaseline = "middle";
    fitText(x, lab.title, W - pad * 2, Math.round(textH * 0.7), 800, 8);
    x.fillText(lab.title, W / 2, H - pad - textH / 2);
  } else {
    const side = wmm / hmm >= 1.6 ? H - pad * 2 : Math.min(H - pad * 2, Math.round(W * 0.5));
    drawQR(x, lab.url, pad, Math.round((H - side) / 2), side);
    const tx = pad * 2 + side, tw = W - tx - pad;
    x.fillStyle = "#000"; x.textBaseline = "top"; x.textAlign = "left";
    if (tw > 4 * PXMM) {
      let y = pad;
      const s1 = fitText(x, lab.title, tw, Math.round(H * 0.24), 800, 10);
      x.fillText(lab.title, tx, y); y += s1 * 1.2;
      if (lab.sub) {
        const s2 = Math.max(10, Math.round(H * 0.13)); x.font = `600 ${s2}px system-ui, "Noto Sans Thai", sans-serif`;
        const lines = wrapLines(x, lab.sub, tw, Math.max(1, Math.floor((H - pad - y - (lab.foot ? s2 * 1.3 : 0)) / (s2 * 1.25))));
        lines.forEach((l) => { x.fillText(l, tx, y); y += s2 * 1.25; });
      }
      if (lab.foot) {
        const s3 = Math.max(9, Math.round(H * 0.11)); x.font = `500 ${s3}px system-ui, "Noto Sans Thai", sans-serif`;
        x.textBaseline = "bottom"; const l = wrapLines(x, lab.foot, tw, 1)[0] || ""; x.fillText(l, tx, H - pad);
      }
    }
  }
  return c;
}

function renderLabels() {
  const qs = new URLSearchParams(location.hash.split("?")[1] || "");
  // print queue: user picks what to print; kept per phone (localStorage), one queue per mode
  const L = S._lab || (S._lab = { mode: "items", q: "" });
  const qKey = () => "toydex.q." + L.mode;
  const loadQ = () => { L.sel = new Set(lsGet(qKey(), [])); };
  const saveQ = () => lsSet(qKey(), [...L.sel]);
  const addQ = (mode, ids) => { L.mode = mode; loadQ(); ids.forEach((i) => i && L.sel.add(i)); saveQ(); history.replaceState(null, "", "#/labels"); };
  if (qs.get("ids")) addQ("items", qs.get("ids").split(","));
  else if (qs.get("box")) addQ("box", qs.get("box").split(","));
  else if (qs.get("place")) addQ("place", [qs.get("place").toUpperCase()]);
  else loadQ();
  const isBoxMode = () => L.mode === "box";
  const pf = () => (isBoxMode() ? "lpb" : "lp");
  let size = lsGet("toydex.size", [40, 30]);
  const isCustom = !SIZES.some(([w, h]) => w === size[0] && h === size[1]);

  const itemsList = () => [...L.sel].map((id) => S.items.get(id)).filter((s) => s && (!isBoxMode() || s.bx === "yes"));
  const searchHits = () => {
    const q = L.q.trim().toLowerCase(); if (!q) return [];
    return [...S.items.values()].filter((s) => !L.sel.has(s.id) && (!isBoxMode() || s.bx === "yes") && [s.c, s.n, s.br, s.ser].join(" ").toLowerCase().includes(q)).slice(0, 10);
  };
  const pdate = (t) => new Date(t).toLocaleDateString("th-TH-u-ca-gregory", { day: "numeric", month: "short", year: "numeric" });
  const labelsFor = () => {
    if (L.mode === "items") return [...L.sel].map((id) => S.items.get(id)).filter(Boolean).map((s) => ({
      key: s.id, url: itemUrl(s.c), title: s.c, sub: s.n, foot: s.pl ? placeLabel(s.pl, s.ps, false) : "" }));
    if (L.mode === "box") return [...L.sel].map((id) => S.items.get(id)).filter(Boolean).map((s) => ({
      key: s.id, url: itemUrl(s.c + "-B"), title: s.c + "-B", sub: "กล่อง " + s.n, foot: s.bw === 0 && s.bpl ? placeLabel(s.bpl, s.bps, false) : "" }));
    return [...L.sel].filter((k) => placeOf(k)).map((k) => { const p = placeOf(k), t = placeType(k); return {
      key: k, url: placeUrl(k), title: `${PTYPE[t].t} ${parseInt(k.slice(1), 10)}`, sub: p.name || "", foot: t === "crate" ? "สแกนดูของในลัง" : t === "spot" ? "สแกนดูของที่จุดนี้" : "สแกนดูของในตู้" }; });
  };

  const draw = () => {
    const list = L.mode !== "place" ? itemsList() : placeCodes();
    view().innerHTML = `
      <div class="card prcard" id="prBar"></div>
      <div class="card">
        <h2>พิมพ์ฉลาก</h2>
        <div class="seg" style="margin-bottom:10px">
          <button class="${L.mode === "items" ? "on owned" : ""}" data-mode="items">ของเล่น</button>
          <button class="${L.mode === "box" ? "on owned" : ""}" data-mode="box">กล่อง</button>
          <button class="${L.mode === "place" ? "on owned" : ""}" data-mode="place">ที่เก็บ</button>
        </div>
        <label>ขนาดฉลาก (กว้าง × สูง มม.)</label>
        <div class="row">
          <select id="size">${SIZES.map(([w, h]) => `<option value="${w}x${h}" ${w === size[0] && h === size[1] ? "selected" : ""}>${sizeName([w, h])}</option>`).join("")}
            <option value="custom" ${isCustom ? "selected" : ""}>กำหนดเอง…</option></select>
        </div>
        <div class="row ${isCustom ? "" : "hidden"}" id="customBox" style="margin-top:6px">
          <input type="number" id="cw" value="${size[0]}" placeholder="กว้าง"><input type="number" id="ch" value="${size[1]}" placeholder="สูง">
          <button class="btn" style="flex:none" id="setCustom">ใช้</button>
        </div>
      </div>
      <div class="card">
        ${L.mode !== "place" ? `
          <h3 style="margin-top:0">คิวพิมพ์${isBoxMode() ? "ฉลากกล่อง" : ""} (${list.length})</h3>
          <input id="lq" type="search" placeholder="🔍 ค้นหารหัส/ชื่อ เพื่อเพิ่มเข้าคิว" value="${esc(L.q)}">
          <div id="hits">${searchHits().map((s) => `<div class="pick qhit" data-add="${s.id}"><span class="t"><div><b>${esc(s.c)}${isBoxMode() ? "-B" : ""}</b> ${esc(s.n)}</div><div class="muted small">${s[pf()] ? "เคยพิมพ์แล้ว " + pdate(s[pf()]) : "ยังไม่เคยพิมพ์"}</div></span><button type="button" class="btn" style="flex:none">＋ เพิ่ม</button></div>`).join("") || (L.q.trim() ? `<div class="muted small" style="padding:6px 0">ไม่พบ หรืออยู่ในคิวแล้ว</div>` : "")}</div>
          <div class="muted small" style="margin-top:6px">เพิ่มได้จากหน้าของเล่น (🏷 พิมพ์ฉลาก) · หน้ารายการ (กรองแล้วกด 🏷 ส่ง N ชิ้นไปหน้าฉลาก) · หน้าที่เก็บ (🏷 ฉลากของในนี้)</div>` : `<div class="muted small">ฉลากติดที่ตู้ กล่องโชว์ ลัง หรือจุดวาง สแกนแล้วเห็นของทั้งหมดในที่นั้น</div>`}
        <div class="row" style="margin:10px 0 4px"><span class="small muted">${L.mode !== "place" ? `ในคิว ${list.length} ชิ้น` : `${list.length} ที่ · เลือก ${L.sel.size}`}</span>
          ${L.mode === "place" ? `<button class="btn" style="flex:none" id="selAll">เลือกทั้งหมด</button>` : ""}
          <button class="btn" style="flex:none" id="selNone">${L.mode !== "place" ? "ล้างคิว" : "ล้าง"}</button></div>
        <div id="picks">${L.mode !== "place"
          ? list.map((s) => `<div class="pick"><span class="t"><div><b>${esc(s.c)}${isBoxMode() ? "-B" : ""}</b> ${esc(s.n)}</div><div class="muted small">${isBoxMode() ? "📦 " + esc(boxLoc(s)) : esc(s.pl ? itemPlaceText(s) : STATUS[s.st])}</div></span>${s[pf()] ? `<span class="ok">🏷 เคยพิมพ์แล้ว</span>` : ""}<button type="button" class="btn" style="flex:none" data-rm="${s.id}" aria-label="เอาออก">✕</button></div>`).join("") || `<div class="muted small" style="padding:8px">คิวว่าง — ค้นหาด้านบน หรือกด 🏷 จากหน้าอื่นเพื่อเพิ่ม</div>`
          : list.map((k) => { const p = placeOf(k), u = placeUsage(k); return `<label class="pick"><input type="checkbox" data-k="${k}" ${L.sel.has(k) ? "checked" : ""}><span class="t"><div>${esc(placeIcon(k) + " " + placeName(k))}</div><div class="muted small">${esc(placeType(k) === "crate" ? (p.note ? "📍 " + p.note : "ยังไม่ได้เขียนที่วาง") : (p.sh ? p.sh + " ชั้น" : "ไม่มีชั้น"))} · ของ ${u.items.length + u.boxes.length} ชิ้น</div></span></label>`; }).join("") || `<div class="muted small" style="padding:8px">ยังไม่มีที่เก็บ — เพิ่มได้ใน ⚙️ ตั้งค่า</div>`}
        </div>
      </div>
      <div class="card ${L.sel.size ? "" : "hidden"}">
        <h3 style="margin-top:0">ตัวอย่างฉลาก (${L.sel.size})</h3>
        <div class="labelprev" id="prev"></div>
        ${isD11Size(size) ? `<button class="btn pri block" id="d11print" style="margin:8px 0">🖨 พิมพ์ด้วย D11 (${L.sel.size} ดวง)</button>
        <p class="muted small">ทางสำรอง: กด 📤 ส่งไปแอป NIIMBOT แล้วพิมพ์จาก "รูปภาพ" ขนาด 12×${size[0]} มม.</p>` :
        `<p class="muted small">ในแอปเครื่องพิมพ์ให้เลือกพิมพ์จาก "รูปภาพ" และตั้งขนาดฉลากให้ตรง ${size[0]}×${size[1]} มม. · กดค้างที่รูปเพื่อบันทึกทีละรูปได้</p>`}
        <div class="row wrap">
          <button class="btn pri" id="share">📤 ส่งไปแอปเครื่องพิมพ์</button>
          <button class="btn" id="dl">⬇️ ดาวน์โหลดรูป</button>
        </div>
        <div class="row wrap" style="margin-top:8px">
          <button class="btn" id="a4">🖨️ พิมพ์แผ่น A4</button>
          ${L.mode !== "place" ? `<button class="btn" id="mark">✅ บันทึกว่าพิมพ์แล้ว</button>` : ""}
        </div>
      </div>`;

    prPaint(size);
    view().querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => { if (L.mode !== b.dataset.mode) { L.mode = b.dataset.mode; L.q = ""; loadQ(); draw(); } }));
    $("#size").onchange = (e) => {
      if (e.target.value === "custom") { $("#customBox").classList.remove("hidden"); return; }
      size = e.target.value.split("x").map(Number); lsSet("toydex.size", size); draw();
    };
    $("#setCustom") && ($("#setCustom").onclick = () => {
      const w = num($("#cw").value), h = num($("#ch").value);
      if (!w || !h || w < 15 || h < 10 || w > 100 || h > 100) return toast("ขนาดต้องอยู่ระหว่าง 15–100 × 10–100 มม.");
      size = [w, h]; lsSet("toydex.size", size); renderLabels();
    });
    $("#lq") && ($("#lq").oninput = (e) => { L.q = e.target.value; clearTimeout(draw._t); draw._t = setTimeout(() => { draw(); const i = $("#lq"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 400); });
    view().querySelectorAll("[data-add]").forEach((r) => (r.onclick = () => { L.sel.add(r.dataset.add); saveQ(); draw(); }));
    view().querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => { L.sel.delete(b.dataset.rm); saveQ(); draw(); }));
    view().querySelectorAll("#picks input").forEach((cb) => (cb.onchange = () => { cb.checked ? L.sel.add(cb.dataset.k) : L.sel.delete(cb.dataset.k); saveQ(); draw(); }));
    $("#selAll") && ($("#selAll").onclick = () => { list.forEach((k) => L.sel.add(k)); saveQ(); draw(); });
    $("#selNone").onclick = () => { if (L.mode !== "place" && L.sel.size && !confirm("ล้างคิวพิมพ์ทั้งหมด?")) return; L.sel.clear(); saveQ(); draw(); };
    if (!L.sel.size) return;

    const labs = labelsFor().map((l) => ({ ...l, canvas: renderLabel(l, size[0], size[1]) }));
    const prev = $("#prev");
    labs.forEach((l) => { const im = new Image(); im.src = l.canvas.toDataURL("image/png"); im.style.width = (size[1] <= 15 ? Math.min(260, size[0] * 6) : Math.min(170, size[0] * 3.4)) + "px"; prev.appendChild(im); });
    const files = async () => Promise.all(labs.map((l) => new Promise((res) => l.canvas.toBlob((b) => res(new File([b], `label-${l.title.replace(/[^\w-]+/g, "_")}.png`, { type: "image/png" })), "image/png"))));
    $("#share").onclick = async () => {
      const fs = await files();
      if (navigator.canShare && navigator.canShare({ files: fs })) {
        try { await navigator.share({ files: fs, title: "ToyDex labels" }); } catch (e) { if (e.name !== "AbortError") toast("แชร์ไม่สำเร็จ ลองดาวน์โหลดแทน"); }
      } else toast("เครื่องนี้แชร์ไฟล์ไม่ได้ ใช้ปุ่มดาวน์โหลดแทน");
    };
    $("#dl").onclick = async () => {
      const fs = await files();
      for (const f of fs) { const a = document.createElement("a"); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); await new Promise((r) => setTimeout(r, 350)); }
    };
    $("#a4").onclick = () => {
      const pa = $("#printArea");
      pa.innerHTML = labs.map((l) => `<img src="${l.canvas.toDataURL("image/png")}" style="width:${size[0]}mm;height:${size[1]}mm">`).join("");
      setTimeout(() => window.print(), 200);
    };
    const markPrinted = async (ids) => {
      const now = Date.now();
      for (let i = 0; i < ids.length; i += 200) {
        const b = writeBatch(db);
        for (const id of ids.slice(i, i + 200)) {
          const s = S.items.get(id);
          b.update(doc(db, "index", "c" + (s.ch || 0)), { [`items.${id}.${pf()}`]: now });
          b.set(doc(db, "items", id), { [isBoxMode() ? "boxLabelPrintedAt" : "labelPrintedAt"]: now }, { merge: true });
        }
        await b.commit();
      }
    };
    $("#d11print") && ($("#d11print").onclick = async () => {
      if (!PR.client || PR.state !== "on") return toast("ยังไม่ได้เชื่อมต่อ D11 — กด 🔗 เชื่อมต่อ ด้านบนก่อน", 3500);
      if (PR.job) return;
      if (PR.hb.lidClosed === false) return toast("ฝาเครื่องเปิดอยู่ ปิดฝาก่อนพิมพ์", 3500);
      if (PR.hb.paperInserted === false) return toast("ไม่พบม้วนฉลากในเครื่อง", 3500);
      const ok = await prPrint(labs, size);
      const ids = ok.filter((k) => S.items.has(k));
      if (L.mode !== "place" && ids.length) {
        try { await markPrinted(ids); ids.forEach((id) => L.sel.delete(id)); saveQ(); } catch (e) { toast("พิมพ์แล้วแต่บันทึกสถานะไม่สำเร็จ: " + e.code, 4000); }
      }
      setTimeout(draw, 300);
    });
    $("#mark") && ($("#mark").onclick = async () => {
      const ids = [...L.sel].filter((id) => S.items.has(id));
      if (!confirm(`บันทึกว่าพิมพ์ฉลากแล้ว ${ids.length} ชิ้น?`)) return;
      try {
        await markPrinted(ids);
        L.sel.clear(); saveQ(); toast("บันทึกแล้ว"); setTimeout(draw, 300);
      } catch (e) { toast("บันทึกไม่สำเร็จ: " + e.code); }
    });
  };
  draw();
}


// =================== Niimbot D11 (Web Bluetooth via niimbluelib) ===================
const PR = { client: null, state: "off", dev: "", meta: null, hb: {}, rfid: null, job: null, size: null };
function loadNiim() {
  if (window.niimbluelib) return Promise.resolve();
  return new Promise((res, rej) => { const sc = document.createElement("script"); sc.src = "lib/niimbluelib.min.js?v=" + APP_VERSION; sc.onload = res; sc.onerror = () => rej(new Error("โหลดตัวเชื่อมต่อเครื่องพิมพ์ไม่ได้")); document.head.appendChild(sc); });
}
async function prConnect() {
  if (!navigator.bluetooth) return toast("เบราว์เซอร์นี้ไม่รองรับบลูทูธ — ใช้ Chrome บน Android", 4000);
  PR.state = "ing"; prPaint();
  try {
    await loadNiim();
    const N = window.niimbluelib;
    if (!PR.client) {
      const c = (PR.client = new N.NiimbotBluetoothClient());
      c.on("disconnect", () => { if (PR.state !== "off") PR.state = "lost"; PR.hb = {}; PR.rfid = null; prPaint(); });
      c.on("heartbeat", (e) => { PR.hb = { ...PR.hb, ...e.data }; prPaint(); });
      c.on("printerinfofetched", () => { PR.meta = c.getModelMetadata() || null; prPaint(); });
      c.on("rfidinfofetched", (e) => { PR.rfid = e.info?.labelRfidInfo || null; PR.paper = e.info?.paperInfo || null; prPaint(); });
    }
    const r = await PR.client.connect();
    PR.dev = r?.deviceName || ""; PR.meta = PR.client.getModelMetadata() || null; PR.state = "on"; prPaint();
    try { await PR.client.fetchRfidInfo(); } catch { }
  } catch (e) {
    PR.state = "off"; prPaint();
    if (e?.name !== "NotFoundError") toast("เชื่อมต่อไม่สำเร็จ: " + (e?.message || e), 4000);
  }
}
async function prDisconnect() { PR.state = "off"; try { await PR.client?.disconnect(); } catch { } PR.hb = {}; PR.rfid = null; prPaint(); }
function prPaint(size) {
  if (size) PR.size = size;
  const el = document.getElementById("prBar"); if (!el) return;
  const sz = PR.size || [40, 12];
  const dot = { off: "⚪", ing: "🟡", on: "🟢", lost: "🔴" }[PR.state];
  const txt = { off: "ยังไม่เชื่อมต่อ", ing: "กำลังเชื่อมต่อ…", on: "เชื่อมต่อแล้ว", lost: "หลุดการเชื่อมต่อ" }[PR.state];
  const model = PR.meta?.model ? PR.meta.model.replace(/_/g, "-") : (PR.dev || "");
  const h = PR.hb, chips = [];
  if (PR.state === "on") {
    if (h.batteryPercents != null) chips.push(`${h.batteryPercents <= 25 ? "🪫" : "🔋"} ${h.batteryPercents}%`);
    if (h.paperInserted != null) chips.push(h.paperInserted ? "🧻 มีม้วน" : "⚠️ ไม่มีม้วน");
    if (h.lidClosed != null) chips.push(h.lidClosed ? "ฝาปิด" : "⚠️ ฝาเปิด");
    if (PR.paper?.valid && PR.paper.paperWidth && PR.paper.paperHeight) chips.push(`🏷 ${Math.round(PR.paper.paperWidth)}×${Math.round(PR.paper.paperHeight)} มม.`);
    if (PR.rfid?.tagPresent && PR.rfid.allPaper) chips.push(`เหลือ ~${Math.max(0, PR.rfid.allPaper - PR.rfid.usedPaper)} ดวง`);
    if (PR.meta?.dpi && PR.meta.dpi !== 203) chips.push(`${PR.meta.dpi} dpi`);
  }
  let warn = "";
  if (PR.state === "on" && PR.paper?.valid && PR.paper.paperHeight && isD11Size(sz) && Math.abs(PR.paper.paperHeight - sz[0]) > 3 && Math.abs(PR.paper.paperWidth - sz[0]) > 3)
    warn = `<div class="prwarn">⚠️ ม้วนในเครื่องไม่ตรงกับขนาดที่เลือก (12×${sz[0]}) — เปลี่ยนขนาดในช่อง "ขนาดฉลาก"</div>`;
  if (PR.state === "on" && !isD11Size(sz)) warn = `<div class="prwarn">เลือกขนาด "Niimbot D11" ในช่องขนาดฉลาก เพื่อพิมพ์ตรง</div>`;
  const j = PR.job;
  const prog = j ? `<div class="prjob"><div>🖨 กำลังพิมพ์ ${Math.min(j.done + 1, j.total)}/${j.total}</div><div class="prog"><i style="width:${Math.round((j.done / j.total) * 100)}%"></i></div>
      <button class="btn" id="prStop" ${j.stop ? "disabled" : ""}>${j.stop ? "กำลังหยุดหลังดวงนี้…" : "⏹ หยุด"}</button></div>` : "";
  const btn = PR.state === "on" ? `<button class="btn" id="prOff" ${j ? "disabled" : ""}>ตัดการเชื่อมต่อ</button>`
    : PR.state === "ing" ? "" : `<button class="btn pri" id="prOn">🔗 ${PR.state === "lost" ? "เชื่อมต่อใหม่" : "เชื่อมต่อ D11"}</button>`;
  el.innerHTML = `<div class="prrow"><span class="prst">${dot} <b>เครื่องพิมพ์:</b> ${txt}${PR.state === "on" && model ? ` · ${esc(model)}` : ""}</span>${btn}</div>
    ${chips.length ? `<div class="prchips">${chips.map((c) => `<span>${c}</span>`).join("")}</div>` : ""}${warn}${prog}
    ${!navigator.bluetooth ? `<div class="muted small">เบราว์เซอร์นี้ใช้บลูทูธไม่ได้ (ต้องเป็น Chrome บน Android) — ใช้ 📤 ส่งไปแอป NIIMBOT แทน</div>` : ""}`;
  el.querySelector("#prOn") && (el.querySelector("#prOn").onclick = prConnect);
  el.querySelector("#prOff") && (el.querySelector("#prOff").onclick = prDisconnect);
  el.querySelector("#prStop") && (el.querySelector("#prStop").onclick = () => { if (PR.job) { PR.job.stop = true; prPaint(); } });
}
// prints labels one task per label so each success is known; returns keys printed OK
async function prPrint(labs, size) {
  const N = window.niimbluelib, c = PR.client, ok = [];
  const meta = c.getModelMetadata(), dpi = meta?.dpi || 203, dir = meta?.printDirection || "left";
  const taskName = c.getPrintTaskType() || "D11_V1";
  const density = meta?.densityDefault ?? 2;
  PR.job = { total: labs.length, done: 0, stop: false }; prPaint();
  c.stopHeartbeat();
  let err = null;
  try {
    for (const l of labs) {
      if (PR.job.stop || PR.state !== "on") break;
      const img = N.ImageEncoder.encodeCanvas(renderLabel(l, size[0], size[1], dpi / 25.4), N.PageColorType.SingleColor, dir);
      const task = c.protocol.newPrintTask(taskName, { totalPages: 1, density, labelType: N.LabelType.WithGaps });
      try {
        await task.printInit();
        await task.printPage(img, 1);
        await task.waitForPageFinished();
        await task.waitForFinished();
      } finally { try { await task.printEnd(); } catch { } }
      ok.push(l.key); PR.job.done = ok.length; prPaint();
    }
  } catch (e) { err = e; }
  const total = PR.job.total; PR.job = null;
  if (PR.state === "on") { c.startHeartbeat(); try { await c.fetchRfidInfo(); } catch { } }
  prPaint();
  if (err) toast(`พิมพ์หยุดที่ดวงที่ ${ok.length + 1}/${total}: ${err.message || err}${ok.length ? ` (สำเร็จ ${ok.length} ดวง)` : ""}`, 6000);
  else if (ok.length < total) toast(`หยุดแล้ว พิมพ์สำเร็จ ${ok.length}/${total} ดวง`, 4000);
  else toast(`พิมพ์เสร็จ ${ok.length} ดวง ✅`);
  return ok;
}

// =================== update check ===================
try { const u = new URL(location.href); if (u.searchParams.has("u")) { u.searchParams.delete("u"); history.replaceState(null, "", u.pathname + u.search + u.hash); } } catch { }
async function checkUpdate() {
  try {
    const r = await fetch("version.json?t=" + Date.now(), { cache: "no-store" });
    const { v } = await r.json();
    if (v && v !== APP_VERSION) { refreshShell(); showUpdateBar(v); return v; }
  } catch { }
  return null;
}
// GitHub Pages lets browsers cache index.html ~10 min; refresh the app-shell URLs the home-screen icon opens
let shellRefreshed = null;
function refreshShell() {
  if (!shellRefreshed) shellRefreshed = Promise.all(["./", "index.html", "version.json"].map((u) => fetch(u, { cache: "reload" }).catch(() => { })));
  return shellRefreshed;
}
function showUpdateBar(v) {
  let bar = $("#updBar");
  if (!bar) {
    bar = document.createElement("div"); bar.id = "updBar"; bar.className = "updbar";
    document.body.insertBefore(bar, document.body.firstChild);
  }
  bar.innerHTML = `🔄 มีเวอร์ชันใหม่ (v${esc(v)}) — แตะเพื่ออัปเดต`;
  bar.onclick = () => {
    const h = location.hash || "";
    if ((h.startsWith("#/new") || h.startsWith("#/edit")) && !confirm("กำลังกรอกฟอร์มอยู่ ข้อมูลที่ยังไม่บันทึกจะหาย อัปเดตเลยไหม?")) return;
    bar.innerHTML = "⏳ กำลังอัปเดต…";
    Promise.race([refreshShell(), new Promise((r) => setTimeout(r, 4000))]).then(() => { location.href = location.pathname + "?u=" + Date.now() + h; });
  };
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => { });
{ const bn = document.querySelector(".brandname"); if (bn) bn.innerHTML = `ToyDex <span class="brandver">(v${APP_VERSION})</span>`; }
setTimeout(checkUpdate, 3000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkUpdate(); });
setInterval(checkUpdate, 30 * 60 * 1000);


// =================== help ===================
const HELP = [
  ["🚀 เริ่มต้นใช้งาน", `
    <p><b>หน้าตาแอป</b> สีหลักม่วง #7C74E6 (หัวแอป ปุ่มหลัก ตัวเลือกที่เลือก ใช้สีเดียวกัน) ตัวหนังสือบนสีม่วงเป็นสีขาว · พื้นครีม · ตัวหนังสือ 5 ขนาด (18/15/14/13/12) · ปุ่มสูง 40 ตัวเลือกสูง 36 มุมโค้งน้อย · ปุ่ม = พื้นสี · ช่องกรอก = พื้นขาวมีเส้นขอบ · ช่องติ๊กเป็นสี่เหลี่ยมมาตรฐาน · หน้ารายการ: ป้ายบนรูป (สถานะ · จำนวน · กล่อง · สภาพ) เรียงบรรทัดละป้ายชิดซ้ายบน ตัวเล็ก ไม่บังรูป</p>
    <p><b>หน้ารายการ</b> ปุ่ม ☰ แถว / ▦ ตาราง ใต้ช่องค้นหา เลือกแบบที่ชอบ แอปจำไว้ · แบบแถว ป้ายสถานะ (มีในคลัง · กล่อง · สภาพ · พิมพ์แล้ว) อยู่เหนือรหัส ไม่ทับรูป · แบบตาราง ป้ายอยู่บนรูป</p>
    <p><b>เลขเวอร์ชัน</b> ดูได้หลังชื่อแอปบนหัวแอป เช่น ToyDex (v4.9) และใต้ปุ่มในหน้าล็อกอิน</p>
    <p><b>ล็อกอิน</b> กด "ล็อกอินด้วย Google" ใช้ได้เฉพาะ 2 อีเมลที่ตั้งไว้ (rerk.th@gmail.com และ sasiporn.yanil@gmail.com) อีเมลอื่นเข้าไม่ได้ · มุมขวาบนแสดงชื่อเล่นของคนที่ล็อกอิน (👤 ฤกษ์ / 👤 โอ๊ต) และประวัติแต่ละชิ้นก็บอกชื่อเล่นว่าใครทำ</p>
    <p><b>ติดตั้งเป็นแอป</b> เปิดเว็บใน Chrome → เมนู ⋮ → <i>เพิ่มลงในหน้าจอหลัก</i> / iPhone: Safari → ปุ่มแชร์ → <i>เพิ่มไปยังหน้าจอโฮม</i></p>
    <p><b>เมนูด้านล่าง</b> 📦 รายการ · 📷 สแกน · ＋ เพิ่ม · 🏷️ ฉลาก · ⚙️ ตั้งค่า · ปุ่ม ❓ มุมขวาบนเปิดคู่มือนี้</p>
    <p><b>อัปเดตแอป</b> เมื่อมีเวอร์ชันใหม่จะมีแถบเขียว "🔄 มีเวอร์ชันใหม่" ด้านบน แตะเพื่ออัปเดต · เช็กเองได้ที่ ⚙️ ตั้งค่า → เช็กอัปเดต · ตั้งแต่ v3.3 หน้าแอปดึงจากเซิร์ฟเวอร์ทุกครั้งที่เปิด (ไม่ค้างเวอร์ชันเก่า) · ไม่มีเน็ตก็ยังเปิดหน้าล่าสุดที่เก็บไว้ได้</p>`],
  ["＋ เพิ่ม / แก้ไขของเล่น", `
    <p>กด <b>＋ เพิ่ม</b> แล้วกรอก มีแค่ <b>ชื่อสินค้า</b> ที่บังคับ ช่องอื่นเว้นได้ ระบบตั้ง <b>รหัส</b> ให้อัตโนมัติตามซีรีส์ (ดูหัวข้อ "รหัสสินค้า")</p>
    <ul>
      <li><b>รูป</b> 📷 ถ่ายรูป หรือ 🖼 เลือกรูป → เปิดมาเห็นรูปทั้งตัว (ส่วนที่ไม่มีภาพเป็นสีขาว) → ลากเลื่อน / ถ่างนิ้วซูมเข้าเพื่อตัด / ⟳ หมุน → "ใช้รูปนี้" ระบบย่อรูปให้เอง</li>
      <li><b>สถานะ</b> มีในคลัง · Wish list (อยากได้) · ขายแล้ว</li>
      <li><b>มูลค่าประเมิน</b> ไม่บังคับ แสดงในการ์ดรายการใต้ราคา และในหน้ารายละเอียด</li>
      <li><b>กล่อง</b> มีกล่อง / ไม่มีกล่อง · <b>สภาพ</b> กล่องซีล (ใหม่ ยังไม่แกะ ขายเป็นของใหม่ได้) / แกะโชว์ (ซื้อใหม่แต่แกะแล้ว) / มือสอง (กดซ้ำ = ไม่ระบุ) · ของที่เคยตั้งเป็น "มือหนึ่ง" แสดงเป็น "แกะโชว์" ชิ้นไหนยังไม่แกะให้แก้เป็น กล่องซีล</li>
      <li><b>หาของพร้อมขาย</b> ตัวกรองสภาพ → กล่องซีล</li>
      <li>เรียงเป็นแม่-ลูก: <b>ซีรีส์</b> (แฟรนไชส์ เช่น Transformers) → <b>หมวดหมู่</b> (เช่น หุ่นยนต์) → <b>ประเภท</b> · ตัวกรองและคำแนะนำในฟอร์มจะเสนอเฉพาะค่าที่มีอยู่จริงใต้ซีรีส์/หมวดที่เลือก เปลี่ยนซีรีส์แล้วหมวดและประเภทจะล้างเอง</li>
      <li><b>ซีรีส์</b> แฟรนไชส์ เช่น Transformers · <b>ประเภท</b> ไลน์ย่อยของซีรีส์ เช่น Masterpiece / Studio Series (ไม่บังคับ)</li>
      <li><b>จำนวน</b> ของรหัสเดียวกันมีหลายชิ้น ใส่จำนวนได้ (เริ่มที่ 1) ทุกชิ้นใช้ QR ที่เก็บ สภาพ และกล่องเดียวกัน · มูลค่ารวมคิด มูลค่าประเมิน × จำนวน</li>
      <li><b>ชื่อสินค้า</b> ชื่อเต็มรวมชื่อตัวละคร/คลาส เช่น Masterpiece Optimus Prime</li>
      <li><b>ยี่ห้อ</b> เช่น Takara Tomy · <b>เลขรุ่น</b> รหัสบนกล่อง เช่น MP-44 · <b>ปีที่ออก</b> ค.ศ.</li>
      <li><b>วันที่ซื้อ / วันที่ขาย</b> เลือก ปี → เดือน → วัน หยุดขั้นไหนก็ได้ (ใส่แค่ปี หรือปี+เดือนก็ได้) ปุ่ม "วันนี้" ใส่วันปัจจุบัน</li>
      <li><b>ที่เก็บ</b> ตู้ · กล่องโชว์ · ลัง · ชั้น (แสดงเฉพาะสถานะมีในคลัง)</li>
      <li>ช่องที่มีรายการ (หมวด ซีรีส์ ยี่ห้อ ที่เก็บ) พิมพ์ครั้งแรกแล้วครั้งต่อไปเลือกจากรายการได้</li>
    </ul>
    <p>แก้ไข: เปิดของชิ้นนั้น → ✏️ แก้ไข · ลบ: ปุ่ม 🗑 ล่างสุดของหน้ารายละเอียด (กู้คืนไม่ได้)</p>`],
  ["🔢 รหัสสินค้า", `
    <p>รหัส = <b>ตัวย่อซีรีส์</b> + เลขลำดับในซีรีส์นั้น เช่น Transformers → <b>TF-0001, TF-0002…</b> · ไม่ระบุซีรีส์ → <b>OT-0001…</b> · กล่อง = รหัส + <b>-B</b></p>
    <ul>
      <li><b>รหัสออกตอนกด 💾 บันทึก เท่านั้น</b> ในฟอร์มมีบรรทัด "รหัสที่จะได้" ให้ดูก่อน เปลี่ยนตามซีรีส์ที่พิมพ์ ยกเลิกฟอร์ม = ไม่เสียเลข</li>
      <li>พิมพ์ซีรีส์ใหม่ครั้งแรก แอปจะถามตัวย่อ 2–3 ตัว (เสนอให้แล้ว แก้ได้)</li>
      <li>แก้ตัวย่อได้ที่ ⚙️ ตั้งค่า → หัวข้อ "ซีรีส์" (มีผลกับของที่เพิ่มใหม่)</li>
      <li>เลขในรหัส = <b>ลำดับที่เพิ่มเข้าระบบ</b> ไม่ใช่จำนวนที่มี ขาย/ลบแล้วเลขนั้นไม่นำกลับมาใช้</li>
      <li>เปลี่ยนซีรีส์ของชิ้นไหน → ได้รหัสใหม่ตามซีรีส์ใหม่ <b>รหัสเดิมยังสแกนเจอ</b> (แสดงเป็น "รหัสเดิม")</li>
      <li>⚙️ ตั้งค่า → <b>🔁 ออกรหัสใหม่ตามซีรีส์ทั้งหมด</b> จัดรหัสทุกชิ้นให้ตรงซีรีส์ เรียงตามลำดับที่เพิ่ม</li>
      <li>ตัวกรอง → เรียง: <b>รหัส</b> = ของจะจับกลุ่มตามซีรีส์</li>
    </ul>`],
  ["📦 กล่องสินค้า", `
    <p>เมื่อเลือก <b>มีกล่อง</b> จะมีส่วน "ข้อมูลกล่อง" ให้ถ่ายรูปกล่อง และเลือกว่า</p>
    <ul>
      <li>☑️ <b>กล่องอยู่คู่กับตัวสินค้า</b> หรือ</li>
      <li>เอาเครื่องหมายถูกออก = <b>แยกเก็บ</b> แล้วเลือกที่เก็บของกล่อง (ตู้ · กล่องโชว์ · ลัง)</li>
    </ul>
    <p>กล่องมีรหัสของตัวเอง = รหัสสินค้า + <b>-B</b> เช่น OT-0001-B มี QR ของตัวเอง สแกนแล้วเปิดส่วนกล่องและบอกว่าตัวสินค้าอยู่ไหน ย้ายกล่องเมื่อไหร่ระบบบันทึกในประวัติ</p>`],
  ["🔄 สถานะ ซื้อ-ขาย และประวัติ", `
    <ul>
      <li>ของ Wish list → ปุ่ม <b>✅ ซื้อแล้ว</b> เปลี่ยนเป็นมีในคลังและใส่วันที่ซื้อให้</li>
      <li>ของในคลัง → ปุ่ม <b>💰 ขายแล้ว</b> ใส่วันที่ขายและช่องทาง (ไม่เก็บราคาขาย ใช้ <b>มูลค่าประเมิน</b> เป็นตัวเลขหลัก)</li>
      <li>ทุกการเพิ่ม/แก้/เปลี่ยนสถานะ/ย้ายกล่อง บันทึกใน <b>ประวัติ</b> พร้อมเวลาและผู้ทำ</li>
    </ul>`],
  ["🔍 ค้นหา กรอง และป้ายบนรูป", `
    <p><b>ช่องค้นหา</b> ค้นจากรหัส ชื่อ ยี่ห้อ ซีรีส์ หมวดหมู่ เลขรุ่น และปี</p>
    <p><b>ปุ่มสถานะ</b> ทั้งหมด / มีในคลัง / Wish list / ขายแล้ว (ตัวเลข = จำนวน)</p>
    <p><b>ตัวกรอง ▾</b> (ปุ่มซ้ายสุดของแถวสถานะ ถ้ามีตัวกรองค้างอยู่จะขึ้นตัวเลข เช่น ตัวกรอง 2 และมีปุ่ม ✕ ข้างๆ (กับปุ่ม ✕ ล้างตัวกรอง ท้ายหน้าต่างตัวกรอง) กดเพื่อล้างทุกช่องในครั้งเดียว ไม่แตะคำค้นหา สถานะ และการเรียง · แถวปุ่มสถานะเลื่อนซ้ายขวาได้ ดูจากขอบจางและ ›) หมวด · ซีรีส์ · ยี่ห้อ · ที่เก็บ · ชั้น · กล่อง · สภาพ · เรียงลำดับ</p>
    <p>เลือก <b>ซีรีส์</b> แล้วมีกล่องสรุป: มีแล้วกี่ตัว · Wish list · ขายแล้ว · มูลค่าในคลัง</p>
    <p><b>รูปกล่องอ้างอิง</b> ของที่เลือก "ไม่มีกล่อง" ยังใส่รูปกล่องได้ (เช่น ทิ้งกล่องไปแล้ว หรือหารูปจากเน็ต) แสดงเป็น "📦 รูปกล่อง (อ้างอิง)" ในหน้าของเล่น ไม่มี QR และที่เก็บกล่อง · ถ้าภายหลังได้กล่องมา เปลี่ยนเป็น "มีกล่อง" รูปเดิมยังอยู่</p>
    <p><b>ป้ายบนรูป</b> ×3 = มี 3 ชิ้น (รหัสเดียวกัน) · 📦 = กล่องอยู่ด้วยกัน · 📦↗ = กล่องแยกเก็บ · ไม่มีกล่อง · มือ1 / มือ2</p>`],
  ["🔗 ลิงก์แชร์ให้เพื่อนดู", `
    <p>ตั้งค่า → <b>🔗 ลิงก์แชร์</b> → <b>＋ สร้างลิงก์ใหม่</b> ได้ลิงก์ส่งเข้า LINE เพื่อนกดเปิดดูได้เลย <b>ไม่ต้องล็อกอิน และแก้อะไรไม่ได้</b></p>
    <ul>
      <li><b>ชื่อลิงก์</b> ตั้งไว้จำเองว่าส่งให้ใคร (เพื่อนไม่เห็น) สร้างได้หลายลิงก์ ไม่จำกัด</li>
      <li><b>ของกลุ่มไหน</b> แตะเลือก ซีรีส์ · หมวด · ประเภท · ยี่ห้อ · สภาพ · กล่อง ได้หลายค่า ไม่เลือก = เอาทั้งหมด</li>
      <li><b>ให้เพื่อนเห็นอะไร</b> แตะเลือกข้อมูล เช่น ราคาซื้อ มูลค่าประเมิน ที่เก็บ Wish list ของที่ขายแล้ว · รูป ชื่อ รหัส โชว์เสมอ · ข้อมูลที่ไม่เลือกจะไม่ถูกส่งไปที่ลิงก์เลย</li>
      <li><b>อัปเดตเมื่อกดเอง</b> เพิ่ม/แก้ของในแอป เพื่อนยังเห็นแบบเดิม จนกว่าจะกด <b>อัปเดตเลย</b></li>
      <li><b>สถานะ</b> 🟠 มีของใหม่/แก้ไข N ชิ้น ยังไม่ขึ้นลิงก์ (กด "ดูว่าชิ้นไหน") · 🟢 ตรงกับในแอปแล้ว</li>
      <li><b>📋 คัดลอกลิงก์</b> ส่งซ้ำได้ · <b>แก้</b> เปลี่ยนกลุ่ม/ข้อมูลที่โชว์ (บันทึกแล้วอัปเดตลิงก์ทันที) · <b>ลบ</b> ลิงก์นั้นเปิดไม่ได้ทันที</li>
    </ul>
    <p class="muted">เพื่อนเปิดดูรูปได้รวมกันราววันละ 50,000 รูปฟรี ถ้าเกินรูปจะไม่ขึ้นจนถึงวันใหม่ (ไม่เสียเงิน)</p>`],
  ["📍 ค้นหาตามที่เก็บ", `
    <p>กรองตามที่เก็บ หรือสแกน QR ที่ติดตู้ กล่องโชว์ หรือลัง จะเห็น 2 กลุ่ม: <b>🧸 ของเล่นที่นี่</b> และ <b>📦 กล่องที่นี่</b> (กล่องที่แยกเก็บไว้ตรงนั้น) กด "ล้าง" เพื่อยกเลิกตัวกรองที่เก็บ</p>`],
  ["🗄 ที่เก็บ: ตู้ · กล่องโชว์ · ลัง · จุดวาง", `
    <p>มี 4 แบบ ทุกที่มีเลขและสติกเกอร์ QR ของตัวเอง</p>
    <ul>
      <li><b>ตู้</b> และ <b>กล่องโชว์</b> ตั้งอยู่กับที่ มีชั้น 1, 2, 3… (เช่น ตู้ 1 ชั้น 2)</li>
      <li><b>ลัง</b> ยกย้ายได้ เขียนเองว่าวางอยู่ที่ไหน (เช่น ใต้เตียงห้องนอน)</li>
      <li><b>🔖 จุดวาง</b> ที่อื่นที่ไม่ใช่ตู้/กล่องโชว์/ลัง <b>พิมพ์ชื่อเอง (บังคับ)</b> เช่น โต๊ะทำงาน · ชั้นวางหน้าทีวี (ใส่ชั้นได้) · ในรถ</li>
      <li>ไม่มีห้อง และไม่ต้องติด QR ทุกชั้น QR ติดแค่ที่ตัวตู้ กล่องโชว์ หรือลัง</li>
    </ul>
    <p>แอปจำ 2 อย่างของเล่น 1 ชิ้น: <b>ตัวของเล่นอยู่ไหน</b> และ <b>กล่องของมันอยู่ไหน</b></p>
    <ul>
      <li>ตุ๊กตาหมีตั้งโชว์ → ตัวของเล่นอยู่ <b>กล่องโชว์ 2 ชั้น 3</b> · กล่องเก็บใน <b>ลัง 5</b></li>
      <li>หุ่นยนต์ยังไม่แกะ → ทั้งชิ้นอยู่ <b>ลัง 1</b></li>
      <li>รถเหล็กไม่มีกล่อง ไม่ได้โชว์ → อยู่ <b>ลัง 4</b></li>
    </ul>
    <p><b>เพิ่มของ</b> ในฟอร์มเลือก "ตัวของเล่นเก็บที่" + ชั้น และเลือก "กล่องเก็บที่" เมื่อกล่องเก็บแยก · หรือกด 📷 สแกน ที่สติกเกอร์ของที่เก็บ · กด <b>＋ ใหม่</b> เพื่อสร้างที่เก็บเลขถัดไป</p>
    <p><b>เพิ่มหลายชิ้นพร้อมกัน</b> สแกนสติกเกอร์ตู้หรือลัง → หน้าของที่เก็บนั้น → กด <b>📥 เก็บของเข้าที่นี้</b> → เลือกชั้น → สแกนของและกล่องทีละชิ้น</p>
    <p><b>ย้ายลัง</b> สแกนลังนั้น → กด ✏️ แก้ แล้วแก้ช่อง "วางอยู่ที่"</p>
    <p><b>หาของ</b></p>
    <ul>
      <li>สแกนสติกเกอร์ = เห็นว่ามีอะไรข้างใน (ตู้แยกตามชั้น)</li>
      <li>หน้าของเล่นบอกว่าตัวและกล่องอยู่ที่ไหน</li>
      <li>ตัวกรอง <b>ที่เก็บ</b> และ <b>ยังไม่ระบุที่เก็บ</b></li>
      <li>ช่องค้นหาตรงกับโน้ตของลังด้วย เช่น พิมพ์ "ใต้เตียง"</li>
    </ul>
    <p><b>จัดการ</b> ⚙️ ตั้งค่า → ที่เก็บ (เพิ่ม เปลี่ยนชื่อ จำนวนชั้น โน้ต และลบได้เมื่อไม่มีของอยู่) · พิมพ์สติกเกอร์ที่ 🏷️ ฉลาก → โหมด "ที่เก็บ"</p>`],
  ["📷 QR และการสแกน", `
    <ul>
      <li>QR มี 3 แบบ: <b>สินค้า</b> (OT-0001) · <b>กล่องสินค้า</b> (OT-0001-B) · <b>ที่เก็บ</b> (C01 ตู้ / S01 กล่องโชว์ / K01 ลัง / P01 จุดวาง)</li>
      <li>สแกนด้วย <b>กล้องมือถือปกติ</b> → เปิดหน้านั้นทันที (ต้องล็อกอินไว้)</li>
      <li>หรือกด <b>📷 สแกน</b> ในแอป (ครั้งแรกให้กด "อนุญาต" ใช้กล้อง) · พิมพ์รหัสเองได้ที่ช่องด้านล่าง</li>
      <li><b>ฉลากเล็ก (D11 12 มม.)</b> อย่าถือใกล้เกินไป กล้องจะโฟกัสไม่ได้ — ถือห่าง <b>15–20 ซม.</b> แล้วใช้แถบ <b>🔍 ซูม</b> (เริ่มต้น 2×, ปรับ 1–4× ระบบจำค่าไว้)</li>
      <li>กล้องโฟกัสอัตโนมัติต่อเนื่อง · <b>แตะที่ภาพ</b> เพื่อสั่งโฟกัสใหม่ตรงจุดนั้น · ปุ่ม <b>🔦</b> เปิดไฟฉาย (แสดงเมื่อกล้องรองรับ)</li>
      <li>แอปเลือก<b>กล้องหลังตัวหลัก</b>ให้เอง ถ้าภาพยังเบลอกด <b>🔄</b> มุมซ้ายล่างของภาพเพื่อสลับกล้องทีละตัว ระบบจำตัวที่เลือกไว้ · บรรทัด 📷 ใต้ภาพบอกชื่อกล้อง ความละเอียด และการรองรับโฟกัส</li>
      <li><b>📸 ถ่ายรูปสแกน</b> เปิดแอปกล้องของมือถือ ถ่ายรูปความละเอียดเต็มแล้วอ่าน QR จากรูป — ใช้เมื่อสแกนสดไม่ติด ให้ QR อยู่กลางภาพและชัด</li>
      <li>ดู QR ของแต่ละชิ้นได้ที่หน้ารายละเอียด</li>
    </ul>`],
  ["🏷️ พิมพ์ฉลาก", `
    <ol>
      <li>เลือกโหมด: <b>ของเล่น</b> / <b>กล่อง</b> / <b>ที่เก็บ</b></li>
      <li>เลือกขนาดฉลาก (มม.) ให้ตรงกับม้วนในเครื่องพิมพ์ หรือ "กำหนดเอง" — ระบบจำค่าไว้</li>
      <li>ติ๊กเลือกรายการ (ตัวกรอง "ยังไม่พิมพ์" ช่วยไม่ให้พิมพ์ซ้ำ) หรือ "เลือกทั้งหมด"</li>
      <li>📤 <b>ส่งไปแอปเครื่องพิมพ์</b> (แชร์รูปเข้าแอปของเครื่องพิมพ์ Bluetooth) · ⬇️ ดาวน์โหลดรูป · 🖨️ พิมพ์แผ่น A4</li>
      <li>พิมพ์เสร็จกด <b>✅ บันทึกว่าพิมพ์แล้ว</b></li>
    </ol>
    <p class="muted">ในแอปเครื่องพิมพ์ให้พิมพ์จาก "รูปภาพ" และตั้งขนาดฉลากให้ตรงกับที่เลือก ไม่ต้องย่อ/ขยายรูป</p>
    <p><b>คิวพิมพ์ (ตั้งแต่ v6.2)</b> หน้าฉลากเริ่มว่าง เลือกเองว่าจะพิมพ์อะไร · เพิ่มเข้าคิวได้จาก: ค้นหาในหน้าฉลาก · ปุ่ม 🏷 พิมพ์ฉลาก ในหน้าของเล่น · ปุ่ม 🏷 เข้าคิวพิมพ์ ในหน้ารายการ: ใช้ตัวกรองหรือค้นหาจนได้ของที่ต้องการ แล้วกด "🏷 ส่ง N ชิ้นไปหน้าฉลาก" (ปุ่มขึ้นเฉพาะตอนกรองอยู่ เลือกแค่สถานะไม่ขึ้น) · ปุ่ม 🏷 ฉลากของในนี้ ในหน้าที่เก็บ · กด ✕ เอาออก · พิมพ์เสร็จระบบบันทึก "พิมพ์แล้ว" และเอาออกจากคิวเอง · คิวเก็บในมือถือแต่ละเครื่อง</p>
    <p><b>สถานะพิมพ์แล้ว</b> ดูได้ในหน้าของเล่น (พร้อมวันที่) · ป้าย "🏷 เคยพิมพ์แล้ว" ในคิว · ป้าย "🏷 พิมพ์แล้ว" บนการ์ดหน้ารายการ</p>`],
  ["🖨 เครื่องพิมพ์ Niimbot D11", `
    <p>พิมพ์ตรงจากแอปผ่านบลูทูธ ใช้ได้กับ <b>Chrome บน Android</b> (iPhone/Safari ไม่รองรับ ให้ใช้ทางสำรอง)</p>
    <ol>
      <li>เปิดเครื่อง D11 · เปิดบลูทูธมือถือ · <b>ปิดแอป NIIMBOT</b> (ถ้าแอปนั้นต่ออยู่ ToyDex จะต่อไม่ได้)</li>
      <li>หน้า 🏷️ ฉลาก → แถบ <b>เครื่องพิมพ์</b> ด้านบน → กด <b>🔗 เชื่อมต่อ D11</b> → เลือกชื่อเครื่อง (ขึ้นต้น D11) ครั้งแรก Chrome อาจขอสิทธิ์ "อุปกรณ์ใกล้เคียง"</li>
      <li>สถานะ: ⚪ ยังไม่เชื่อมต่อ · 🟡 กำลังเชื่อมต่อ · 🟢 เชื่อมต่อแล้ว · 🔴 หลุด (กดเชื่อมต่อใหม่) เมื่อต่อแล้วแสดง 🔋 แบต · ม้วน · ฝา · จำนวนดวงที่เหลือ (ถ้าเครื่องส่งค่ามา)</li>
      <li>ขนาดฉลากเลือก <b>Niimbot D11 · 12 × 40</b> หรือ <b>12 × 30</b> ให้ตรงกับม้วน</li>
      <li>ติ๊กรายการ → <b>🖨 พิมพ์ด้วย D11</b> → แถบความคืบหน้า "กำลังพิมพ์ 3/10" กด ⏹ หยุด ได้ (หยุดหลังดวงที่กำลังพิมพ์)</li>
      <li>ของเล่น/กล่องที่พิมพ์สำเร็จ ระบบ<b>บันทึกว่าพิมพ์แล้วให้เอง</b> ถ้าหยุดกลางทาง บันทึกเฉพาะดวงที่พิมพ์ได้</li>
    </ol>
    <p class="muted">ปิด/เปิดแอปใหม่ต้องกดเชื่อมต่อใหม่ทุกครั้ง (Chrome ไม่ให้เว็บต่อบลูทูธเอง) · ทางสำรอง: กด 📤 ส่งไปแอป NIIMBOT แล้วพิมพ์จาก "รูปภาพ" ขนาด 12×40 หรือ 12×30</p>`],
  ["⚙️ ตั้งค่า", `
    <ul>
      <li><b>กลุ่มข้อมูล</b> ที่เก็บ 🗄 · ซีรีส์ 🎬 · หมวดหมู่ 🗂 · ประเภท 🏷 · ยี่ห้อ 🏭 แต่ละกลุ่มมีสีของตัวเอง แตะหัวกลุ่มเพื่อกาง/พับ (กางได้ทีละกลุ่ม) · ปุ่มทางลัดแถวบนพาไปกลุ่มนั้นทันที · หัวกลุ่มค้างบนจอขณะเลื่อน</li>
      <li><b>ตัวย่อรหัสของที่ไม่ระบุซีรีส์</b> (ค่าเริ่มต้น OT) · ตัวย่อของแต่ละซีรีส์แก้ได้ในหัวข้อ "ซีรีส์"</li>
      <li><b>🔁 ออกรหัสใหม่ตามซีรีส์ทั้งหมด</b> ใช้ครั้งเดียวหรือเมื่ออยากจัดรหัสใหม่ รหัสเดิมยังสแกนเจอ</li>
      <li><b>♻️ รีเซ็ตตัวนับรหัส</b> ให้ทุกซีรีส์และ OT เริ่ม 0001 ใหม่ — กดได้เฉพาะตอนยังไม่มีของจริง (กันรหัสซ้ำ)</li>
      <li><b>Export CSV</b> ดาวน์โหลดข้อมูลทั้งหมดไว้สำรอง / เปิดใน Excel</li>
      <li><b>รายการ</b> (ซีรีส์ หมวดหมู่ ประเภท ยี่ห้อ แสดงแบบย่อ ตัวเล็ก หลายตัวต่อบรรทัด เฉพาะหน้าตั้งค่า) ซีรีส์ หมวดหมู่ ประเภท ยี่ห้อ เพิ่ม/ลบได้ (ลบจากรายการไม่ลบข้อมูลของเล่น) · <b>ที่เก็บ</b> ตู้ กล่องโชว์ ลัง เพิ่ม/แก้/ลบได้ (ดูหัวข้อ 🗄 ที่เก็บ)</li>
    </ul>`],
  ["❔ ปัญหาที่พบบ่อย", `
    <ul>
      <li><b>ล็อกอินไม่ได้</b> ต้องเป็น 1 ใน 2 อีเมลที่ตั้งไว้ · ถ้าป๊อปอัปถูกบล็อก ให้อนุญาตป๊อปอัปแล้วลองใหม่</li>
      <li><b>กล้องไม่เปิด</b> ตั้งค่าเบราว์เซอร์ → สิทธิ์เว็บไซต์ → กล้อง → อนุญาต หรือพิมพ์รหัสแทน</li>
      <li><b>ไม่เห็นของที่อีกคนเพิ่งเพิ่ม</b> ข้อมูลซิงก์อัตโนมัติ ถ้าเน็ตหลุด รอเน็ตกลับมาสักครู่</li>
      <li><b>หน้าตาแอปไม่เปลี่ยนหลังอัปเดต</b> ⚙️ ตั้งค่า → เช็กอัปเดต หรือปัดปิดแอปแล้วเปิดใหม่ · ถ้ายังค้าง: Chrome → ⋮ → การตั้งค่า → การตั้งค่าเว็บไซต์ → ข้อมูลในอุปกรณ์ → toydexhome.github.io → ล้างและรีเซ็ต (ล็อกอินใหม่ ข้อมูลไม่หาย)</li>
    </ul>`],
];
const CHANGELOG = [
  ["7.0", "ลิงก์แชร์ให้เพื่อนดูอย่างเดียว (ตั้งค่า → 🔗 ลิงก์แชร์): สร้างได้หลายลิงก์ ตั้งชื่อเอง · เลือกกลุ่มของ (ซีรีส์ หมวด ประเภท ยี่ห้อ สภาพ กล่อง) · ติ๊กข้อมูลที่ให้เห็น · อัปเดตเมื่อกดเอง · สถานะ 🟠/🟢 บอกว่าลิงก์ตามทันไหม · เพื่อนเปิดได้ไม่ต้องล็อกอิน แก้ไม่ได้"],
  ["6.9", "หน้าแรก: ปุ่มเดิม \"เข้าคิวพิมพ์\" เปลี่ยนเป็น \"🏷 ส่ง N ชิ้นไปหน้าฉลาก\" ขึ้นเฉพาะตอนใช้ตัวกรองหรือค้นหา (เลือกแค่สถานะไม่ขึ้น)"],
  ["6.8", "หน้าแรก: ปุ่ม ✕ ล้างตัวกรอง (ข้างปุ่มตัวกรอง และท้ายหน้าต่างตัวกรอง) ล้างทุกช่องในครั้งเดียว · ตัวเลขบนปุ่มตัวกรองอัปเดตทันที"],
  ["6.7", "ครอปรูป: เปิดมาเห็นรูปทั้งตัว ส่วนที่ไม่มีภาพเป็นสีขาว · ซูมออกได้ถึงเต็มรูป ซูมเข้าเพื่อตัดได้เหมือนเดิม"],
  ["6.6", "มุมมองแบบแถว: ป้ายสถานะย้ายจากบนรูปไปเรียงเหนือรหัส รูปโล่ง (แบบตารางเหมือนเดิม)"],
  ["6.5", "หน้าแรก: ปุ่มตัวกรองอยู่ซ้ายสุด (บอกจำนวนตัวกรองที่ใช้อยู่) · แถวสถานะมีขอบจาง + › บอกว่าเลื่อนได้ · หน้าต่างตัวกรองตัวเล็กลง"],
  ["6.4", "ตั้งค่า → หมวดหมู่ ประเภท ยี่ห้อ ใช้ป้ายแบบย่อขนาดเดียวกับซีรีส์ (เฉพาะหน้าตั้งค่า)"],
  ["6.3", "ตั้งค่า → ซีรีส์: แสดงแบบย่อ ตัวเล็ก หลายตัวต่อบรรทัด (ข้อยกเว้นกฎขนาด)"],
  ["6.2", "หน้าฉลากเป็นคิวพิมพ์ที่ผู้ใช้เลือกเอง (เริ่มว่าง เก็บแยกต่อมือถือ) · สถานะพิมพ์แล้วพร้อมวันที่ · ปุ่มตัวเลือกขนาดคงที่ไม่ขยับตอนเลือก · ปุ่มชนิดที่เก็บไม่มีรูป"],
  ["6.1", "หน้ารายการ: ป้ายบนรูปเรียงบรรทัดละป้ายชิดซ้าย ตัวเล็กลง ไม่บังรูป"],
  ["6.0", "สีม่วงหลักเข้มขึ้น 1 ขั้น ตัวหนังสือบนปุ่มที่เลือก ปุ่มหลัก และหัวแอปเป็นสีขาว"],
  ["5.9", "ม่วงพาสเทลกลางสีเดียวทั้งแอป ตัวหนังสือเข้ม · มุมโค้งน้อยลง ปุ่มแยกด้วยสี · ช่องติ๊กสี่เหลี่ยมมาตรฐาน · ป้ายบนการ์ดไม่ทับกัน"],
  ["5.8", "หัวแอปและปุ่มหลักกลับเป็นม่วงเข้ม · ฟอนต์เดิมของเครื่อง 5 ขนาด (18/15/14/13/12) · ปุ่มเหลือ 2 ขนาด (40/36) · ตัดสีส้ม"],
  ["5.7", "หน้าตาใหม่ตามแอปต้นแบบ: เขียวเข้ม + ครีม + ส้มเน้น · ฟอร์มจัดเป็นแผง ช่องกรอกเม็ดขาว · ตัวเลือกกว้างเท่ากัน เลือกแล้วเขียวเข้ม ✓ · หน้ารายการสลับ แถว/ตาราง · ฟอนต์ Prompt"],
  ["5.6", "ข้อความ สร้างด้วยความรักภรรยา ใต้ชื่อแอปกลับเป็นตัวเล็กเหมือนเดิม (ยกเว้นจากกฎขนาดตัวหนังสือ)"],
  ["5.5", "หัวแอปกลับเป็นสีน้ำเงินม่วงเข้มเดิม · ตัวหนังสือทั้งแอปเหลือ 5 ขนาด (20/17/16/14/13) เท่ากันทุกหน้า"],
  ["5.4", "หน้าตาตามมาตรฐาน Material Design 3 (ชุดสี Baseline): ตัวเลือกเป็นปุ่มแยกกัน เลือกแล้วมี ✓ · ปุ่มหลัก/รอง/ลบ แยกชัด · ช่องกรอกมีกรอบ · ปุ่มกดง่ายขึ้น"],
  ["5.3", "ธีมใหม่ตามชุดสี แมกโนเลีย · แพลทินัม · นู้ด · ม่วงอ่อนจาง · เสจ ทั้งแอป · ตัวหนังสือบนพาสเทลเป็นสีเกือบดำตัวหนา อ่านชัด"],
  ["5.2", "ธีมพาสเทลทั้งแอป: ปุ่มกดมีสีพื้นและเงา ช่องกรอกพื้นขาวขอบชัด ปุ่มตัวเลือกเลือกแล้วเป็นสีพาสเทล · สภาพย้ายไปบรรทัดของตัวเองในฟอร์ม"],
  ["5.1", "สภาพมี 3 แบบ: กล่องซีล · แกะโชว์ · มือสอง (ของที่เคยเป็น มือหนึ่ง แสดงเป็น แกะโชว์)"],
  ["5.0", "หน้าตั้งค่าใช้ง่ายขึ้น: ที่เก็บ/ซีรีส์/หมวดหมู่/ประเภท/ยี่ห้อ มีสีและไอคอนของตัวเอง · พับ/กางทีละกลุ่ม · หัวกลุ่มค้างบนจอ · ปุ่มทางลัดบนสุด"],
  ["4.9", "แสดงเลขเวอร์ชันที่หน้าล็อกอิน และหลังชื่อแอปบนหัวแอป เช่น ToyDex (v4.9)"],
  ["4.8", "เรียง ซีรีส์ → หมวดหมู่ → ประเภท → ยี่ห้อ ให้ตรงกันทั้งหน้าตั้งค่า ไฟล์ CSV และคู่มือ"],
  ["4.7", "ซีรีส์ → หมวดหมู่ → ประเภท สัมพันธ์กันแบบแม่-ลูก: ตัวกรองและคำแนะนำในฟอร์มแสดงเฉพาะค่าที่เข้ากัน · เรียงลำดับใหม่ทั้งฟอร์ม หน้าของเล่น และตัวกรอง · เพิ่มตัวกรองประเภท"],
  ["4.6", "ลบปุ่มใส่/ลบข้อมูลตัวอย่างออกจากหน้าตั้งค่า"],
  ["4.5", "ที่เก็บแบบใหม่ 🔖 จุดวาง พิมพ์ชื่อเอง (เช่น โต๊ะทำงาน ชั้นวางหน้าทีวี) มี QR และใส่ชั้นได้"],
  ["4.4", "ของที่ไม่มีกล่อง ใส่รูปกล่องเป็นรูปอ้างอิงได้ (ไม่มี QR / ที่เก็บกล่อง ไม่นับเป็นกล่องในสต๊อก)"],
  ["4.3", "เพิ่มช่อง ประเภท (ไลน์ย่อยของซีรีส์) ใต้ซีรีส์ · เพิ่มช่อง จำนวน สำหรับของรหัสเดียวกันหลายชิ้น แสดง ×N บนการ์ด นับชิ้นและมูลค่ารวมตามจำนวน · ข้อมูลเดิมไม่เปลี่ยน (นับ 1 ชิ้น)"],
  ["4.2", "ที่เก็บ: เปลี่ยนคำว่า ชื่อเล่น เป็น ชื่อเรียก"],
  ["4.1", "ตัดราคาขายและกำไร/ขาดทุนออก เหลือมูลค่าประเมินเป็นตัวเลขหลัก"],
  ["4.0", "ที่เก็บแบบใหม่: ตู้ · กล่องโชว์ · ลัง (ลังเขียนได้ว่าวางอยู่ที่ไหน) แต่ละใบมี QR · หน้าที่เก็บแยกตามชั้น + 📥 เก็บของเข้าที่นี้ (สแกนต่อเนื่อง) · ฟอร์มเลือก/สแกนที่เก็บของตัวของเล่นและกล่อง · จัดการที่เก็บในตั้งค่า · ฉลากที่เก็บ · เลิกใช้ ห้อง/ตู้/ชั้น แบบพิมพ์เอง"],
  ["3.3", "เพิ่มตัวคุมแคช (service worker): เปิดแอปจากไอคอนได้เวอร์ชันล่าสุดเสมอ ไม่เด้งกลับเวอร์ชันเก่า · ไม่มีเน็ตยังเปิดหน้าล่าสุดได้"],
  ["3.2", "แก้อัปเดตแล้วปิด-เปิดแอปใหม่กลับเป็นเวอร์ชันเก่า: ล้างแคชหน้าแอปตอนพบเวอร์ชันใหม่และตอนแตะอัปเดต"],
  ["3.1", "หน้าสแกน: เลือกกล้องหลังตัวหลักอัตโนมัติ + ปุ่ม 🔄 สลับกล้อง (จำค่า) · ปุ่ม 📸 ถ่ายรูปสแกนด้วยกล้องมือถือความละเอียดเต็ม · บรรทัดข้อมูลกล้อง"],
  ["3.0", "หน้าสแกน: โฟกัสอัตโนมัติต่อเนื่อง · แตะภาพเพื่อโฟกัส · ซูม 1–4× (เริ่ม 2×) · ปุ่มไฟฉาย · กล้องละเอียด 1920 อ่าน QR ฉลากเล็ก D11 ได้ดีขึ้น"],
  ["2.9", "พิมพ์ตรงด้วย Niimbot D11 ผ่านบลูทูธ (Chrome Android) พร้อมแถบสถานะเครื่องพิมพ์ แบต/ม้วน/ฝา/ความคืบหน้า · ขนาดฉลาก D11 12×40 และ 12×30 · บันทึกว่าพิมพ์แล้วอัตโนมัติ"],
  ["2.8", "แสดงมูลค่าประเมินในการ์ดรายการแต่ละชิ้น (ใต้ราคา)"],
  ["2.7", "ข้อมูลตัวอย่างเป็นของเล่นหลากชนิด (ตุ๊กตา ตุ๊กตาหมี หุ่นยนต์ ฟิกเกอร์ ตัวต่อ เครื่องบิน) · มีรูปวาดตุ๊กตาและตุ๊กตาหมี · ใส่มูลค่าประเมินให้ข้อมูลตัวอย่าง"],
  ["2.6", "ข้อความใต้ชื่อแอปเปลี่ยนเป็น \"สร้างด้วยความรักภรรยา ❤\""],
  ["2.5", "แสดงชื่อเล่นแทนอีเมล (ฤกษ์ / โอ๊ต) ทั้งหัวแอปและประวัติ · หัวแอปไม่ล้นจอแคบ"],
  ["2.4", "ข้อความใต้ชื่อแอป: แอปที่สร้างด้วยความรักภรรยา ❤"],
  ["2.3", "หัวแอปใหม่: ไอคอนแอปหน้าชื่อ ToyDex · แสดงชื่อผู้ใช้แบบสั้น · ปุ่ม ? ชิดขวาสุด"],
  ["2.2", "ป้ายเตือนเมื่อแก้ไขข้อมูลตัวอย่าง · ปุ่มรีเซ็ตตัวนับรหัส (เฉพาะตอนยังไม่มีของจริง)"],
  ["2.1", "ข้อมูลตัวอย่างแยกขาด (รหัส EX-, ค่าต่อท้าย \"(ตัวอย่าง)\") · ปุ่มลบตัวอย่างล้างจากฐานข้อมูลถาวร · แสดงรหัสที่จะได้ในฟอร์ม"],
  ["2.0", "รหัสสินค้าตามซีรีส์ (เช่น TF-0001) · ตั้งตัวย่อซีรีส์ · ออกรหัสใหม่ทั้งหมด · รหัสเดิมยังสแกนเจอ · เรียงตามรหัส"],
  ["1.9", "เพิ่มคู่มือการใช้งาน (หน้านี้) ปุ่ม ❓ มุมขวาบน"],
  ["1.8", "ข้อมูลสินค้า: หมวดหมู่ / ซีรีส์ (แฟรนไชส์) / ชื่อ / ยี่ห้อ / เลขรุ่น · ตัดช่องประเภท · ค้นหาด้วยเลขรุ่น · กล่องสรุปซีรีส์"],
  ["1.7", "แถบแจ้งเตือนอัปเดตแอป · เลขเวอร์ชันในหน้าตั้งค่า"],
  ["1.6", "ช่อง สภาพ (มือหนึ่ง/มือสอง) · ตัดช่องซื้อจาก · วันที่ซื้อ/ขายแบบ ปี / ปี+เดือน / วันเต็ม"],
  ["1.5", "กล่องสินค้า: ที่เก็บกล่อง รูปกล่อง QR กล่อง (-B) ฉลากกล่อง · ดูของ+กล่องตามที่เก็บ"],
  ["1.4", "ช่องกล่อง (มี/ไม่มี) และ มือหนึ่ง/มือสอง"],
  ["1.3", "QR สินค้า · ปุ่มสแกน · QR ตู้/ชั้น · หน้าพิมพ์ฉลาก"],
  ["1.0", "เริ่มต้น: เพิ่ม/แก้/ลบ รูป สถานะ ประวัติ ที่เก็บ ค้นหา ตัวกรอง CSV"],
];
function renderHelp(fromLogin) {
  document.querySelectorAll(".bottomnav a").forEach((a) => a.classList.remove("on"));
  view().innerHTML = `
    <div class="card">
      <div class="row" style="margin-bottom:6px"><a href="${fromLogin ? "#" : "#/"}" id="helpBack" style="flex:none">← กลับ</a><span></span></div>
      <h2>❓ คู่มือการใช้งาน ToyDex</h2>
      <div class="muted small">เวอร์ชัน v${APP_VERSION} · แตะหัวข้อเพื่อเปิดอ่าน</div>
    </div>
    ${HELP.map(([t, body], i) => `<details class="card help" ${i === 0 ? "open" : ""}><summary><b>${t}</b></summary><div class="helpbody">${body}</div></details>`).join("")}
    <details class="card help"><summary><b>🆕 มีอะไรใหม่</b></summary><div class="helpbody"><ul>
      ${CHANGELOG.map(([v, t]) => `<li><b>v${v}</b> ${t}</li>`).join("")}</ul></div></details>`;
  if (fromLogin) $("#helpBack").onclick = (e) => { e.preventDefault(); renderLogin(); };
  window.scrollTo(0, 0);
}


// ---------- share links (ลิงก์แชร์ ดูอย่างเดียว) ----------
// config: meta/lists.shares[tok] = {name, cond:{ser:[],…}, fields:{…}, at, n, k} (editors only)
// public copy: pub/{tok} = {f, at, k} + pub/{tok}/c/{i} = {items:{id: summary}} (anyone with the link)
const SH_FIELDS = [["cls", "ซีรีส์ · หมวด · ประเภท"], ["br", "ยี่ห้อ"], ["yr", "ปีที่ออก"], ["hd", "สภาพ"], ["bx", "กล่อง"], ["pr", "ราคาซื้อ"], ["val", "มูลค่าประเมิน"], ["place", "ที่เก็บในบ้าน"], ["wish", "Wish list"], ["sold", "ของที่ขายแล้ว"]];
const SH_COND = [["ser", "ซีรีส์", "series"], ["cat", "หมวด", "categories"], ["ln", "ประเภท", "lines"], ["br", "ยี่ห้อ", "brands"], ["hd", "สภาพ", HAND], ["bx", "กล่อง", BOX]];
const shUrl = (t) => `${baseUrl()}#/v/${t}`;
const shDate = (ms) => (ms ? new Date(ms).toLocaleDateString("th-TH-u-ca-gregory", { day: "numeric", month: "short", year: "numeric" }) : "-");
const shToken = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (x) => "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"[x % 56]).join("");
function shMatch(c) {
  const F = c.fields || {}, C = c.cond || {};
  return [...S.items.values()].filter((s) => (s.st === "owned" || (s.st === "wish" && F.wish) || (s.st === "sold" && F.sold)) && !s.dm &&
    SH_COND.every(([k]) => !(C[k] || []).length || C[k].includes(s[k])));
}
function shStale(c) {
  const m = shMatch(c), ch = m.filter((s) => (s.u || 0) > (c.at || 0)), gone = Math.max(0, (c.n || 0) - m.length);
  return { ch, gone, N: ch.length + gone };
}
function shSum(s, F) {
  const o = { c: s.c || "", n: s.n || "", st: s.st, seq: s.seq || 0 };
  if (s.pv) o.pv = s.pv;
  if ((s.q || 1) > 1) o.q = s.q;
  if (F.cls) for (const k of ["ser", "cat", "ln"]) if (s[k]) o[k] = s[k];
  for (const k of ["br", "yr", "hd", "bx", "pr", "val"]) if (F[k] && s[k] != null && s[k] !== "") o[k] = s[k];
  if (F.place && s.st === "owned" && s.pl) o.plt = placeLabel(s.pl, s.ps, false);
  return o;
}
async function shPublish(tok, c) {
  const m = shMatch(c), CH = 800, k = Math.max(1, Math.ceil(m.length / CH)), at = Date.now(), b = writeBatch(db);
  for (let i = 0; i < k; i++) b.set(doc(db, "pub", tok, "c", String(i)), { items: Object.fromEntries(m.slice(i * CH, (i + 1) * CH).map((s) => [s.id, shSum(s, c.fields)])) });
  for (let i = k; i < (c.k || 0); i++) b.delete(doc(db, "pub", tok, "c", String(i)));
  b.set(doc(db, "pub", tok), { f: c.fields, at, k });
  b.set(doc(db, "meta", "lists"), { shares: { [tok]: { name: c.name, cond: c.cond, fields: c.fields, at, k, n: m.length } } }, { merge: true });
  await b.commit();
  return m.length;
}
async function shDelete(tok) {
  const c = (S.lists.shares || {})[tok] || {}, b = writeBatch(db);
  for (let i = 0; i < (c.k || 1); i++) b.delete(doc(db, "pub", tok, "c", String(i)));
  b.delete(doc(db, "pub", tok));
  b.set(doc(db, "meta", "lists"), { shares: { [tok]: deleteField() } }, { merge: true });
  await b.commit();
}
async function shCopy(tok) {
  const u = shUrl(tok);
  try { await navigator.clipboard.writeText(u); toast("คัดลอกลิงก์แล้ว วางใน LINE ได้เลย"); }
  catch { prompt("คัดลอกลิงก์นี้", u); }
}
function drawShareRows() {
  const el = $("#shRows"); if (!el) return;
  const sh = Object.entries(S.lists.shares || {}).sort((a, b) => (a[1].name || "").localeCompare(b[1].name || "", "th"));
  if (!sh.length) { el.innerHTML = `<div class="muted small">ยังไม่มีลิงก์ · สร้างลิงก์แล้วส่งให้เพื่อนทาง LINE เพื่อนเปิดดูได้โดยไม่ต้องล็อกอิน และแก้อะไรไม่ได้</div>`; return; }
  el.innerHTML = sh.map(([t, c]) => {
    const st = shStale(c);
    return `<div class="shrow">
      <div><b>🔗 ${esc(c.name)}</b></div>
      <div class="small" style="margin-top:2px">${st.N ? `🟠 มีของใหม่/แก้ไข ${st.N} ชิ้น ยังไม่ขึ้นลิงก์ · <a href="#" data-shsee="${t}">ดูว่าชิ้นไหน</a>` : "🟢 ตรงกับในแอปแล้ว"}</div>
      <div class="hidden small shsee" id="see_${t}">${st.ch.map((s) => `<div>· ${esc(s.c)} ${esc(s.n)}</div>`).join("")}${st.gone ? `<div>· อีก ${st.gone} ชิ้นถูกลบ ขาย หรือย้ายออกจากกลุ่ม</div>` : ""}</div>
      <div class="muted small">ในลิงก์ ${c.n || 0} ชิ้น · อัปเดตล่าสุด ${shDate(c.at)}</div>
      <div class="row wrap" style="margin-top:6px">
        ${st.N ? `<button class="btn pri" data-shup="${t}">อัปเดตเลย</button>` : ""}
        <button class="btn" data-shcp="${t}">📋 คัดลอกลิงก์</button>
        <a class="btn" href="#/share/${t}">แก้</a>
        <button class="btn danger" data-shdel="${t}">ลบ</button>
      </div></div>`;
  }).join("");
  el.querySelectorAll("[data-shsee]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); $("#see_" + a.dataset.shsee).classList.toggle("hidden"); }));
  el.querySelectorAll("[data-shcp]").forEach((b) => (b.onclick = () => shCopy(b.dataset.shcp)));
  el.querySelectorAll("[data-shup]").forEach((b) => (b.onclick = async () => {
    b.disabled = true; S._secOpen = "shares";
    try { const n = await shPublish(b.dataset.shup, S.lists.shares[b.dataset.shup]); toast(`อัปเดตแล้ว · ${n} ชิ้น`); } catch (e) { b.disabled = false; toast("อัปเดตไม่สำเร็จ: " + (e.code || e.message)); }
  }));
  el.querySelectorAll("[data-shdel]").forEach((b) => (b.onclick = async () => {
    const t = b.dataset.shdel;
    if (!confirm(`ลบลิงก์ "${S.lists.shares[t].name}"?\nเพื่อนที่มีลิงก์นี้จะเปิดไม่ได้ทันที (ข้อมูลของเล่นไม่หาย)`)) return;
    S._secOpen = "shares";
    try { await shDelete(t); toast("ลบลิงก์แล้ว"); } catch (e) { toast("ลบไม่สำเร็จ: " + (e.code || e.message)); }
  }));
}
function renderShareForm(tok) {
  const old = tok !== "new" ? (S.lists.shares || {})[tok] : null;
  if (tok !== "new" && !old) { location.replace("#/settings"); return; }
  const c = old ? JSON.parse(JSON.stringify(old)) : { name: "", cond: {}, fields: { cls: true, br: true, yr: true } };
  SH_COND.forEach(([k]) => (c.cond[k] = c.cond[k] || []));
  SH_FIELDS.forEach(([k]) => (c.fields[k] = !!c.fields[k]));
  const vals = (src) => (typeof src === "string" ? (S.lists[src] || []).map((v) => [v, v]) : Object.entries(src));
  const chip = (attr, k, v, t, on) => `<button type="button" class="chip ${on ? "on" : ""}" ${attr}="${k}" data-v="${esc(v)}">${esc(t)}</button>`;
  view().innerHTML = `
    <div class="card shform">
      <a href="#/settings">← กลับ</a>
      <h2>${old ? "แก้ลิงก์" : "สร้างลิงก์ใหม่"}</h2>
      <label>ชื่อลิงก์ <span class="muted">(ไว้จำเองว่าส่งให้ใคร เพื่อนไม่เห็น)</span></label>
      <input id="shName" value="${esc(c.name)}" placeholder="เช่น ก๊วน Playmobil">
      <h3>ของกลุ่มไหน</h3>
      <p class="muted small">ไม่เลือก = เอาทั้งหมด · เลือกได้หลายค่า</p>
      ${SH_COND.map(([k, t, src]) => { const v = vals(src); return v.length ? `<div class="small" style="margin-top:8px"><b>${t}</b></div><div class="shchips">${v.map(([val, lab]) => chip("data-ck", k, val, lab, c.cond[k].includes(val))).join("")}</div>` : ""; }).join("")}
      <h3>ให้เพื่อนเห็นอะไร</h3>
      <p class="muted small">รูป ชื่อ และรหัส โชว์เสมอ · ของที่มีในคลังโชว์เสมอ</p>
      <div class="shchips">${SH_FIELDS.map(([k, t]) => chip("data-fk", k, "1", t, c.fields[k])).join("")}</div>
      <div class="banner" id="shCnt" style="margin-top:12px"></div>
      <div class="row" style="margin-top:10px"><a class="btn" href="#/settings">ยกเลิก</a><button class="btn pri" id="shSave">บันทึกและอัปเดตลิงก์</button></div>
    </div>`;
  const cnt = () => ($("#shCnt").textContent = `ลิงก์นี้จะมีของ ${shMatch(c).length} ชิ้น`);
  view().querySelectorAll("[data-ck]").forEach((b) => (b.onclick = () => {
    const a = c.cond[b.dataset.ck], v = b.dataset.v, i = a.indexOf(v);
    if (i < 0) a.push(v); else a.splice(i, 1);
    b.classList.toggle("on", i < 0); cnt();
  }));
  view().querySelectorAll("[data-fk]").forEach((b) => (b.onclick = () => { const k = b.dataset.fk; c.fields[k] = !c.fields[k]; b.classList.toggle("on", c.fields[k]); cnt(); }));
  cnt();
  $("#shSave").onclick = async () => {
    c.name = $("#shName").value.trim();
    if (!c.name) { toast("ตั้งชื่อลิงก์ก่อน"); $("#shName").focus(); return; }
    const t = old ? tok : shToken(), btn = $("#shSave"); btn.disabled = true; btn.textContent = "กำลังบันทึก…";
    try {
      const n = await shPublish(t, c);
      S._secOpen = "shares";
      if (!old) { try { await navigator.clipboard.writeText(shUrl(t)); toast(`สร้างลิงก์แล้ว (${n} ชิ้น) · คัดลอกลิงก์ให้แล้ว`); } catch { toast(`สร้างลิงก์แล้ว (${n} ชิ้น)`); } }
      else toast(`บันทึกแล้ว · ${n} ชิ้น`);
      location.hash = "#/settings";
    } catch (e) { btn.disabled = false; btn.textContent = "บันทึกและอัปเดตลิงก์"; toast("บันทึกไม่สำเร็จ: " + (e.code || e.message)); }
  };
}

// viewer (friend opens #/v/TOKEN) — no login, read-only copy
async function startViewer() {
  const tok = (location.hash.split("/")[2] || "").split(/[?#]/)[0];
  V.tok = tok;
  document.body.classList.add("viewer");
  $(".brand").setAttribute("href", "#/v/" + tok);
  $("#nav").classList.add("hidden"); $("#who").textContent = "";
  view().innerHTML = `<div class="center muted">กำลังโหลด…</div>`;
  try {
    const p = (await getDoc(doc(db, "pub", tok))).data();
    if (!p) throw new Error("gone");
    V.f = p.f || {};
    const m = new Map();
    for (let i = 0; i < (p.k || 1); i++) {
      const d = (await getDoc(doc(db, "pub", tok, "c", String(i)))).data();
      for (const [id, s] of Object.entries(d?.items || {})) m.set(id, { id, ...s });
    }
    S.items = m; S.ready = true;
    for (const [lk, key] of [["series", "ser"], ["categories", "cat"], ["lines", "ln"], ["brands", "br"]])
      S.lists[lk] = [...new Set([...m.values()].map((s) => s[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b, "th"));
    viewerRoute();
  } catch (e) {
    view().innerHTML = `<div class="center">ลิงก์นี้เปิดไม่ได้<br><span class="muted small">อาจถูกยกเลิกแล้ว ลองขอลิงก์ใหม่จากเจ้าของ</span></div>`;
  }
}
function viewerRoute() {
  if (!S.ready) return;
  const p = (location.hash || "").split("/");
  window.scrollTo(0, 0);
  if (p[3] === "i" && p[4]) renderViewerItem(p[4]); else renderList();
}
async function renderViewerItem(id) {
  const s = S.items.get(id);
  if (!s) { location.replace("#/v/" + V.tok); return; }
  view().innerHTML = `<div class="center muted">กำลังโหลด…</div>`;
  let photo = null;
  if (s.pv) { try { photo = (await getDoc(doc(db, "photos", id))).data()?.d; } catch { } }
  const row = (k, v) => (v == null || v === "" ? "" : `<dt>${k}</dt><dd>${v}</dd>`);
  view().innerHTML = `
    <div class="card">
      <div class="row" style="margin-bottom:10px"><a href="#/v/${V.tok}" style="flex:none">← กลับ</a><span></span>
        <span class="badge ${s.st}" style="flex:none">${STATUS[s.st] || ""}</span></div>
      ${photo ? `<img class="detail-photo" src="${photo}" alt="">` : `<div class="detail-photo" style="display:grid;place-items:center;font-size:64px">🧸</div>`}
      <div class="muted small" style="margin-top:12px;font-weight:700">${esc(s.c)}</div>
      <h2 style="margin-top:2px">${esc(s.n)}</h2>
      <dl class="kv">
        ${row("ซีรีส์", esc(s.ser))}${row("หมวดหมู่", esc(s.cat))}${row("ประเภท", esc(s.ln))}${(s.q || 1) > 1 ? row("จำนวน", `${s.q} ชิ้น`) : ""}
        ${row("ยี่ห้อ", esc(s.br))}${row("ปีที่ออก", esc(s.yr))}
        ${row("กล่อง", BOX[s.bx] || "")}${row("สภาพ", HAND[s.hd] || "")}
        ${row("ที่เก็บ", esc(s.plt))}
        ${row(s.st === "wish" ? "ราคาที่ตั้งใจ" : "ราคาซื้อ", s.pr != null ? money(s.pr) : "")}
        ${row("มูลค่าประเมิน", s.val != null ? money(s.val) : "")}
      </dl>
    </div>`;
}
