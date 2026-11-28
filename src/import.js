// Nhap khao sat tu file + chuan hoa file ket qua (Excel/CSV) de phan tich.
//  1) importSurveyFromText: AI doc noi dung tai lieu (da trich chu o trinh duyet) -> ban khao sat.
//  2) buildDataset: bang du lieu {headers, rows} (dang Google Forms / Excel) -> {questions, responses} cung dang
//     voi khao sat tao trong he thong, nen dung lai duoc toan bo phan thong ke + phan tich AI.
//     Nhan dang cot bang CODE (khong ton luot AI); chi nho AI xep thu tu cac thang do la.
import { HttpError } from "./http.js";
import { llmJson } from "./llm.js";
import { searchNorm, TOPICS } from "./questions.js";
import { SUGGEST_SCHEMA, normalizeSuggestion, MIN_GROUP } from "./survey.js";

// ============================================================ 1. File khao sat -> ban khao sat ====
export const MAX_DOC_CHARS = 15000; // ~6k token: vua han muc token/phut cua goi free

const IMPORT_SCHEMA = {
  ...SUGGEST_SCHEMA,
  properties: { ...SUGGEST_SCHEMA.properties, source: { type: "string", enum: ["extracted", "generated"] } },
  required: [...SUGGEST_SCHEMA.required, "source"],
};

export async function importSurveyFromText(ctx, llm, { text, filename }) {
  let doc = String(text || "").replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (doc.length < 20) throw new HttpError(400, "Không đọc được nội dung từ file (file rỗng hoặc là ảnh/PDF scan). Hãy thử file Word, Excel, PDF có chữ hoặc .txt.");
  const truncated = doc.length > MAX_DOC_CHARS;
  if (truncated) doc = doc.slice(0, MAX_DOC_CHARS);

  const system = "Bạn là chuyên gia thiết kế bảng khảo sát. Nhiệm vụ: chuyển nội dung một tài liệu thành bản khảo sát có cấu trúc. " +
    "Luôn viết bằng tiếng Việt có dấu (giữ nguyên ngôn ngữ gốc của câu hỏi nếu tài liệu viết bằng ngôn ngữ khác).";
  const topics = Object.entries(TOPICS).map(([k, v]) => `${k} (${v})`).join(", ");
  const user = `Tên file: ${String(filename || "").slice(0, 120) || "không rõ"}

NỘI DUNG TÀI LIỆU:
"""
${doc}
"""

Hãy tạo bản khảo sát từ tài liệu theo các quy tắc:
- Nếu tài liệu ĐÃ CÓ SẴN danh sách câu hỏi/nhận định: giữ nguyên nội dung và thứ tự câu hỏi, KHÔNG tự thêm, KHÔNG bỏ sót, chỉ sửa lỗi chính tả rõ ràng. Đặt "source" = "extracted". Tối đa 50 câu.
- Nếu tài liệu chỉ là mô tả/đề cương/mục tiêu (chưa có câu hỏi): thiết kế 8-12 câu hỏi phù hợp. Đặt "source" = "generated".
- Bỏ qua phần hướng dẫn, lời cảm ơn, tiêu đề phần (chỉ giữ ý nếu cần thiết để câu hỏi đủ nghĩa).
- Chọn loại câu hỏi đúng với tài liệu:
  + single_choice: chọn 1 đáp án (kể cả Có/Không); dropdown: chọn 1 từ danh sách dài (>6 đáp án).
  + multiple_choice: cho phép chọn nhiều ("chọn tất cả", "có thể chọn nhiều").
  + scale: câu nhận định/mức độ có thang điểm (Likert 1-5...). scale_min_label = nhãn mức thấp nhất, scale_max_label = nhãn mức cao nhất (lấy từ tài liệu, vd. "Hoàn toàn không đồng ý" / "Hoàn toàn đồng ý"). Bảng ma trận (nhiều dòng nhận định dùng chung một thang): mỗi dòng là MỘT câu scale riêng.
  + rating: đánh giá số sao. nps: thang 0-10 mức độ sẵn lòng giới thiệu.
  + open_text: câu hỏi mở / ý kiến khác.
- Câu không phải scale: scale_min_label và scale_max_label là chuỗi rỗng. Câu không phải single_choice/multiple_choice/dropdown: options = []. Đáp án giữ đúng chữ của tài liệu, không trùng nhau.
- "title": tiêu đề ngắn. "description": 1-2 câu giới thiệu cho người trả lời.
- "topic": chủ đề phù hợp nhất, một trong: ${topics}.`;
  const out = await llmJson(ctx, llm, system, user, IMPORT_SCHEMA, { temperature: 0.1 });
  out.questions = (out.questions || []).slice(0, 50);
  return { ...normalizeSuggestion(out), source: out.source === "generated" ? "generated" : "extracted", truncated };
}

