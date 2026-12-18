# ToyDex: เอกสารส่งต่องาน (Handover)

> สำหรับ AI หรือนักพัฒนาที่จะทำต่อ อ่านไฟล์นี้กับ `CLAUDE.md` ก่อนแก้โค้ด
> สถานะ ณ v7.0 (ธ.ค. 2026) · เจ้าของ: Rerk Yanil (rerk.th@gmail.com)

---

## 1. แอปนี้คืออะไร

ToyDex คือเว็บแอปบันทึกคลังของเล่นสะสมของ "น้องโอ๊ต" ใช้บนมือถือ Android เป็นหลัก (ติดตั้งเป็นไอคอนบนหน้าจอได้ แบบ PWA) ทำได้ดังนี้

- บันทึกของเล่น: รูป ชื่อ ซีรีส์ หมวด ประเภท ยี่ห้อ ปี สภาพ กล่อง ราคา มูลค่าประเมิน สถานะ (มีในคลัง / Wish list / ขายแล้ว)
- ออกรหัสสินค้าอัตโนมัติตามซีรีส์ เช่น `TF-0001`
- ระบุที่เก็บในบ้าน (ตู้ / กล่องโชว์ / ลัง / จุดวาง) แยกที่เก็บของกับที่เก็บกล่องได้
- พิมพ์ฉลาก QR (เครื่อง Niimbot D11 ผ่าน Bluetooth, ส่งรูปไปแอปเครื่องพิมพ์ หรือพิมพ์ A4) แล้วสแกน QR เพื่อเปิดของชิ้นนั้น
- ลิงก์แชร์ให้เพื่อนดูอย่างเดียว เลือกได้ว่าจะโชว์ของกลุ่มไหนและข้อมูลอะไร

**ผู้ใช้:** แก้ไขได้ 2 อีเมลเท่านั้น คือ `rerk.th@gmail.com` และ `sasiporn.yanil@gmail.com` คนอื่นดูได้เฉพาะผ่านลิงก์แชร์
**ภาษา UI:** ไทยทั้งหมด · ปีแสดงเป็น ค.ศ. (ใช้ locale `th-TH-u-ca-gregory`; `th-TH` เฉยๆ จะออกเป็น พ.ศ.)

---

## 2. สถาปัตยกรรม

```
มือถือ (เบราว์เซอร์/PWA)
  ├─ ไฟล์ static จาก GitHub Pages: https://toydexhome.github.io/
  │    index.html · app.js · styles.css · sw.js · lib/*
  └─ Firebase (project: toydex-f6a0b)
       ├─ Authentication: Google sign-in (popup)
       └─ Cloud Firestore: เก็บข้อมูลและรูปทั้งหมด (รูปเก็บเป็น base64 JPEG ใน document)
```

- **ไม่มี server และไม่มีขั้น build:** เป็น vanilla JS ES module ไฟล์เดียว แก้ไฟล์แล้ว push ขึ้น `main` ก็ขึ้นเว็บทันที
- **Firebase SDK 10.12.2** โหลดจาก `https://www.gstatic.com/firebasejs/...` (ดู import บนสุดของ `app.js`)
- **Firestore offline cache** เปิดด้วย `persistentLocalCache` + `persistentMultipleTabManager` (ถ้าล้มเหลวจะ fallback เป็นแบบไม่มี cache)
- **ไม่ใช้ Firebase Storage** เพราะต้องใช้แผน Blaze รูปจึงเก็บใน Firestore ย่อขนาดแล้ว

### ไฟล์ใน repo

