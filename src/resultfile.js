// Doc file KET QUA khao sat (Excel mau: file xuat tu Google Bieu mau) -> cau hoi + cau tra loi chuan hoa.
// Trinh duyet doc file .xlsx roi gui len dang "cot ma hoa tu dien" (xem public/table.js) de server it ton CPU:
//   { headers: [..], cols: [{ d: [gia tri khac nhau], x: [chi so vao d hoac null moi dong] }, ..] }
// Server KHONG tin du lieu do: kiem tra lai hinh dang, gioi han, va tu suy ra loai cau hoi tu gia tri thuc te.
import { HttpError } from "./http.js";
import { searchNorm } from "./questions.js";

export const RESULT_LIMITS = { rows: 1000, questions: 50, cell: 2000, option: 200, options: 20 };
const TEMPLATE_HELP = "Chỉ nhận file Excel đúng mẫu: dòng 1 là tiêu đề, cột đầu tiên là “Dấu thời gian”, mỗi cột sau là một câu hỏi, mỗi dòng là một người trả lời (file kết quả xuất từ Google Biểu mẫu). Hãy tải file mẫu và dán dữ liệu của bạn vào.";

const key = (s) => searchNorm(s).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
const colName = (i) => { let s = ""; for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

// ---- Thang do dang chu (Likert): moi muc la danh sach cach viet (da bo dau, chu thuong) ----
const SCALES = [
  { name: "dong_y", labels: ["Hoàn toàn không đồng ý", "Hoàn toàn đồng ý"], levels: [
    ["hoan toan khong dong y", "rat khong dong y"], ["khong dong y"],
    ["phan van", "trung lap", "binh thuong", "khong y kien", "khong chac chan"], ["dong y"], ["hoan toan dong y", "rat dong y"]] },
  { name: "hai_long", labels: ["Rất không hài lòng", "Rất hài lòng"], levels: [
    ["rat khong hai long", "hoan toan khong hai long"], ["khong hai long"], ["binh thuong", "trung lap", "phan van"],
    ["hai long"], ["rat hai long", "hoan toan hai long"]] },
  { name: "quan_trong", labels: ["Hoàn toàn không quan trọng", "Rất quan trọng"], levels: [
    ["hoan toan khong quan trong", "rat khong quan trong"], ["khong quan trong", "it quan trong"], ["binh thuong", "trung lap", "phan van"],
    ["quan trong"], ["rat quan trong", "hoan toan quan trong"]] },
  { name: "tan_suat", labels: ["Không bao giờ", "Luôn luôn"], levels: [
    ["khong bao gio"], ["hiem khi"], ["thinh thoang", "doi khi"], ["thuong xuyen", "hay"], ["luon luon", "luon"]] },
  { name: "chat_luong", labels: ["Rất kém", "Rất tốt"], levels: [
    ["rat te", "rat kem"], ["te", "kem"], ["binh thuong", "trung binh"], ["tot"], ["rat tot"]] },
].map(s => ({ ...s, map: new Map(s.levels.flatMap((names, i) => names.map(n => [n, i + 1]))) }));

const IDENTITY_HEADER = /^(ho va ten|ho ten|ten cua ban|ten cua anh chi|full ?name|name|e ?mail|dia chi e ?mail|email address|so dien thoai|sdt|phone|ma so sinh vien|mssv|ma nhan vien)\b/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Tach "A, B, C" (Google Bieu mau xuat cau hoi nhieu lua chon), khong tach dau phay trong ngoac "(Quan 1, 3, 4)"
const splitMulti = (v) => v.split(/,\s*(?![^()]*\))/).map(t => t.trim()).filter(Boolean);

// Sap xep lua chon dang khoang (Duoi 10 / Tu 10 den 20 / Tren 50) theo so; khong co so -> nhieu nguoi chon nhat truoc
function sortOptions(entries) {
  const num = (t) => {
    const m = /\d+(?:[.,]\d+)?/.exec(t);
    if (!m) return null;
    const k = key(t);
    return parseFloat(m[0].replace(",", ".")) + (/^(duoi|it hon|<)/.test(k) ? -0.5 : /^(tren|hon|tu \d+ tro len|>)/.test(k) ? 0.5 : 0);
  };
  const keys = entries.map(([t]) => num(t));
  if (keys.every(k => k !== null)) return entries.map((e, i) => [e, keys[i]]).sort((a, b) => a[1] - b[1]).map(x => x[0][0]);
  return [...entries].sort((a, b) => b[1] - a[1]).map(e => e[0]);
}

