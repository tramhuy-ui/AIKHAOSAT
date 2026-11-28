// Tien ich phia trinh duyet cho file Excel/CSV (dung chung cho trang "Phan tich ket qua" va "Tai file len").
// Nhan `rows` = mang cac dong (mang cac o) do SheetJS doc: XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null }).
(function (root) {
  const blank = (v) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");
  const plain = (v) => (typeof v === "number" ? (Number.isFinite(v) ? v : null) : typeof v === "boolean" ? (v ? "TRUE" : "FALSE")
    : v instanceof Date ? v.toISOString() : String(v).replace(/\s+/g, " ").trim());
  const norm = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().trim();
  const isTimestamp = (h) => ["dau thoi gian", "timestamp"].includes(norm(h));

  // Ma hoa tung cot theo tu dien: { d: [gia tri khac nhau], x: [chi so | null moi dong] } -> gui len nhe, server doc nhanh
  function encodeResult(rows) {
    const head = (rows[0] || []).map(h => (blank(h) ? "" : String(h).replace(/\s+/g, " ").trim()));
    while (head.length && head[head.length - 1] === "") head.pop(); // bo cac cot trang o cuoi
    const body = rows.slice(1).filter(r => Array.isArray(r) && r.some(v => !blank(v)));
    const cols = head.map((_, c) => {
      const index = new Map(), d = [], x = [];
      for (const r of body) {
        const v = r[c];
        if (blank(v)) { x.push(null); continue; }
        const p = plain(v);
        if (p === null) { x.push(null); continue; }
        const k = typeof p + ":" + p;
        if (!index.has(k)) { index.set(k, d.length); d.push(p); }
        x.push(index.get(k));
      }
      return { d, x };
    });
    return { headers: head, cols };
  }

  // Van ban mo ta de AI tao khao sat tu file Excel/CSV:
  // - file ket qua (cot dau "Dau thoi gian"): moi cot la mot cau hoi, kem cac dap an thuong gap
  // - file khac: ghi lai noi dung cac dong
  function sheetToText(rows, maxChars) {
    maxChars = maxChars || 15000;
    const head = rows[0] || [];
    let out = "";
    if (head.length && isTimestamp(head[0])) {
      const body = rows.slice(1).filter(r => Array.isArray(r));
      out += "File là bảng kết quả khảo sát: mỗi cột là một câu hỏi, kèm các đáp án thấy trong dữ liệu.\n";
      for (let c = 1; c < head.length; c++) {
        if (blank(head[c])) continue;
        const seen = new Map();
        for (const r of body) if (!blank(r[c])) { const v = String(plain(r[c])).slice(0, 120); seen.set(v, (seen.get(v) || 0) + 1); }
        const list = [...seen.keys()];
        const many = list.length > 12 || list.some(v => v.length > 90);
        out += `- Câu hỏi: ${String(head[c]).replace(/\s+/g, " ").trim()}\n`;
        out += many ? `  (dạng trả lời tự do; ví dụ: ${list.slice(0, 2).join(" / ")})\n` : `  Đáp án thấy trong file: ${list.join("; ")}\n`;
        if (out.length > maxChars) break;
      }
    } else {
      for (const r of rows.slice(0, 400)) {
        const line = (r || []).filter(v => !blank(v)).map(v => String(plain(v))).join(" | ");
        if (line) out += line + "\n";
        if (out.length > maxChars) break;
      }
    }
    return out.slice(0, maxChars);
  }

  const api = { encodeResult, sheetToText, isTimestamp, norm };
  root.KSTable = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