| ไฟล์ | หน้าที่ |
|---|---|
| `index.html` | โครงหน้า: topbar, `<main id="view">`, bottom nav 5 ปุ่ม, toast, modal · โหลด `app.js?v=N` และ `styles.css?v=N` |
| `app.js` | ตรรกะทั้งหมด (~2,500 บรรทัด) |
| `styles.css` | สไตล์ทั้งหมด แต่ละเวอร์ชันต่อบล็อก override ไว้ท้ายไฟล์ (มีคอมเมนต์ `/* vX.Y: ... */`) บล็อกท้ายๆ มีผลเหนือกว่า |
| `sw.js` | Service worker: หน้าและ `version.json` ดึงจาก network เสมอ เก็บสำเนาไว้เปิดตอนออฟไลน์ ไม่แตะ request ของ Firebase |
| `version.json` | `{"v":"7.0"}` ใช้เทียบกับ `APP_VERSION` เพื่อแสดงแถบ "มีเวอร์ชันใหม่" |
| `firebase-config.js` | config ของ Firebase (เปิดเผยได้ตามปกติ ความปลอดภัยอยู่ที่ rules) |
| `firestore.rules` | กฎความปลอดภัย **ต้องคัดลอกไปวางเองใน Firebase Console** (ไม่ได้ deploy อัตโนมัติ) |
| `manifest.webmanifest`, `icon-*.png` | PWA · theme `#7C74E6` |
| `lib/qrcode.js` | สร้าง QR (qrcode-generator) |
| `lib/jsQR.js` | อ่าน QR จากภาพ (โหลดเมื่อจำเป็น) |
| `lib/niimbluelib.min.js` (+LICENSE) | ไลบรารี Web Bluetooth สำหรับ Niimbot (โหลดเมื่อจำเป็น) |
| `CLAUDE.md` | กฎการทำงานที่ต้องทำทุกครั้ง |

---

## 3. การเก็บข้อมูล (Firestore)

ทุกเวลาเก็บเป็นตัวเลข ms (`Date.now()`)

### 3.1 `items/{id}`: ข้อมูลเต็มของของเล่น 1 ชิ้น (id สุ่มจาก Firestore)

| field | ความหมาย |
|---|---|
| `code` | รหัสปัจจุบัน เช่น `TF-0001` · `oldCodes[]` รหัสเดิมเมื่อเปลี่ยนซีรีส์ |
| `seq` | ลำดับรวม (เริ่ม 1) · `ch` เลข chunk = `floor((seq-1)/1500)` |
| `name`, `status` | `status` ∈ `owned` / `wish` / `sold` |
| `series`, `category`, `line` (UI เรียก "ประเภท"), `brand`, `model`, `year`, `qty` | ข้อมูลทั่วไป |
| `hand` | สภาพ ∈ `sealed` กล่องซีล / `new` แกะโชว์ / `used` มือสอง (เดิม `new` คือ "มือหนึ่ง") |
| `box` | `yes` / `no` / ว่าง · `boxWith` (true = กล่องอยู่กับตัวของ) · `boxPlace`, `boxPlaceShelf` |
| `place`, `placeShelf` | ที่เก็บ (เฉพาะ owned) |
| `price`, `value` | ราคาซื้อ (ถ้า wish = ราคาที่ตั้งใจ), มูลค่าประเมิน |
| `buyDate`, `soldDate`, `soldTo`, `notes` | |
| `labelPrintedAt`, `boxLabelPrintedAt` | เวลาที่บันทึกว่าพิมพ์ฉลากแล้ว |
| `createdAt`, `createdBy`, `updatedAt`, `history[]` | `history`: `{at, by, note}` ต่อท้ายด้วย `arrayUnion` |
| `demo` | ของตัวอย่าง (ปุ่มสร้าง demo ถูกเอาออกจาก UI แล้ว) |

field เก่าที่ถูกลบตอนบันทึก (`deleteField`): `buyFrom, room, cabinet, shelf, boxRoom, boxCabinet, boxShelf`

### 3.2 `index/c{n}`: สรุปของทุกชิ้น ใช้แสดงหน้ารายการ

รูปแบบ `{ items: { [id]: summary } }` หนึ่ง doc เก็บได้ 1,500 ชิ้นตาม `ch` แอปฟัง `onSnapshot(collection(db,"index"))` ครั้งเดียวได้ทั้งคลัง ไม่ต้องอ่าน `items/*` ทีละชิ้น

summary (สร้างใน `summaryOf()`):
`c` code · `oc` oldCodes · `seq` · `ch` · `n` name · `st` status · `bx` box · `hd` hand · `bw` 1/0 กล่องอยู่กับของไหม · `bpl`,`bps` ที่เก็บกล่อง · `pl`,`ps` ที่เก็บ · `cat` · `br` · `ser` · `ln` · `yr` · `pr` · `val` · `q` (ถ้า >1) · `pv`,`bpv` เวอร์ชันรูป (0 = ไม่มีรูป) · `u` เวลาแก้ล่าสุด · `dm` demo · `lp`,`lpb` เวลาพิมพ์ฉลาก (ตั้งด้วย `update` แบบ dot path)