// ============================================================ 2. File ket qua -> bo du lieu ====
export const LIMITS = { rows: 2000, cols: 80 };

// ---- Thang do chu (tieng Viet / Anh) da biet: moi "level" la cac cach viet (da bo dau, chu thuong) cua cung 1 muc ----
const FAMILIES = [
  { labels: ["Hoàn toàn không đồng ý", "Hoàn toàn đồng ý"], levels: [
    ["hoan toan khong dong y", "rat khong dong y", "hoan toan khong dong thuan", "khong dong y hoan toan", "strongly disagree"],
    ["khong dong y", "khong dong thuan", "disagree"],
    ["phan van", "trung lap", "binh thuong", "khong y kien", "khong chac chan", "neutral", "neither agree nor disagree", "khong biet"],
    ["dong y", "dong thuan", "agree"],
    ["hoan toan dong y", "rat dong y", "hoan toan dong thuan", "dong y hoan toan", "strongly agree"]] },
  { labels: ["Rất không hài lòng", "Rất hài lòng"], levels: [
    ["rat khong hai long", "hoan toan khong hai long", "very dissatisfied"],
    ["khong hai long", "dissatisfied"],
    ["binh thuong", "trung lap", "phan van", "neutral"],
    ["hai long", "satisfied"],
    ["rat hai long", "hoan toan hai long", "very satisfied"]] },
  { labels: ["Không bao giờ", "Luôn luôn"], levels: [
    ["khong bao gio", "chua bao gio", "never"],
    ["hiem khi", "rat it khi", "rarely"],
    ["thinh thoang", "doi khi", "sometimes"],
    ["thuong xuyen", "hay", "often"],
    ["luon luon", "rat thuong xuyen", "luon", "always"]] },
  { labels: ["Rất không quan trọng", "Rất quan trọng"], levels: [
    ["hoan toan khong quan trong", "rat khong quan trong", "not at all important"],
    ["khong quan trong", "it quan trong", "slightly important"],
    ["binh thuong", "trung lap", "phan van", "neutral"],
    ["quan trong", "important"],
    ["rat quan trong", "hoan toan quan trong", "very important"]] },
  { labels: ["Rất kém", "Rất tốt"], levels: [
    ["rat te", "rat kem", "very poor"],
    ["te", "kem", "poor"],
    ["binh thuong", "trung binh", "trung lap", "average"],
    ["tot", "good"],
    ["rat tot", "xuat sac", "excellent"]] },
  { labels: ["Rất thấp", "Rất cao"], levels: [
    ["rat thap", "very low"],
    ["thap", "low"],
    ["trung binh", "binh thuong", "medium"],
    ["cao", "high"],
    ["rat cao", "very high"]] },
  { labels: ["Rất không có khả năng", "Rất có khả năng"], levels: [
    ["rat khong co kha nang", "chac chan khong", "very unlikely"],
    ["khong co kha nang", "unlikely"],
    ["khong chac chan", "trung lap", "phan van", "neutral"],
    ["co kha nang", "likely"],
    ["rat co kha nang", "chac chan co", "very likely"]] },
];
const FAMILY_MAPS = FAMILIES.map(f => {
  const m = new Map();
  f.levels.forEach((syns, i) => syns.forEach(s => m.set(s, i + 1)));
  return m;
});
const normLabel = (v) => searchNorm(v).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

