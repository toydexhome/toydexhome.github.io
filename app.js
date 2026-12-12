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

const EDITORS = ["rerk.th@gmail.com", "sasiporn.yanil@gmail.com"];
const CHUNK_SIZE = 1500;
const STATUS = { owned: "มีในคลัง", wish: "Wish list", sold: "ขายแล้ว" };
const LIST_KEYS = {
  categories: "หมวดหมู่", types: "ประเภท", brands: "ยี่ห้อ", series: "ซีรีส์/คอลเลกชัน",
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
  f: { q: "", status: "all", cat: "", typ: "", br: "", ser: "", rm: "", cb: "", sh: "", sort: "new" },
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
const nameOf = (email) => (email || "").split("@")[0];

// ---------- auth ----------
onAuthStateChanged(auth, async (u) => {
  S.unsub.forEach((f) => f()); S.unsub = [];
  if (!u) { S.user = null; renderLogin(); return; }
  if (!EDITORS.includes((u.email || "").toLowerCase())) {
    renderLogin(`บัญชี ${esc(u.email)} ไม่มีสิทธิ์ใช้งาน`);
    await signOut(auth); return;
  }
  S.user = u;
  $("#who").textContent = u.email;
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
    </div>`;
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
window.addEventListener("hashchange", () => S.user && S.ready && route());
function route() {
  const h = location.hash || "#/";
  const [, p1, p2] = h.split("/");
  document.querySelectorAll(".bottomnav a").forEach((a) => a.classList.remove("on"));
  const on = (t) => document.querySelector(`.bottomnav a[data-tab=${t}]`)?.classList.add("on");
  window.scrollTo(0, 0);
  if (p1 === "new") { on("new"); renderForm(null); }
  else if (p1 === "item" && p2) { on("list"); renderDetail(p2); }
  else if (p1 === "edit" && p2) { on("list"); renderForm(p2); }
  else if (p1 === "settings") { on("settings"); renderSettings(); }
  else { on("list"); renderList(); }
}

// ---------- list ----------
function filtered() {
  const f = S.f, q = f.q.trim().toLowerCase();
  let arr = [...S.items.values()].filter((s) => {
    if (f.status !== "all" && s.st !== f.status) return false;
    for (const k of ["cat", "typ", "br", "ser", "rm", "cb", "sh"]) if (f[k] && s[k] !== f[k]) return false;
    if (q) {
      const hay = [s.c, s.n, s.br, s.ser, s.cat, s.typ, s.yr].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const by = {
    new: (a, b) => (b.seq || 0) - (a.seq || 0),
    code: (a, b) => (a.seq || 0) - (b.seq || 0),
    name: (a, b) => (a.n || "").localeCompare(b.n || "", "th"),
    year: (a, b) => (b.yr || 0) - (a.yr || 0),
    price: (a, b) => (b.pr || 0) - (a.pr || 0),
  }[f.sort];
  return arr.sort(by);
}

function opts(key, sel, label) {
  return `<select data-f="${key}"><option value="">${label}: ทั้งหมด</option>` +
    (S.lists[{ cat: "categories", typ: "types", br: "brands", ser: "series", rm: "rooms", cb: "cabinets", sh: "shelves" }[key]] || [])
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
        ${opts("cat", f.cat, "หมวด")}${opts("typ", f.typ, "ประเภท")}
        ${opts("br", f.br, "ยี่ห้อ")}${opts("ser", f.ser, "ซีรีส์")}
        ${opts("rm", f.rm, "ห้อง")}${opts("cb", f.cb, "ตู้")}
        ${opts("sh", f.sh, "ชั้น")}
        <select data-f="sort">
          ${[["new", "ล่าสุด"], ["code", "รหัส"], ["name", "ชื่อ"], ["year", "ปีที่ออก"], ["price", "ราคา"]]
            .map(([v, t]) => `<option value="${v}" ${f.sort === v ? "selected" : ""}>เรียง: ${t}</option>`).join("")}
        </select>
      </div>
    </div>
    <div id="seriesBox"></div>
    <div class="stats" id="stats"></div>
    <div class="grid" id="grid"></div>`;
  $("#q").oninput = (e) => { f.q = e.target.value; drawGrid(); };
  view().querySelectorAll("[data-st]").forEach((b) => (b.onclick = () => { f.status = b.dataset.st; renderList(); }));
  $("#more").onclick = () => { S._showF = !S._showF; $("#filters").classList.toggle("hidden"); };
  view().querySelectorAll("select[data-f]").forEach((s) => (s.onchange = () => { f[s.dataset.f] = s.value; drawGrid(); }));
  drawGrid();
  if (keepScroll) window.scrollTo(0, y);
}

function drawGrid() {
  const arr = filtered();
  const f = S.f;
  // series checklist
  const sb = $("#seriesBox");
  if (f.ser) {
    const all = [...S.items.values()].filter((s) => s.ser === f.ser);
    const own = all.filter((s) => s.st === "owned").length, wish = all.filter((s) => s.st === "wish").length;
    const total = S.lists.seriesTotal[f.ser] || 0;
    sb.innerHTML = `<div class="card"><b>${esc(f.ser)}</b>
      <div class="progress"><div style="width:${total ? Math.min(100, (own / total) * 100) : 0}%"></div></div>
      <div class="small">มีแล้ว <b>${own}</b>${total ? ` / ${total} · ขาดอีก ${Math.max(0, total - own)}` : ""} · Wish list ${wish}
      ${total ? "" : `<br><span class="muted">ตั้งจำนวนทั้งหมดของซีรีส์ได้ในหน้าตั้งค่า</span>`}</div></div>`;
  } else sb.innerHTML = "";
  const val = arr.filter((s) => s.st === "owned").reduce((t, s) => t + (s.val ?? s.pr ?? 0), 0);
  $("#stats").innerHTML = `<span>${arr.length} ชิ้น</span><span>มูลค่าในคลัง ${money(val)}</span>`;
  const g = $("#grid");
  if (!arr.length) { g.innerHTML = `<div class="center muted" style="grid-column:1/-1">ยังไม่มีของเล่น${S.items.size ? "ที่ตรงเงื่อนไข" : " กด ＋ เพิ่ม ด้านล่างได้เลย"}</div>`; return; }
  g.innerHTML = arr.map((s) => `
    <a class="tile" href="#/item/${s.id}">
      <span class="badge ${s.st}">${STATUS[s.st]}</span>
      <div class="ph" data-thumb="${s.id}" data-v="${s.pv || 0}">${s.pv ? "" : "🧸"}</div>
      <div class="meta">
        <div class="code">${esc(s.c)}</div>
        <div class="name">${esc(s.n)}</div>
        <div class="sub">${esc([s.br, s.yr].filter(Boolean).join(" · ") || "-")}</div>
        <div class="sub">${s.st === "owned" ? "📍 " + esc([s.rm, s.cb, s.sh].filter(Boolean).join(" / ") || "ยังไม่ระบุที่เก็บ") : money(s.st === "sold" ? s.sp : s.pr)}</div>
      </div>
    </a>`).join("");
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
async function renderDetail(id) {
  const s = S.items.get(id);
  if (!s) { view().innerHTML = `<div class="center">ไม่พบรายการนี้ <br><a href="#/">กลับหน้ารายการ</a></div>`; return; }
  view().innerHTML = `<div class="center muted">กำลังโหลด…</div>`;
  let it = {};
  try { it = (await getDoc(doc(db, "items", id))).data() || {}; } catch (e) { toast("โหลดไม่ได้: " + e.code); }
  let photo = null;
  if (s.pv) { try { photo = (await getDoc(doc(db, "photos", id))).data()?.d; } catch { } }
  const loc = [it.room, it.cabinet, it.shelf].filter(Boolean).join(" / ");
  const profit = it.status === "sold" && it.soldPrice != null && it.price != null ? it.soldPrice - it.price : null;
  const row = (k, v) => (v == null || v === "" ? "" : `<dt>${k}</dt><dd>${v}</dd>`);
  view().innerHTML = `
    <div class="card">
      <div class="row" style="margin-bottom:10px"><a href="#/" style="flex:none">← กลับ</a><span></span>
        <span class="badge ${it.status}" style="flex:none">${STATUS[it.status] || ""}</span></div>
      ${photo ? `<img class="detail-photo" src="${photo}" alt="">` : `<div class="detail-photo" style="display:grid;place-items:center;font-size:64px">🧸</div>`}
      <div class="muted small" style="margin-top:12px;font-weight:700">${esc(it.code)}</div>
      <h2 style="margin-top:2px">${esc(it.name)}</h2>
      <dl class="kv">
        ${row("หมวดหมู่", esc(it.category))}${row("ประเภท", esc(it.type))}${row("ยี่ห้อ", esc(it.brand))}
        ${row("ซีรีส์", esc(it.series))}${row("ปีที่ออก", esc(it.year))}
        ${it.status === "owned" ? row("ที่เก็บ", "📍 " + esc(loc || "ยังไม่ระบุ")) : ""}
        ${row(it.status === "wish" ? "ราคาที่ตั้งใจ" : "ราคาซื้อ", it.price != null ? money(it.price) : "")}
        ${row("วันที่ซื้อ", esc(it.buyDate))}${row("ซื้อจาก", esc(it.buyFrom))}
        ${row("มูลค่าประเมิน", it.value != null ? money(it.value) : "")}
        ${it.status === "sold" ? row("วันที่ขาย", esc(it.soldDate)) + row("ราคาขาย", it.soldPrice != null ? money(it.soldPrice) : "") +
          row("ขายให้/ช่องทาง", esc(it.soldTo)) + row("กำไร/ขาดทุน", profit != null ? `<b style="color:${profit >= 0 ? "var(--own)" : "var(--sold)"}">${profit >= 0 ? "+" : ""}${money(profit)}</b>` : "") : ""}
        ${row("หมายเหตุ", esc(it.notes).replace(/\n/g, "<br>"))}
      </dl>
      <div class="row wrap" style="margin-top:14px">
        <a class="btn pri" href="#/edit/${id}">✏️ แก้ไข</a>
        ${it.status === "wish" ? `<button class="btn" id="toOwned">✅ ซื้อแล้ว</button>` : ""}
        ${it.status === "owned" ? `<button class="btn" id="toSold">💰 ขายแล้ว</button>` : ""}
      </div>
    </div>
    <div class="card">
      <h3 style="margin-top:0">ประวัติ</h3>
      <ul class="timeline">
        ${(it.history || []).slice().sort((a, b) => b.at - a.at).map((h) => `<li><b>${esc(h.note)}</b><br><span class="muted small">${fmtDate(h.at)} · ${esc(nameOf(h.by))}</span></li>`).join("") || `<li class="muted">-</li>`}
      </ul>
    </div>
    <button class="btn danger block" id="del">🗑 ลบรายการนี้</button>`;
  const go = (st) => { location.hash = `#/edit/${id}?status=${st}`; };
  $("#toOwned") && ($("#toOwned").onclick = () => go("owned"));
  $("#toSold") && ($("#toSold").onclick = () => go("sold"));
  $("#del").onclick = async () => {
    if (!confirm(`ลบ ${it.code} ${it.name} ?\nลบแล้วกู้คืนไม่ได้`)) return;
    try {
      const b = writeBatch(db);
      b.delete(doc(db, "items", id)); b.delete(doc(db, "photos", id)); b.delete(doc(db, "thumbs", id));
      b.update(doc(db, "index", "c" + (s.ch || 0)), { [`items.${id}`]: deleteField() });
      await b.commit(); toast("ลบแล้ว"); location.hash = "#/";
    } catch (e) { toast("ลบไม่สำเร็จ: " + e.code); }
  };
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

  const v = (k) => esc(it[k] ?? "");
  view().innerHTML = `
    <div class="card">
      <div class="row" style="margin-bottom:6px"><a href="${isNew ? "#/" : "#/item/" + id}" style="flex:none">← ยกเลิก</a><span></span></div>
      <h2>${isNew ? "เพิ่มของเล่น" : "แก้ไข " + esc(it.code)}</h2>
      <div class="photo-pick" id="pp">${photo ? `<img src="${photo}">` : "ยังไม่มีรูป"}</div>
      <div class="row" style="margin-top:8px">
        <label class="btn" style="margin:0">📷 ถ่ายรูป<input type="file" accept="image/*" capture="environment" id="cam" hidden></label>
        <label class="btn" style="margin:0">🖼 เลือกรูป<input type="file" accept="image/*" id="gal" hidden></label>
      </div>

      <label>สถานะ</label>
      <div class="seg" id="seg">
        ${Object.entries(STATUS).map(([k, t]) => `<button type="button" data-s="${k}" class="${k} ${it.status === k ? "on" : ""}">${t}</button>`).join("")}
      </div>

      <label>ชื่อสินค้า *</label><input id="name" value="${v("name")}" placeholder="เช่น ชื่อรุ่น / ชื่อตัวละคร">
      <div class="row">
        <div><label>หมวดหมู่</label><input id="category" list="dlc" value="${v("category")}">${dl("dlc", "categories")}</div>
        <div><label>ประเภท</label><input id="type" list="dlt" value="${v("type")}">${dl("dlt", "types")}</div>
      </div>
      <div class="row">
        <div><label>ยี่ห้อ</label><input id="brand" list="dlb" value="${v("brand")}">${dl("dlb", "brands")}</div>
        <div><label>ปีที่ออก</label><input id="year" type="number" inputmode="numeric" value="${v("year")}" placeholder="ค.ศ."></div>
      </div>
      <label>ซีรีส์ / คอลเลกชัน</label><input id="series" list="dls" value="${v("series")}">${dl("dls", "series")}

      <div id="buyBox">
        <h3 id="priceTitle">การซื้อ</h3>
        <div class="row">
          <div><label id="priceLabel">ราคาซื้อ (บาท)</label><input id="price" type="number" inputmode="decimal" value="${v("price")}"></div>
          <div class="ownOnly"><label>วันที่ซื้อ</label><input id="buyDate" type="date" value="${v("buyDate")}"></div>
        </div>
        <div class="ownOnly"><label>ซื้อจาก</label><input id="buyFrom" value="${v("buyFrom")}" placeholder="ร้าน / ช่องทาง"></div>
      </div>

      <div id="soldBox">
        <h3>การขาย</h3>
        <div class="row">
          <div><label>วันที่ขาย</label><input id="soldDate" type="date" value="${v("soldDate")}"></div>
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
      name: g("name"), status,
      category: g("category"), type: g("type"), brand: g("brand"), series: g("series"),
      year: num(g("year")), price: num(g("price")), value: num(g("value")),
      buyDate: status === "wish" ? "" : g("buyDate"), buyFrom: status === "wish" ? "" : g("buyFrom"),
      soldDate: status === "sold" ? g("soldDate") : "", soldPrice: status === "sold" ? num(g("soldPrice")) : null, soldTo: status === "sold" ? g("soldTo") : "",
      room: status === "owned" ? g("room") : "", cabinet: status === "owned" ? g("cabinet") : "", shelf: status === "owned" ? g("shelf") : "",
      notes: g("notes"), demo: !!it.demo,
    };
    if (!data.name) { toast("กรุณาใส่ชื่อสินค้า"); return; }
    const btn = $("#save"); btn.disabled = true; btn.textContent = "กำลังบันทึก…";
    try {
      const newId = await saveItem(isNew ? null : id, data, it, newPhoto, prevStatus);
      await addToLists(data);
      toast("บันทึกแล้ว");
      location.hash = "#/item/" + newId;
    } catch (e) {
      console.error(e); toast("บันทึกไม่สำเร็จ: " + (e.code || e.message), 4000);
      btn.disabled = false; btn.textContent = "💾 บันทึก";
    }
  };
}

function summaryOf(d, code, seq, ch, pv) {
  return {
    c: code, seq, ch, n: d.name, st: d.status,
    cat: d.category || null, typ: d.type || null, br: d.brand || null, ser: d.series || null,
    yr: d.year ?? null, pr: d.price ?? null, val: d.value ?? null, sp: d.soldPrice ?? null,
    rm: d.room || null, cb: d.cabinet || null, sh: d.shelf || null, pv: pv || 0, u: Date.now(), dm: d.demo ? 1 : 0,
  };
}

async function saveItem(id, data, old, newPhoto, prevStatus) {
  const by = S.user.email, now = Date.now();
  if (!id) {
    const ref = doc(collection(db, "items"));
    const newId = ref.id;
    const pv = newPhoto ? now : 0;
    await runTransaction(db, async (tx) => {
      const cRef = doc(db, "meta", "counter");
      const cs = await tx.get(cRef);
      const seq = (cs.exists() ? cs.data().next : 1);
      const code = `${S.lists.prefix || "OT"}-${String(seq).padStart(4, "0")}`;
      const ch = Math.floor((seq - 1) / CHUNK_SIZE);
      tx.set(cRef, { next: seq + 1 }, { merge: true });
      tx.set(ref, { ...data, code, seq, ch, createdAt: now, createdBy: by, updatedAt: now,
        history: [{ at: now, by, note: `เพิ่มรายการ (${STATUS[data.status]})` }] });
      tx.set(doc(db, "index", "c" + ch), { items: { [newId]: summaryOf(data, code, seq, ch, pv) } }, { merge: true });
      if (newPhoto) {
        tx.set(doc(db, "photos", newId), { d: newPhoto.full, v: pv });
        tx.set(doc(db, "thumbs", newId), { d: newPhoto.thumb, v: pv });
      }
    });
    if (newPhoto) thumbCache.set(newId, { v: pv, d: newPhoto.thumb });
    return newId;
  }
  const s = S.items.get(id) || {};
  const pv = newPhoto ? now : (s.pv || 0);
  const notes = [];
  if (prevStatus !== data.status) notes.push(`เปลี่ยนสถานะ: ${STATUS[prevStatus]} → ${STATUS[data.status]}`);
  else notes.push("แก้ไขข้อมูล");
  if (newPhoto) notes.push("เปลี่ยนรูป");
  const b = writeBatch(db);
  b.set(doc(db, "items", id), { ...data, updatedAt: now, history: arrayUnion({ at: now, by, note: notes.join(" · ") }) }, { merge: true });
  b.set(doc(db, "index", "c" + (old.ch ?? s.ch ?? 0)), { items: { [id]: summaryOf(data, old.code, old.seq, old.ch ?? s.ch ?? 0, pv) } }, { merge: true });
  if (newPhoto) {
    b.set(doc(db, "photos", id), { d: newPhoto.full, v: pv });
    b.set(doc(db, "thumbs", id), { d: newPhoto.thumb, v: pv });
  }
  await b.commit();
  return id;
}

async function addToLists(d) {
  const map = { categories: d.category, types: d.type, brands: d.brand, series: d.series, rooms: d.room, cabinets: d.cabinet, shelves: d.shelf };
  const upd = {};
  for (const [k, val] of Object.entries(map)) if (val && !S.lists[k].includes(val)) upd[k] = arrayUnion(val);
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

async function cropper(file) {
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
      let full = out(600, 0.72);
      if (full.length > 300000) full = out(600, 0.55);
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
      <div>${L[k].map((v) => `<span class="chip">${esc(v)}${k === "series" ? ` <input type="number" min="0" data-total="${esc(v)}" value="${L.seriesTotal[v] ?? ""}" placeholder="จำนวน" style="width:72px;padding:4px 6px">` : ""} <b data-del="${k}" data-v="${esc(v)}">×</b></span>`).join("") || `<span class="muted small">ยังไม่มี</span>`}</div>
      <div class="row" style="margin-top:8px"><input placeholder="เพิ่ม${LIST_KEYS[k]}" data-addin="${k}"><button class="btn" style="flex:none" data-add="${k}">เพิ่ม</button></div>
    </div>`;
  view().innerHTML = `
    <div class="card">
      <h2>ตั้งค่า</h2>
      <div class="small muted">ล็อกอินเป็น</div><div>${esc(S.user.email)}</div>
      <label>ตัวอักษรนำหน้ารหัส (ใช้กับของที่เพิ่มใหม่)</label>
      <div class="row"><input id="prefix" value="${esc(L.prefix)}" maxlength="6"><button class="btn" style="flex:none" id="savePrefix">บันทึก</button></div>
      <div class="row" style="margin-top:12px">
        <button class="btn" id="csv">⬇️ Export CSV</button>
        <button class="btn danger" id="logout">ออกจากระบบ</button>
      </div>
      <div class="row" style="margin-top:8px">
        <button class="btn" id="seed">🧪 ใส่ข้อมูลตัวอย่าง</button>
        <button class="btn" id="unseed">🧹 ลบข้อมูลตัวอย่าง</button>
      </div>
      <p class="muted small">ทั้งหมด ${S.items.size} ชิ้น · ซีรีส์: ใส่จำนวนตัวทั้งหมดเพื่อใช้ทำ checklist</p>
    </div>
    ${Object.keys(LIST_KEYS).map(block).join("")}`;
  $("#logout").onclick = () => signOut(auth);
  $("#savePrefix").onclick = async () => {
    const p = $("#prefix").value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!p) return toast("ใส่ตัวอักษรอย่างน้อย 1 ตัว");
    await setDoc(doc(db, "meta", "lists"), { prefix: p }, { merge: true }); toast("บันทึกแล้ว");
  };
  view().querySelectorAll("[data-add]").forEach((b) => (b.onclick = async () => {
    const k = b.dataset.add, inp = view().querySelector(`[data-addin=${k}]`), val = inp.value.trim();
    if (!val) return;
    await setDoc(doc(db, "meta", "lists"), { [k]: arrayUnion(val) }, { merge: true }); toast("เพิ่มแล้ว");
  }));
  view().querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    const k = b.dataset.del, val = b.dataset.v;
    const used = [...S.items.values()].filter((s) => s[{ categories: "cat", types: "typ", brands: "br", series: "ser", rooms: "rm", cabinets: "cb", shelves: "sh" }[k]] === val).length;
    if (!confirm(`ลบ "${val}" ออกจากรายการ?${used ? `\n(มีของเล่น ${used} ชิ้นใช้ค่านี้อยู่ ข้อมูลของชิ้นนั้นจะไม่ถูกลบ)` : ""}`)) return;
    await setDoc(doc(db, "meta", "lists"), { [k]: S.lists[k].filter((x) => x !== val) }, { merge: true });
  }));
  view().querySelectorAll("[data-total]").forEach((inp) => (inp.onchange = async () => {
    await setDoc(doc(db, "meta", "lists"), { seriesTotal: { [inp.dataset.total]: num(inp.value) } }, { merge: true }); toast("บันทึกจำนวนแล้ว");
  }));
  $("#csv").onclick = exportCsv;
  $("#seed").onclick = seedDemo;
  $("#unseed").onclick = unseedDemo;
}