function questionText(header) {
  // Google Bieu mau dang luoi: "Phan A. Ten phan [Noi dung cau]"
  const m = /^(.*?)\s*\[(.+)\]\s*$/s.exec(header);
  const group = m ? m[1].trim().slice(0, 120) : "";
  let text = (m ? m[2] : header).replace(/^câu\s*\d+\s*[:.\-)]\s*/i, "").trim();
  return { group, text: text.slice(0, 500) || header.slice(0, 500) };
}

// Kiem tra hinh dang du lieu gui len (khong tin trinh duyet)
function checkShape(input) {
  const headers = input?.headers, cols = input?.cols;
  if (!Array.isArray(headers) || !Array.isArray(cols) || headers.length !== cols.length || !headers.length) {
    throw new HttpError(400, "File không đọc được hoặc không đúng mẫu. " + TEMPLATE_HELP);
  }
  if (headers.length > RESULT_LIMITS.questions + 1) {
    throw new HttpError(400, `File có ${headers.length - 1} cột câu hỏi, tối đa ${RESULT_LIMITS.questions} cột. ` + TEMPLATE_HELP);
  }
  const n = Array.isArray(cols[0]?.x) ? cols[0].x.length : 0;
  if (n < 1) throw new HttpError(400, "File chưa có dòng trả lời nào (ngoài dòng tiêu đề).");
  if (n > RESULT_LIMITS.rows) throw new HttpError(400, `File có ${n} dòng, tối đa ${RESULT_LIMITS.rows} dòng trả lời. Hãy tách file nhỏ hơn.`);
  cols.forEach((c, i) => {
    if (!c || !Array.isArray(c.d) || !Array.isArray(c.x) || c.x.length !== n || c.d.length > n) {
      throw new HttpError(400, `Cột ${colName(i)} có số dòng không khớp. ` + TEMPLATE_HELP);
    }
    for (const j of c.x) if (j !== null && !(Number.isInteger(j) && j >= 0 && j < c.d.length)) {
      throw new HttpError(400, `Cột ${colName(i)} chứa dữ liệu không hợp lệ.`);
    }
  });
  return n;
}