// Tat ca gia tri cua cot cung thuoc 1 thang do da biet? -> { family, rank: Map(gia tri goc -> 1..5) }
function knownScale(distinct) {
  for (let i = 0; i < FAMILIES.length; i++) {
    const rank = new Map();
    let ok = true;
    for (const v of distinct) {
      const r = FAMILY_MAPS[i].get(normLabel(v));
      if (!r) { ok = false; break; }
      rank.set(v, r);
    }
    if (ok) return { labels: FAMILIES[i].labels, rank };
  }
  return null;
}

// ---- Tien ich nhan dang ----
const clean = (v) => {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? "Có" : "Không";
  const t = String(v).replace(/\s+/g, " ").trim();
  return t === "" ? null : t;
};
const NUM_RE = /^-?\d+(?:[.,]\d+)?$/;
const LEAD_RE = /^(\d{1,2})\s*(?:[-–—:.)]\s+\p{L}|\s+sao\b)/iu; // "5 - Rất hài lòng", "4 sao" (khong khop "3–4 người")
const toNumber = (v) => {
  if (typeof v === "number") return v;
  if (NUM_RE.test(v)) return parseFloat(v.replace(",", "."));
  const m = LEAD_RE.exec(v);
  return m ? parseInt(m[1], 10) : null;
};
const DATE_RE = /^\d{1,4}[/-]\d{1,2}[/-]\d{1,4}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?$/;
const TIME_HEADER = /^(dau thoi gian|timestamp|thoi gian|ngay gio|submitted|submit time|start time|end time|ngay (gui|nop|tra loi))\b/;
const PII_HEADER = /\b(email|e mail|gmail|ho ten|ho va ten|ten cua ban|ten cua anh|ten cua chi|so dien thoai|sdt|phone|zalo|cccd|cmnd|mssv|ma so sinh vien|ma nhan vien|dia chi cu the|full name)\b/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[\d\s.-]{9,14}$/;
const NUMBER_HEADER = /\b(tuoi|age|thu nhap|income|gia tien|so luong|bao nhieu|nam sinh|chieu cao|can nang|so nguoi|so thanh vien|so nam|doanh thu)\b/;
const NPS_HEADER = /\b(gioi thieu|recommend|nps)\b/;
const OPEN_HEADER = /\b(ly do|vi sao|tai sao|y kien|gop y|de xuat|kien nghi|nhan xet|mo ta|neu co|khac \(|ghi ro|giai thich)\b/;
const RATING_HEADER = /\b(muc do|danh gia|hai long|dong y|thuong xuyen|kha nang|quan trong|tan suat|cam nhan|uu tien)\b/;

// "Nhom [Cau hoi]" (dinh dang luoi tra loi cua Google Forms)
export function parseHeader(h) {
  const m = /^(.*?)\s*\[(.+)\]\s*$/s.exec(h);
  if (m && m[1].trim()) return { group: m[1].trim().slice(0, 200), question: m[2].trim().slice(0, 500) };
  return { group: null, question: h.slice(0, 500) };
}

// Tach tra loi "chon nhieu": ";" hoac "," (khong tach dau phay nam trong ngoac don)
const splitMulti = (v, delim) => (delim === ";" ? v.split(/\s*;\s*/) : v.split(/,\s*(?![^()]*\))/)).map(x => x.trim()).filter(Boolean);
function detectMulti(vals) {
  const wholeDistinct = new Set(vals).size;
  for (const delim of [";", ","]) {
    // it gia tri nguyen van lap lai nhieu (vd. "Khong, nhung co tham gia") -> la cau chon 1, khong tach dau phay
    if (delim === "," && wholeDistinct <= 5 && wholeDistinct <= vals.length / 4) continue;
    const parts = vals.map(v => splitMulti(v, delim));
    if (parts.filter(p => p.length > 1).length < Math.max(2, 0.15 * vals.length)) continue;
    const tokens = new Map();
    for (const p of parts) for (const t of p) tokens.set(t, (tokens.get(t) || 0) + 1);
    const total = [...tokens.values()].reduce((a, b) => a + b, 0);
    if (tokens.size <= 25 && total / tokens.size >= 2) return { delim, options: [...tokens.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]) };
  }
  return null;
}

// Chon thang so cho cot toan so nguyen nho
function numericScale(lo, hi) {
  const min = lo === 0 ? 0 : 1;
  const max = hi <= 5 ? 5 : hi <= 7 ? 7 : 10;
  return { min, max };
}