// ---------- demo data ----------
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
  ["Skyline GT-R R34", "owned", "รถเหล็ก", "รถสปอร์ต", "Hot Wheels", "JDM Legends", 2023, 120, "car", "#e03131", "#ffe3e3", ["ห้องนอน", "ตู้ A", "ชั้น 1"]],
  ["Supra MK4", "owned", "รถเหล็ก", "รถสปอร์ต", "Hot Wheels", "JDM Legends", 2022, 120, "car", "#f08c00", "#fff4e6", ["ห้องนอน", "ตู้ A", "ชั้น 1"]],
  ["Civic Type R EK9", "wish", "รถเหล็ก", "รถสปอร์ต", "Hot Wheels", "JDM Legends", 2024, 150, "car", "#f8f9fa", "#e7f5ff", null],
  ["RX-7 FD", "sold", "รถเหล็ก", "รถสปอร์ต", "Hot Wheels", "JDM Legends", 2021, 100, "car", "#1971c2", "#e7f5ff", null],
  ["รถดับเพลิง No.41", "owned", "รถเหล็ก", "รถบริการ", "Tomica", "Tomica Classic", 2020, 199, "car", "#c92a2a", "#fff5f5", ["ห้องนอน", "ตู้ A", "ชั้น 2"]],
  ["รถตำรวจ Crown", "owned", "รถเหล็ก", "รถบริการ", "Tomica", "Tomica Classic", 2019, 199, "car", "#343a40", "#f1f3f5", ["ห้องนอน", "ตู้ A", "ชั้น 2"]],
  ["หุ่นยนต์ฮีโร่สีน้ำเงิน", "owned", "หุ่นยนต์", "โมเดลประกอบ", "Bandai", "HG Series", 2018, 850, "robot", "#4c6ef5", "#edf2ff", ["ห้องนั่งเล่น", "ตู้ B", "ชั้น 3"]],
  ["หุ่นยนต์นักรบสีแดง", "wish", "หุ่นยนต์", "โมเดลประกอบ", "Bandai", "HG Series", 2020, 900, "robot", "#e03131", "#fff5f5", null],
  ["ฟิกเกอร์นักบินอวกาศ", "owned", "ฟิกเกอร์", "ฟิกเกอร์", "Funko", "Space Heroes", 2021, 590, "figure", "#f8f9fa", "#e3fafc", ["ห้องนั่งเล่น", "ตู้ B", "ชั้น 1"]],
  ["ฟิกเกอร์นักผจญภัย", "sold", "ฟิกเกอร์", "ฟิกเกอร์", "Funko", "Space Heroes", 2020, 590, "figure", "#2f9e44", "#ebfbee", null],
  ["ชุดตัวต่อบ้านในเมือง", "owned", "ตัวต่อ", "ชุดตัวต่อ", "LEGO", "City", 2022, 1290, "blocks", "#e03131", "#fff9db", ["ห้องเก็บของ", "ตู้ C", "ชั้น 1"]],
  ["เครื่องบินโดยสาร 1:400", "owned", "เครื่องบิน", "โมเดลเครื่องบิน", "Gemini Jets", "Airliners", 2019, 1500, "plane", "#1864ab", "#e7f5ff", ["ห้องเก็บของ", "ตู้ C", "ชั้น 2"]],
];