export function parseResultFile(input) {
  const n = checkShape(input);
  const headers = input.headers.map(h => String(h ?? "").replace(/\s+/g, " ").trim());
  if (!["dau thoi gian", "timestamp"].includes(key(headers[0]))) {
    throw new HttpError(400, "File không đúng mẫu: cột A phải có tiêu đề “Dấu thời gian”. " + TEMPLATE_HELP);
  }
  const seen = new Map(), skipped = [], notes = [], questions = [], columns = [];
  const skip = (header, reason) => skipped.push({ header: header.slice(0, 120), reason });

  for (let c = 1; c < headers.length; c++) {
    let header = headers[c];
    if (!header) throw new HttpError(400, `Cột ${colName(c)} chưa có tiêu đề (dòng 1). ` + TEMPLATE_HELP);
    seen.set(header, (seen.get(header) || 0) + 1);
    if (seen.get(header) > 1) header = `${header} (${seen.get(header)})`;

    // Gia tri cua cot: chuan hoa tren TUNG GIA TRI KHAC NHAU (rat it so voi so dong)
    const { d, x } = input.cols[c];
    const vals = d.map(v => (typeof v === "number" && Number.isFinite(v) ? v : String(v ?? "").replace(/\s+/g, " ").trim().slice(0, RESULT_LIMITS.cell)));
    const counts = new Array(vals.length).fill(0);
    for (let i = 0; i < n; i++) if (x[i] !== null) counts[x[i]]++;
    const used = [];
    vals.forEach((v, di) => { if (counts[di] && v !== "") used.push(di); });
    const answered = used.reduce((s, di) => s + counts[di], 0);
    if (!answered) { skip(header, "không có câu trả lời nào"); continue; }

    // Cot chua thong tin ca nhan -> bo qua (khong dua vao phan tich, khong gui AI)
    const sample = used.slice(0, 30).filter(di => typeof vals[di] === "string");
    if (IDENTITY_HEADER.test(key(header)) || (sample.length >= 5 && sample.filter(di => EMAIL.test(vals[di])).length >= 0.8 * sample.length)) {
      skip(header, "có thể chứa thông tin cá nhân"); continue;
    }

    const { group, text } = questionText(header);
    const strs = used.every(di => typeof vals[di] === "string");
    const nums = used.every(di => typeof vals[di] === "number");
    let q = null, convert = null;

    // 1) Thang chu (Dong y / Khong dong y ...): moi gia tri deu thuoc cung mot thang
    if (strs) {
      const ks = new Map(used.map(di => [di, key(vals[di])]));
      const scale = SCALES.find(s => used.every(di => s.map.has(ks.get(di))));
      if (scale) {
        const lv = new Map(used.map(di => [di, scale.map.get(ks.get(di))]));
        q = { type: "scale", options: [], scale: scale.labels };
        convert = (di) => lv.get(di);
      }
    }
    // 2) So: 1-5 -> thang, 0-10 -> NPS, it gia tri khac nhau -> lua chon
    if (!q && nums) {
      const ints = used.every(di => Number.isInteger(vals[di]));
      const lo = Math.min(...used.map(di => vals[di])), hi = Math.max(...used.map(di => vals[di]));
      if (ints && lo >= 1 && hi <= 5) {
        q = { type: "scale", options: [], scale: ["Thấp nhất (1)", "Cao nhất (5)"] };
        convert = (di) => vals[di];
        notes.push(`Cột “${text.slice(0, 60)}” chứa số 1–5 nên được coi là thang điểm 1–5.`);
      } else if (ints && lo >= 0 && hi <= 10 && hi > 5) {
        q = { type: "nps", options: [] };
        convert = (di) => vals[di];
        notes.push(`Cột “${text.slice(0, 60)}” chứa số 0–10 nên được coi là điểm giới thiệu (NPS).`);
      } else if (used.length <= 12) {
        vals.forEach((v, di) => { if (typeof v === "number") vals[di] = String(v); });
      } else { skip(header, "cột số không phân loại được"); continue; }
    }
    // 3) Chu: mot lua chon / nhieu lua chon / cau mo
    if (!q) {
      const maxLen = Math.max(...used.map(di => String(vals[di]).length));
      const D = used.length;
      // Nhieu lua chon (o chon): cac gia tri la to hop tach bang dau phay tu mot tap nho lua chon.
      // Chi coi la nhieu lua chon khi so to hop khac nhau NHIEU HON so lua chon le -> khong nham voi dap an co dau phay
      // kieu "Khong, nhung co tham gia quyet dinh".
      if (maxLen <= 400 && used.some(di => String(vals[di]).includes(","))) {
        const tokens = new Map();
        let ok = true, multi = false;
        for (const di of used) {
          const parts = splitMulti(String(vals[di]));
          if (parts.length > 1) multi = true;
          for (const t of parts) {
            tokens.set(t, (tokens.get(t) || 0) + counts[di]);
            if (tokens.size > RESULT_LIMITS.options) { ok = false; break; }
          }
          if (!ok) break;
        }
        if (ok && multi && D > tokens.size && [...tokens.keys()].every(t => t.length <= RESULT_LIMITS.option)
          && [...tokens.values()].reduce((x, y) => x + y, 0) / tokens.size >= 2) {
          q = { type: "multiple_choice", options: sortOptions([...tokens]) };
          const set = new Set(q.options);
          convert = (di) => splitMulti(String(vals[di])).filter(t => set.has(t));
        }
      }
      if (!q && maxLen <= RESULT_LIMITS.option && D <= RESULT_LIMITS.options && D <= Math.max(2, answered * 0.5)) {
        const opts = sortOptions(used.map(di => [String(vals[di]), counts[di]]));
        q = { type: opts.length > 6 ? "dropdown" : "single_choice", options: opts };
        convert = (di) => String(vals[di]);
      }
      if (!q) { q = { type: "open_text", options: [] }; convert = (di) => String(vals[di]); }
    }

    // Lua chon: moi gia tri trong file phai nam trong danh sach lua chon (khong bi cat bot)
    questions.push({ id: `q${questions.length + 1}`, question: text, group, type: q.type, required: false, options: q.options, ...(q.scale ? { scale: q.scale } : {}) });
    const map = new Map(used.map(di => [di, convert(di)]));
    columns.push({ x, map });
  }
  if (!questions.length) throw new HttpError(400, "Không tìm thấy cột câu hỏi nào có dữ liệu. " + TEMPLATE_HELP);
  if (questions.length > RESULT_LIMITS.questions) throw new HttpError(400, `File có ${questions.length} câu hỏi, tối đa ${RESULT_LIMITS.questions}.`);

  const responses = [];
  for (let i = 0; i < n; i++) {
    const a = {};
    for (let k = 0; k < questions.length; k++) {
      const xi = columns[k].x[i];
      if (xi === null) continue;
      const v = columns[k].map.get(xi);
      if (v === undefined || (Array.isArray(v) && !v.length)) continue;
      a[questions[k].id] = v;
    }
    if (Object.keys(a).length) responses.push(a);
  }
  if (!responses.length) throw new HttpError(400, "Không có dòng trả lời nào có dữ liệu.");
  return { questions, responses, skipped, notes, rows: n };
}

// Mo ta ngan gon de hien tren giao dien xem truoc
export const TYPE_LABELS = { scale: "thang 1-5", rating: "đánh giá sao", nps: "NPS 0-10", single_choice: "chọn 1", dropdown: "chọn 1 (danh sách)",
  multiple_choice: "chọn nhiều", open_text: "câu hỏi mở" };