> **กฎสำคัญ:** ทุกครั้งที่แก้ `items/{id}` ต้องแก้ summary ใน `index/c{ch}` ใน batch หรือ transaction เดียวกันเสมอ

### 3.3 รูป

- `photos/{id}` = `{d: dataURL, v}` รูปเต็ม 600×600 JPEG q0.72 (ถ้าเกิน 300 KB ลดเป็น q0.55)
- `thumbs/{id}` = `{d, v}` รูปย่อ q0.6 ใช้ในหน้ารายการ (lazy load ด้วย IntersectionObserver และ cache ใน `thumbCache`)
- รูปกล่องใช้ id `{id}_b` เก็บได้แม้ไม่มีกล่องจริง (ใช้เป็นรูปอ้างอิง)
- `v` = เวลาที่เปลี่ยนรูป และต้องตรงกับ `pv`/`bpv` ใน summary เพื่อให้ cache ทำงานถูก
- **ครอปรูป** (`cropper()`): กรอบสี่เหลี่ยมจัตุรัส เปิดมาเห็นทั้งรูป ส่วนที่ไม่มีภาพเติมสีขาว (v6.7) ลากได้ ถ่างนิ้วซูมได้ หมุนได้

### 3.4 `meta/lists`: ค่าตั้งค่าที่ใช้ร่วมกัน (ฟัง onSnapshot)

| key | ความหมาย |
|---|---|
| `series[]`, `categories[]`, `lines[]`, `brands[]` | ตัวเลือกใน dropdown/datalist |
| `seriesCodes{ series: "TF" }` | ตัวย่อรหัสของแต่ละซีรีส์ (A–Z/0–9 2–3 ตัว ห้ามซ้ำ) |
| `prefix` | ตัวย่อสำหรับของที่ไม่ระบุซีรีส์ (ค่าเริ่ม `OT`) · `EX` สงวนให้ demo |
| `places{ CODE: {t, name, sh, note, nu, dm, at} }` | ที่เก็บ · `t` ∈ cab/show/crate/spot · `sh` จำนวนชั้น · `note` "วางอยู่ที่" (ลัง) · `nu` เวลาแก้ note |
| `placeNext{ C: n }` | ตัวนับรหัสที่เก็บ |
| `shares{ token: {...} }` | ค่าตั้งของลิงก์แชร์ (ดูข้อ 5.6) |

### 3.5 `meta/counter`

`{ next: seq ถัดไป, p_TF: เลขถัดไปของ TF, p_OT: ... }` ใช้ใน `runTransaction` ตอนเพิ่มของหรือเปลี่ยนซีรีส์

### 3.6 `pub/{token}` และ `pub/{token}/c/{i}`: สำเนาสาธารณะของลิงก์แชร์

- `pub/{token}` = `{ f: fields, at, k }` (`k` = จำนวน chunk)
- `pub/{token}/c/{i}` = `{ items: { id: summaryย่อ } }` ไม่เกิน 800 ชิ้นต่อ doc
- summary ย่อมีเฉพาะ field ที่เจ้าของเลือก (`shSum()`): เสมอ `c, n, st, seq, pv, q` · ถ้าเลือก `ser/cat/ln, br, yr, hd, bx, pr, val` · `plt` = ข้อความที่เก็บ (สร้างไว้ก่อน เพราะเพื่อนไม่มีสิทธิ์อ่าน `meta/lists`)

---

## 4. กฎความปลอดภัย (`firestore.rules`)

- `isEditor()` = ล็อกอินแล้ว + `email_verified` + อีเมลอยู่ใน 2 อีเมล
- `photos/{id}`, `thumbs/{id}`: `get` ได้ทุกคน (ต้องรู้ id) · `list`/`write` เฉพาะ editor
- `pub/{token}/{rest=**}`: `get` ได้ทุกคน (ต้องรู้ token; rules v2 ให้ `**` ครอบ doc `pub/{token}` เองด้วย) · `list`/`write` เฉพาะ editor
- ทุกอย่างที่เหลือ: อ่านและเขียนเฉพาะ editor

> ถ้าเพิ่ม editor ต้องแก้ 2 ที่ คือ `EDITORS` ใน `app.js` และ `firestore.rules` แล้ววาง rules ใหม่ใน Firebase Console

---

## 5. กลไกสำคัญใน `app.js`

### 5.1 State และการโหลด