// Phan loai 1 cot -> mo ta kieu + ham doi gia tri o -> cau tra loi. forced = { type, min, max } do nguoi dung chon.
function typeColumn(header, vals, forced = {}) {
  const nonEmpty = vals.filter(v => v !== null);
  const n = nonEmpty.length;
  if (!n) return { type: "ignore", reason: "Cột trống" };
  const h = normLabel(header);
  if (forced.type === "ignore") return { type: "ignore", reason: "Bạn chọn bỏ qua" };
  if (!forced.type) {
    if (TIME_HEADER.test(h) || nonEmpty.every(v => typeof v === "string" && DATE_RE.test(v))) return { type: "ignore", reason: "Cột thời gian" };
    const strs = nonEmpty.filter(v => typeof v === "string");
    if (PII_HEADER.test(h) || (strs.length >= 0.5 * n && strs.filter(v => EMAIL_RE.test(v) || PHONE_RE.test(v)).length >= 0.5 * strs.length)) {
      return { type: "ignore", reason: "Thông tin cá nhân (không gửi cho AI)" };
    }
  }
  const nums = nonEmpty.map(toNumber);
  const numericShare = nums.filter(x => x !== null).length / n;
  const isNumeric = forced.type ? ["scale", "nps", "number"].includes(forced.type) && numericShare > 0 : numericShare >= 0.9;
  const strVals = nonEmpty.map(String);
  const distinct = [...new Set(strVals)];

  // ---- cot so ----
  if (isNumeric && forced.type !== "single_choice" && forced.type !== "multiple_choice" && forced.type !== "open_text") {
    const ok = nums.filter(x => x !== null);
    const lo = Math.min(...ok), hi = Math.max(...ok), allInt = ok.every(Number.isInteger);
    const distinctNums = new Set(ok).size;
    const smallInt = allInt && lo >= 0 && hi <= 10 && distinctNums <= 11 && distinctNums > 2;
    let type = forced.type;
    if (!type) {
      if (!smallInt || NUMBER_HEADER.test(h)) type = distinctNums <= 2 && allInt ? "single_choice" : "number";
      else type = NPS_HEADER.test(h) && hi > 7 ? "nps" : "scale";
    }
    if (type === "single_choice") { /* nhan 0/1: de xuong nhanh "phan loai" ben duoi */ }
    else if (type === "number") {
      return { type, conv: (v) => { const x = toNumber(v); return x === null ? undefined : x; } };
    } else if (type === "nps") {
      return { type, conv: (v) => { const x = toNumber(v); return Number.isInteger(x) && x >= 0 && x <= 10 ? x : undefined; } };
    } else {
      const auto = numericScale(lo, hi);
      const min = Number.isInteger(forced.min) ? forced.min : auto.min, max = Number.isInteger(forced.max) ? forced.max : auto.max;
      return { type: "scale", min, max, scale: [`${min}`, `${max}`],
        conv: (v) => { const x = toNumber(v); return Number.isInteger(x) && x >= min && x <= max ? x : undefined; } };
    }
  }

  // ---- cot chu ----
  if (!forced.type || forced.type === "scale") {
    const ks = distinct.length >= 1 ? knownScale(distinct) : null;
    if (ks) {
      return { type: "scale", min: 1, max: 5, scale: ks.labels, conv: (v) => ks.rank.get(String(v)) };
    }
  }
  const avgLen = strVals.reduce((a, v) => a + v.length, 0) / n;
  const asMulti = forced.type === "multiple_choice" ? (detectMulti(strVals) || { delim: strVals.some(v => v.includes(";")) ? ";" : ",", options: null })
    : (!forced.type && avgLen <= 80 ? detectMulti(strVals) : null);
  if (asMulti) {
    const opts = asMulti.options || [...new Set(strVals.flatMap(v => splitMulti(v, asMulti.delim)))].slice(0, 25);
    return { type: "multiple_choice", options: opts, conv: (v) => { const p = splitMulti(String(v), asMulti.delim); return p.length ? p : undefined; } };
  }
  const fewLong = distinct.length <= 8 && distinct.length <= n / 3; // vd. 3 khu vuc co ten dai
  const looksOpen = (avgLen > 40 && !fewLong) || (OPEN_HEADER.test(h) && distinct.length > 2);
  const asCategory = forced.type === "single_choice" || (!forced.type && !looksOpen && distinct.length <= 20 && (distinct.length <= n / 2 || distinct.length <= 5));
  if (asCategory) {
    const freq = new Map();
    for (const v of strVals) freq.set(v, (freq.get(v) || 0) + 1);
    const options = [...freq.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]).slice(0, 40);
    return { type: "single_choice", options, conv: (v) => (options.includes(String(v)) ? String(v) : undefined),
      // ung vien thang do chu la (xem resolveOrdinals)
      ordinalCandidate: !forced.type && options.length >= 3 && options.length <= 7 };
  }
  return { type: "open_text", conv: (v) => (typeof v === "string" ? v.slice(0, 2000) : String(v)) };
}