async function seedDemo() {
  if (!confirm(`ใส่ข้อมูลตัวอย่าง ${DEMO.length} ชิ้น (มีรูป) เพื่อดูหน้าตาแอป?\nลบทิ้งได้ทีหลังด้วยปุ่ม "ลบข้อมูลตัวอย่าง"`)) return;
  const btn = $("#seed"); btn.disabled = true;
  try {
    let i = 0;
    for (const [name, status, category, type, brand, series, year, price, kind, col, bg, loc] of DEMO) {
      btn.textContent = `กำลังใส่… ${++i}/${DEMO.length}`;
      const d = {
        name, status, category, type, brand, series, year, price, value: null,
        buyDate: status === "wish" ? "" : `${year}-0${(i % 9) + 1}-15`, buyFrom: status === "wish" ? "" : "ร้านของเล่น (ตัวอย่าง)",
        soldDate: status === "sold" ? "2026-11-20" : "", soldPrice: status === "sold" ? Math.round(price * 1.6) : null, soldTo: status === "sold" ? "ขายออนไลน์ (ตัวอย่าง)" : "",
        room: loc?.[0] || "", cabinet: loc?.[1] || "", shelf: loc?.[2] || "",
        notes: "ข้อมูลตัวอย่าง", demo: true,
      };
      await saveItem(null, d, {}, drawToy(kind, col, bg), status);
      await addToLists(d);
    }
    await setDoc(doc(db, "meta", "lists"), { seriesTotal: { "JDM Legends": 6, "HG Series": 4, "Tomica Classic": 5 } }, { merge: true });
    toast("ใส่ข้อมูลตัวอย่างแล้ว"); location.hash = "#/";
  } catch (e) { toast("ใส่ไม่สำเร็จ: " + (e.code || e.message), 4000); btn.disabled = false; btn.textContent = "🧪 ใส่ข้อมูลตัวอย่าง"; }
}