- `S` = state กลาง: `user`, `lists`, `items` (Map id→summary), `f` (ตัวกรองหน้าแรก), `view` ("grid"/"rows")
- `onAuthStateChanged`: ถ้า URL เป็น `#/v/...` เข้าโหมดเพื่อนดู (`startViewer`) โดยไม่ต้องล็อกอิน · ไม่ใช่ editor จะ signOut · เป็น editor แล้วเริ่ม `startSync()` (ฟัง `meta/lists` + `index`)

### 5.2 Router (hash) ใน `route()`

| hash | หน้า |
|---|---|
| `#/` | รายการ (`renderList` → `drawGrid`) |
| `#/item/{id}` · `#/item/{id}/box` | รายละเอียด (`renderDetail`) |
| `#/new` · `#/edit/{id}` | ฟอร์ม (`renderForm` → `saveItem`) |
| `#/c/{CODE}` · `#/b/{CODE}` | ปลายทาง QR ของของ/กล่อง → หา id จาก code หรือ oldCodes |
| `#/p/{PLACECODE}` | หน้าที่เก็บ (`renderPlace`) มีเก็บเข้าทีละหลายชิ้น |
| `#/scan` | สแกน QR (`renderScan`) |
| `#/labels` · `?ids=` · `?box=` · `?place=` | ฉลากและคิวพิมพ์ (`renderLabels`) |
| `#/settings` | ตั้งค่า (accordion แบ่งหัวข้อ `SEC` + แถบลัด sticky) |
| `#/share/new` · `#/share/{token}` | สร้าง/แก้ลิงก์แชร์ (`renderShareForm`) |
| `#/v/{token}` · `#/v/{token}/i/{id}` | หน้าเพื่อนดู (`viewerRoute`) |
| `#/help` | คู่มือ (`HELP`) |

### 5.3 หน้ารายการ

- `filtered()`: กรองตามสถานะ, ser/cat/ln/br, ที่เก็บ (`pl` หรือ `-` = ยังไม่ระบุ), bx/hd (`none` = ไม่ระบุ), คำค้น แล้วเรียงตาม `f.sort`
- ตัวกรองลดหลั่น ซีรีส์ → หมวด → ประเภท ด้วย `relatedVals()`
- แถวบน: ปุ่ม "ตัวกรอง N ▾" ซ้ายสุด + ✕ ล้างตัวกรอง · ปุ่มสถานะเลื่อนแนวนอนได้ (ขอบจาง + `›`)
- ปุ่ม "🏷 ส่ง N ชิ้นไปหน้าฉลาก" ขึ้นเฉพาะตอนใช้ตัวกรองหรือค้นหา (เลือกแค่สถานะไม่ขึ้น)
- มุมมอง ☰ แถว / ▦ ตาราง (จำใน localStorage) · แบบแถวป้ายสถานะอยู่เหนือรหัส (`.rtags`) แบบตารางป้ายอยู่บนรูป

### 5.4 ที่เก็บ

- `PTYPE`: `cab` ตู้ (C) · `show` กล่องโชว์ (S) · `crate` ลัง (K เคลื่อนย้ายได้ มี note "วางอยู่ที่") · `spot` จุดวาง (P ต้องมีชื่อ)
- รหัส = prefix + เลข 2 หลัก เช่น `C01`, `K03` · ตู้และกล่องโชว์มีชั้นได้ (`sh`)
- `moveTo()` ย้ายของหรือกล่อง และบันทึก history · ใส่ของลงลังที่มีกล่องของชิ้นนั้นอยู่ กล่องจะถือว่าไปกับของ

### 5.5 ฉลาก / คิวพิมพ์ / Niimbot D11

- คิวพิมพ์แยกต่อเครื่อง: `localStorage["toydex.q.items"|"toydex.q.box"]` · โหมด ของเล่น/กล่อง/ที่เก็บ
- เพิ่มเข้าคิวได้จากการค้นหาในหน้าฉลาก, ปุ่มบนหน้ารายละเอียด, หน้ารายการ (ตัวกรอง), หน้าที่เก็บ
- QR บนฉลากเป็น URL เต็ม: `itemUrl()` → `#/c/CODE` หรือ `#/b/CODE` · `placeUrl()` → `#/p/CODE`
- `SIZES` ขนาดฉลาก (มม.) · `PXMM = 8` (203 dpi) · วาดบน canvas ใน `renderLabel()`
- ส่งออกได้ 3 ทาง: 🖨 D11 ผ่าน Web Bluetooth (`prConnect`/`prPrint` ใช้ `niimbluelib`, Chrome Android) · 📤 แชร์รูปไปแอปเครื่องพิมพ์ · พิมพ์แผ่น A4
- "✅ บันทึกว่าพิมพ์แล้ว" เขียน `lp`/`lpb` ใน index และ `labelPrintedAt` ใน items