// table = { headers: [...], rows: [[...], ...] }; overrides = { "<chi so cot>": { type, min, max } }
export function buildDataset(table, overrides = {}) {
  const headers = Array.isArray(table?.headers) ? table.headers.map(h => String(h ?? "").replace(/\s+/g, " ").trim()) : [];
  const rawRows = Array.isArray(table?.rows) ? table.rows : [];
  if (!headers.length || !rawRows.length) throw new HttpError(400, "File không có dữ liệu. Dòng đầu tiên phải là tiêu đề cột, các dòng sau là câu trả lời.");
  let width = headers.length;
  while (width > 0 && !headers[width - 1] && !rawRows.some(r => clean(r?.[width - 1]) !== null)) width--;
  if (width > LIMITS.cols) throw new HttpError(413, `File có ${width} cột, tối đa ${LIMITS.cols} cột. Hãy bỏ bớt cột không cần phân tích.`);
  const rows = rawRows.map(r => (Array.isArray(r) ? r.slice(0, width).map(clean) : [])).filter(r => r.some(v => v !== null));
  if (!rows.length) throw new HttpError(400, "File không có dòng trả lời nào.");
  if (rows.length > LIMITS.rows) throw new HttpError(413, `File có ${rows.length} dòng trả lời, tối đa ${LIMITS.rows}. Hãy tách file.`);

  const questions = [], conv = [], ignored = [], pending = [];
  for (let j = 0; j < width; j++) {
    const header = headers[j] || `Cột ${j + 1}`;
    const forced = overrides?.[j] && typeof overrides[j] === "object" ? overrides[j] : {};
    const t = typeColumn(header, rows.map(r => r[j] ?? null), forced);
    if (t.type === "ignore") { ignored.push({ col: j, header: header.slice(0, 200), reason: t.reason }); continue; }
    const { group, question } = parseHeader(header);
    const q = { id: `q${questions.length + 1}`, question, type: t.type, required: false, options: t.options || [], col: j };
    if (group) q.group = group;
    if (t.type === "scale") { q.scale = t.scale; q.min = t.min; q.max = t.max; }
    questions.push(q); conv.push(t.conv);
    if (t.ordinalCandidate) pending.push(q.id);
  }
  if (!questions.length) throw new HttpError(400, "Không tìm thấy cột câu hỏi nào để phân tích.");

  const responses = [];
  for (const row of rows) {
    const a = {};
    questions.forEach((q, i) => {
      const v = row[q.col];
      if (v === null || v === undefined) return;
      const x = conv[i](v);
      if (x !== undefined && x !== null) a[q.id] = x;
    });
    if (Object.keys(a).length) responses.push(a);
  }
  if (!responses.length) throw new HttpError(400, "Không đọc được câu trả lời nào. Hãy kiểm tra lại định dạng file.");

  // Chi nho AI xep thu tu voi cot chu co the la thang do (cung nhom voi cac cau thang do khac, hoac tieu de nhu "muc do...");
  // cot nhan khau hoc (thu nhap, so nguoi, khu vuc...) giu nguyen de dung so sanh nhom.
  const scaleGroups = new Set(questions.filter(q => q.type === "scale" && q.group).map(q => q.group));
  const candidates = pending.filter(id => {
    const q = questions.find(x => x.id === id);
    return (q.group && scaleGroups.has(q.group)) || RATING_HEADER.test(normLabel(q.question));
  });
  return { questions, responses, ignored, candidates, rows_in: rows.length };
}

