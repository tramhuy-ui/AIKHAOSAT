// Phan tich ket qua tu file Excel/CSV nguoi dung tai len (muc "Phan tich ket qua").
// Luong: tai file len -> he thong nhan dang cot/thang do (bang code) -> luu bo du lieu -> phan tich AI theo tung buoc
// (giong phan tich khao sat trong he thong: start -> themes (cau mo) -> summary), tinh ca luot "ana" cua nguoi dung.
import { HttpError, json, readJson, now, randomHex } from "./http.js";
import { TOPICS } from "./questions.js";
import { WaitSignal } from "./llm.js";
import { computeStats, analyzeOpenText, summarize } from "./survey.js";
import { buildDataset, resolveOrdinals, pickSegments, datasetPreview, LIMITS } from "./import.js";

const MAX_BODY = 4 * 1024 * 1024;   // JSON gui len (bang du lieu)
const MAX_STORED = 1_800_000;       // D1: moi dong toi da 2 MB
const MAX_DATASETS = 20;            // so bo du lieu toi da moi nguoi dung

const cleanName = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 150);

async function load(db, id) {
  if (!/^[a-f0-9]{10}$/.test(id || "")) return null;
  const row = await db.prepare("SELECT * FROM datasets WHERE id = ?").bind(id).first();
  if (!row) return null;
  return { ...row, data: JSON.parse(row.data), analysis: row.analysis ? JSON.parse(row.analysis) : null };
}

