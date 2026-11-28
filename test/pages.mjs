// Kiem thu giao dien 2 trang moi bang jsdom: /import (tai file len -> AI tao khao sat) va /analysis (phan tich ket qua tu Excel).
// SheetJS va mammoth that duoc nap thay cho CDN. Chay: node test/pages.mjs  (can: jsdom, xlsx, mammoth)
import jsdom from "jsdom";
const { JSDOM, VirtualConsole, requestInterceptor } = jsdom;
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { handle } from "../src/app.js";

const require = createRequire(import.meta.url);
const NM = process.env.NM_PATH || new URL("../node_modules/", import.meta.url).pathname;
const BASE = "https://khaosat.test", PUBLIC = new URL("../public/", import.meta.url);

class Stmt {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...p) { return new Stmt(this.db, this.sql, p.map(v => (v === undefined ? null : v))); }
  async first() { const r = this.db.prepare(this.sql).get(...this.params); return r ? { ...r } : null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.params).map(r => ({ ...r })) }; }
  async run() { const i = this.db.prepare(this.sql).run(...this.params); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; }
}
class D1 {
  constructor() { this.db = new DatabaseSync(":memory:"); }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(stmts) { this.db.exec("BEGIN"); try { for (const s of stmts) await s.run(); this.db.exec("COMMIT"); } catch (e) { this.db.exec("ROLLBACK"); throw e; } }
}
const MOCK = "https://mock.groq.test/openai/v1";
const env = { DB: new D1(), APP_SECRET: "x", GROQ_API_KEY: "k", GROQ_URL: MOCK };
const prompts = [];
globalThis.fetch = async (url, init = {}) => {
  const body = JSON.parse(init.body), p = body.response_format.json_schema.schema.properties, prompt = body.messages[1].content;
  prompts.push(prompt);
  const codes = [...prompt.matchAll(/\[((?:q\d+|C\d+|S\d+))\]/g)].map(m => m[1]);
  const out = p.is_survey ? { is_survey: true, title: "Khảo sát từ file", description: "Mô tả", purpose: "Mục đích", topic: "khac", questions: [
      { question: "Bạn sống ở khu vực nào?", type: "single_choice", options: ["Nội thành", "Ngoại thành"], required: true, scale_min_label: "", scale_max_label: "" },
      { question: "Góp ý thêm", type: "open_text", options: [], required: false, scale_min_label: "", scale_max_label: "" }] }
    : p.themes ? { themes: [{ name: "Giá cả", description: "Giá cao", sentiment: "tieu_cuc", ids: [0] }] }
    : { summary: "Tóm tắt kiểm thử.", limitations: "Ít dữ liệu.", highlights: [{ text: "Điểm nổi bật", evidence: [codes[0]] }], issues: [{ text: "Giá cao", severity: "cao", evidence: [codes[1] || codes[0]] }], positives: [], notable: [], recommendations: [{ text: "Đề xuất", evidence: [] }] };
  return Response.json({ choices: [{ message: { content: JSON.stringify(out) } }], usage: { total_tokens: 300 } });
};

const js = { headers: { "Content-Type": "application/javascript" } };
const resources = { interceptors: [requestInterceptor((request) => {
  if (request.url.startsWith(BASE)) {
    const path = new URL(request.url).pathname;
    return new Response(readFileSync(new URL("." + path, PUBLIC)), path.endsWith(".css") ? { headers: { "Content-Type": "text/css" } } : js);
  }
  if (request.url.includes("xlsx.full.min.js")) return new Response(readFileSync(NM + "xlsx/dist/xlsx.full.min.js"), js);
  if (request.url.includes("mammoth.browser.min.js")) return new Response(readFileSync(NM + "mammoth/mammoth.browser.min.js"), js);
  return new Response("", { status: 404 });
})] };