// ---- AI xep thu tu cac thang do chu la (1 lan goi chung cho nhieu cot) ----
const ORDER_SCHEMA = {
  type: "object",
  properties: { columns: { type: "array", items: { type: "object",
    properties: { id: { type: "integer" }, ordinal: { type: "boolean" }, order: { type: "array", items: { type: "string" } },
      low_label: { type: "string" }, high_label: { type: "string" } },
    required: ["id", "ordinal", "order", "low_label", "high_label"] } } },
  required: ["columns"],
};

export async function resolveOrdinals(ctx, llm, ds) {
  const cand = ds.candidates.map(id => ds.questions.find(q => q.id === id)).filter(Boolean).slice(0, 12);
  if (!cand.length) return 0;
  const listing = cand.map((q, i) => `[${i}] Câu: ${q.question.slice(0, 200)} | Các giá trị: ${q.options.map(o => JSON.stringify(o)).join(", ")}`).join("\n");
  const system = "Bạn là chuyên gia phân tích bảng hỏi. Viết tiếng Việt có dấu.";
  const user = `Với mỗi câu dưới đây, hãy xác định các giá trị trả lời có tạo thành MỘT THANG THỨ BẬC theo mức độ tăng dần hay không (vd. mức độ đồng ý, hài lòng, tần suất, khả năng).
Nếu có: ordinal = true, "order" = TẤT CẢ các giá trị, viết ĐÚNG NGUYÊN VĂN như đã cho, xếp từ mức THẤP nhất đến CAO nhất; low_label/high_label là nhãn ngắn của hai đầu thang.
Nếu là nhóm không có thứ bậc rõ ràng (khu vực, giới tính, thương hiệu, loại gạo, nghề nghiệp...): ordinal = false, order = [], nhãn để rỗng.

${listing}`;
  const out = await llmJson(ctx, llm, system, user, ORDER_SCHEMA, { temperature: 0, effort: "low" });
  let converted = 0;
  for (const c of out.columns || []) {
    const q = cand[c.id];
    if (!q || !c.ordinal || !Array.isArray(c.order)) continue;
    const byNorm = new Map(q.options.map(o => [normLabel(o), o]));
    const ordered = [...new Set(c.order.map(v => byNorm.get(normLabel(v))).filter(Boolean))];
    if (ordered.length !== q.options.length) continue; // AI bo sot / bia gia tri -> khong chuyen
    const rank = new Map(ordered.map((v, i) => [v, i + 1]));
    for (const r of ds.responses) if (q.id in r) { const k = rank.get(r[q.id]); if (k) r[q.id] = k; else delete r[q.id]; }
    q.type = "scale"; q.options = []; q.min = 1; q.max = ordered.length;
    q.scale = [String(c.low_label || "").trim().slice(0, 60) || ordered[0], String(c.high_label || "").trim().slice(0, 60) || ordered[ordered.length - 1]];
    converted++;
  }
  return converted;
}

// Cau dung de so sanh giua cac nhom nguoi tra loi: cau chon 1, 2-12 lua chon, it nhat 2 nhom du nguoi
export function pickSegments(questions, responses, max = 4) {
  return questions.filter(q => q.type === "single_choice" && !q.group && q.options.length >= 2 && q.options.length <= 12
    && q.options.filter(o => responses.filter(r => r[q.id] === o).length >= MIN_GROUP).length >= 2).slice(0, max).map(q => q.id);
}

// Ban xem truoc gui ve trinh duyet (khong chua du lieu tung nguoi)
export function datasetPreview(ds) {
  const n = ds.responses.length;
  return {
    n,
    questions: ds.questions.map(q => ({
      id: q.id, col: q.col, question: q.question, group: q.group || null, type: q.type, options: q.options.slice(0, 20),
      scale: q.scale || null, min: q.min ?? null, max: q.max ?? null, answered: ds.responses.filter(r => q.id in r).length,
    })),
    ignored: ds.ignored,
    segment_candidates: ds.questions.filter(q => q.type === "single_choice" && !q.group && q.options.length >= 2 && q.options.length <= 12).map(q => q.id),
    default_segments: pickSegments(ds.questions, ds.responses),
  };
}