### 5.6 ลิงก์แชร์ (v7.0)

- ค่าตั้งเก็บใน `meta/lists.shares[token] = { name, cond:{ser[],cat[],ln[],br[],hd[],bx[]}, fields:{cls,br,yr,hd,bx,pr,val,place,wish,sold}, at, n, k }`
- `name` ไม่ถูกส่งไปที่ `pub` (เพื่อนไม่เห็น)
- `shMatch(cfg)`: ของที่ตรงเงื่อนไข (owned เสมอ, wish/sold ถ้าเลือก, ไม่เอา demo)
- `shPublish(token, cfg)`: เขียน chunk ใหม่ ลบ chunk เกิน แล้วอัปเดต `pub/{token}` และ `meta/lists.shares` ใน batch เดียว
- **อัปเดตเมื่อกดเองเท่านั้น** · สถานะ (`shStale`) = จำนวนของที่ `u > at` + จำนวนที่หายไป (`n - matched`) → 🟠 หรือ 🟢
- token: สุ่ม 18 ตัวอักษรจาก `crypto.getRandomValues`
- **โหมดเพื่อนดู:** `V.tok` และ `V.f` · ใช้ `renderList`/`tileHtml` ตัวเดิม ซ่อนตัวกรองที่ไม่ได้เลือก ซ่อนปุ่มฉลาก เมนูล่าง และมูลค่า (ถ้าไม่ได้เลือก pr/val) · รายละเอียดอ่านรูปเต็มจาก `photos/{id}`
- **ข้อจำกัด:** โควตาฟรี Firestore อ่านได้ 50,000 ครั้ง/วัน (รูปย่อ 1 รูป = 1 ครั้ง) ถ้าเกินรูปไม่ขึ้นจนถึงวันใหม่

### 5.7 สแกน

- `getUserMedia` เลือกกล้องได้ (จำใน `toydex.cam`) · ซูม (`toydex.zoom`) · ไฟฉาย · ถ่ายหรือเลือกรูปมาสแกนได้ (`decodeQRFrom`)
- อ่านด้วย `BarcodeDetector` ถ้ามี ไม่มีจะ fallback เป็น `jsQR` · `handleScan()` รับ URL ของแอปหรือรหัสตรงๆ

### 5.8 อัปเดตเวอร์ชัน

- `checkUpdate()` ดึง `version.json?t=` แบบ no-store เทียบกับ `APP_VERSION` ถ้าไม่ตรงจะขึ้นแถบ "🔄 มีเวอร์ชันใหม่" แตะแล้ว reload
- `refreshShell()` ดึง `./`, `index.html` ใหม่ (GitHub Pages cache ~10 นาที) · `?v=N` บน app.js/styles.css กัน cache ของ asset

### 5.9 อื่นๆ

- Export CSV · ออกรหัสใหม่ทั้งหมดตามซีรีส์ (`recodeAll`) · รีเซ็ตตัวนับ (`resetCounters`)
- `HELP` = คู่มือในแอป (array ของ `[หัวข้อ, html]`) · `CHANGELOG` = `[version, ข้อความ]` ล่าสุดอยู่บนสุด

### localStorage ที่ใช้

`toydex.view`, `toydex.q.items`, `toydex.q.box`, `toydex.size`, `toydex.cam`, `toydex.zoom` · ทุกครั้งต้องห่อด้วย try/catch (`lsGet`/`lsSet`)

---

## 6. กฎการทำงาน (ต้องทำทุกครั้ง)