async function unseedDemo() {
  const demo = [...S.items.values()].filter((s) => s.dm);
  if (!demo.length) return toast("ไม่มีข้อมูลตัวอย่าง");
  if (!confirm(`ลบข้อมูลตัวอย่าง ${demo.length} ชิ้น?`)) return;
  try {
    const b = writeBatch(db);
    for (const s of demo) {
      b.delete(doc(db, "items", s.id)); b.delete(doc(db, "photos", s.id)); b.delete(doc(db, "thumbs", s.id));
      b.update(doc(db, "index", "c" + (s.ch || 0)), { [`items.${s.id}`]: deleteField() });
    }
    await b.commit(); toast("ลบข้อมูลตัวอย่างแล้ว");
  } catch (e) { toast("ลบไม่สำเร็จ: " + e.code); }
}

function exportCsv() {
  const cols = [["c", "รหัส"], ["n", "ชื่อ"], ["st", "สถานะ"], ["cat", "หมวดหมู่"], ["typ", "ประเภท"], ["br", "ยี่ห้อ"], ["ser", "ซีรีส์"],
    ["yr", "ปีที่ออก"], ["pr", "ราคาซื้อ/ตั้งใจ"], ["val", "มูลค่าประเมิน"], ["sp", "ราคาขาย"], ["rm", "ห้อง"], ["cb", "ตู้"], ["sh", "ชั้น"]];
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [...S.items.values()].sort((a, b) => a.seq - b.seq)
    .map((s) => cols.map(([k]) => q(k === "st" ? STATUS[s.st] : s[k])).join(","));
  const csv = "﻿" + cols.map(([, t]) => q(t)).join(",") + "\n" + rows.join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `toydex-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
}
