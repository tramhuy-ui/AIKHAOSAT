// Phia TRINH DUYET: doc file nguoi dung chon roi goi API. Server khong phai giai ma xlsx/docx/pdf (tiet kiem CPU goi free Cloudflare).
// Dung duoc nhu ES module: import { readTable, readDocumentText, importSurveyFile, uploadResults, runAnalysis } from "./import-client.js";
// Thu vien doc file duoc nap khi can tu cdnjs (neu trang cua ban co CSP thi cho phep https://cdnjs.cloudflare.com).

const LIBS = {
  xlsx: "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js",
  mammoth: "https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.4.2/mammoth.browser.min.js",
  pdf: "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
  pdfWorker: "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js",
};
const loaded = {};
const loadScript = (key) => (loaded[key] ||= new Promise((resolve, reject) => {
  const s = document.createElement("script");
  s.src = LIBS[key]; s.onload = resolve; s.onerror = () => reject(new Error("Không tải được thư viện đọc file. Kiểm tra kết nối mạng."));
  document.head.appendChild(s);
}));
const ext = (file) => (file.name.split(".").pop() || "").toLowerCase();
const MAX_FILE = 10 * 1024 * 1024;

async function readWorkbook(file) {
  if (file.size > MAX_FILE) throw new Error("File quá lớn (tối đa 10 MB).");
  await loadScript("xlsx");
  // CSV: doc dang chu de giu dung tieng Viet (UTF-8)
  return ext(file) === "csv" || ext(file) === "tsv"
    ? XLSX.read(await file.text(), { type: "string", cellDates: true })
    : XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
}

// ---- File ket qua (.xlsx/.xls/.csv) -> { headers, rows, sheets, sheet } ----
// Dong dau = tieu de cot (nhu file "Cau tra loi" xuat tu Google Forms). Moi dong sau = 1 nguoi tra loi.
export async function readTable(file, sheetName) {
  const wb = await readWorkbook(file);
  const sheet = sheetName && wb.SheetNames.includes(sheetName) ? sheetName : wb.SheetNames[0];
  const aoa = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, raw: true, defval: null });
  if (aoa.length < 2) throw new Error("File cần có dòng tiêu đề và ít nhất 1 dòng trả lời.");
  return { headers: aoa[0].map(h => (h === null ? "" : String(h))), rows: aoa.slice(1), sheets: wb.SheetNames, sheet };
}

// ---- File khao sat (.docx/.xlsx/.xls/.csv/.pdf/.txt/.md) -> van ban thuan ----
export async function readDocumentText(file) {
  const e = ext(file);
  if (file.size > MAX_FILE) throw new Error("File quá lớn (tối đa 10 MB).");
  if (["txt", "md"].includes(e)) return file.text();
  if (e === "docx") {
    await loadScript("mammoth");
    return (await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })).value;
  }
  if (["xlsx", "xls", "csv", "tsv"].includes(e)) {
    const wb = await readWorkbook(file);
    return wb.SheetNames.map(n => `## ${n}\n${XLSX.utils.sheet_to_csv(wb.Sheets[n], { blankrows: false })}`).join("\n\n");
  }
  if (e === "pdf") {
    await loadScript("pdf");
    pdfjsLib.GlobalWorkerOptions.workerSrc = LIBS.pdfWorker;
    const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    const pages = [];
    for (let i = 1; i <= Math.min(pdf.numPages, 40); i++) {
      const content = await (await pdf.getPage(i)).getTextContent();
      pages.push(content.items.map(it => it.str + (it.hasEOL ? "\n" : " ")).join(""));
    }
    return pages.join("\n\n");
  }
  throw new Error("Định dạng chưa hỗ trợ. Hãy dùng .docx, .xlsx, .csv, .pdf (có chữ) hoặc .txt.");
}

// ---- API ----
async function api(method, path, body) {
  const res = await fetch(path, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Lỗi ${res.status}`);
  return data;
}

// "Khao sat cua toi" -> chon file khao sat -> AI tao ban nhap. Tra ve { id, title, source, truncated, questions }.
// Mo trang sua khao sat cua id do de nguoi dung kiem tra truoc khi dang.
export async function importSurveyFile(file, { anonymous = false } = {}) {
  const text = (await readDocumentText(file)).slice(0, 60000); // server chi dung ~15.000 ky tu dau
  return api("POST", "/api/ai/import", { text, filename: file.name, anonymous });
}

// Tai file ket qua len. overrides = { "<chi so cot>": { type: "scale"|"single_choice"|"multiple_choice"|"open_text"|"number"|"nps"|"ignore", min, max } }
// Tra ve ban xem truoc: n, questions[{id,col,question,group,type,...}], ignored[], default_segments[]. Goi lai voi {id} de thay the.
export async function uploadResults(table, { name, overrides, id } = {}) {
  return api("POST", "/api/datasets", { name, id, overrides, table: { headers: table.headers, rows: table.rows } });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Moi buoc co the tra { wait: giay } khi cham gioi han toc do cua AI -> doi roi goi lai dung buoc do.
async function step(path, body, usage, onProgress, label) {
  for (;;) {
    const t0 = Date.now();
    const out = await api("POST", path, body);
    usage.seconds += (Date.now() - t0) / 1000;
    if (out.wait === undefined) return out;
    usage.waited += out.wait;
    for (let left = out.wait; left > 0; left--) { onProgress?.({ label, waiting: left, provider: out.label }); await sleep(1000); }
  }
}

// Phan tich AI cho bo du lieu da tai len. opts: { segments: ["q38", ...], purpose, decision, onProgress({label, waiting?}) }
export async function runAnalysis(id, opts = {}) {
  const usage = { tokens: 0, calls: 0, waited: 0, seconds: 0 };
  const base = `/api/datasets/${id}/analyze`;
  const { run, open_questions: open } = await api("POST", `${base}/start`, {});
  const themes = {};
  for (const qid of open) {
    opts.onProgress?.({ label: `Nhóm ý kiến mở ${qid}` });
    const r = await step(`${base}/themes`, { run, qid }, usage, opts.onProgress, `Nhóm ý kiến mở ${qid}`);
    themes[qid] = { themes: r.themes, no_content: r.no_content };
    usage.tokens += r.usage?.tokens || 0; usage.calls += r.usage?.calls || 0;
  }
  opts.onProgress?.({ label: "Viết tóm tắt" });
  return step(`${base}/summary`, { run, themes, usage, segments: opts.segments, purpose: opts.purpose, decision: opts.decision }, usage, opts.onProgress, "Viết tóm tắt");
}