// ctx: { request, env, url, path, method, db, cfg, llm, user, quota: {assert, add, info}, runs: {check, step} }
export async function handleDatasets({ request, env, url, path, method, db, cfg, llm, user, quota, runs }) {
  const can = (ds) => ds.owner_id === user.id || user.is_admin;

  // ---------- danh sach ----------
  if (path === "/api/datasets" && method === "GET") {
    const { results } = await db.prepare(
      `SELECT id, name, created, updated, analysis IS NOT NULL AS analyzed,
              json_array_length(data, '$.responses') AS n, json_array_length(data, '$.questions') AS questions
       FROM datasets WHERE owner_id = ? ORDER BY updated DESC`).bind(user.id).all();
    return json(results.map(r => ({ ...r, analyzed: !!r.analyzed })));
  }

  // ---------- tai file len (tao moi hoac thay the) ----------
  if (path === "/api/datasets" && method === "POST") {
    const b = await readJson(request, MAX_BODY);
    const name = cleanName(b.name) || "Bộ dữ liệu không tên";
    let existing = null;
    if (b.id) {
      existing = await load(db, String(b.id));
      if (!existing || !can(existing)) throw new HttpError(404, "Không tìm thấy bộ dữ liệu.");
    } else {
      const n = (await db.prepare("SELECT COUNT(*) AS n FROM datasets WHERE owner_id = ?").bind(user.id).first()).n;
      if (n >= MAX_DATASETS) throw new HttpError(409, `Bạn đã lưu ${MAX_DATASETS} bộ dữ liệu. Hãy xóa bớt trước khi tải thêm.`);
    }
    const ds = buildDataset(b.table, b.overrides || {});

    // AI chi xep thu tu cac thang do chu la (neu co). Loi/het han muc -> giu nguyen la cau chon 1, khong lam hong viec tai file.
    let ordinal = { converted: 0, candidates: ds.candidates.length, note: null };
    if (ds.candidates.length) {
      const usage = { tokens: 0, calls: 0 };
      try {
        await quota.assert(user, "ana");
        ordinal.converted = await resolveOrdinals({ db, cfg, usage }, llm, ds);
      } catch (e) {
        ordinal.note = e instanceof WaitSignal ? "AI đang bận, một số cột thang đo chữ được giữ dạng lựa chọn." : "Không nhận dạng được thang đo bằng AI, các cột đó được giữ dạng lựa chọn.";
      }
      if (usage.tokens) await quota.add(user.id, "ana", 0, usage.tokens);
    }

    const data = { questions: ds.questions, responses: ds.responses, ignored: ds.ignored,
      purpose: existing?.data.purpose || "", decision: existing?.data.decision || "", segments: null };
    data.segments = pickSegments(data.questions, data.responses);
    const text = JSON.stringify(data);
    if (text.length > MAX_STORED) throw new HttpError(413, "Dữ liệu quá lớn để lưu. Hãy bỏ bớt cột hoặc dòng.");
    const id = existing?.id || randomHex(5);
    if (existing) {
      await db.prepare("UPDATE datasets SET name = ?, data = ?, analysis = NULL, updated = ? WHERE id = ?").bind(name, text, now(), id).run();
    } else {
      await db.prepare("INSERT INTO datasets (id, owner_id, name, data, created, updated) VALUES (?, ?, ?, ?, ?, ?)").bind(id, user.id, name, text, now(), now()).run();
    }
    return json({ id, name, limits: LIMITS, ordinal, ...datasetPreview(ds) });
  }

  const m = /^\/api\/datasets\/([a-f0-9]{10})(?:\/(.+))?$/.exec(path);
  if (!m) throw new HttpError(404, "Không tìm thấy.");
  const [, id, action = ""] = m;
  const ds = await load(db, id);
  if (!ds || !can(ds)) throw new HttpError(404, "Không tìm thấy bộ dữ liệu.");
  const { questions, responses } = ds.data;

  if (!action && method === "GET") {
    return json({ id, name: ds.name, created: ds.created, updated: ds.updated, purpose: ds.data.purpose, decision: ds.data.decision,
      ...datasetPreview(ds.data), analysis: ds.analysis });
  }

  if (!action && method === "POST") { // doi ten / muc dich / quyet dinh can dua ra
    const b = await readJson(request);
    const data = { ...ds.data };
    if ("purpose" in b) data.purpose = String(b.purpose ?? "").trim().slice(0, 1000);
    if ("decision" in b) data.decision = String(b.decision ?? "").trim().slice(0, 500);
    await db.prepare("UPDATE datasets SET name = ?, data = ?, updated = ? WHERE id = ?")
      .bind("name" in b ? cleanName(b.name) || ds.name : ds.name, JSON.stringify(data), now(), id).run();
    return json({ ok: true });
  }

  if (action === "delete" && method === "POST") {
    await db.batch([
      db.prepare("DELETE FROM analysis_runs WHERE survey_id = ?").bind(id),
      db.prepare("DELETE FROM datasets WHERE id = ?").bind(id),
    ]);
    return json({ ok: true });
  }

  // ---------- phan tich AI ----------
  if (method === "POST" && action.startsWith("analyze/")) {
    const b = await readJson(request);
    const openIds = questions.filter(q => q.type === "open_text" && responses.some(r => q.id in r)).map(q => q.id);

    if (action === "analyze/start") {
      await quota.assert(user, "ana");
      const run = randomHex(8);
      await db.batch([
        db.prepare("INSERT INTO analysis_runs (id, survey_id, user_id, created) VALUES (?, ?, ?, ?)").bind(run, id, user.id, now()),
        db.prepare("DELETE FROM analysis_runs WHERE created < ?").bind(now() - 86400),
      ]);
      await quota.add(user.id, "ana", 1, 0);
      return json({ run, open_questions: openIds, default_segments: ds.data.segments || pickSegments(questions, responses), quota: await quota.info(user) });
    }

    const run = await runs.check(b.run, { id, questions }, user);

    if (action === "analyze/themes") {
      const q = questions.find(q => q.id === b.qid && q.type === "open_text");
      if (!q) throw new HttpError(400, "Câu hỏi mở không hợp lệ.");
      const texts = computeStats([q], responses)[0].texts;
      if (!texts.length) return json({ themes: [], no_content: 0, usage: { tokens: 0, calls: 0 } });
      const purpose = ds.data.purpose || ds.name;
      const { result, usage } = await runs.step(run, user, (usage) => analyzeOpenText({ db, cfg, usage }, llm, purpose, q.question, texts));
      return json({ ...result, usage });
    }

    if (action === "analyze/summary") {
      const validSeg = (qid) => questions.some(q => q.id === qid && q.type === "single_choice" && !q.group);
      const segs = (Array.isArray(b.segments) ? b.segments : ds.data.segments || []).map(String).filter(validSeg).slice(0, 4);
      const purpose = String(b.purpose ?? ds.data.purpose ?? "").trim().slice(0, 1000) || ds.name;
      const decision = String(b.decision ?? ds.data.decision ?? "").trim().slice(0, 500);
      const survey = { title: ds.name, description: "", purpose, decision, topic: TOPICS[b.topic] ? b.topic : "khac", questions };
      const { result: analysis, usage } = await runs.step(run, user,
        (usage) => summarize({ db, cfg, usage }, llm, survey, responses, b.themes || {}, decision, segs));
      const prev = b.usage || {};
      analysis.usage = {
        tokens: usage.tokens + (parseInt(prev.tokens, 10) || 0), calls: usage.calls + (parseInt(prev.calls, 10) || 0),
        waited: Math.max(0, parseFloat(prev.waited) || 0), seconds: Math.max(0, parseFloat(prev.seconds) || 0),
      };
      analysis.dataset = { id, name: ds.name };
      const data = { ...ds.data, purpose: "purpose" in b ? purpose : ds.data.purpose, decision: "decision" in b ? decision : ds.data.decision };
      await db.prepare("UPDATE datasets SET analysis = ?, data = ?, updated = ? WHERE id = ?").bind(JSON.stringify(analysis), JSON.stringify(data), now(), id).run();
      return json(analysis);
    }
  }
  throw new HttpError(404, "Không tìm thấy.");
}