1. ทุกการแก้แอปต้อง: (ก) แก้ `HELP` ให้ตรง (ข) เพิ่มบรรทัดใน `CHANGELOG` (ค) bump `APP_VERSION` ใน app.js + `version.json` + `?v=` ทั้ง 2 จุดใน index.html
2. **ห้ามทำให้ข้อมูลที่ป้อนไปแล้วเสีย:** field ใหม่ต้องรองรับ doc เก่าที่ไม่มี field นั้น · เปลี่ยนความหมายค่าให้แปลงตอนอ่าน (เช่น `hand: "new"`)
3. แก้ items ต้องแก้ index คู่กันเสมอ (ข้อ 3.2)
4. ผู้ใช้ไม่ใช่โปรแกรมเมอร์: อธิบายด้วยภาษาง่ายพร้อมตัวอย่าง · สรุปงานและขอยืนยันก่อนลงมือ · ใช้ token ให้น้อยที่สุด
5. ระวัง TDZ: ค่า `const` ที่ใช้ตอนเริ่มโมดูลหรือใน callback ของ auth ต้องประกาศก่อน (เคยพังเพราะ `lsGet`)

## 7. มาตรฐานหน้าตา (สรุป)

- **สีหลักสีเดียว** ม่วง `#7C74E6` ตัวอักษรขาว ใช้กับหัวแอป ปุ่มหลัก ตัวเลือกที่เลือกอยู่ และปุ่ม ＋ · พื้นครีม `#F7F3EC` แผงครีมเข้ม `#EFE9E0` ช่องกรอกสีขาว · สีพาสเทลใช้เฉพาะป้ายสถานะเล็กๆ
- **ฟอนต์ระบบของเครื่อง** 5 ขนาดเท่านั้น: 18 / 15 / 14 / 13 / 12
- **ความสูงปุ่ม 2 แบบ:** ปุ่มและช่องกรอก 40 · chip และตัวเลือก 36 (ข้อยกเว้น: chip ในหน้าตั้งค่า, แผงตัวกรอง และฟอร์มลิงก์แชร์ใช้ 32 / 13px)
- **มุมโค้ง** 6 (ปุ่ม) / 10 (การ์ด) · checkbox แบบมาตรฐาน
- **ปุ่มเลือกห้ามเปลี่ยนขนาดตอนเลือก:** ✓ อยู่มุมขวาบนแบบ absolute · หน้าจอห้ามกระตุก
- **ป้ายบนการ์ดห้ามทับกัน**
- **ห้ามบังคับหรือเดาแทนผู้ใช้** เช่น ไม่ใส่ของใหม่เข้าคิวพิมพ์เอง · ให้ผู้ใช้เลือกเอง แล้วแสดงสถานะ
- **dropdown แบบ `<select>`:** มือถือวาดหน้าต่างตัวเลือกเอง แอปปรับขนาดตัวอักษรไม่ได้ (ทางเลือกคือทำ dropdown เอง ซึ่งยังพักไว้)

## 8. วิธี deploy

```bash
git clone https://github.com/toydexhome/toydexhome.github.io.git
# แก้ไฟล์ → bump version ตามข้อ 6
node --check app.js
git commit -am "vX.Y สรุปสั้น" && git push origin main
```

GitHub Pages อัปเดตใน 1–2 นาที แอปในมือถือจะขึ้นแถบ "มีเวอร์ชันใหม่"
ถ้าแก้ `firestore.rules` ต้องคัดลอกไปวางใน Firebase Console → Firestore → Rules → Publish

## 9. วิธีทดสอบ (ที่ใช้มา)

- ทดสอบด้วย Playwright (Chromium 390×844) โดย mock Firebase: route URL ของ `firebase-app.js` / `firebase-auth.js` / `firebase-firestore.js` ไปที่ไฟล์ mock ในเครื่อง (เก็บข้อมูลใน `window.__store`, รองรับ `doc` หลายชั้น, `writeBatch`, `runTransaction`, `deleteField`, `arrayUnion`) **ไฟล์ mock ไม่ได้อยู่ใน repo**
- ขั้นตอน: ล็อกอิน mock → เพิ่มของ 4 ชิ้น → ทำ action → screenshot แล้วตรวจด้วยตา
- ทดสอบกับ Firebase จริงไม่ได้จาก sandbox ต้องลองบนมือถือ

## 10. งานที่พักไว้ / ไอเดียต่อ

- Dropdown แบบทำเอง เพื่อคุมขนาดตัวอักษร (ประมาณ 150 บรรทัด ใช้ ~15 จุด)
- ปรับขนาดรายการ checkbox ในหน้าต่างต่างๆ
- ถ้าของเกินหลายพันชิ้น: แบ่งการโหลดรูปในหน้าเพื่อนดู · พิจารณา Firebase Storage (ต้องแผน Blaze)