class Browser {
  constructor(ip) { this.ip = ip; this.jar = {}; this.errors = []; }
  async request(url, init = {}) {
    const headers = new Headers(init.headers || {});
    headers.set("cf-connecting-ip", this.ip);
    const cookie = Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.set("cookie", cookie);
    const res = await handle(new Request(new URL(url, BASE), { ...init, headers }), env);
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(";"); const i = kv.indexOf("="); this.jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return res;
  }
  async open(path) {
    const u = new URL(path, BASE), file = u.pathname.slice(1);
    const vc = new VirtualConsole();
    vc.on("jsdomError", (e) => { if (!/navigation|Could not load link/i.test(e.message)) this.errors.push(`${path}: ${e.message}`); });
    vc.on("error", (e) => this.errors.push(`${path}: ${e}`));
    const dom = new JSDOM(readFileSync(new URL(`${file}.html`, PUBLIC), "utf8"), { url: u.href, runScripts: "dangerously", resources, virtualConsole: vc, pretendToBeVisual: true,
      beforeParse: (w) => {
        w.fetch = (url, init) => this.request(url, init);
        w.confirm = () => true; w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
        w.print = () => { this.printed = true; };
        const rd = (kind) => function () { return new Promise((res, rej) => { const fr = new w.FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr[kind](this); }); };
        w.Blob.prototype.arrayBuffer = rd("readAsArrayBuffer"); w.Blob.prototype.text = rd("readAsText");
      } });
    this.w = dom.window; this.d = dom.window.document;
    await new Promise(r => dom.window.addEventListener("load", r));
    await this.waitFor(() => this.d.documentElement.dataset.ready, `khởi tạo ${path}`);
    return this;
  }
  $(sel) { return this.d.querySelector(sel); }
  $$(sel) { return [...this.d.querySelectorAll(sel)]; }
  text(sel) { return this.$(sel)?.textContent.replace(/\s+/g, " ").trim() || ""; }
  type(sel, v) { const el = this.$(sel); assert.ok(el, `không thấy ${sel}`); el.value = v; el.dispatchEvent(new this.w.Event("input", { bubbles: true })); el.dispatchEvent(new this.w.Event("change", { bubbles: true })); }
  click(sel) { const el = typeof sel === "string" ? this.$(sel) : sel; assert.ok(el, `không thấy ${sel}`); el.click(); }
  pickFile(sel, name, bytes) {
    const input = this.$(sel), f = new this.w.File([bytes], name);
    Object.defineProperty(input, "files", { value: [f], configurable: true });
    input.dispatchEvent(new this.w.Event("change", { bubbles: true }));
  }
  async waitFor(fn, msg, ms = 8000) {
    const t = Date.now();
    for (;;) { try { const v = fn(); if (v) return v; } catch { /* thu lai */ } if (Date.now() - t > ms) throw new Error(`Hết thời gian chờ: ${msg}` + (this.errors.length ? `\nLỗi trên trang: ${this.errors.join(" | ")}` : "")); await new Promise(r => setTimeout(r, 30)); }
  }
}
const ok = (m) => console.log("  ✓", m);
const db = (sql, ...p) => env.DB.db.prepare(sql).get(...p);
const file = (p) => readFileSync(new URL(p, import.meta.url));

console.log("== Kiểm thử giao diện: Tải file lên + Phân tích kết quả");
const u = new Browser("10.0.0.1");
await u.request("/api/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Alice", email: "alice@test.vn", password: "matkhau123", accept_terms: true }) });

// ------------------------------------------------------------------ /import ----
await u.open("/import");
assert.match(u.text(".fx-side a.on"), /Tải file lên/); assert.ok(u.$('.fx-side a[href="/analysis"]'), "mục Phân tích kết quả trong thanh bên");
const nav = u.$$(".fx-side a").map(a => a.textContent.trim()); assert.ok(nav.indexOf("Phân tích kết quả") === nav.indexOf("Tạo khảo sát") + 1, "Phân tích kết quả nằm ngay dưới Tạo khảo sát");
u.pickFile("#file", "anh.png", new Uint8Array([1, 2, 3]));
await u.waitFor(() => u.text("#msg").includes("Chưa hỗ trợ định dạng .png"), "báo định dạng không hỗ trợ");
u.pickFile("#file", "bang-cau-hoi.docx", file("./bang-cau-hoi.docx"));
await u.waitFor(() => !u.$("#preview").classList.contains("hidden"), "đọc file Word");
assert.match(u.text("#sample"), /Khảo sát thói quen mua gạo/); assert.match(u.text("#sample"), /Bạn sống ở khu vực nào/);
u.click("#go");
await u.waitFor(() => u.text("#progress").includes("Đã tạo bản nháp"), "tạo khảo sát từ Word");
let sv = db("SELECT * FROM surveys ORDER BY created DESC, rowid DESC");
assert.equal(sv.title, "Khảo sát từ file"); assert.equal(sv.status, "draft"); assert.equal(JSON.parse(sv.questions).length, 2);
assert.ok(prompts.at(-1).includes("Câu 2: Gia đình tôi ưu tiên gạo"), "AI nhận nội dung Word");
await u.open("/import");
u.pickFile("#file", "mau.xlsx", readFileSync(new URL("../public/mau-ket-qua-khao-sat.xlsx", import.meta.url)));
await u.waitFor(() => !u.$("#preview").classList.contains("hidden"), "đọc file Excel");
assert.match(u.text("#sample"), /Câu hỏi: Phần A\. Chất lượng sản phẩm \[Tôi hài lòng/); assert.match(u.text("#sample"), /Đáp án thấy trong file: Dưới 25 tuổi/);
u.click("#go"); await u.waitFor(() => u.text("#progress").includes("Đã tạo bản nháp"), "tạo khảo sát từ Excel");
await u.open("/import");
u.pickFile("#file", "trong.txt", new TextEncoder().encode("abc"));
await u.waitFor(() => u.text("#msg").includes("Không đọc được chữ"), "file quá ít chữ");
ok("/import: Word (.docx) và Excel đọc được trên trình duyệt → AI tạo khảo sát nháp; định dạng lạ / file trống bị báo lỗi; thanh bên có mục mới đúng vị trí");

// ---------------------------------------------------------------- /analysis ----
await u.open("/analysis");
assert.match(u.text(".fx-warn"), /Chỉ nhận file Excel đúng mẫu/); assert.ok(u.$('a[href="/mau-ket-qua-khao-sat.xlsx"]'));
u.pickFile("#file", "ghi-chu.txt", new TextEncoder().encode("x"));
await u.waitFor(() => u.text("#upErr").includes("Chỉ nhận file Excel"), "từ chối file không phải Excel");
const XLSX = require(NM + "xlsx");
const wrongBook = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wrongBook, XLSX.utils.aoa_to_sheet([["Tên", "Điểm"], ["An", 5]]), "S");
const wrong = XLSX.write(wrongBook, { type: "buffer", bookType: "xlsx" });
await u.open("/analysis");
u.pickFile("#file", "sai-mau.xlsx", wrong);
await u.waitFor(() => u.text("#upErr").includes("File không đúng mẫu"), "từ chối file sai mẫu");
assert.equal(db("SELECT COUNT(*) AS n FROM file_analyses").n, 0);
ok("/analysis: từ chối file không phải .xlsx và file Excel sai mẫu (ô A1 ≠ “Dấu thời gian”)");

