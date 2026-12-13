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

const APP_VERSION = "3.3";
const EDITORS = ["rerk.th@gmail.com", "sasiporn.yanil@gmail.com"];
const CHUNK_SIZE = 1500;
const STATUS = { owned: "มีในคลัง", wish: "Wish list", sold: "ขายแล้ว" };
const BOX = { yes: "มีกล่อง", no: "ไม่มีกล่อง" };
const HAND = { new: "มือหนึ่ง", used: "มือสอง" };
const LIST_KEYS = {
  categories: "หมวดหมู่", series: "ซีรีส์", brands: "ยี่ห้อ",
  rooms: "ห้อง/โซน", cabinets: "ตู้", shelves: "ชั้น"
};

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
  lists: { categories: [], types: [], brands: [], series: [], rooms: [], cabinets: [], shelves: [], seriesTotal: {}, prefix: "OT" },
  items: new Map(),           // id -> summary
  ready: false,
  f: { q: "", status: "all", cat: "", br: "", ser: "", rm: "", cb: "", sh: "", bx: "", hd: "", sort: "new" },
  unsub: [],
};
const thumbCache = new Map(); // id -> {v, d}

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
    S.lists.locCodes = d.locCodes || {}; S.lists.locNext = d.locNext || 1;
    if (S.ready && onListOrSettings()) route();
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
  if (S.user && S.ready) route();
  else if (!S.user && (location.hash || "").startsWith("#/help")) renderHelp(true);
});
function route() {
  const h = location.hash || "#/";
  const [, p1, p2] = h.split("/");
  document.querySelectorAll(".bottomnav a").forEach((a) => a.classList.remove("on"));
  const on = (t) => document.querySelector(`.bottomnav a[data-tab=${t}]`)?.classList.add("on");
  window.scrollTo(0, 0);
  stopScan();
  if ((p1 === "c" || p1 === "b") && p2) { let code = decodeURIComponent(p2).toUpperCase(); let isBox = p1 === "b" || /-B$/.test(code); if (/-B$/.test(code)) code = code.slice(0, -2);
    const it = [...S.items.values()].find((x) => (x.c || "").toUpperCase() === code) || [...S.items.values()].find((x) => (x.oc || []).includes(code));
    if (it) location.replace("#/item/" + it.id + (isBox ? "/box" : "")); else view().innerHTML = `<div class="center">ไม่พบรหัส ${esc(code)}<br><a href="#/">กลับหน้ารายการ</a></div>`; return; }
  if (p1 === "l" && p2) { const code = decodeURIComponent(p2).toUpperCase(); const key = Object.keys(S.lists.locCodes || {}).find((k) => S.lists.locCodes[k] === code);
    if (!key) { view().innerHTML = `<div class="center">ไม่พบที่เก็บรหัส ${esc(code)}<br><a href="#/">กลับหน้ารายการ</a></div>`; return; }
    const [r, c, sh] = key.split("|"); Object.assign(S.f, { q: "", status: "all", cat: "", br: "", ser: "", bx: "", hd: "", rm: r, cb: c, sh });
    S._showF = true; location.replace("#/"); return; }
  if (p1 === "loc") { const parts = h.split("/").slice(2).map((x) => { const d = decodeURIComponent(x || ""); return d === "-" ? "" : d; });
    Object.assign(S.f, { q: "", status: "all", cat: "", br: "", ser: "", bx: "", hd: "", rm: parts[0] || "", cb: parts[1] || "", sh: parts[2] || "" });
    S._showF = true; location.replace("#/"); return; }
  if (p1 === "scan") { on("scan"); renderScan(); return; }
  if (p1 === "help") { renderHelp(); return; }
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
    for (const k of ["cat", "br", "ser"]) if (f[k] && s[k] !== f[k]) return false;
    if ((f.rm || f.cb || f.sh) && !itemAt(s) && !boxAt(s)) return false;
    for (const k of ["bx", "hd"]) if (f[k] && (f[k] === "none" ? !!s[k] : s[k] !== f[k])) return false;
    if (q) {
      const hay = [s.c, s.n, s.br, s.ser, s.cat, s.mn, s.yr].join(" ").toLowerCase();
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

function opts(key, sel, label) {
  return `<select data-f="${key}"><option value="">${label}: ทั้งหมด</option>` +
    (S.lists[{ cat: "categories", br: "brands", ser: "series", rm: "rooms", cb: "cabinets", sh: "shelves" }[key]] || [])
      .map((v) => `<option ${v === sel ? "selected" : ""}>${esc(v)}</option>`).join("") + `</select>`;
}

function renderList(keepScroll) {
  if (!S.ready) return;
  const f = S.f;
  const counts = { all: S.items.size, owned: 0, wish: 0, sold: 0 };
  S.items.forEach((s) => counts[s.st]++);
  const y = window.scrollY;
  view().innerHTML = `
    <div class="search">
      <input id="q" type="search" placeholder="🔍 ค้นหา รหัส ชื่อ ยี่ห้อ ซีรีส์…" value="${esc(f.q)}">
      <div class="chips">
        ${["all", "owned", "wish", "sold"].map((k) => `<button class="chip ${f.status === k ? "on" : ""}" data-st="${k}">${k === "all" ? "ทั้งหมด" : STATUS[k]} ${counts[k]}</button>`).join("")}
        <button class="chip" id="more">ตัวกรอง ▾</button>
      </div>
      <div class="filters ${S._showF ? "" : "hidden"}" id="filters">
        ${opts("cat", f.cat, "หมวด")}${opts("ser", f.ser, "ซีรีส์")}
        ${opts("br", f.br, "ยี่ห้อ")}
        ${opts("rm", f.rm, "ห้อง")}${opts("cb", f.cb, "ตู้")}
        ${opts("sh", f.sh, "ชั้น")}
        <select data-f="bx"><option value="">กล่อง: ทั้งหมด</option>${[...Object.entries(BOX), ["none", "ไม่ระบุ"]].map(([v, t]) => `<option value="${v}" ${f.bx === v ? "selected" : ""}>${t}</option>`).join("")}</select>
        <select data-f="hd"><option value="">สภาพ: ทั้งหมด</option>${[...Object.entries(HAND), ["none", "ไม่ระบุ"]].map(([v, t]) => `<option value="${v}" ${f.hd === v ? "selected" : ""}>${t}</option>`).join("")}</select>
        <select data-f="sort">
          ${[["new", "ล่าสุด"], ["code", "รหัส"], ["name", "ชื่อ"], ["year", "ปีที่ออก"], ["price", "ราคา"]]
            .map(([v, t]) => `<option value="${v}" ${f.sort === v ? "selected" : ""}>เรียง: ${t}</option>`).join("")}
        </select>
      </div>
    </div>
    ${f.rm || f.cb || f.sh ? `<div class="banner"><span>📍 ${esc([f.rm, f.cb, f.sh].filter(Boolean).join(" / "))}</span><button class="btn" style="flex:none;padding:6px 10px" id="clrLoc">ล้าง</button></div>` : ""}
    <div id="seriesBox"></div>
    <div class="stats" id="stats"></div>
    <div class="grid" id="grid"></div>`;
  $("#q").oninput = (e) => { f.q = e.target.value; drawGrid(); };
  view().querySelectorAll("[data-st]").forEach((b) => (b.onclick = () => { f.status = b.dataset.st; renderList(); }));
  $("#clrLoc") && ($("#clrLoc").onclick = () => { f.rm = f.cb = f.sh = ""; renderList(); });
  $("#more").onclick = () => { S._showF = !S._showF; $("#filters").classList.toggle("hidden"); };
  view().querySelectorAll("select[data-f]").forEach((s) => (s.onchange = () => { f[s.dataset.f] = s.value; drawGrid(); }));
  drawGrid();
  if (keepScroll) window.scrollTo(0, y);
}

const itemAt = (s, f = S.f) => (!f.rm || s.rm === f.rm) && (!f.cb || s.cb === f.cb) && (!f.sh || s.sh === f.sh);
const boxAt = (s, f = S.f) => s.bx === "yes" && s.bw === 0 && (!f.rm || s.brm === f.rm) && (!f.cb || s.bcb === f.cb) && (!f.sh || s.bsh === f.sh);
const boxLoc = (s) => (s.bw === 0 ? [s.brm, s.bcb, s.bsh].filter(Boolean).join(" / ") || "ยังไม่ระบุที่เก็บกล่อง" : "อยู่คู่กับตัวสินค้า");
function boxTag(s) {
  if (s.bx === "yes") return `<span class="tag">${s.bw === 0 ? "📦↗" : "📦"}</span>`;
  if (s.bx === "no") return `<span class="tag">ไม่มีกล่อง</span>`;
  return "";
}
function tileHtml(s) {
  return `
    <a class="tile" href="#/item/${s.id}">
      <span class="badge ${s.st}">${STATUS[s.st]}</span>
      ${s.bx || s.hd ? `<span class="tags">${boxTag(s)}${s.hd === "used" ? `<span class="tag">มือ2</span>` : s.hd === "new" ? `<span class="tag">มือ1</span>` : ""}</span>` : ""}
      <div class="ph" data-thumb="${s.id}" data-v="${s.pv || 0}">${s.pv ? "" : "🧸"}</div>
      <div class="meta">
        <div class="code">${esc(s.c)}</div>
        <div class="name">${esc(s.n)}</div>
        <div class="sub">${esc([s.br, s.yr].filter(Boolean).join(" · ") || "-")}</div>
        <div class="sub">${s.st === "owned" ? "📍 " + esc([s.rm, s.cb, s.sh].filter(Boolean).join(" / ") || "ยังไม่ระบุที่เก็บ") : money(s.st === "sold" ? s.sp : s.pr)}</div>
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
        <div class="sub">ตัวสินค้าอยู่: ${esc([s.rm, s.cb, s.sh].filter(Boolean).join(" / ") || STATUS[s.st])}</div>
      </div>
    </a>`;
}
function drawGrid() {
  const arr = filtered();
  const f = S.f;
  // series checklist
  const sb = $("#seriesBox");
  if (f.ser) {
    const all = [...S.items.values()].filter((s) => s.ser === f.ser);
    const ownL = all.filter((s) => s.st === "owned"), wish = all.filter((s) => s.st === "wish").length, sold = all.filter((s) => s.st === "sold").length;
    const v = ownL.reduce((t, s) => t + (s.val ?? s.pr ?? 0), 0);
    sb.innerHTML = `<div class="card"><b>${esc(f.ser)}</b>
      <div class="small" style="margin-top:6px">มีแล้ว <b>${ownL.length}</b> ตัว · Wish list <b>${wish}</b> · ขายแล้ว <b>${sold}</b> · มูลค่าในคลัง <b>${money(v)}</b></div></div>`;
  } else sb.innerHTML = "";
  const val = arr.filter((s) => s.st === "owned").reduce((t, s) => t + (s.val ?? s.pr ?? 0), 0);
  $("#stats").innerHTML = `<span>${arr.length} ชิ้น</span><span>มูลค่าในคลัง ${money(val)}</span>`;
  const g = $("#grid");
  if (!arr.length) { g.innerHTML = `<div class="center muted" style="grid-column:1/-1">ยังไม่มีของเล่น${S.items.size ? "ที่ตรงเงื่อนไข" : " กด ＋ เพิ่ม ด้านล่างได้เลย"}</div>`; return; }
  if (f.rm || f.cb || f.sh) {
    const items = arr.filter((s) => itemAt(s)), boxes = arr.filter((s) => boxAt(s));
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
  const bLoc = it.boxWith === false ? [it.boxRoom, it.boxCabinet, it.boxShelf].filter(Boolean).join(" / ") || "ยังไม่ระบุ" : "อยู่คู่กับตัวสินค้า";
  const loc = [it.room, it.cabinet, it.shelf].filter(Boolean).join(" / ");
  const profit = it.status === "sold" && it.soldPrice != null && it.price != null ? it.soldPrice - it.price : null;
  const row = (k, v) => (v == null || v === "" ? "" : `<dt>${k}</dt><dd>${v}</dd>`);
  view().innerHTML = `
    <div class="card">
      <div class="row" style="margin-bottom:10px"><a href="#/" style="flex:none">← กลับ</a><span></span>
        <span class="badge ${it.status}" style="flex:none">${STATUS[it.status] || ""}</span></div>
      ${photo ? `<img class="detail-photo" src="${photo}" alt="">` : `<div class="detail-photo" style="display:grid;place-items:center;font-size:64px">🧸</div>`}
      ${hasBox && boxPhoto ? `<a href="#/item/${id}/box" class="small" style="display:block;text-align:center;margin-top:6px">📦 ดูรูปกล่อง ↓</a>` : ""}
      <div class="muted small" style="margin-top:12px;font-weight:700">${esc(it.code)}${(it.oldCodes || []).length ? ` <span style="font-weight:400">(รหัสเดิม ${esc(it.oldCodes.join(", "))})</span>` : ""}</div>
      <h2 style="margin-top:2px">${esc(it.name)}</h2>
      <dl class="kv">
        ${row("หมวดหมู่", esc(it.category))}${row("ซีรีส์", esc(it.series))}
        ${row("ยี่ห้อ", esc(it.brand))}${row("เลขรุ่น", esc(it.model))}${row("ปีที่ออก", esc(it.year))}
        ${row("กล่อง", BOX[it.box] || "ไม่ระบุ")}${row("สภาพ", HAND[it.hand] || "ไม่ระบุ")}
        ${it.status === "owned" ? row("ที่เก็บ", "📍 " + esc(loc || "ยังไม่ระบุ")) : ""}
        ${hasBox && it.status !== "wish" ? row("ที่เก็บกล่อง", "📦 " + esc(bLoc)) : ""}
        ${row(it.status === "wish" ? "ราคาที่ตั้งใจ" : "ราคาซื้อ", it.price != null ? money(it.price) : "")}
        ${row("วันที่ซื้อ", esc(fmtPDate(it.buyDate)))}
        ${row("มูลค่าประเมิน", it.value != null ? money(it.value) : "")}
        ${it.status === "sold" ? row("วันที่ขาย", esc(fmtPDate(it.soldDate))) + row("ราคาขาย", it.soldPrice != null ? money(it.soldPrice) : "") +
          row("ขายให้/ช่องทาง", esc(it.soldTo)) + row("กำไร/ขาดทุน", profit != null ? `<b style="color:${profit >= 0 ? "var(--own)" : "var(--sold)"}">${profit >= 0 ? "+" : ""}${money(profit)}</b>` : "") : ""}
        ${row("หมายเหตุ", esc(it.notes).replace(/\n/g, "<br>"))}
      </dl>
      <div class="row wrap" style="margin-top:14px">
        <a class="btn pri" href="#/edit/${id}">✏️ แก้ไข</a>
        ${it.status === "wish" ? `<button class="btn" id="toOwned">✅ ซื้อแล้ว</button>` : ""}
        ${it.status === "owned" ? `<button class="btn" id="toSold">💰 ขายแล้ว</button>` : ""}
      </div>
    </div>
    ${hasBox ? `<div class="card" id="boxCard">
      <h3 style="margin-top:0">📦 กล่อง · ${esc(it.code)}-B</h3>
      ${boxPhoto ? `<img class="detail-photo" src="${boxPhoto}" alt="">` : `<div class="muted small">ยังไม่มีรูปกล่อง (เพิ่มได้ที่ปุ่มแก้ไข)</div>`}
      <dl class="kv" style="margin-top:10px">
        <dt>ที่เก็บกล่อง</dt><dd>📦 ${esc(bLoc)}</dd>
        <dt>ตัวสินค้าอยู่</dt><dd>📍 ${esc(it.status === "owned" ? loc || "ยังไม่ระบุ" : STATUS[it.status])}</dd>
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
        <div class="small">${S.items.get(id)?.lp ? "✅ พิมพ์ฉลากแล้ว" : "ยังไม่ได้พิมพ์ฉลาก"}</div>
        <a class="btn" style="margin-top:8px" href="#/labels?ids=${id}">🏷️ พิมพ์ฉลาก</a></div>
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

      <label>สถานะ</label>
      <div class="seg" id="seg">
        ${Object.entries(STATUS).map(([k, t]) => `<button type="button" data-s="${k}" class="${k} ${it.status === k ? "on" : ""}">${t}</button>`).join("")}
      </div>

      <div class="row">
        <div><label>กล่อง</label><div class="seg" id="segBox">${Object.entries(BOX).map(([k, t]) => `<button type="button" data-v="${k}" class="pk ${it.box === k ? "on" : ""}">${t}</button>`).join("")}</div></div>
        <div><label>สภาพ</label><div class="seg" id="segHand">${Object.entries(HAND).map(([k, t]) => `<button type="button" data-v="${k}" class="pk ${it.hand === k ? "on" : ""}">${t}</button>`).join("")}</div></div>
      </div>
      <div class="muted small" style="margin-top:4px">กดซ้ำเพื่อยกเลิกการเลือก (ไม่ระบุ)</div>

      <div id="boxSec" class="card" style="background:#f5f6fa;margin-top:10px">
        <b>📦 ข้อมูลกล่อง</b>
        <div class="photo-pick" id="bpp" style="max-width:180px;margin-top:8px">${boxPhoto ? `<img src="${boxPhoto}">` : "ยังไม่มีรูปกล่อง"}</div>
        <div class="row" style="margin-top:8px">
          <label class="btn" style="margin:0">📷 ถ่ายรูปกล่อง<input type="file" accept="image/*" capture="environment" id="bcam" hidden></label>
          <label class="btn" style="margin:0">🖼 เลือกรูป<input type="file" accept="image/*" id="bgal" hidden></label>
        </div>
        <label style="display:flex;align-items:center;gap:8px;color:var(--ink);font-size:15px;margin-top:12px">
          <input type="checkbox" id="boxWith" style="width:22px;height:22px" ${it.boxWith === false ? "" : "checked"}> กล่องอยู่คู่กับตัวสินค้า</label>
        <div id="boxLocBox">
          <div class="row">
            <div><label>ห้อง/โซน (กล่อง)</label><input id="boxRoom" list="dlr" value="${esc(it.boxRoom ?? "")}"></div>
            <div><label>ตู้</label><input id="boxCabinet" list="dlcb" value="${esc(it.boxCabinet ?? "")}"></div>
            <div><label>ชั้น</label><input id="boxShelf" list="dlsh" value="${esc(it.boxShelf ?? "")}"></div>
          </div>
        </div>
      </div>

      <div class="row">
        <div><label>หมวดหมู่</label><input id="category" list="dlc" value="${v("category")}" placeholder="เช่น หุ่นยนต์">${dl("dlc", "categories")}</div>
        <div><label>ซีรีส์</label><input id="series" list="dls" value="${v("series")}" placeholder="เช่น Transformers">${dl("dls", "series")}</div>
      </div>
      <div class="codeprev" id="codePrev"></div>
      <label>ชื่อสินค้า *</label><input id="name" value="${v("name")}" placeholder="เช่น Masterpiece Optimus Prime">
      <div class="row">
        <div><label>ยี่ห้อ</label><input id="brand" list="dlb" value="${v("brand")}" placeholder="เช่น Takara Tomy">${dl("dlb", "brands")}</div>
        <div><label>เลขรุ่น</label><input id="model" value="${v("model")}" placeholder="เช่น MP-44" autocapitalize="characters"></div>
      </div>
      <label>ปีที่ออก</label><input id="year" type="number" inputmode="numeric" value="${v("year")}" placeholder="ค.ศ. เช่น 2019">

      <div id="buyBox">
        <h3 id="priceTitle">การซื้อ</h3>
        <div class="row">
          <div><label id="priceLabel">ราคาซื้อ (บาท)</label><input id="price" type="number" inputmode="decimal" value="${v("price")}"></div>
        </div>
        <div class="ownOnly"><label>วันที่ซื้อ <span class="muted">(ใส่แค่ปี หรือปี+เดือนก็ได้)</span></label>${pdateField("buyDate", it.buyDate)}</div>
      </div>

      <div id="soldBox">
        <h3>การขาย</h3>
        <label>วันที่ขาย <span class="muted">(ใส่แค่ปี หรือปี+เดือนก็ได้)</span></label>${pdateField("soldDate", it.soldDate)}
        <div class="row">
          <div><label>ราคาขาย (บาท)</label><input id="soldPrice" type="number" inputmode="decimal" value="${v("soldPrice")}"></div>
        </div>
        <label>ขายให้ / ช่องทาง</label><input id="soldTo" value="${v("soldTo")}">
      </div>

      <div id="locBox">
        <h3>ที่เก็บ</h3>
        <div class="row">
          <div><label>ห้อง/โซน</label><input id="room" list="dlr" value="${v("room")}">${dl("dlr", "rooms")}</div>
          <div><label>ตู้</label><input id="cabinet" list="dlcb" value="${v("cabinet")}">${dl("dlcb", "cabinets")}</div>
          <div><label>ชั้น</label><input id="shelf" list="dlsh" value="${v("shelf")}">${dl("dlsh", "shelves")}</div>
        </div>
      </div>

      <label>มูลค่าประเมิน (บาท) <span class="muted">ไม่บังคับ</span></label><input id="value" type="number" inputmode="decimal" value="${v("value")}">
      <label>หมายเหตุ</label><textarea id="notes">${v("notes")}</textarea>

      <button class="btn pri block" id="save" style="margin-top:16px">💾 บันทึก</button>
    </div>`;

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
    $("#boxSec").classList.toggle("hidden", box !== "yes");
    $("#boxLocBox").classList.toggle("hidden", $("#boxWith").checked);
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
    const data = {
      name: g("name"), status, box, hand,
      boxWith: box === "yes" ? $("#boxWith").checked : null,
      boxRoom: box === "yes" && !$("#boxWith").checked ? g("boxRoom") : "",
      boxCabinet: box === "yes" && !$("#boxWith").checked ? g("boxCabinet") : "",
      boxShelf: box === "yes" && !$("#boxWith").checked ? g("boxShelf") : "",
      category: g("category"), brand: g("brand"), series: g("series"), model: g("model"),
      year: num(g("year")), price: num(g("price")), value: num(g("value")),
      buyDate: status === "wish" ? "" : readPdate("buyDate"),
      soldDate: status === "sold" ? readPdate("soldDate") : "", soldPrice: status === "sold" ? num(g("soldPrice")) : null, soldTo: status === "sold" ? g("soldTo") : "",
      room: status === "owned" ? g("room") : "", cabinet: status === "owned" ? g("cabinet") : "", shelf: status === "owned" ? g("shelf") : "",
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
    brm: d.boxRoom || null, bcb: d.boxCabinet || null, bsh: d.boxShelf || null, bpv: d.box === "yes" ? bpv || 0 : 0, cat: d.category || null, br: d.brand || null, ser: d.series || null, mn: d.model || null,
    yr: d.year ?? null, pr: d.price ?? null, val: d.value ?? null, sp: d.soldPrice ?? null,
    rm: d.room || null, cb: d.cabinet || null, sh: d.shelf || null, pv: pv || 0, u: Date.now(), dm: d.demo ? 1 : 0,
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
    const bpv = newBoxPhoto && data.box === "yes" ? now : 0;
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
  const bpv = data.box !== "yes" ? 0 : newBoxPhoto ? now : (s.bpv || 0);
  const notes = [];
  if (prevStatus !== data.status) notes.push(`เปลี่ยนสถานะ: ${STATUS[prevStatus]} → ${STATUS[data.status]}`);
  else notes.push("แก้ไขข้อมูล");
  if (newPhoto) notes.push("เปลี่ยนรูป");
  if (newBoxPhoto && data.box === "yes") notes.push("เปลี่ยนรูปกล่อง");
  const ob = [old.boxRoom, old.boxCabinet, old.boxShelf].join("|"), nb = [data.boxRoom, data.boxCabinet, data.boxShelf].join("|");
  if (data.box === "yes" && (ob !== nb || old.boxWith !== data.boxWith)) notes.push("ย้ายกล่อง: " + (data.boxWith === false ? [data.boxRoom, data.boxCabinet, data.boxShelf].filter(Boolean).join(" / ") || "ไม่ระบุ" : "อยู่คู่กับตัวสินค้า"));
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
  b.set(doc(db, "items", id), { ...data, code, oldCodes: oc, buyFrom: deleteField(), updatedAt: now, history: arrayUnion({ at: now, by, note: notes.join(" · ") }) }, { merge: true });
  b.set(doc(db, "index", "c" + (old.ch ?? s.ch ?? 0)), { items: { [id]: summaryOf(data, code, old.seq, old.ch ?? s.ch ?? 0, pv, bpv, oc) } }, { merge: true });
  if (data.box === "yes" && newBoxPhoto) {
    b.set(doc(db, "photos", id + "_b"), { d: newBoxPhoto.full, v: bpv });
    b.set(doc(db, "thumbs", id + "_b"), { d: newBoxPhoto.thumb, v: bpv });
  } else if (data.box !== "yes" && s.bpv) {
    b.delete(doc(db, "photos", id + "_b")); b.delete(doc(db, "thumbs", id + "_b"));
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
  const map = { categories: [d.category], brands: [d.brand], series: [d.series], rooms: [d.room, d.boxRoom], cabinets: [d.cabinet, d.boxCabinet], shelves: [d.shelf, d.boxShelf] };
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
        <div class="muted small" style="margin:8px 0">ลากเพื่อเลื่อน · ถ่างสองนิ้วหรือใช้แถบเพื่อซูม</div>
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
    const clamp = () => {
      const sc = cover() * zoom, w = base.width * sc, h = base.height * sc;
      ox = Math.min(0, Math.max(size - w, ox)); oy = Math.min(0, Math.max(size - h, oy));
    };
    const center = () => { const sc = cover() * zoom; ox = (size - base.width * sc) / 2; oy = (size - base.height * sc) / 2; };
    const draw = () => { clamp(); const sc = cover() * zoom; ctx.fillStyle = "#111"; ctx.fillRect(0, 0, size, size); ctx.drawImage(base, ox, oy, base.width * sc, base.height * sc); };
    center(); draw();

    const setZoom = (z, cx = size / 2, cy = size / 2) => {
      z = Math.max(1, Math.min(4, z));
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
      base = r; zoom = 1; $("#zoom").value = 1; center(); draw();
    };
    const close = (val) => { m.classList.add("hidden"); m.innerHTML = ""; resolve(val); };
    $("#cancel").onclick = () => close(null);
    $("#ok").onclick = () => {
      const out = (px, q) => {
        const c = document.createElement("canvas"); c.width = c.height = px;
        const f = px / size, sc = cover() * zoom * f;
        const x = c.getContext("2d"); x.imageSmoothingQuality = "high";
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
function renderSettings() {
  const L = S.lists;
  const block = (k) => `
    <div class="card listedit">
      <h3 style="margin-top:0">${LIST_KEYS[k]} <span class="muted small">(${L[k].length})</span></h3>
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
      <div class="row" style="margin-top:8px">
        <button class="btn" id="seed">🧪 ใส่ข้อมูลตัวอย่าง</button>
        <button class="btn" id="unseed">🧹 ลบข้อมูลตัวอย่าง</button>
      </div>
      <button class="btn block" id="recode" style="margin-top:8px">🔁 ออกรหัสใหม่ตามซีรีส์ทั้งหมด</button>
      <button class="btn block" id="resetCtr" style="margin-top:8px">♻️ รีเซ็ตตัวนับรหัสให้เริ่ม 0001</button>
      <p class="muted small">ทั้งหมด ${S.items.size} ชิ้น · ตัวย่อซีรีส์ตั้ง/แก้ได้ในหัวข้อ "ซีรีส์" ด้านล่าง</p>
    </div>
    ${Object.keys(LIST_KEYS).map(block).join("")}`;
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
    const used = [...S.items.values()].filter((s) => s[{ categories: "cat", brands: "br", series: "ser", rooms: "rm", cabinets: "cb", shelves: "sh" }[k]] === val).length;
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
  $("#seed").onclick = seedDemo;
  $("#unseed").onclick = unseedDemo;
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
  ["ตุ๊กตาสาวน้อยชุดชมพู", "owned", "ตุ๊กตา", "DL-01", "Funko", "Dolls Collection", 2022, 450, "doll", "#f06595", "#fff0f6", ["ห้องนอน", "ตู้ A", "ชั้น 3"]],
  ["ตุ๊กตาหมีสีน้ำตาล", "owned", "ตุ๊กตา", "BR-01", "Steiff", "Bear Friends", 2020, 890, "bear", "#a0522d", "#fff4e6", ["ห้องนั่งเล่น", "ตู้ B", "ชั้น 2"]],
  ["ตุ๊กตาหมีขาว", "wish", "ตุ๊กตา", "BR-02", "Steiff", "Bear Friends", 2023, 990, "bear", "#f8f9fa", "#e7f5ff", null],
  ["ตุ๊กตาสาวน้อยชุดฟ้า", "sold", "ตุ๊กตา", "DL-02", "Funko", "Dolls Collection", 2021, 450, "doll", "#339af0", "#e7f5ff", null],
  ["Skyline GT-R R34", "owned", "รถเหล็ก", "HW-JDM-01", "Hot Wheels", "JDM Legends", 2023, 120, "car", "#e03131", "#ffe3e3", ["ห้องนอน", "ตู้ A", "ชั้น 1"]],
  ["รถดับเพลิง No.41", "owned", "รถเหล็ก", "No.41", "Tomica", "Tomica Classic", 2020, 199, "car", "#c92a2a", "#fff5f5", ["ห้องนอน", "ตู้ A", "ชั้น 2"]],
  ["หุ่นยนต์ฮีโร่สีน้ำเงิน", "owned", "หุ่นยนต์", "HG-001", "Bandai", "HG Series", 2018, 850, "robot", "#4c6ef5", "#edf2ff", ["ห้องนั่งเล่น", "ตู้ B", "ชั้น 3"]],
  ["หุ่นยนต์นักรบสีแดง", "wish", "หุ่นยนต์", "HG-002", "Bandai", "HG Series", 2020, 900, "robot", "#e03131", "#fff5f5", null],
  ["ฟิกเกอร์นักบินอวกาศ", "owned", "ฟิกเกอร์", "SH-12", "Funko", "Space Heroes", 2021, 590, "figure", "#f8f9fa", "#e3fafc", ["ห้องนั่งเล่น", "ตู้ B", "ชั้น 1"]],
  ["ฟิกเกอร์นักผจญภัย", "sold", "ฟิกเกอร์", "SH-07", "Funko", "Space Heroes", 2020, 590, "figure", "#2f9e44", "#ebfbee", null],
  ["ชุดตัวต่อบ้านในเมือง", "owned", "ตัวต่อ", "60291", "LEGO", "City", 2022, 1290, "blocks", "#e03131", "#fff9db", ["ห้องเก็บของ", "ตู้ C", "ชั้น 1"]],
  ["เครื่องบินโดยสาร 1:400", "owned", "เครื่องบิน", "GJ-400-7", "Gemini Jets", "Airliners", 2019, 1500, "plane", "#1864ab", "#e7f5ff", ["ห้องเก็บของ", "ตู้ C", "ชั้น 2"]],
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
    const X = (v) => (v ? `${v} ${DEMO_TAG}` : "");
    let i = 0;
    for (const [name, status, category, model, brand, series, year, price, kind, col, bg, loc] of DEMO) {
      btn.textContent = `กำลังใส่… ${++i}/${DEMO.length}`;
      const d = {
        name, status, category: X(category), model, brand: X(brand), series: X(series), year, price, value: Math.round(price * 1.25),
        buyDate: status === "wish" ? "" : (i % 3 === 0 ? `${year}` : i % 3 === 1 ? `${year}-0${(i % 9) + 1}` : `${year}-0${(i % 9) + 1}-15`),
        soldDate: status === "sold" ? "2026-11-20" : "", soldPrice: status === "sold" ? Math.round(price * 1.6) : null, soldTo: status === "sold" ? "ขายออนไลน์ (ตัวอย่าง)" : "",
        room: X(loc?.[0]), cabinet: X(loc?.[1]), shelf: X(loc?.[2]),
        notes: "ข้อมูลตัวอย่าง", demo: true,
        box: i % 3 === 0 ? "no" : "yes", hand: status === "sold" || i % 4 === 0 ? "used" : "new",
        boxWith: i % 3 === 0 ? null : i % 2 === 0, boxRoom: i % 3 && i % 2 ? X("ห้องเก็บของ") : "", boxCabinet: i % 3 && i % 2 ? X("ชั้นวางกล่อง") : "", boxShelf: i % 3 && i % 2 ? X("ชั้น " + ((i % 4) + 1)) : "",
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
  if (!confirm(`ลบข้อมูลตัวอย่างออกจากฐานข้อมูลถาวร?\n• ของเล่นตัวอย่าง ${demo.length} ชิ้น พร้อมรูปและรูปกล่อง\n• ค่า "${DEMO_TAG}" ในรายการ หมวด/ซีรีส์/ยี่ห้อ/ที่เก็บ\n• รหัส QR ตู้/ชั้นของตัวอย่าง และตัวนับรหัส EX\nของจริงไม่ถูกแตะ`)) return;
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
    const usedBy = { categories: ["cat"], brands: ["br"], series: ["ser"], types: ["typ"], rooms: ["rm", "brm"], cabinets: ["cb", "bcb"], shelves: ["sh", "bsh"] };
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
    const lc = {};
    for (const key of Object.keys(L.locCodes || {})) {
      const [r, c, sh] = key.split("|");
      const demoLoc = key.includes(DEMO_TAG) || ((r && isDemoVal("rooms", r)) || (c && isDemoVal("cabinets", c)) || (sh && isDemoVal("shelves", sh))) && !real.some((s) => [s.rm || "", s.cb || "", s.sh || ""].join("|") === key || [s.brm || "", s.bcb || "", s.bsh || ""].join("|") === key);
      if (demoLoc) lc[key] = deleteField();
    }
    if (Object.keys(lc).length) upd.locCodes = lc;
    if (Object.keys(upd).length) await setDoc(doc(db, "meta", "lists"), upd, { merge: true });
    const cnt = { p_EX: deleteField() };
    for (const [ser, code] of Object.entries(L.seriesCodes || {})) if (sc[ser] && !real.some((s) => (s.c || "").startsWith(code + "-"))) cnt["p_" + code] = deleteField();
    await setDoc(doc(db, "meta", "counter"), cnt, { merge: true });
    toast("ลบข้อมูลตัวอย่างออกจากฐานข้อมูลแล้ว");
  } catch (e) { toast("ลบไม่สำเร็จ: " + (e.code || e.message), 4000); }
}

function exportCsv() {
  const cols = [["c", "รหัส"], ["n", "ชื่อ"], ["st", "สถานะ"], ["cat", "หมวดหมู่"], ["ser", "ซีรีส์"], ["br", "ยี่ห้อ"], ["mn", "เลขรุ่น"],
    ["yr", "ปีที่ออก"], ["bx", "กล่อง"], ["bloc", "ที่เก็บกล่อง"], ["hd", "สภาพ"], ["pr", "ราคาซื้อ/ตั้งใจ"], ["val", "มูลค่าประเมิน"], ["sp", "ราคาขาย"], ["rm", "ห้อง"], ["cb", "ตู้"], ["sh", "ชั้น"]];
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [...S.items.values()].sort((a, b) => a.seq - b.seq)
    .map((s) => cols.map(([k]) => q(k === "st" ? STATUS[s.st] : k === "bx" ? BOX[s.bx] : k === "bloc" ? (s.bx === "yes" ? boxLoc(s) : "") : k === "hd" ? HAND[s.hd] : s[k])).join(","));
  const csv = "﻿" + cols.map(([, t]) => q(t)).join(",") + "\n" + rows.join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `toydex-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
}


// =================== phase 2: QR / scan / labels ===================
const baseUrl = () => location.origin + location.pathname.replace(/index\.html$/, "");
const itemUrl = (code) => (/-B$/.test(code) ? `${baseUrl()}#/b/${code.slice(0, -2)}` : `${baseUrl()}#/c/${code}`);
const locUrl = (code) => `${baseUrl()}#/l/${code}`;
async function ensureLocCodes(keys) {
  const have = S.lists.locCodes || {}, add = {}; let n = S.lists.locNext || 1;
  for (const k of keys) if (!have[k]) add[k] = "L" + String(n++).padStart(3, "0");
  if (Object.keys(add).length) {
    await setDoc(doc(db, "meta", "lists"), { locCodes: add, locNext: n }, { merge: true });
    S.lists.locCodes = { ...have, ...add }; S.lists.locNext = n;
  }
}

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
  const m = text.match(/#\/(c|b|l|loc)\/.+$/);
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

function locCombos() {
  const set = new Map();
  for (const s of S.items.values()) {
    if (!s.rm && !s.cb && !s.sh) continue;
    const add = (r, c, sh) => { const k = [r, c, sh].join("|"); if (!set.has(k)) set.set(k, { r, c, sh, n: 0 }); set.get(k).n++; };
    add(s.rm || "", s.cb || "", s.sh || "");
    if (s.sh) add(s.rm || "", s.cb || "", "");
  }
  for (const s of S.items.values()) {
    if (!(s.bx === "yes" && s.bw === 0 && (s.brm || s.bcb || s.bsh))) continue;
    const add = (r, c, sh) => { const k = [r, c, sh].join("|"); if (!set.has(k)) set.set(k, { r, c, sh, n: 0 }); set.get(k).n++; };
    add(s.brm || "", s.bcb || "", s.bsh || "");
    if (s.bsh) add(s.brm || "", s.bcb || "", "");
  }
  return [...set.values()].sort((a, b) => [a.r, a.c, a.sh].join("|").localeCompare([b.r, b.c, b.sh].join("|"), "th"));
}

function renderLabels() {
  const qs = new URLSearchParams(location.hash.split("?")[1] || "");
  const L = S._lab || (S._lab = { mode: "items", filter: "unprinted", sel: new Set(), q: "", loc: "" });
  if (qs.get("ids")) { L.mode = "items"; L.filter = "all"; L.sel = new Set(qs.get("ids").split(",")); history.replaceState(null, "", "#/labels"); }
  if (qs.get("box")) { L.mode = "box"; L.filter = "all"; L.sel = new Set(qs.get("box").split(",")); history.replaceState(null, "", "#/labels"); }
  const isBoxMode = () => L.mode === "box";
  const pf = () => (isBoxMode() ? "lpb" : "lp");
  let size = lsGet("toydex.size", [40, 30]);
  const isCustom = !SIZES.some(([w, h]) => w === size[0] && h === size[1]);

  const itemsList = () => {
    let arr = [...S.items.values()].filter((s) => s.st !== "sold" && (!isBoxMode() || s.bx === "yes"));
    if (L.filter === "unprinted") arr = arr.filter((s) => !s[pf()]);
    if (L.loc) arr = arr.filter((s) => (isBoxMode() && s.bw === 0 ? [s.brm || "", s.bcb || "", s.bsh || ""] : [s.rm || "", s.cb || "", s.sh || ""]).join("|").startsWith(L.loc));
    const q = L.q.trim().toLowerCase();
    if (q) arr = arr.filter((s) => [s.c, s.n, s.br, s.ser].join(" ").toLowerCase().includes(q));
    return arr.sort((a, b) => (a.c || "").localeCompare(b.c || ""));
  };
  const labelsFor = () => {
    if (L.mode === "items") return [...L.sel].map((id) => S.items.get(id)).filter(Boolean).map((s) => ({
      key: s.id, url: itemUrl(s.c), title: s.c, sub: s.n, foot: [s.rm, s.cb, s.sh].filter(Boolean).join(" / ") }));
    if (L.mode === "box") return [...L.sel].map((id) => S.items.get(id)).filter(Boolean).map((s) => ({
      key: s.id, url: itemUrl(s.c + "-B"), title: s.c + "-B", sub: "กล่อง " + s.n, foot: s.bw === 0 ? [s.brm, s.bcb, s.bsh].filter(Boolean).join(" / ") : "" }));
    return [...L.sel].map((k) => { const [r, c, sh] = k.split("|"); return {
      key: k, url: locUrl(S.lists.locCodes[k]), title: [c, sh].filter(Boolean).join(" ") || r || "-", sub: (c || sh) ? r : "", foot: "สแกนดูของในที่นี้" }; });
  };

  const draw = () => {
    const list = L.mode !== "loc" ? itemsList() : locCombos();
    view().innerHTML = `
      <div class="card prcard" id="prBar"></div>
      <div class="card">
        <h2>พิมพ์ฉลาก</h2>
        <div class="seg" style="margin-bottom:10px">
          <button class="${L.mode === "items" ? "on owned" : ""}" data-mode="items">ของเล่น</button>
          <button class="${L.mode === "box" ? "on owned" : ""}" data-mode="box">กล่อง</button>
          <button class="${L.mode === "loc" ? "on owned" : ""}" data-mode="loc">ตู้ / ชั้น</button>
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
        ${L.mode !== "loc" ? `
          <input id="lq" type="search" placeholder="🔍 ค้นหา" value="${esc(L.q)}">
          <div class="chips">
            <button class="chip ${L.filter === "unprinted" ? "on" : ""}" data-flt="unprinted">ยังไม่พิมพ์</button>
            <button class="chip ${L.filter === "all" ? "on" : ""}" data-flt="all">ทั้งหมด</button>
          </div>
          <select id="lloc"><option value="">ทุกที่เก็บ</option>${locCombos().map((l) => { const k = [l.r, l.c, l.sh].join("|"); return `<option value="${esc(k)}" ${L.loc === k ? "selected" : ""}>📍 ${esc([l.r, l.c, l.sh].filter(Boolean).join(" / "))}</option>`; }).join("")}</select>` : `<div class="muted small">ฉลากติดหน้าตู้หรือชั้น สแกนแล้วเห็นของทั้งหมดในที่นั้น</div>`}
        <div class="row" style="margin:10px 0 4px"><span class="small muted">${list.length} รายการ · เลือก ${L.sel.size}</span>
          <button class="btn" style="flex:none;padding:6px 10px" id="selAll">เลือกทั้งหมด</button>
          <button class="btn" style="flex:none;padding:6px 10px" id="selNone">ล้าง</button></div>
        <div id="picks">${L.mode !== "loc"
          ? list.map((s) => `<label class="pick"><input type="checkbox" data-k="${s.id}" ${L.sel.has(s.id) ? "checked" : ""}><span class="t"><div><b>${esc(s.c)}${isBoxMode() ? "-B" : ""}</b> ${esc(s.n)}</div><div class="muted small">${isBoxMode() ? "📦 " + esc(boxLoc(s)) : esc([s.rm, s.cb, s.sh].filter(Boolean).join(" / ") || STATUS[s.st])}</div></span>${s[pf()] ? `<span class="ok">✅ พิมพ์แล้ว</span>` : ""}</label>`).join("") || `<div class="muted small" style="padding:8px">ไม่มีรายการ</div>`
          : list.map((l) => { const k = [l.r, l.c, l.sh].join("|"); return `<label class="pick"><input type="checkbox" data-k="${esc(k)}" ${L.sel.has(k) ? "checked" : ""}><span class="t"><div>📍 ${esc([l.r, l.c, l.sh].filter(Boolean).join(" / "))}</div><div class="muted small">${l.n} ชิ้น</div></span></label>`; }).join("") || `<div class="muted small" style="padding:8px">ยังไม่มีของที่ระบุที่เก็บ</div>`}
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
          ${L.mode !== "loc" ? `<button class="btn" id="mark">✅ บันทึกว่าพิมพ์แล้ว</button>` : ""}
        </div>
      </div>`;

    prPaint(size);
    view().querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => { if (L.mode !== b.dataset.mode) { L.mode = b.dataset.mode; L.sel = new Set(); draw(); } }));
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
    view().querySelectorAll("[data-flt]").forEach((b) => (b.onclick = () => { L.filter = b.dataset.flt; draw(); }));
    $("#lloc") && ($("#lloc").onchange = (e) => { L.loc = e.target.value; draw(); });
    view().querySelectorAll("#picks input").forEach((cb) => (cb.onchange = () => { cb.checked ? L.sel.add(cb.dataset.k) : L.sel.delete(cb.dataset.k); draw(); }));
    $("#selAll").onclick = () => { list.forEach((s) => L.sel.add(L.mode !== "loc" ? s.id : [s.r, s.c, s.sh].join("|"))); draw(); };
    $("#selNone").onclick = () => { L.sel.clear(); draw(); };
    if (!L.sel.size) return;
    if (L.mode === "loc" && [...L.sel].some((k) => !(S.lists.locCodes || {})[k])) {
      ensureLocCodes([...L.sel]).then(draw).catch((e) => toast("สร้างรหัสที่เก็บไม่ได้: " + e.code)); return;
    }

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
      if (L.mode !== "loc" && ids.length) {
        try { await markPrinted(ids); ids.forEach((id) => L.sel.delete(id)); } catch (e) { toast("พิมพ์แล้วแต่บันทึกสถานะไม่สำเร็จ: " + e.code, 4000); }
      }
      setTimeout(draw, 300);
    });
    $("#mark") && ($("#mark").onclick = async () => {
      const ids = [...L.sel].filter((id) => S.items.has(id));
      if (!confirm(`บันทึกว่าพิมพ์ฉลากแล้ว ${ids.length} ชิ้น?`)) return;
      try {
        await markPrinted(ids);
        L.sel.clear(); toast("บันทึกแล้ว"); setTimeout(draw, 300);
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
setTimeout(checkUpdate, 3000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkUpdate(); });
setInterval(checkUpdate, 30 * 60 * 1000);


// =================== help ===================
const HELP = [
  ["🚀 เริ่มต้นใช้งาน", `
    <p><b>ล็อกอิน</b> กด "ล็อกอินด้วย Google" ใช้ได้เฉพาะ 2 อีเมลที่ตั้งไว้ (rerk.th@gmail.com และ sasiporn.yanil@gmail.com) อีเมลอื่นเข้าไม่ได้ · มุมขวาบนแสดงชื่อเล่นของคนที่ล็อกอิน (👤 ฤกษ์ / 👤 โอ๊ต) และประวัติแต่ละชิ้นก็บอกชื่อเล่นว่าใครทำ</p>
    <p><b>ติดตั้งเป็นแอป</b> เปิดเว็บใน Chrome → เมนู ⋮ → <i>เพิ่มลงในหน้าจอหลัก</i> / iPhone: Safari → ปุ่มแชร์ → <i>เพิ่มไปยังหน้าจอโฮม</i></p>
    <p><b>เมนูด้านล่าง</b> 📦 รายการ · 📷 สแกน · ＋ เพิ่ม · 🏷️ ฉลาก · ⚙️ ตั้งค่า · ปุ่ม ❓ มุมขวาบนเปิดคู่มือนี้</p>
    <p><b>อัปเดตแอป</b> เมื่อมีเวอร์ชันใหม่จะมีแถบเขียว "🔄 มีเวอร์ชันใหม่" ด้านบน แตะเพื่ออัปเดต · เช็กเองได้ที่ ⚙️ ตั้งค่า → เช็กอัปเดต · ตั้งแต่ v3.3 หน้าแอปดึงจากเซิร์ฟเวอร์ทุกครั้งที่เปิด (ไม่ค้างเวอร์ชันเก่า) · ไม่มีเน็ตก็ยังเปิดหน้าล่าสุดที่เก็บไว้ได้</p>`],
  ["＋ เพิ่ม / แก้ไขของเล่น", `
    <p>กด <b>＋ เพิ่ม</b> แล้วกรอก มีแค่ <b>ชื่อสินค้า</b> ที่บังคับ ช่องอื่นเว้นได้ ระบบตั้ง <b>รหัส</b> ให้อัตโนมัติตามซีรีส์ (ดูหัวข้อ "รหัสสินค้า")</p>
    <ul>
      <li><b>รูป</b> 📷 ถ่ายรูป หรือ 🖼 เลือกรูป → ลากเลื่อน / ถ่างนิ้วซูม / ⟳ หมุน → "ใช้รูปนี้" ระบบย่อรูปให้เอง</li>
      <li><b>สถานะ</b> มีในคลัง · Wish list (อยากได้) · ขายแล้ว</li>
      <li><b>มูลค่าประเมิน</b> ไม่บังคับ แสดงในการ์ดรายการใต้ราคา และในหน้ารายละเอียด</li>
      <li><b>กล่อง</b> มีกล่อง / ไม่มีกล่อง · <b>สภาพ</b> มือหนึ่ง / มือสอง (กดซ้ำ = ไม่ระบุ)</li>
      <li><b>หมวดหมู่</b> ชนิดของเล่น เช่น หุ่นยนต์ · <b>ซีรีส์</b> แฟรนไชส์ เช่น Transformers</li>
      <li><b>ชื่อสินค้า</b> ชื่อเต็มรวมชื่อตัวละคร/คลาส เช่น Masterpiece Optimus Prime</li>
      <li><b>ยี่ห้อ</b> เช่น Takara Tomy · <b>เลขรุ่น</b> รหัสบนกล่อง เช่น MP-44 · <b>ปีที่ออก</b> ค.ศ.</li>
      <li><b>วันที่ซื้อ / วันที่ขาย</b> เลือก ปี → เดือน → วัน หยุดขั้นไหนก็ได้ (ใส่แค่ปี หรือปี+เดือนก็ได้) ปุ่ม "วันนี้" ใส่วันปัจจุบัน</li>
      <li><b>ที่เก็บ</b> ห้อง/โซน · ตู้ · ชั้น (แสดงเฉพาะสถานะมีในคลัง)</li>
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
      <li>เอาเครื่องหมายถูกออก = <b>แยกเก็บ</b> แล้วกรอกห้อง/ตู้/ชั้นของกล่อง</li>
    </ul>
    <p>กล่องมีรหัสของตัวเอง = รหัสสินค้า + <b>-B</b> เช่น OT-0001-B มี QR ของตัวเอง สแกนแล้วเปิดส่วนกล่องและบอกว่าตัวสินค้าอยู่ไหน ย้ายกล่องเมื่อไหร่ระบบบันทึกในประวัติ</p>`],
  ["🔄 สถานะ ซื้อ-ขาย และประวัติ", `
    <ul>
      <li>ของ Wish list → ปุ่ม <b>✅ ซื้อแล้ว</b> เปลี่ยนเป็นมีในคลังและใส่วันที่ซื้อให้</li>
      <li>ของในคลัง → ปุ่ม <b>💰 ขายแล้ว</b> กรอกราคาขาย ระบบคำนวณ <b>กำไร/ขาดทุน</b> ให้</li>
      <li>ทุกการเพิ่ม/แก้/เปลี่ยนสถานะ/ย้ายกล่อง บันทึกใน <b>ประวัติ</b> พร้อมเวลาและผู้ทำ</li>
    </ul>`],
  ["🔍 ค้นหา กรอง และป้ายบนรูป", `
    <p><b>ช่องค้นหา</b> ค้นจากรหัส ชื่อ ยี่ห้อ ซีรีส์ หมวดหมู่ เลขรุ่น และปี</p>
    <p><b>ปุ่มสถานะ</b> ทั้งหมด / มีในคลัง / Wish list / ขายแล้ว (ตัวเลข = จำนวน)</p>
    <p><b>ตัวกรอง ▾</b> หมวด · ซีรีส์ · ยี่ห้อ · ห้อง · ตู้ · ชั้น · กล่อง · สภาพ · เรียงลำดับ</p>
    <p>เลือก <b>ซีรีส์</b> แล้วมีกล่องสรุป: มีแล้วกี่ตัว · Wish list · ขายแล้ว · มูลค่าในคลัง</p>
    <p><b>ป้ายบนรูป</b> 📦 = กล่องอยู่ด้วยกัน · 📦↗ = กล่องแยกเก็บ · ไม่มีกล่อง · มือ1 / มือ2</p>`],
  ["📍 ที่เก็บ (ห้อง / ตู้ / ชั้น)", `
    <p>กรองตามห้อง/ตู้/ชั้น หรือสแกน QR ที่ติดตู้/ชั้น จะเห็น 2 กลุ่ม: <b>🧸 ของเล่นที่นี่</b> และ <b>📦 กล่องที่นี่</b> (กล่องที่แยกเก็บไว้ตรงนั้น) กด "ล้าง" เพื่อยกเลิกตัวกรองที่เก็บ</p>`],
  ["📷 QR และการสแกน", `
    <ul>
      <li>QR มี 3 แบบ: <b>สินค้า</b> (OT-0001) · <b>กล่อง</b> (OT-0001-B) · <b>ตู้/ชั้น</b> (L001…)</li>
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
      <li>เลือกโหมด: <b>ของเล่น</b> / <b>กล่อง</b> / <b>ตู้ / ชั้น</b></li>
      <li>เลือกขนาดฉลาก (มม.) ให้ตรงกับม้วนในเครื่องพิมพ์ หรือ "กำหนดเอง" — ระบบจำค่าไว้</li>
      <li>ติ๊กเลือกรายการ (ตัวกรอง "ยังไม่พิมพ์" ช่วยไม่ให้พิมพ์ซ้ำ) หรือ "เลือกทั้งหมด"</li>
      <li>📤 <b>ส่งไปแอปเครื่องพิมพ์</b> (แชร์รูปเข้าแอปของเครื่องพิมพ์ Bluetooth) · ⬇️ ดาวน์โหลดรูป · 🖨️ พิมพ์แผ่น A4</li>
      <li>พิมพ์เสร็จกด <b>✅ บันทึกว่าพิมพ์แล้ว</b></li>
    </ol>
    <p class="muted">ในแอปเครื่องพิมพ์ให้พิมพ์จาก "รูปภาพ" และตั้งขนาดฉลากให้ตรงกับที่เลือก ไม่ต้องย่อ/ขยายรูป</p>`],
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
      <li><b>ตัวย่อรหัสของที่ไม่ระบุซีรีส์</b> (ค่าเริ่มต้น OT) · ตัวย่อของแต่ละซีรีส์แก้ได้ในหัวข้อ "ซีรีส์"</li>
      <li><b>🔁 ออกรหัสใหม่ตามซีรีส์ทั้งหมด</b> ใช้ครั้งเดียวหรือเมื่ออยากจัดรหัสใหม่ รหัสเดิมยังสแกนเจอ</li>
      <li><b>♻️ รีเซ็ตตัวนับรหัส</b> ให้ทุกซีรีส์และ OT เริ่ม 0001 ใหม่ — กดได้เฉพาะตอนยังไม่มีของจริง (กันรหัสซ้ำ)</li>
      <li><b>Export CSV</b> ดาวน์โหลดข้อมูลทั้งหมดไว้สำรอง / เปิดใน Excel</li>
      <li><b>🧪 ใส่ข้อมูลตัวอย่าง</b> แยกจากของจริงทั้งหมด: รหัส <b>EX-xxxx</b> และทุกค่าต่อท้าย "(ตัวอย่าง)" ไม่ปนกับซีรีส์/รายการจริง</li>
      <li>แก้ไขของตัวอย่าง ฟอร์มจะขึ้นป้าย 📌 เตือน — <b>อย่าแก้ของตัวอย่างให้เป็นของจริง</b> เพราะจะถูกลบไปพร้อมตัวอย่าง ให้เพิ่มใหม่ด้วย ＋ เพิ่ม</li>
      <li><b>🧹 ลบข้อมูลตัวอย่าง</b> ลบออกจากฐานข้อมูลถาวร: ของ รูป ค่า "(ตัวอย่าง)" ในรายการ QR ตู้/ชั้นตัวอย่าง และตัวนับ EX — ของจริงไม่ถูกแตะ</li>
      <li><b>รายการ</b> หมวดหมู่ ซีรีส์ ยี่ห้อ ห้อง ตู้ ชั้น เพิ่ม/ลบได้ (ลบจากรายการไม่ลบข้อมูลของเล่น)</li>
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