await u.open("/analysis");
u.pickFile("#file", "mau-ket-qua-khao-sat.xlsx", readFileSync(new URL("../public/mau-ket-qua-khao-sat.xlsx", import.meta.url)));
await u.waitFor(() => u.$("#run"), "mở trang chi tiết sau khi tải file");
const kp = u.$$(".fx-kpi b").map(x => x.textContent); assert.deepEqual(kp.slice(0, 2), ["8", "8"], "8 phản hồi, 8 câu hỏi (5 thang + 3 còn lại)");
assert.match(u.text("#tabRes"), /Điểm trung bình theo phần/); assert.match(u.text("#tabRes"), /S1\. Phần A/);
assert.match(u.text("main"), /2\. Phân tích bằng AI/);
assert.match(u.text("#tabRes"), /Siêu thị/); assert.match(u.text("#tabRes"), /Chợ/);
u.type("#purpose", "Hiểu mức hài lòng sản phẩm"); u.type("#segment", u.$$("#segment option")[1].value);
u.click("#run");
await u.waitFor(() => u.text("#tabAi").includes("Tóm tắt kiểm thử."), "báo cáo AI");
assert.ok(u.$$("#tabAi .fx-ev").length >= 2, "mã bằng chứng"); assert.match(u.text("#tabAi"), /So sánh theo nhóm/);
assert.match(u.text("#tabAi"), /Giá cao.*Cao/s);
assert.match(u.text("#tabRes"), /Giá cả/, "chủ đề nhóm từ câu mở hiện ở tab Kết quả");
const row = db("SELECT * FROM file_analyses"); assert.ok(row.data && row.purpose === "Hiểu mức hài lòng sản phẩm");
assert.ok(prompts.at(-1).includes("Hiểu mức hài lòng sản phẩm") && !/alice@/.test(prompts.at(-1)));
u.click('#tabAi .fx-ev'); assert.ok(!u.$("#tabRes").classList.contains("hidden"), "bấm mã bằng chứng → chuyển tới số liệu");
u.click("#print"); assert.ok(u.printed);
ok("/analysis: tải file mẫu → nhận diện → nhập mục đích, chọn nhóm so sánh → AI nhóm chủ đề + viết báo cáo → mã bằng chứng dẫn tới số liệu; in/PDF");

// File that cua nguoi dung (111 dong)
await u.open("/analysis");
await u.waitFor(() => u.$$("table.fx-t tbody tr").length === 1, "danh sách bản đã lưu");
assert.match(u.text("table.fx-t"), /Đã phân tích AI/);
u.pickFile("#file", "Mẫu không có tiêu đề (Câu trả lời).xlsx", file("./mau-ket-qua.xlsx"));
await u.waitFor(() => u.$("#run"), "mở file 111 dòng");
assert.deepEqual(u.$$(".fx-kpi b").map(x => x.textContent).slice(0, 3), ["111", "41", "5"]);
assert.equal(u.$$("#tabRes .fx-q").length, 41); assert.equal(u.$$("#tabRes .fx-bar").length > 150, true);
assert.match(u.text("#tabRes"), /Phần E\./);
ok("/analysis: file thật 111 phản hồi × 41 câu hỏi hiển thị đủ, có 5 phần");
await u.open("/analysis");
await u.waitFor(() => u.$$("table.fx-t tbody tr").length === 2, "2 bản đã lưu");
u.click("[data-del]"); await u.waitFor(() => db("SELECT COUNT(*) AS n FROM file_analyses").n === 1, "xóa bản phân tích");
ok("danh sách + xóa bản phân tích");

assert.deepEqual(u.errors, [], "không có lỗi JavaScript trên trang");
console.log("\nKhông có lỗi JavaScript nào. Tất cả kiểm thử giao diện đều đạt.");
process.exit(0);
