import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { supabase } from "./lib/supabase";

// FreeMedTrain: all questions come from Supabase. No questions are embedded here.
// Student history, notes, and preferences are stored only in this browser.
// Browse by block and past-attempt review make no additional Supabase writes.
const STORAGE_PREFIX = "freemedtrain:student:v1:";
const PAGE_SIZE = 200;
const MAX_LOADED_QUESTIONS = 1000; // Initial safety limit; add server-side pagination as the bank grows.
const EMPTY_STORE = { ownerId: null, displayName: "", records: {}, history: [], session: null };

// Student-generated batches are stored as compact JSON files in Supabase Storage.
// The database stores only one lightweight metadata row per batch.
const BATCH_BUCKET = "question-batches";
const EQUATION_BUCKET = "equation-batches";
const MAX_EQUATION_BATCHES = 30;
const MAX_EQUATIONS_LOADED = 1000;
const MAX_EQUATIONS_PER_FILE = 50;
const MAX_EQUATION_FILE_BYTES = 512 * 1024;
const MAX_BATCH_QUESTIONS = 50;
const MAX_BATCH_BYTES = 512 * 1024;
const MAX_APPROVED_BATCHES = 30;
const MAX_SAVED_EXAMS = 50; // Scores and answer selections for the latest 50 exams.
const MAX_DETAILED_REVIEWS = 15; // Full question snapshots for the latest 15 exams.

// Keep recent detailed reviews while retaining older exam summaries and selected answers.
// These data live only in the student's browser, not in Supabase.
function compactAttemptHistory(items) {
  return items.slice(0, MAX_SAVED_EXAMS).map((exam, index) => index < MAX_DETAILED_REVIEWS ? exam : ({
    ...exam,
    details: Array.isArray(exam.details) ? exam.details.map((entry) => ({ id: entry.id, selected: entry.selected })) : []
  }));
}
const CHATGPT_BATCH_PROMPT = "You are creating ORIGINAL medical study questions for the FreeMedTrain community question bank, using only course material I am permitted to use and share as a source of medical facts.\n\nCOPYRIGHT AND INTEGRITY REQUIREMENTS\n- Write new questions in your own original wording and structure, even if the course materials include questions. Do NOT copy, closely paraphrase, or reconstruct instructor-written practice quizzes, professor exams, textbooks, commercial question banks, USMLE/COMLEX questions, or recalled/protected exam questions.\n- Do not include assessment items supplied in confidence, patient-identifying details, or materials whose use violates course or institution rules.\n- Reference permitted lecture/document names as sources for concepts only, without inventing citations or page numbers. Do not reproduce lengthy source passages.\n- AI-assisted output is NOT automatically copyright-safe. Check that every question is independently written, medically accurate, and permissible to share. If sources are insufficient, generate fewer questions.\n\nTASK\nCreate up to 25 high-quality, ORIGINAL single-best-answer multiple-choice practice questions, based on the permitted study materials in this ChatGPT Project. Group each item by its medical SUBJECT (e.g. Anatomy, Pathology, Physiology), TOPIC (specific subject topic), and COURSE BLOCK (e.g. Block 1, Block 2, Block 3, Cardiovascular Block). If a block is not known from the materials, use \"Unassigned\"; never guess an assignment. Every question must have one defensible correct choice, plausible distractors, and a checked explanation.\n\nOUTPUT FORMAT\nReturn one downloadable UTF-8 JSON file named FreeMedTrain_questions.json, containing ONE object with:\nschema_version: number 1\ntitle: meaningful contribution title, 3 to 120 characters\nsource_notes: permitted source document summary, no more than 500 characters\nblock: common block name, or \"Unassigned\" if multiple/unknown blocks\nquestions: array of 1 to 50 objects\n\nEach object in questions must have:\nblock: course block for THIS question (e.g. \"Block 3\")\nsubject: discipline (e.g. \"Anatomy\")\ntopic: specific topic (e.g. \"Abdominal Wall\")\nquestion_type: exactly \"multiple_choice\"\nquestion_text: independently written clinical/science stem, 20 to 2000 characters\nanswer_choices: array of 4 or 5 distinct strings, with no option letters\ncorrect_choice_index: zero-based integer position of the correct choice\nexplanation: correct reasoning and main distractor distinctions, 20 to 3000 characters\nsource_reference: actual permitted lecture or file name(s)\n\nGenerate standard valid JSON using double quotes, not a Markdown code block. Do not include any study material or unrelated text in the file. Verify every answer against the exact answer_choices order, each question's block/subject/topic, originality, source support, lack of duplicates, and JSON validity before finalizing. Provide a downloadable .json file; if you cannot, provide raw JSON alone that can be saved as the file.";

const EQUATION_BATCH_PROMPT = "You are helping me create ORIGINAL medical equation-reference cards for FreeMedTrain, using permitted class materials in this ChatGPT Project.\n\nCOPYRIGHT, ACCURACY, AND PERMISSION RULES\n- Use sources I am allowed to use for creating and sharing original educational summaries. Do not reproduce instructor question banks, protected exam items, copyrighted explanatory passages, diagrams, or confidential materials.\n- A mathematical/scientific formula may be a general fact, but WRITE all explanations and examples independently. Do not reproduce a lecture's exact worked example.\n- Include only formulas supported by the materials. Double-check clinical units, applicability, approximations, and variable definitions. Do not invent citations or page numbers.\n- No personally identifying patient information. This is a study reference, not treatment guidance.\n- Each equation must have a clear title, course block, subject, topic, formula, explanation, variable meanings, and the actual permitted source title. If unsure of the block, write \"Unassigned\".\n\nTASK\nPrepare up to 25 high-quality equation-reference entries from my class materials, or fewer if insufficient. Include formulas for physiology, biostatistics, pharmacokinetics, and other relevant material only when present. Explain what each equation means and when it can or cannot be used. Add a short ORIGINAL numerical worked example when appropriate.\n\nDOWNLOADABLE JSON FORMAT (MANDATORY)\nCreate a downloadable UTF-8 file named FreeMedTrain_equations.json. Output ONE JSON object, not Markdown, with:\n- \"schema_version\": 1\n- \"title\": a contribution title 3-120 characters\n- \"source_notes\": authorized source-document description, max 500 characters\n- \"block\": common course block or \"Unassigned\" if mixed/unknown\n- \"equations\": an array of 1-50 objects\n\nEach equation object must contain exactly these fields:\n- \"block\": its course block, e.g. \"Block 3\"\n- \"subject\": medical discipline, e.g. \"Pharmacology\"\n- \"topic\": specific topic, e.g. \"Pharmacokinetics\"\n- \"name\": brief equation title\n- \"formula\": compact plain-text/Unicode formula, e.g. \"Dose = (CL × C_ss × τ) / F\". Use readable symbols like ×, Δ, Σ, √ and subscripts; do NOT use raw LaTeX commands, Markdown, MathML, or HTML.\n- \"explanation\": original explanation of the formula and when it applies (20-3000 characters)\n- \"variables\": an array of objects with \"symbol\" and \"meaning\" (units where relevant)\n- \"worked_example\": optional original example as plain text (may be an empty string)\n- \"source_reference\": real permitted lecture/document file name(s), not invented citations\n\nEvery formula must be accurate and dimensionally sound. The site supports JSON text, not images or HTML. Confirm all items are distinct, all fields are valid, and the JSON parses before delivering the downloadable file. Never include the actual source files or exam questions in the JSON file.";

function normalizeBlockLabel(input) {
  const value = typeof input === "string" ? input.trim() : "";
  if (!value) return "Unassigned";
  if (value.length > 80) throw new Error("Block name must be at most 80 characters.");
  const numeric = value.match(/^(?:block[\s#:-]*)?(\d{1,3})$/i);
  return numeric ? `Block ${Number(numeric[1])}` : value;
}
function sortBlocks(a, b) {
  if (a === b) return 0;
  if (a === "Unassigned") return 1;
  if (b === "Unassigned") return -1;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}
function subjectTopicKey(subject, topic) { return JSON.stringify([subject, topic]); }

// A question is "previously missed" if at least one completed, graded answer was incorrect,
// even when the student later answered it correctly. Unanswered or unfinished items do not count.
function matchesAttemptFilter(question, records, filter) {
  const record = records[question.id] || {};
  const attempts = Math.max(0, Number(record.attempts) || 0);
  const right = Math.max(0, Number(record.right) || 0);
  if (filter === "missed") return attempts > 0 && right < attempts;
  if (filter === "unattempted") return attempts === 0;
  return true;
}

// Exact subject quotas: each subject draws only from the topics the student checked.
// All picks are randomized, then mixed into a single exam with no duplicates.
function selectBalancedIds(plan) {
  return shuffle(plan.flatMap((entry) =>
    shuffle(entry.pool).slice(0, entry.requested).map((question) => question.id)
  ));
}

function validateQuestionBatch(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.schema_version !== 1) {
    throw new Error("Invalid FreeMedTrain JSON file: schema_version must be the number 1.");
  }
  if (raw.block != null && typeof raw.block !== "string") {
    throw new Error("Batch block must be a course block name (text).");
  }
  const batchBlock = normalizeBlockLabel(raw.block);
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const sourceNotes = typeof raw.source_notes === "string" ? raw.source_notes.trim() : "";
  if (title.length < 3 || title.length > 120) throw new Error("Batch title must be 3 to 120 characters.");
  if (sourceNotes.length > 500) throw new Error("Source notes are too long (maximum 500 characters).");
  if (!Array.isArray(raw.questions) || raw.questions.length < 1 || raw.questions.length > MAX_BATCH_QUESTIONS) {
    throw new Error(`Please provide 1 to ${MAX_BATCH_QUESTIONS} questions per file.`);
  }
  const questions = raw.questions.map((item, i) => {
    const which = `Question ${i + 1}`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`${which} is not a JSON object.`);
    }
    function field(name, min, max) {
      const value = typeof item[name] === "string" ? item[name].trim() : "";
      if (value.length < min || value.length > max) {
        throw new Error(`${which}: ${name} must be ${min}–${max} characters.`);
      }
      return value;
    }
    if (item.question_type !== "multiple_choice") {
      throw new Error(`${which}: only multiple_choice is supported for this batch format.`);
    }
    if (item.block != null && typeof item.block !== "string") {
      throw new Error(`${which}: block must be text.`);
    }
    const block = normalizeBlockLabel(item.block || batchBlock);
    const subject = field("subject", 2, 80);
    const topic = field("topic", 2, 120);
    const questionText = field("question_text", 20, 2000);
    const explanation = field("explanation", 20, 3000);
    const sourceReference = field("source_reference", 1, 350);
    if (!Array.isArray(item.answer_choices) || item.answer_choices.length < 2 || item.answer_choices.length > 8 ||
        item.answer_choices.some((c) => typeof c !== "string" || !c.trim() || c.length > 500)) {
      throw new Error(`${which}: answer_choices must contain 2–8 nonempty strings.`);
    }
    const answerChoices = item.answer_choices.map((c) => c.trim());
    if (new Set(answerChoices.map((c) => c.toLowerCase())).size !== answerChoices.length) {
      throw new Error(`${which}: duplicate answer choices are not allowed.`);
    }
    const answer = item.correct_choice_index;
    if (!Number.isInteger(answer) || answer < 0 || answer >= answerChoices.length) {
      throw new Error(`${which}: correct_choice_index must be a valid zero-based answer index.`);
    }
    return {
      block, subject, topic, question_type: "multiple_choice", question_text: questionText,
      answer_choices: answerChoices, correct_choice_index: answer,
      explanation, source_reference: sourceReference
    };
  });
  // The block field is optional to support approved JSON batches already in Storage.
  const document = { schema_version: 1, title, source_notes: sourceNotes, block: batchBlock, questions };
  const compactJSON = JSON.stringify(document);
  const sizeBytes = new Blob([compactJSON], { type: "application/json" }).size;
  if (sizeBytes > MAX_BATCH_BYTES) {
    throw new Error("Question batch is too large; split it into smaller files (maximum 512 KB).");
  }
  const counts = {};
  questions.forEach((q) => { counts[q.subject] = (counts[q.subject] || 0) + 1; });
  return { document, compactJSON, sizeBytes, counts };
}


// Equation files are intentionally separate from question files. No HTML or
// images are interpreted; formula and explanation strings render as plain text.
function validateEquationBatch(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.schema_version !== 1) {
    throw new Error("This is not a FreeMedTrain equation JSON file (schema_version must be 1).");
  }
  if (raw.block != null && typeof raw.block !== "string") {
    throw new Error("Batch block must be text.");
  }
  const block = normalizeBlockLabel(raw.block);
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const sourceNotes = typeof raw.source_notes === "string" ? raw.source_notes.trim() : "";
  if (title.length < 3 || title.length > 120) throw new Error("Title must be 3-120 characters.");
  if (sourceNotes.length > 500) throw new Error("Source notes must be at most 500 characters.");
  if (!Array.isArray(raw.equations) || raw.equations.length < 1 || raw.equations.length > MAX_EQUATIONS_PER_FILE) {
    throw new Error(`Include 1-${MAX_EQUATIONS_PER_FILE} equations per file.`);
  }
  const seen = new Set();
  const equations = raw.equations.map((item, index) => {
    const which = `Equation ${index + 1}`;
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`${which} is invalid.`);
    function field(key, min, max, optional = false) {
      const value = typeof item[key] === "string" ? item[key].trim() : "";
      if ((!value && !optional) || value.length < (optional ? 0 : min) || value.length > max) {
        throw new Error(`${which}: ${key} must be ${optional ? "0" : min}-${max} characters.`);
      }
      return value;
    }
    if (item.block != null && typeof item.block !== "string") throw new Error(`${which}: block must be text.`);
    const entry = {
      block: normalizeBlockLabel(item.block || block),
      subject: field("subject", 2, 80),
      topic: field("topic", 2, 120),
      name: field("name", 3, 120),
      formula: field("formula", 3, 600),
      explanation: field("explanation", 20, 3000),
      variables: [],
      worked_example: field("worked_example", 0, 1500, true),
      source_reference: field("source_reference", 1, 350)
    };
    if (/<\/?[A-Za-z][^>]*>|\\(?:frac|begin|end|text|displaystyle)\b/.test(entry.formula)) {
      throw new Error(`${which}: use readable plain-text/Unicode formulas, not HTML or LaTeX commands.`);
    }
    if (item.variables != null && (!Array.isArray(item.variables) || item.variables.length > 20)) {
      throw new Error(`${which}: variables must be a list of up to 20 definitions.`);
    }
    entry.variables = (item.variables || []).map((variable, i) => {
      if (!variable || typeof variable !== "object" || Array.isArray(variable)) throw new Error(`${which}: invalid variable ${i + 1}.`);
      const symbol = typeof variable.symbol === "string" ? variable.symbol.trim() : "";
      const meaning = typeof variable.meaning === "string" ? variable.meaning.trim() : "";
      if (!symbol || symbol.length > 40 || meaning.length < 3 || meaning.length > 250) {
        throw new Error(`${which}: variable ${i + 1} needs a symbol (1-40) and meaning (3-250).`);
      }
      return { symbol, meaning };
    });
    const signature = JSON.stringify([entry.block, entry.subject.toLowerCase(), entry.name.toLowerCase(), entry.formula]);
    if (seen.has(signature)) throw new Error(`${which}: duplicate formula entry.`);
    seen.add(signature);
    return entry;
  });
  const document = { schema_version: 1, title, source_notes: sourceNotes, block, equations };
  const compactJSON = JSON.stringify(document);
  const sizeBytes = new Blob([compactJSON], { type: "application/json" }).size;
  if (sizeBytes > MAX_EQUATION_FILE_BYTES) throw new Error("File exceeds the 512 KB limit.");
  const counts = {};
  equations.forEach((eq) => { counts[eq.subject] = (counts[eq.subject] || 0) + 1; });
  return { document, compactJSON, sizeBytes, counts };
}

function loadLocal(userId) {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_PREFIX + userId) || "{}");
    return {
      ownerId: userId,
      displayName: typeof data.displayName === "string" ? data.displayName.slice(0, 60) : "",
      records: data.records && typeof data.records === "object" && !Array.isArray(data.records) ? data.records : {},
      history: Array.isArray(data.history) ? compactAttemptHistory(data.history) : [],
      session: data.session && typeof data.session === "object" ? data.session : null
    };
  } catch {
    return { ...EMPTY_STORE, ownerId: userId };
  }
}
function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
function percent(a, b) { return b ? Math.round((100 * a) / b) : 0; }
function dateLabel(time) { return new Date(time).toLocaleDateString(); }
function downloadJSON(filename, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}


// These helpers are independent of Supabase: exam tools run entirely in the browser.
function renderMarkedStem(text, intervals = []) {
  if (!Array.isArray(intervals) || !intervals.length) return text;
  const valid = intervals.filter((r) => r && Number.isInteger(r.start) && Number.isInteger(r.end))
    .map((r) => ({ start: Math.max(0, Math.min(text.length, r.start)), end: Math.max(0, Math.min(text.length, r.end)) }))
    .filter((r) => r.end > r.start);
  if (!valid.length) return text;
  const boundaries = [...new Set([0, text.length, ...valid.flatMap((r) => [r.start, r.end])])].sort((a, b) => a - b);
  return boundaries.slice(0, -1).map((start, i) => {
    const end = boundaries[i + 1];
    const chunk = text.slice(start, end);
    return valid.some((r) => r.start < end && r.end > start)
      ? <mark key={start} className="examMarked">{chunk}</mark>
      : <React.Fragment key={start}>{chunk}</React.Fragment>;
  });
}
function calculatorReducer(previous, key) {
  const reset = { display: "0", stored: null, op: null, fresh: true };
  if (key === "C") return reset;
  const current = previous.display === "Error" ? reset : previous;
  if (/^[0-9]$/.test(key)) return {
    ...current,
    display: current.fresh ? key : (current.display === "0" ? key : (current.display + key).slice(0, 18)),
    fresh: false
  };
  if (key === ".") return {
    ...current,
    display: current.fresh ? "0." : (current.display.includes(".") ? current.display : current.display + "."),
    fresh: false
  };
  if (key === "±") return { ...current, display: String(-Number(current.display)) };
  const runOperation = (a, b, op) => {
    switch (op) {
      case "+": return a + b;
      case "−": return a - b;
      case "×": return a * b;
      case "÷": return b === 0 ? NaN : a / b;
      default: return b;
    }
  };
  if (["+", "−", "×", "÷"].includes(key)) {
    const result = current.op && !current.fresh
      ? runOperation(current.stored, Number(current.display), current.op)
      : Number(current.display);
    if (!Number.isFinite(result)) return { ...reset, display: "Error" };
    return { display: String(Number(result.toPrecision(12))), stored: result, op: key, fresh: true };
  }
  if (key === "=" && current.op && current.stored !== null) {
    const result = runOperation(current.stored, Number(current.display), current.op);
    return Number.isFinite(result)
      ? { display: String(Number(result.toPrecision(12))), stored: null, op: null, fresh: true }
      : { ...reset, display: "Error" };
  }
  return current;
}

const CSS = `
:root{font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;color:#18243a;background:#f4f6fa;font-synthesis:none}
*{box-sizing:border-box}body{margin:0}button,input,select,textarea{font:inherit}button{cursor:pointer}button:disabled{opacity:.48;cursor:default}button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid #8faaff;outline-offset:2px}
.shell{max-width:1200px;margin:auto;padding:20px 22px 58px}.top{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:24px}.brand{display:flex;align-items:center;gap:10px;font-weight:850;font-size:19px;letter-spacing:-.03em;color:#172b64}.brandIcon{width:42px;height:42px;border-radius:13px;background:linear-gradient(135deg,#375bc6,#8c6ed0);display:grid;place-items:center;font-size:24px;color:white}.nav{display:flex;gap:5px;flex-wrap:wrap}.nav button{background:transparent;border:0;border-radius:10px;padding:10px 12px;font-size:13px;color:#5a6982;font-weight:700}.nav button.active,.nav button:hover{background:#e4eafb;color:#2548a5}.userChip{background:#e9edff;color:#28459b;border-radius:40px;padding:8px 12px;font-size:12px;font-weight:750;max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.panel{background:#fff;border:1px solid #dfe6ef;box-shadow:0 8px 32px rgba(29,47,86,.055);border-radius:17px;padding:22px}.hero{background:linear-gradient(115deg,#172b64,#365ac7 70%,#6279d0);color:#fff;border:0;padding:30px 33px}.hero h1{font-size:clamp(28px,4vw,39px);letter-spacing:-.035em;line-height:1.12;margin:0 0 12px}.hero p{max-width:720px;color:#e0e7ff;margin:0;font-size:14px}.eyebrow{text-transform:uppercase;font-weight:850;letter-spacing:.12em;font-size:11px;color:#6c82b5;margin-bottom:10px}.hero .eyebrow{color:#d7e3ff}.sectionTitle{font-size:20px;margin:28px 0 14px;letter-spacing:-.02em}.muted{color:#67748a}.small{font-size:12px}.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:13px}.grid4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px}.grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13px}.stack{display:grid;gap:12px}.row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.spread{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}.btn{background:#335ccf;color:white;border:0;border-radius:10px;padding:11px 15px;font-weight:750;font-size:13px}.btn:hover:not(:disabled){background:#2647a6}.btn.alt{background:#eff2ff;color:#294ba7}.btn.alt:hover{background:#e2e8ff}.btn.danger{background:#fff0f0;color:#b53c48}.btn.sm{padding:7px 10px;font-size:12px}.btn.full{width:100%}.chip{display:inline-block;border-radius:7px;padding:4px 9px;background:#eef2ff;color:#28469b;font-size:11px;font-weight:800}.chip.green{background:#ddf4ea;color:#126044}.chip.grey{background:#edf0f5;color:#53647a}.stat{padding:17px}.stat .num{font-size:28px;font-weight:850;letter-spacing:-.04em}.stat .label{font-size:12px;color:#67748a}.cardTitle{font-size:18px;margin:0 0 7px}.cardText{color:#67748a;font-size:13px;margin:0;line-height:1.55}.field{display:flex;flex-direction:column;gap:6px;font-size:13px;font-weight:750;color:#445372}.field input,.field select,.field textarea,.search{padding:11px 12px;color:#18243a;background:#fff;border:1px solid #cdd7e7;border-radius:9px;min-width:0;width:100%;font-size:14px}.field textarea{min-height:85px;resize:vertical}.notice{background:#f1f5ff;border-left:4px solid #5978d6;padding:12px 14px;border-radius:7px;font-size:13px;color:#344b82}.error{background:#fff0f0;border-left:4px solid #bf5d64;padding:12px 14px;border-radius:7px;font-size:13px;color:#8c2b38}.success{background:#e7f7ee;border-left:4px solid #329470;padding:12px 14px;border-radius:7px;font-size:13px;color:#126044}.footer{font-size:12px;color:#78869b;padding-top:30px}.progress{background:#e8edf5;height:9px;border-radius:40px;overflow:hidden}.progress span{display:block;background:#4268d0;height:100%;border-radius:40px}.examLayout{display:grid;grid-template-columns:minmax(0,1fr) 260px;align-items:start;gap:15px}.questionText{font-size:18px;font-weight:650;line-height:1.6;margin:16px 0 22px}.choices{display:grid;gap:9px}.choice{display:flex;gap:10px;align-items:flex-start;width:100%;background:#fff;border:1px solid #dce2ed;border-radius:11px;padding:13px;text-align:left;color:#1c2a40}.choice:hover:not(:disabled){border-color:#7594d9;background:#f8faff}.choice.selected{border:2px solid #4266d1;padding:12px;background:#f0f4ff}.choice.correct{background:#e6f7ee;border-color:#389d77}.choice.wrong{background:#fff0f0;border-color:#c36a74}.letter{background:#edf1f8;min-width:27px;height:27px;border-radius:7px;display:grid;place-items:center;font-size:12px;font-weight:900}.crossed{text-decoration:line-through;opacity:.48}.xbtn{margin-left:auto;border:1px solid #d9dfeb;background:#fff;border-radius:7px;color:#6e7d92;font-size:11px;padding:4px 7px}.questionNav{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px}.questionNav button{background:#fff;border:1px solid #dfe6ef;border-radius:7px;padding:8px 0;font-size:12px;font-weight:750}.questionNav button.active{background:#335ccf;color:#fff}.questionNav button.answered:not(.active){background:#e5f6ec;border-color:#a2d8b8}.questionNav button.flagged{box-shadow:inset 0 0 0 2px #d6ac44}.table{width:100%;border-collapse:collapse;font-size:13px}.table th,.table td{text-align:left;padding:10px;border-bottom:1px solid #e7ecf3}.table th{font-size:11px;color:#718097;text-transform:uppercase}.listItem{display:flex;justify-content:space-between;gap:15px;align-items:flex-start;padding:14px 0;border-bottom:1px solid #e7ecf3}.listItem:last-child{border:0}.listItem p{margin:5px 0;font-size:13px}.tagRow{display:flex;flex-wrap:wrap;gap:6px}.bigScore{font-size:62px;color:#2d9376;font-weight:900;letter-spacing:-.06em;line-height:1.15}.meterRow{display:grid;grid-template-columns:125px 1fr 55px;gap:12px;align-items:center;font-size:12px;margin:12px 0}.authCard{max-width:500px;margin:20px auto}.navBar{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px}.footNote{padding:9px 0;font-size:12px;color:#67748a}.divider{border:0;border-top:1px solid #e6eaf1;margin:18px 0}

/* Focused FreeMedTrain exam workspace: familiar testing-app layout, original visual identity. */
.examShell{max-width:none;padding:0;min-height:100vh;background:#eef2f8}
.examMain{display:block}
.examScreen{min-height:100vh;background:#eef2f8;color:#192941}
.examHeader{display:flex;gap:18px;align-items:center;justify-content:space-between;flex-wrap:wrap;background:#1c3160;color:#fff;padding:13px clamp(16px,3vw,36px);border-bottom:3px solid #4269bc}
.examIdentity{display:flex;gap:13px;align-items:center;min-width:0}
.examIcon{width:39px;height:39px;border-radius:10px;background:#365bb5;display:grid;place-items:center;font-size:21px;font-weight:900}
.examBrand{font-size:15px;font-weight:850;letter-spacing:.01em}
.examSubtitle{font-size:11px;color:#cbd8f4;margin-top:2px;max-width:460px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.examHeaderActions{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.examClock{min-width:126px;text-align:center;border:1px solid rgba(255,255,255,.23);background:rgba(255,255,255,.085);border-radius:9px;padding:7px 12px}
.examClock span{display:block;font-size:9px;letter-spacing:.1em;text-transform:uppercase;color:#cbd8f4;font-weight:800}
.examClock strong{display:block;font-size:20px;line-height:1.25;letter-spacing:.03em;font-variant-numeric:tabular-nums}
.examClock.urgent{background:#743149;border-color:#ffadad}
.examAction{border:1px solid rgba(255,255,255,.4);background:rgba(255,255,255,.09);color:#fff;padding:10px 13px;border-radius:8px;font-size:12px;font-weight:750}
.examAction:hover{background:rgba(255,255,255,.2)}
.examAction.primary{background:#d7e6ff;color:#1d3b7a;border-color:#d7e6ff}
.examProgress{height:5px;background:#dce4f2}
.examProgress span{height:100%;display:block;background:#3269d4;transition:width .2s}
.examWork{display:grid;grid-template-columns:224px minmax(0,1fr) 265px;gap:0;max-width:1740px;margin:0 auto;min-height:calc(100vh - 124px);align-items:stretch}
.examWork.noTools{grid-template-columns:224px minmax(0,1fr)}
.examNavigator{background:#f8faff;border-right:1px solid #dae2ee;padding:20px 15px;min-width:0}
.examNavigatorTitle{display:flex;justify-content:space-between;align-items:center;gap:5px;font-size:12px;font-weight:850;letter-spacing:.05em;text-transform:uppercase;color:#51617e;margin-bottom:13px}
.examNavSelect{width:100%;padding:9px 10px;border:1px solid #ccd8e9;background:#fff;border-radius:8px;color:#203458;margin-bottom:15px;font-size:12px}
.examNavGrid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px}
.examNavNumber{position:relative;height:35px;min-width:0;background:white;border:1px solid #cbd6e8;border-radius:7px;font-size:12px;font-weight:750;color:#294266}
.examNavNumber.answered{background:#e5f2ee;border-color:#86bea7;color:#16694b}
.examNavNumber.active{background:#244eaf;border-color:#244eaf;color:white;box-shadow:0 0 0 3px #dce7ff}
.examNavNumber.flagged:after{content:"";position:absolute;top:-3px;right:-3px;width:9px;height:9px;background:#e7a53e;border:2px solid #fff;border-radius:50%}
.examNavNumber:hover{border-color:#4475cc}
.examLegend{display:grid;gap:8px;margin-top:20px;padding-top:15px;border-top:1px solid #e1e7f2;font-size:12px;color:#53637b}
.examLegendLine{display:flex;justify-content:space-between;align-items:center;gap:9px}
.examLegendLabel{display:flex;align-items:center;gap:7px}
.examDot{display:inline-block;width:10px;height:10px;border-radius:3px;background:#e1e6f0;border:1px solid #cad4e7}
.examDot.answered{background:#82c3a8;border-color:#78bb9d}
.examDot.flagged{background:#edb554;border-color:#e5a13b}
.examQuestionPane{background:#fff;min-width:0;display:flex;flex-direction:column}
.examQuestionBody{padding:clamp(20px,3vw,45px);flex:1;max-width:1100px;width:100%;margin:0 auto}
.examQuestionMeta{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;border-bottom:1px solid #e5eaf3;padding-bottom:18px;margin-bottom:25px}
.examQuestionLabel{font-size:13px;font-weight:850;color:#2e529c;letter-spacing:.04em;text-transform:uppercase}
.examTopicLabel{font-size:12px;color:#6a7890;margin-top:4px}
.examFlagButton{border:1px solid #d6e0ed;background:#fff;border-radius:8px;color:#485b79;padding:9px 13px;font-weight:750;font-size:12px}
.examFlagButton.on{background:#fff5de;border-color:#efcb7a;color:#9a6612}
.examStem{font-weight:550;line-height:1.72;white-space:pre-wrap;margin:0 0 27px;letter-spacing:-.006em;user-select:text;cursor:text}
.examMarked{background:#ffe881;border-radius:3px;box-decoration-break:clone;-webkit-box-decoration-break:clone}
.examAnswerHeading{font-size:10px;letter-spacing:.11em;text-transform:uppercase;color:#8390a5;font-weight:850;margin-bottom:13px}
.examChoiceList{display:grid;gap:10px}
.examChoiceRow{display:flex;align-items:flex-start;gap:9px;background:#fff;border:1.5px solid #dbe3ef;border-radius:11px;padding:12px 13px;transition:background .15s,border-color .15s;color:#243651}
.examChoiceRow:hover{border-color:#9fb9e7;background:#f8fbff}
.examChoiceRow.selected{border-color:#3664bc;background:#edf3ff;box-shadow:0 0 0 1px #3664bc inset}
.examChoiceRow.correct{border-color:#32977b;background:#e7f8f0}
.examChoiceRow.wrong{border-color:#c5697b;background:#fff0f2}
.examChoiceButton{flex:1;display:flex;align-items:flex-start;gap:14px;background:transparent;border:0;padding:0;min-width:0;text-align:left;color:inherit;line-height:1.55}
.examChoiceButton:disabled{cursor:default}
.examRadio{flex:0 0 23px;width:23px;height:23px;border:2px solid #a1afc4;border-radius:50%;display:grid;place-items:center;margin-top:1px;background:#fff;color:#fff;font-size:12px;font-weight:900}
.examChoiceRow.selected .examRadio{border-color:#315fbd;background:#315fbd;color:white}
.examChoiceRow.correct .examRadio{border-color:#198764;background:#198764;color:white}
.examChoiceText{font-size:inherit;flex:1;overflow-wrap:anywhere}
.examStrike{border:1px solid #d7dfeb;border-radius:6px;background:#f8fafe;color:#607086;font-size:13px;font-weight:850;min-width:29px;height:27px}
.examStrike[aria-pressed="true"]{background:#e7eaf0;color:#3c4b62}
.examFeedback{margin-top:24px;border-radius:9px;padding:16px 18px;font-size:14px;line-height:1.6}
.examFeedback.success{background:#e7f6ee}
.examFeedback.error{background:#fff0f0}
.examBottomBar{position:sticky;bottom:0;z-index:5;background:#fff;border-top:1px solid #dfe5ef;display:flex;align-items:center;justify-content:space-between;gap:9px;flex-wrap:wrap;padding:13px clamp(20px,3vw,45px);box-shadow:0 -5px 18px rgba(32,53,90,.055)}
.examBottomCount{color:#62718a;font-size:12px;font-weight:750}
.examBottomButtons{display:flex;gap:9px;flex-wrap:wrap}
.examBtn{border:1px solid #c7d4e9;border-radius:8px;background:#fff;color:#2e5198;padding:11px 16px;font-size:13px;font-weight:800}
.examBtn:hover:not(:disabled){background:#edf3ff}
.examBtn.primary{background:#2f5ec0;color:white;border-color:#2f5ec0}
.examBtn.primary:hover:not(:disabled){background:#254ca0}
.examBtn:disabled{opacity:.4;cursor:default}
.examTools{background:#fafbfd;border-left:1px solid #dae2ee;min-width:0;padding:20px 16px}
.examToolTitle{font-size:13px;font-weight:850;color:#435777;margin-bottom:12px}
.examToolTabs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;margin-bottom:18px;background:#e9effa;border-radius:9px;padding:4px}
.examToolTabs button{border:0;border-radius:6px;background:transparent;padding:9px 3px;font-size:11px;color:#617492;font-weight:800}
.examToolTabs button.active{background:#fff;color:#204c9f;box-shadow:0 1px 4px rgba(24,50,94,.13)}
.examToolSection{padding:16px 0;border-top:1px solid #e1e7f0}
.examToolSection:first-child{padding-top:0;border-top:0}
.examToolLabel{font-size:10px;letter-spacing:.1em;font-weight:900;text-transform:uppercase;color:#8190a5;margin-bottom:10px}
.examToolHelp{font-size:12px;line-height:1.55;color:#6b7890;margin:9px 0}
.examToolRow{display:flex;gap:8px;flex-wrap:wrap}
.examToolButton{flex:1;border:1px solid #cbd7e8;border-radius:8px;background:#fff;color:#315494;padding:9px 10px;font-size:12px;font-weight:750;min-width:0}
.examToolButton:hover:not(:disabled){background:#edf3ff}
.examNote{width:100%;min-height:230px;background:#fff;border:1px solid #cbd7e7;border-radius:9px;padding:12px;font-size:13px;resize:vertical;line-height:1.5}
.examCalcDisplay{background:#1e304d;color:#fff;border-radius:9px;padding:15px;text-align:right;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;min-height:61px;font-size:23px}
.examCalcGrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px;margin-top:10px}
.examCalcKey{border:1px solid #cdd6e4;border-radius:7px;background:white;padding:12px 0;font-size:14px;font-weight:700;color:#24416f}
.examCalcKey.op{background:#eaf0fb;color:#294fa5}
.examCalcKey.equals{background:#2f5ec0;color:#fff;border-color:#2f5ec0}
.examToolsHidden{display:none}
.mixSubject{border:1px solid #dde5f0;border-radius:12px;padding:14px;background:#fbfcff}
.mixTopics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:9px}
.mixTopic{display:flex;align-items:flex-start;gap:8px;font-size:13px;color:#34445e;border:1px solid #e4e9f3;border-radius:8px;background:#fff;padding:9px;cursor:pointer}
.mixTopic input,.mixSubject input[type="checkbox"]{width:auto;flex:none;accent-color:#335ccf}
.mixTopicCount{margin-left:auto;white-space:nowrap;color:#6f7d95;font-size:11px}
.mixQuota{max-width:115px;margin-left:auto}
.mixQuota input{min-width:80px}
@media(max-width:700px){.mixTopics{grid-template-columns:1fr}}
@media(max-width:1190px){.examWork,.examWork.noTools{grid-template-columns:215px minmax(0,1fr)}.examTools{grid-column:2;border-top:1px solid #dce5f0;border-left:0}}
@media(max-width:760px){.examHeader{padding:12px}.examWork{display:flex;flex-direction:column}.examNavigator{order:2;border-right:0;border-top:1px solid #dae2ee}.examQuestionPane{order:1}.examTools{order:3}.examNavGrid{grid-template-columns:repeat(8,minmax(0,1fr))}.examClock{min-width:106px}.examClock strong{font-size:18px}.examQuestionBody{padding:20px 16px}.examBottomBar{padding:12px 16px}.examHeaderActions{width:100%;justify-content:space-between}}
@media(max-width:430px){.examNavGrid{grid-template-columns:repeat(6,minmax(0,1fr))}.examBottomButtons{width:100%}.examBottomButtons .examBtn{flex:1;padding:10px 7px}.examBottomCount{width:100%}}

@media(max-width:930px){.grid4{grid-template-columns:repeat(2,1fr)}.grid{grid-template-columns:repeat(2,1fr)}.examLayout{grid-template-columns:1fr}}
@media(max-width:630px){.shell{padding:14px 12px 40px}.top{align-items:flex-start}.brand{font-size:17px}.nav{width:100%}.nav button{padding:8px}.hero{padding:23px}.panel{padding:17px}.grid,.grid2{grid-template-columns:1fr}.grid4{grid-template-columns:repeat(2,minmax(0,1fr))}.questionText{font-size:16px}.questionNav{grid-template-columns:repeat(8,minmax(0,1fr))}.meterRow{grid-template-columns:90px 1fr 42px}.bigScore{font-size:50px}}

/* FreeMedTrain sidebar study map and equation reference (existing blue/neutral palette). */
.shell.workspaceShell{max-width:1480px;width:100%;}
.studyLayout{display:grid;grid-template-columns:248px minmax(0,1fr);align-items:start;gap:24px}
.studySidebar{position:sticky;top:14px;max-height:calc(100vh - 26px);overflow-y:auto;border:1px solid #dae3f0;border-radius:16px;background:#eef2f9;padding:18px 12px;scrollbar-width:thin}
.sideTitle{font-size:10px;font-weight:900;letter-spacing:.15em;color:#70809d;text-transform:uppercase;margin:5px 9px 8px}
.sideMenu{display:grid;gap:2px;margin-bottom:19px}
.sideMenu button{display:flex;align-items:center;gap:9px;text-align:left;border:1px solid transparent;border-radius:9px;padding:10px 11px;background:transparent;color:#40516d;font-weight:730;font-size:13px;min-width:0;width:100%}
.sideMenu button:hover,.sideMenu button.active{background:#fff;border-color:#d4deed;color:#244b9d}
.sideMenu .sideNo{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;color:#92a0b4;font-size:11px;width:23px;flex-shrink:0}
.sideMenu .sideCount{margin-left:auto;background:#e3eaf6;border-radius:6px;padding:1px 6px;color:#5e7295;font-size:10px;white-space:nowrap}
.sideMap{border-top:1px solid #d7e0ed;padding-top:12px;margin-top:7px}
.sideMap details{border-bottom:1px solid #d8e0ed;padding:7px 3px}
.sideMap summary{cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:750;color:#34455f;list-style:auto;padding:4px 7px}
.sideMap summary::marker{color:#8b9cba}
.sideMap summary small{font-size:10px;color:#7888a2;font-weight:600}
.sideMap .sideMapActions{display:grid;gap:4px;margin:8px 0 4px 13px}
.sideMap .sideMapActions button{border:0;background:transparent;border-radius:6px;padding:7px 10px;color:#536787;font-size:11px;text-align:left}
.sideMap .sideMapActions button:hover{background:#fff;color:#2b52a4}
.sidePrivacy{border-top:1px solid #d5deeb;padding:12px 9px 2px;color:#76839a;font-size:11px;line-height:1.6}
.workspaceContent{min-width:0;display:grid;gap:14px}
.workspaceContent .topLine{padding:0 0 8px;border-bottom:1px solid #e2e8f1}
.equationFilters{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.equationViewControls{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.equationViewControls button{font-size:12px}
.equationCards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.equationCards.listView{grid-template-columns:1fr}
.equationCard{min-width:0;display:grid;gap:11px;align-content:start}
.equationCard h2{font-size:18px;margin:0}
.equationMeta{display:flex;gap:7px;flex-wrap:wrap;font-size:11px;color:#6b7a90}
.equationReadout{font-family:Cambria,'Cambria Math','Times New Roman',Georgia,serif;font-size:23px;line-height:1.5;letter-spacing:.01em;white-space:pre-wrap;overflow-wrap:anywhere;padding:16px 18px;border-radius:11px;background:#f3f6fb;color:#233d71;border:1px solid #dfe7f3;min-width:0}
.equationCard .equationDescription{font-size:13px;line-height:1.66;white-space:pre-wrap;color:#3d4a61;margin:0}
.equationCard .equationVariables{display:grid;gap:6px;font-size:12px}
.equationCard .equationVariables>div{display:flex;gap:12px;align-items:start;border-bottom:1px solid #e8edf5;padding-bottom:5px}
.equationCard .equationVariables code{font-family:Cambria,Georgia,serif;min-width:48px;font-size:14px;color:#254b95}
.equationCard details{font-size:12px;color:#52637d}
.equationCard summary{cursor:pointer;font-weight:750}
.equationCard .equationSource{border-top:1px solid #e3e8f2;padding-top:9px;font-size:11px;color:#77849c;overflow-wrap:anywhere}
.equationEmpty{padding:25px;border:1px dashed #cdd7e7;border-radius:12px;text-align:center;color:#687992;background:#f8faff}
.equationModeBar{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px}
@media(max-width:1050px){.studyLayout{grid-template-columns:214px minmax(0,1fr);gap:13px}.studySidebar{padding:12px 8px}.equationCards{grid-template-columns:1fr}}
@media(max-width:760px){.studyLayout{display:flex;flex-direction:column;gap:13px}.studySidebar{width:100%;position:static;max-height:none;padding:10px 12px}.studySidebar .sideTitle{margin:3px 4px 6px}.sideMenu{display:flex;gap:6px;overflow-x:auto;max-width:100%;padding:0 0 4px;margin-bottom:5px}.sideMenu button{white-space:nowrap;width:auto;flex-shrink:0;padding:8px 10px}.sideMenu button .sideNo{display:none}.sideMap,.sidePrivacy{display:none}.workspaceContent{width:100%}.equationFilters{grid-template-columns:1fr 1fr}}
@media(max-width:480px){.equationFilters{grid-template-columns:1fr}.equationReadout{font-size:19px}}
`;

function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);
  const [authMode, setAuthMode] = useState("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authNotice, setAuthNotice] = useState("");
  const [store, setStore] = useState(EMPTY_STORE);
  const [questions, setQuestions] = useState([]);
  const [equations, setEquations] = useState([]);
  const [loadingEquations, setLoadingEquations] = useState(false);
  const [equationError, setEquationError] = useState("");
  const [equationLoadWarning, setEquationLoadWarning] = useState("");
  const [equationRefresh, setEquationRefresh] = useState(0);
  const [equationSearch, setEquationSearch] = useState("");
  const [equationBlock, setEquationBlock] = useState("All blocks");
  const [equationSubject, setEquationSubject] = useState("All subjects");
  const [equationTopic, setEquationTopic] = useState("All topics");
  const [equationDisplay, setEquationDisplay] = useState("cards");
  const [equationReveals, setEquationReveals] = useState({});
  const [equationLimit, setEquationLimit] = useState(30);
  const [loadingBank, setLoadingBank] = useState(false);
  const [bankError, setBankError] = useState("");
  const [limitReached, setLimitReached] = useState(false);
  const [refreshIndex, setRefreshIndex] = useState(0);
  const [page, setPage] = useState("dashboard");
  const [subject, setSubject] = useState("All subjects");
  const [selectedBlock, setSelectedBlock] = useState("All blocks");
  const [examBuildMode, setExamBuildMode] = useState("quick");
  const [mixedCounts, setMixedCounts] = useState({});
  const [mixedTopicEnabled, setMixedTopicEnabled] = useState({});
  const [questionCount, setQuestionCount] = useState("10");
  const [examMode, setExamMode] = useState("tutor");
  const [librarySearch, setLibrarySearch] = useState("");
  const [librarySubject, setLibrarySubject] = useState("All subjects");
  const [libraryBlock, setLibraryBlock] = useState("All blocks");
  const [libraryAttemptFilter, setLibraryAttemptFilter] = useState("all");
  const [practiceAttemptFilter, setPracticeAttemptFilter] = useState("all");
  const [blockBrowseAttemptFilter, setBlockBrowseAttemptFilter] = useState("all");
  const [librarySort, setLibrarySort] = useState("block");
  const [blockBrowseSort, setBlockBrowseSort] = useState("name");
  const [blockBrowseSearch, setBlockBrowseSearch] = useState("");
  const [expandedBrowseBlock, setExpandedBrowseBlock] = useState(null);
  const [viewedAttemptId, setViewedAttemptId] = useState(null);
  const [attemptFilter, setAttemptFilter] = useState("All blocks");
  const [localSaveWarning, setLocalSaveWarning] = useState("");
  const [libraryLimit, setLibraryLimit] = useState(30);
  const [clock, setClock] = useState(Date.now());
  const [importMessage, setImportMessage] = useState("");
  const [fileBatch, setFileBatch] = useState(null);
  const [eqFileBatch, setEqFileBatch] = useState(null);
  const [eqBatchRights, setEqBatchRights] = useState(false);
  const [eqBatchBusy, setEqBatchBusy] = useState(false);
  const [eqBatchError, setEqBatchError] = useState("");
  const [eqBatchNotice, setEqBatchNotice] = useState("");
  const [eqMyBatches, setEqMyBatches] = useState([]);
  const [eqListError, setEqListError] = useState("");
  const [eqBatchRefresh, setEqBatchRefresh] = useState(0);
  const [eqRetryBatch, setEqRetryBatch] = useState(null);
  const [batchBlockOverride, setBatchBlockOverride] = useState("");
  const [batchRights, setBatchRights] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState("");
  const [batchNotice, setBatchNotice] = useState("");
  const [myBatches, setMyBatches] = useState([]);
  const [batchListError, setBatchListError] = useState("");
  const [batchRefresh, setBatchRefresh] = useState(0);
  const [batchLoadWarning, setBatchLoadWarning] = useState("");
  const [retryBatch, setRetryBatch] = useState(null);
  // Exam-only interface settings; the question bank and database are unchanged.
  const [examNavFilter, setExamNavFilter] = useState("all");
  const [examToolTab, setExamToolTab] = useState("tools");
  const [examToolOpen, setExamToolOpen] = useState(true);
  const [examTextSize, setExamTextSize] = useState(18);
  const [examToolMessage, setExamToolMessage] = useState("");
  const [examCalculator, setExamCalculator] = useState({ display: "0", stored: null, op: null, fresh: true });
  const examStemRef = useRef(null);


  const userId = user?.id || null;
  const localReady = Boolean(userId && store.ownerId === userId);
  const session = localReady ? store.session : null;
  const records = localReady ? store.records : {};
  const history = localReady ? store.history : [];

  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) setAuthError(error.message);
      setUser(data.session?.user || null);
      setChecking(false);
    }).catch((error) => {
      if (active) { setAuthError(error.message); setChecking(false); }
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, newSession) => {
      if (active) setUser(newSession?.user || null);
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    setStore(userId ? loadLocal(userId) : EMPTY_STORE);
    setPage("dashboard");
    setSubject("All subjects");
    setSelectedBlock("All blocks");
    setExamBuildMode("quick");
    setMixedCounts({});
    setMixedTopicEnabled({});
    setLibrarySubject("All subjects");
    setLibraryBlock("All blocks");
    setLibraryAttemptFilter("all");
    setPracticeAttemptFilter("all");
    setBlockBrowseAttemptFilter("all");
    setViewedAttemptId(null);
    setLocalSaveWarning("");
    setFileBatch(null);
    setEqFileBatch(null);
    setEqBatchRights(false);
    setEqBatchError("");
    setEqBatchNotice("");
    setEqMyBatches([]);
    setEqRetryBatch(null);
    setEquationBlock("All blocks");
    setEquationSubject("All subjects");
    setEquationTopic("All topics");
    setEquationSearch("");
    setEquationReveals({});
    setBatchBlockOverride("");
    setBatchRights(false);
    setBatchError("");
    setBatchNotice("");
    setMyBatches([]);
    setRetryBatch(null);
  }, [userId]);

  useEffect(() => {
    if (!localReady) return;
    const key = STORAGE_PREFIX + userId;
    const payload = {
      displayName: store.displayName,
      records: store.records,
      history: compactAttemptHistory(store.history),
      session: store.session
    };
    try {
      localStorage.setItem(key, JSON.stringify(payload));
      setLocalSaveWarning("");
    } catch (error) {
      // Some browsers enforce a small localStorage quota. Try retaining exam
      // summaries and selected answers while shedding older question snapshots.
      let saved = false;
      for (let keep = Math.min(MAX_DETAILED_REVIEWS, payload.history.length) - 1; keep >= 0; keep--) {
        try {
          const smallerHistory = payload.history.map((exam, index) => index < keep ? exam : ({
            ...exam, details: (exam.details || []).map((entry) => ({ id: entry.id, selected: entry.selected }))
          }));
          localStorage.setItem(key, JSON.stringify({ ...payload, history: smallerHistory }));
          saved = true;
          break;
        } catch { /* Try retaining fewer detailed reviews. */ }
      }
      setLocalSaveWarning(saved
        ? "Browser storage is nearly full. Exam scores are saved, but older question snapshots may be unavailable. Export a backup from Settings."
        : "Browser storage is full or disabled. Your newest progress may not be saved; please export a backup from Settings.");
      console.warn("FreeMedTrain: browser storage limit reached", error);
    }
  }, [store, userId, localReady]);

  useEffect(() => {
    if (!userId) { setQuestions([]); setLoadingBank(false); setBankError(""); setBatchLoadWarning(""); return; }
    let cancelled = false;
    async function fetchApprovedQuestions() {
      setLoadingBank(true);
      setBankError("");
      setLimitReached(false);
      const collected = [];
      try {
        // Read only approved multiple-choice items; Supabase RLS requires a signed-in user.
        for (let start = 0; start < MAX_LOADED_QUESTIONS; start += PAGE_SIZE) {
          const { data, error } = await supabase
            .from("questions")
            .select("id, subject, topic, question_text, answer_choices, correct_choice_index, explanation, source_reference, created_at")
            .eq("review_status", "approved")
            .eq("question_type", "multiple_choice")
            .order("created_at", { ascending: false })
            .range(start, start + PAGE_SIZE - 1);
          if (error) throw error;
          if (cancelled) return;
          const valid = (data || []).filter((q) =>
            Array.isArray(q.answer_choices) && q.answer_choices.length >= 2 &&
            Number.isInteger(q.correct_choice_index) &&
            q.correct_choice_index >= 0 && q.correct_choice_index < q.answer_choices.length
          );
          // Individually stored legacy questions do not have a block column.
          collected.push(...valid.map((q) => ({ ...q, block: "Unassigned" })));
          if (!data || data.length < PAGE_SIZE) break;
          if (start + PAGE_SIZE >= MAX_LOADED_QUESTIONS) setLimitReached(true);
        }
        // Also load reviewed question files. These are kept as immutable objects in
        // the private question-batches Storage bucket, not as one database row per question.
        let skippedBatchFiles = 0;
        try {
          const { data: batches, error: metaError } = await supabase
            .from("question_batches")
            .select("id, storage_path, submitted_at")
            .eq("status", "approved")
            .order("approved_at", { ascending: false })
            .limit(MAX_APPROVED_BATCHES);
          if (metaError) throw metaError;
          for (let index = 0; index < (batches || []).length && collected.length < MAX_LOADED_QUESTIONS; index += 4) {
            const group = batches.slice(index, index + 4);
            const loaded = await Promise.all(group.map(async (batch) => {
              try {
                const { data: file, error: storageError } = await supabase.storage
                  .from(BATCH_BUCKET).download(batch.storage_path);
                if (storageError) throw storageError;
                const parsed = JSON.parse(await file.text());
                const valid = validateQuestionBatch(parsed);
                return valid.document.questions.map((q, position) => ({
                  ...q,
                  id: `${batch.id}:${position}`,
                  created_at: batch.submitted_at
                }));
              } catch (err) {
                console.warn("FreeMedTrain: skipped invalid or unavailable approved batch", batch.id, err);
                return null;
              }
            }));
            if (cancelled) return;
            for (const batchQuestions of loaded) {
              if (!batchQuestions) { skippedBatchFiles += 1; continue; }
              collected.push(...batchQuestions.slice(0, MAX_LOADED_QUESTIONS - collected.length));
              if (collected.length >= MAX_LOADED_QUESTIONS) break;
            }
          }
          if (!cancelled) setBatchLoadWarning(skippedBatchFiles
            ? `${skippedBatchFiles} approved question file(s) could not be loaded. Please notify a moderator.`
            : "");
        } catch (err) {
          if (!cancelled) setBatchLoadWarning("Batch question library is not configured or could not be reached. Existing questions remain available.");
          console.warn("FreeMedTrain: batch library unavailable", err);
        }
        if (!cancelled) {
          setLimitReached(collected.length >= MAX_LOADED_QUESTIONS);
          setQuestions(collected);
        }
      } catch (error) {
        if (!cancelled) { setBankError(error.message || "Could not load questions."); setQuestions([]); }
      } finally {
        if (!cancelled) setLoadingBank(false);
      }
    }
    fetchApprovedQuestions();
    return () => { cancelled = true; };
  }, [userId, refreshIndex]);

  useEffect(() => {
    if (page !== "contribute" || !userId) return;
    let active = true;
    async function loadMyBatches() {
      setBatchListError("");
      const { data, error } = await supabase
        .from("question_batches")
        .select("id, title, question_count, status, submitted_at, storage_path")
        .eq("submitted_by", userId)
        .order("submitted_at", { ascending: false })
        .limit(20);
      if (!active) return;
      if (error) setBatchListError(error.message);
      else setMyBatches(data || []);
    }
    loadMyBatches();
    return () => { active = false; };
  }, [userId, page, batchRefresh]);

  useEffect(() => {
    if (page !== "exam" || session?.mode !== "timed") return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [page, session?.startedAt, session?.mode]);

  // Published equation references are always fetched from approved private files.
  // They never become question rows and never store study-file originals.
  useEffect(() => {
    if (!userId) {
      setEquations([]); setLoadingEquations(false); setEquationError(""); setEquationLoadWarning("");
      return;
    }
    let cancelled = false;
    async function loadEquations() {
      setLoadingEquations(true);
      setEquationError("");
      setEquationLoadWarning("");
      try {
        const { data: batches, error } = await supabase.from("equation_batches")
          .select("id, storage_path, submitted_at")
          .eq("status", "approved")
          .order("approved_at", { ascending: false })
          .limit(MAX_EQUATION_BATCHES);
        if (error) throw error;
        const collected = [];
        let skipped = 0;
        for (let index = 0; index < (batches || []).length && collected.length < MAX_EQUATIONS_LOADED; index += 4) {
          const group = batches.slice(index, index + 4);
          const items = await Promise.all(group.map(async (batch) => {
            try {
              const { data: blob, error: storageError } = await supabase.storage
                .from(EQUATION_BUCKET).download(batch.storage_path);
              if (storageError) throw storageError;
              const valid = validateEquationBatch(JSON.parse(await blob.text()));
              return valid.document.equations.map((eq, n) => ({
                ...eq, id: `${batch.id}:${n}`, created_at: batch.submitted_at
              }));
            } catch (err) {
              console.warn("FreeMedTrain: unavailable equation file", batch.id, err);
              return null;
            }
          }));
          if (cancelled) return;
          items.forEach((list) => {
            if (!list) skipped += 1;
            else collected.push(...list.slice(0, Math.max(0, MAX_EQUATIONS_LOADED - collected.length)));
          });
        }
        if (!cancelled) {
          setEquations(collected);
          if (skipped) setEquationLoadWarning(`${skipped} approved equation file(s) could not be loaded. Please contact a moderator.`);
        }
      } catch (err) {
        if (!cancelled) {
          setEquations([]);
          setEquationError("Equation references are not available yet. The site administrator may need to finish setup.");
        }
        console.warn("FreeMedTrain: equation library unavailable", err);
      } finally {
        if (!cancelled) setLoadingEquations(false);
      }
    }
    loadEquations();
    return () => { cancelled = true; };
  }, [userId, equationRefresh]);

  // Contributors can see their own pending, approved, and rejected submissions.
  useEffect(() => {
    if (page !== "equation-upload" || !userId) return;
    let active = true;
    async function loadEquationSubmissions() {
      setEqListError("");
      const { data, error } = await supabase.from("equation_batches")
        .select("id, title, equation_count, status, submitted_at, storage_path")
        .eq("submitted_by", userId)
        .order("submitted_at", { ascending: false })
        .limit(20);
      if (!active) return;
      if (error) setEqListError("Equation submissions are unavailable. Please check whether the equation-upload setup is complete.");
      else setEqMyBatches(data || []);
    }
    loadEquationSubmissions();
    return () => { active = false; };
  }, [page, userId, eqBatchRefresh]);

  const byId = useMemo(() => new Map(questions.map((q) => [q.id, q])), [questions]);
  const subjects = useMemo(() => [...new Set(questions.map((q) => q.subject))].sort(), [questions]);
  const equationBlocks = useMemo(() => [...new Set(equations.map((eq) => eq.block || "Unassigned"))].sort(sortBlocks), [equations]);
  const allMapBlocks = useMemo(() => [...new Set([...questions.map((q) => q.block || "Unassigned"), ...equationBlocks])].sort(sortBlocks), [questions, equationBlocks]);
  const eqAvailableSubjects = useMemo(() => [...new Set(equations.filter((eq) => equationBlock === "All blocks" || eq.block === equationBlock).map((eq) => eq.subject))].sort(), [equations, equationBlock]);
  const eqAvailableTopics = useMemo(() => [...new Set(equations.filter((eq) => (equationBlock === "All blocks" || eq.block === equationBlock) && (equationSubject === "All subjects" || eq.subject === equationSubject)).map((eq) => eq.topic))].sort(), [equations, equationBlock, equationSubject]);
  const filteredEquations = equations.filter((eq) => {
    const matches = (equationBlock === "All blocks" || eq.block === equationBlock) &&
      (equationSubject === "All subjects" || eq.subject === equationSubject) &&
      (equationTopic === "All topics" || eq.topic === equationTopic);
    const term = equationSearch.trim().toLowerCase();
    return matches && (!term || [eq.name, eq.formula, eq.explanation, eq.subject, eq.topic, eq.block].join(" ").toLowerCase().includes(term));
  });
  const blocks = useMemo(() => [...new Set(questions.map((q) => q.block || "Unassigned"))].sort(sortBlocks), [questions]);
  const blockQuestions = useMemo(() => selectedBlock === "All blocks"
    ? questions : questions.filter((q) => (q.block || "Unassigned") === selectedBlock), [questions, selectedBlock]);
  const practiceQuestions = useMemo(() => blockQuestions.filter((q) => matchesAttemptFilter(q, records, practiceAttemptFilter)),
    [blockQuestions, records, practiceAttemptFilter]);
  const scopedSubjects = useMemo(() => [...new Set(blockQuestions.map((q) => q.subject))].sort(), [blockQuestions]);
  const mixSubjectStats = useMemo(() => scopedSubjects.map((name) => {
    const topicMap = new Map();
    practiceQuestions.filter((q) => q.subject === name).forEach((q) => {
      topicMap.set(q.topic, (topicMap.get(q.topic) || 0) + 1);
    });
    return { subject: name, topics: [...topicMap].map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => a.topic.localeCompare(b.topic)) };
  }).filter((entry) => entry.topics.length > 0), [scopedSubjects, practiceQuestions]);
  const mixedPlans = mixSubjectStats.filter(({ subject: name }) =>
    Object.prototype.hasOwnProperty.call(mixedCounts, name)).map(({ subject: name, topics }) => {
    const eligibleTopics = new Set(topics.filter(({ topic }) =>
      mixedTopicEnabled[subjectTopicKey(name, topic)] !== false).map(({ topic }) => topic));
    const pool = practiceQuestions.filter((q) => q.subject === name && eligibleTopics.has(q.topic));
    const rawCount = String(mixedCounts[name]);
    const requested = Number(rawCount);
    const validCount = /^\d+$/.test(rawCount) && requested >= 1 && requested <= 100;
    return { subject: name, pool, requested, validCount };
  });
  const mixedTotal = mixedPlans.reduce((n, p) => n + (p.validCount ? p.requested : 0), 0);
  const mixedReady = mixedPlans.length > 0 && mixedTotal <= 200 && mixedPlans.every((p) =>
    p.validCount && p.pool.length >= p.requested);
  const displayName = (localReady && store.displayName.trim()) ||
    user?.user_metadata?.full_name || user?.email?.split("@")[0] || "Student";
  const attempted = Object.values(records).reduce((n, r) => n + (Number(r.attempts) || 0), 0);
  const correctTotal = Object.values(records).reduce((n, r) => n + (Number(r.right) || 0), 0);
  const dueCount = Object.values(records).filter((r) => r.dueAt && r.dueAt <= Date.now()).length;
  const studyCount = Object.values(records).filter((r) => r.attempts > 0).length;
  const available = subject === "All subjects" ? practiceQuestions : practiceQuestions.filter((q) => q.subject === subject);
  const filteredLibrary = questions.filter((q) => {
    const matchesBlock = libraryBlock === "All blocks" || (q.block || "Unassigned") === libraryBlock;
    const matchesSubject = librarySubject === "All subjects" || q.subject === librarySubject;
    const term = librarySearch.trim().toLowerCase();
    return matchesBlock && matchesSubject && matchesAttemptFilter(q, records, libraryAttemptFilter) && (!term ||
      `${q.question_text} ${q.block || "Unassigned"} ${q.subject} ${q.topic}`.toLowerCase().includes(term));
  }).sort((a, b) => {
    if (librarySort === "newest") return (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0);
    if (librarySort === "subject") return a.subject.localeCompare(b.subject) || sortBlocks(a.block || "Unassigned", b.block || "Unassigned") || a.topic.localeCompare(b.topic);
    if (librarySort === "topic") return a.topic.localeCompare(b.topic) || a.subject.localeCompare(b.subject);
    return sortBlocks(a.block || "Unassigned", b.block || "Unassigned") || a.subject.localeCompare(b.subject) || a.topic.localeCompare(b.topic);
  });

  async function submitAuth(event) {
    event.preventDefault();
    setAuthError(""); setAuthNotice(""); setAuthBusy(true);
    try {
      if (authMode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email, password,
          options: { emailRedirectTo: window.location.origin + import.meta.env.BASE_URL }
        });
        if (error) throw error;
        if (data.session) setUser(data.session.user);
        else setAuthNotice("If registration is accepted, check your email for a confirmation link.");
      } else {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        setUser(data.user);
      }
      setPassword("");
    } catch (error) { setAuthError(error.message || "Authentication failed."); }
    finally { setAuthBusy(false); }
  }
  async function signOut() {
    setAuthError("");
    const { error } = await supabase.auth.signOut();
    if (error) setAuthError(error.message);
    else { setUser(null); setPage("dashboard"); }
  }
  function navigate(next) { setPage(next); setLibraryLimit(30); setImportMessage(""); }
  function openSavedAttempt(id) {
    setViewedAttemptId(id);
    navigate("results");
  }

  async function selectQuestionFile(event) {
    const file = event.target.files?.[0];
    setBatchError(""); setBatchNotice(""); setBatchRights(false); setRetryBatch(null); setFileBatch(null);
    setBatchBlockOverride("");
    if (!file) return;
    if (file.size > MAX_BATCH_BYTES) {
      setBatchError("File is too large; FreeMedTrain accepts a maximum of 512 KB per JSON file.");
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      setFileBatch(validateQuestionBatch(parsed));
    } catch (error) {
      setBatchError(error.message || "Could not read your JSON file.");
    }
  }

  async function submitQuestionBatch() {
    if (!user || !fileBatch || !batchRights || batchBusy) return;
    setBatchBusy(true);
    setBatchError("");
    setBatchNotice("");
    try {
      // Optional upload override lets students label an older JSON file's block
      // without changing their ChatGPT file. It changes every question in this batch.
      const uploaded = batchBlockOverride.trim()
        ? validateQuestionBatch({
          ...fileBatch.document,
          block: batchBlockOverride,
          questions: fileBatch.document.questions.map((q) => ({ ...q, block: batchBlockOverride }))
        }) : fileBatch;
      const id = retryBatch?.id || crypto.randomUUID();
      const storagePath = retryBatch?.storagePath || `${user.id}/${id}.json`;
      if (!retryBatch) {
        // Metadata is created first. Storage upload requires matching pending metadata;
        // this prevents users from filling the bucket with arbitrary files.
        const { error: metadataError } = await supabase.from("question_batches").insert({
          id, submitted_by: user.id, storage_path: storagePath,
          title: uploaded.document.title,
          source_notes: uploaded.document.source_notes,
          question_count: uploaded.document.questions.length,
          rights_confirmed: true
        });
        if (metadataError) throw metadataError;
        setRetryBatch({ id, storagePath });
      }
      const data = new Blob([uploaded.compactJSON], { type: "application/json" });
      const { error: storageError } = await supabase.storage.from(BATCH_BUCKET)
        .upload(storagePath, data, { contentType: "application/json", upsert: false });
      if (storageError) throw new Error(`File upload failed: ${storageError.message}. Click Retry upload to try again.`);
      setBatchNotice(`Submitted ${uploaded.document.questions.length} questions for moderator review (batch ${id}).`);
      setFileBatch(null);
      setBatchBlockOverride("");
      setBatchRights(false);
      setRetryBatch(null);
      setBatchRefresh((n) => n + 1);
    } catch (error) {
      setBatchError(error.message || "Upload failed.");
    } finally {
      setBatchBusy(false);
    }
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(CHATGPT_BATCH_PROMPT);
      setBatchNotice("Prompt copied! Paste it into your ChatGPT Project conversation.");
      setBatchError("");
    } catch {
      setBatchError("Your browser blocked copying. Download the prompt from FreeMedTrain instructions or select the text manually.");
    }
  }

  async function selectEquationFile(event) {
    const file = event.target.files?.[0];
    setEqBatchError(""); setEqBatchNotice(""); setEqBatchRights(false);
    setEqRetryBatch(null); setEqFileBatch(null);
    if (!file) return;
    if (file.size > MAX_EQUATION_FILE_BYTES) {
      setEqBatchError("That JSON file is larger than 512 KB. Please split it into smaller files.");
      return;
    }
    try {
      setEqFileBatch(validateEquationBatch(JSON.parse(await file.text())));
    } catch (error) {
      setEqBatchError(error.message || "Could not read your equation JSON file.");
    } finally {
      // Let the same file be selected again after correcting an upload issue.
      event.target.value = "";
    }
  }

  async function submitEquationBatch() {
    if (!user || !eqFileBatch || !eqBatchRights || eqBatchBusy) return;
    setEqBatchBusy(true); setEqBatchError(""); setEqBatchNotice("");
    try {
      const id = eqRetryBatch?.id || crypto.randomUUID();
      const storagePath = eqRetryBatch?.storagePath || `${user.id}/${id}.json`;
      if (!eqRetryBatch) {
        const { error } = await supabase.from("equation_batches").insert({
          id, submitted_by: user.id, storage_path: storagePath,
          title: eqFileBatch.document.title,
          source_notes: eqFileBatch.document.source_notes,
          equation_count: eqFileBatch.document.equations.length,
          rights_confirmed: true
        });
        if (error) throw error;
        setEqRetryBatch({ id, storagePath });
      }
      const blob = new Blob([eqFileBatch.compactJSON], { type: "application/json" });
      const { error: uploadError } = await supabase.storage.from(EQUATION_BUCKET)
        .upload(storagePath, blob, { contentType: "application/json", upsert: false });
      if (uploadError) throw new Error(`Upload failed: ${uploadError.message}. Choose Retry upload without selecting a new file.`);
      setEqBatchNotice(`${eqFileBatch.document.equations.length} equations submitted for moderator review.`);
      setEqFileBatch(null); setEqBatchRights(false); setEqRetryBatch(null);
      setEqBatchRefresh((n) => n + 1);
    } catch (error) {
      setEqBatchError(error.message || "Could not submit equation file.");
    } finally { setEqBatchBusy(false); }
  }

  async function copyEquationPrompt() {
    try {
      await navigator.clipboard.writeText(EQUATION_BATCH_PROMPT);
      setEqBatchNotice("Equation prompt copied! Paste it into your ChatGPT Project.");
      setEqBatchError("");
    } catch {
      setEqBatchError("Clipboard access is blocked. You can copy the prompt from the downloadable instructions instead.");
    }
  }

  function editRecord(id, changes) {
    setStore((prev) => ({ ...prev, records: {
      ...prev.records, [id]: { ...(prev.records[id] || {}), ...changes }
    } }));
  }
  function startSession(presetIds = null, overrideMode = null) {
    let ids;
    let examLabel;
    if (presetIds) {
      const pool = presetIds.map((id) => byId.get(id)).filter(Boolean);
      ids = pool.map((q) => q.id);
      examLabel = "Selected questions";
    } else if (examBuildMode === "mixed") {
      if (!mixedReady) return; // Do not silently replace a requested subject or topic.
      ids = selectBalancedIds(mixedPlans);
      examLabel = `Mixed: ${mixedPlans.map((p) => `${p.requested} ${p.subject}`).join(" + ")}`;
      if (selectedBlock !== "All blocks") examLabel += ` · ${selectedBlock}`;
    } else {
      ids = shuffle(available).slice(0, Number(questionCount)).map((q) => q.id);
      examLabel = subject === "All subjects" ? "All subjects" : subject;
      if (selectedBlock !== "All blocks") examLabel += ` · ${selectedBlock}`;
    }
    if (!ids.length) return;
    const mode = overrideMode || examMode;
    setExamNavFilter("all");
    setExamToolTab("tools");
    setExamToolOpen(true);
    setExamTextSize(18);
    setExamToolMessage("");
    setStore((prev) => ({ ...prev, session: {
      ids, cursor: 0, answers: {}, checked: {}, eliminated: {}, flags: {}, highlights: {},
      mode, subject: examLabel,
      startedAt: Date.now(), durationSeconds: Math.max(90, ids.length * 90)
    } }));
    setClock(Date.now());
    setPage("exam");
  }
  function changeSession(update) {
    setStore((prev) => prev.session ? ({ ...prev, session: { ...prev.session, ...update(prev.session) } }) : prev);
  }
  function finishSession() {
    if (!session) return;
    const ids = session.ids.filter((id) => byId.has(id));
    const graded = ids.filter((id) => Number.isInteger(session.answers[id]));
    const right = graded.filter((id) => session.answers[id] === byId.get(id).correct_choice_index).length;
    const now = Date.now();
    const blockNames = [...new Set(ids.map((id) => byId.get(id)?.block || "Unassigned"))];
    const result = {
      id: `${now}-${Math.random().toString(36).slice(2, 8)}`, date: now,
      block: blockNames.length === 1 ? blockNames[0] : "Mixed blocks",
      label: `${session.subject} · ${session.mode === "tutor" ? "Tutor" : "Timed"}`,
      mode: session.mode, count: ids.length, answered: graded.length, correct: right,
      durationMinutes: Math.max(1, Math.ceil((now - session.startedAt) / 60000)),
      details: ids.map((id) => {
        const q = byId.get(id);
        return {
          id,
          selected: Number.isInteger(session.answers[id]) ? session.answers[id] : null,
          // Snapshot lets the student review this attempt if a contributor
          // later withdraws the question or the bank is reorganized.
          snapshot: {
            block: q.block || "Unassigned", subject: q.subject, topic: q.topic,
            question_text: q.question_text,
            answer_choices: q.answer_choices,
            correct_choice_index: q.correct_choice_index,
            explanation: q.explanation
          }
        };
      })
    };
    setStore((prev) => {
      const nextRecords = { ...prev.records };
      graded.forEach((id) => {
        const q = byId.get(id);
        const wasCorrect = session.answers[id] === q.correct_choice_index;
        const old = nextRecords[id] || {};
        const streak = wasCorrect ? (old.streak || 0) + 1 : 0;
        const days = wasCorrect ? Math.min(30, Math.pow(2, streak)) : 1;
        nextRecords[id] = {
          ...old, block: q.block || "Unassigned", subject: q.subject, topic: q.topic,
          attempts: (old.attempts || 0) + 1,
          right: (old.right || 0) + (wasCorrect ? 1 : 0),
          lastCorrect: wasCorrect, lastAnswered: now, streak,
          dueAt: now + days * 86400000
        };
      });
      return { ...prev, records: nextRecords, history: compactAttemptHistory([result, ...prev.history]), session: null };
    });
    setViewedAttemptId(result.id);
    setPage("results");
  }
  const remainingMs = session?.mode === "timed"
    ? Math.max(0, session.durationSeconds * 1000 - (clock - session.startedAt)) : null;
  useEffect(() => {
    if (page === "exam" && session?.mode === "timed" && remainingMs === 0 && questions.length) {
      finishSession();
    }
    // finishSession uses the current session; the clock drives automatic submission.
  }, [clock, page, remainingMs]);

  async function importBackup(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) { setImportMessage("Backup is too large (maximum 8 MB)."); return; }
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== "FreeMedTrain" || data.version !== 1 ||
          !Array.isArray(data.history) || !data.records || typeof data.records !== "object" || Array.isArray(data.records)) {
        throw new Error("This isn't a FreeMedTrain v1 progress backup.");
      }
      if (!window.confirm("Replace progress saved in this browser with the imported backup?")) return;
      setStore((prev) => ({ ...prev, displayName: typeof data.displayName === "string" ? data.displayName.slice(0, 60) : "",
        records: data.records, history: compactAttemptHistory(data.history), session: null }));
      setImportMessage("Progress imported into this browser.");
    } catch (error) { setImportMessage(error.message || "Import failed."); }
    finally { event.target.value = ""; }
  }
  function exportBackup() {
    downloadJSON(`FreeMedTrain_Progress_${new Date().toISOString().slice(0, 10)}.json`, {
      app: "FreeMedTrain", version: 1, exportedAt: new Date().toISOString(),
      displayName: store.displayName, records, history, session
    });
  }

  function StatCard({ label, value }) {
    return <div className="panel stat"><div className="label">{label}</div><div className="num">{value}</div></div>;
  }
  function Dashboard() {
    const subjectCounts = subjects.map((name) => ({ name, count: questions.filter((q) => q.subject === name).length }));
    return <>
      <section className="panel hero">
        <div className="eyebrow">YOUR STUDY WORKSPACE</div>
        <h1>Welcome back, {displayName}.</h1>
        <p>Practice clinically relevant questions, review weak areas, and track your preparation—all for free.</p>
        <div className="row" style={{ marginTop: 22 }}>
          <button className="btn" onClick={() => navigate("practice")}>Create a practice exam</button>
          <button className="btn alt" onClick={() => navigate("blocks")}>Browse by block</button>
          <button className="btn alt" onClick={() => navigate("attempts")}>Past attempts</button>
          <button className="btn alt" onClick={() => navigate("library")}>Explore question bank</button>
          <button className="btn alt" onClick={() => navigate("equations")}>Equation reference</button>
          <button className="btn alt" onClick={() => navigate("contribute")}>Contribute a question file</button>
        </div>
      </section>
      {localSaveWarning && <div className="error" role="alert" style={{ marginTop: 14 }}>{localSaveWarning}</div>}
      <h2 className="sectionTitle">Your study snapshot</h2>
      <div className="grid4">
        <StatCard label="Approved questions loaded" value={questions.length} />
        <StatCard label="Reviewed equations" value={equations.length} />
        <StatCard label="Answers submitted" value={attempted} />
        <StatCard label="Lifetime accuracy" value={`${percent(correctTotal, attempted)}%`} />
        <StatCard label="Completed exams" value={history.length} />
      </div>
      {session && <div className="notice" style={{ marginTop: 16 }}>
        You have an unfinished {session.mode} session ({session.ids.length} questions).{" "}
        <button className="btn sm" onClick={() => navigate("exam")}>Resume session</button>
      </div>}
      {bankError && <div className="error" style={{ marginTop: 16 }}>{bankError}</div>}
      {batchLoadWarning && <div className="notice" style={{ marginTop: 16 }}>{batchLoadWarning}</div>}
      {loadingBank && <p className="muted small">Loading reviewed questions...</p>}
      <h2 className="sectionTitle">Study by course block</h2>
      <div className="grid">
        {blocks.length ? blocks.map((block) => {
          const count = questions.filter((q) => (q.block || "Unassigned") === block).length;
          return <div className="panel stack" key={block}>
            <span className="chip" style={{ justifySelf: "start" }}>{count} approved questions</span>
            <h3 className="cardTitle">{block}</h3>
            <p className="cardText">Create a practice exam using questions assigned to this course block.</p>
            <button className="btn alt" onClick={() => {
              setSelectedBlock(block); setSubject("All subjects"); setExamBuildMode("quick"); navigate("practice");
            }}>Practice this block</button>
          </div>;
        }) : <div className="panel"><p className="muted">Course blocks will appear when approved questions are loaded.</p></div>}
      </div>
      <h2 className="sectionTitle">Study by subject</h2>
      <div className="grid">
        {subjectCounts.length ? subjectCounts.map((item) => (
          <div className="panel stack" key={item.name}>
            <span className="chip" style={{ justifySelf: "start" }}>{item.count} questions</span>
            <h3 className="cardTitle">{item.name}</h3>
            <p className="cardText">Practice approved questions in {item.name.toLowerCase()}.</p>
            <button className="btn alt" onClick={() => { setSelectedBlock("All blocks"); setSubject(item.name); setExamBuildMode("quick"); navigate("practice"); }}>Practice subject</button>
          </div>
        )) : <div className="panel"><p className="muted">No approved multiple-choice questions are available yet.</p></div>}
      </div>
      <div className="notice" style={{ marginTop: 18 }}>
        Approved questions come from our reviewed community library. Scores, flags, notes, and study history stay in this browser.
      </div>
    </>;
  }
  function BlockBrowser() {
    const groups = blocks.map((block) => {
      const pool = questions.filter((q) => (q.block || "Unassigned") === block &&
        matchesAttemptFilter(q, records, blockBrowseAttemptFilter));
      const groupedSubjects = [...new Set(pool.map((q) => q.subject))].sort();
      const seen = pool.filter((q) => (records[q.id]?.attempts || 0) > 0).length;
      const attempts = pool.reduce((sum, q) => sum + (records[q.id]?.attempts || 0), 0);
      const correct = pool.reduce((sum, q) => sum + (records[q.id]?.right || 0), 0);
      return { block, pool, groupedSubjects, seen, attempts, correct };
    }).filter((g) => {
      if (!g.pool.length) return false;
      const term = blockBrowseSearch.trim().toLowerCase();
      return !term || g.block.toLowerCase().includes(term) || g.groupedSubjects.some((name) => name.toLowerCase().includes(term)) ||
        g.pool.some((q) => q.topic.toLowerCase().includes(term));
    }).sort((a, b) => blockBrowseSort === "questions"
      ? b.pool.length - a.pool.length || sortBlocks(a.block, b.block)
      : blockBrowseSort === "accuracy"
        ? (b.attempts ? b.correct / b.attempts : -1) - (a.attempts ? a.correct / a.attempts : -1) || sortBlocks(a.block, b.block)
        : sortBlocks(a.block, b.block));
    return <>
      <div className="spread"><div><h1>Browse by block</h1><p className="muted">Find approved questions by course block, then explore each subject and topic.</p></div><span className="chip green">{groups.length} matching blocks</span></div>
      <section className="panel stack">
        <div className="grid2">
          <label className="field">Question history
            <select value={blockBrowseAttemptFilter} onChange={(e) => setBlockBrowseAttemptFilter(e.target.value)}>
              <option value="all">All questions</option>
              <option value="missed">Previously missed (ever incorrect)</option>
              <option value="unattempted">Never attempted</option>
            </select>
          </label>
          <label className="field">Find a block or topic
            <input value={blockBrowseSearch} onChange={(e) => setBlockBrowseSearch(e.target.value)} placeholder="Search blocks, subjects, topics"/>
          </label>
          <label className="field">Sort blocks by
            <select value={blockBrowseSort} onChange={(e) => setBlockBrowseSort(e.target.value)}>
              <option value="name">Block name / number</option>
              <option value="questions">Most questions</option>
              <option value="accuracy">Highest practiced accuracy</option>
            </select>
          </label>
        </div>
      </section>
      <div className="grid" style={{ marginTop: 14 }}>
        {groups.map(({ block, pool, groupedSubjects, seen, attempts, correct }) => <section className="panel stack" key={block}>
          <div className="spread"><h2 className="cardTitle">{block}</h2><span className="chip">{pool.length} questions</span></div>
          <p className="cardText">{groupedSubjects.length} subjects · {seen} practiced · {attempts ? `${percent(correct, attempts)}% accuracy` : "Not practiced yet"}</p>
          <div className="progress" title={`${seen} / ${pool.length} studied`}><span style={{ width: `${percent(seen, pool.length)}%` }}/></div>
          <div className="tagRow">{groupedSubjects.map((name) => <span className="chip grey" key={name}>{name}</span>)}</div>
          <div className="row">
            <button className="btn sm" onClick={() => { setSelectedBlock(block); setSubject("All subjects"); setPracticeAttemptFilter(blockBrowseAttemptFilter); navigate("practice"); }}>Build exam</button>
            <button className="btn alt sm" onClick={() => { setLibraryBlock(block); setLibrarySubject("All subjects"); setLibraryAttemptFilter(blockBrowseAttemptFilter); setLibrarySearch(""); setLibrarySort("block"); navigate("library"); }}>View questions</button>
            <button className="btn alt sm" onClick={() => setExpandedBrowseBlock(expandedBrowseBlock === block ? null : block)}>{expandedBrowseBlock === block ? "Hide topics" : "Show topics"}</button>
          </div>
          {expandedBrowseBlock === block && <div className="stack" style={{ borderTop: "1px solid #e6eaf1", paddingTop: 12 }}>
            {groupedSubjects.map((name) => <div key={name}>
              <b style={{ fontSize: 13 }}>{name}</b>
              {[...new Set(pool.filter((q) => q.subject === name).map((q) => q.topic))].sort().map((topic) => <div className="spread" key={topic} style={{ paddingTop: 5 }}>
                <span className="small muted">{topic} ({pool.filter((q) => q.subject === name && q.topic === topic).length})</span>
                <button className="btn alt sm" onClick={() => { setLibraryBlock(block); setLibrarySubject(name); setLibraryAttemptFilter(blockBrowseAttemptFilter); setLibrarySearch(topic); navigate("library"); }}>Open</button>
              </div>)}
            </div>)}
          </div>}
        </section>)}
        {!groups.length && <section className="panel"><p className="muted">No questions match your block, search, and history filters.</p></section>}
      </div>
      <p className="footNote">Older questions without a course-block label appear under Unassigned.</p>
    </>;
  }

  function PracticeSetup() {
    function selectAllTopics(name, topics, enabled) {
      setMixedTopicEnabled((prev) => ({
        ...prev,
        ...Object.fromEntries(topics.map(({ topic }) => [subjectTopicKey(name, topic), enabled]))
      }));
    }
    function chooseBlock(block) {
      setSelectedBlock(block);
      setSubject("All subjects");
      // Quotas are local to a course block; don't carry hidden selections into another one.
      setMixedCounts({});
      setMixedTopicEnabled({});
    }
    return <>
      <div className="spread">
        <div><h1>Build a practice exam</h1><p className="muted">Choose course blocks, include specific topics, or specify an exact subject mix.</p></div>
        <span className="chip green">Reviewed questions only</span>
      </div>
      <section className="panel stack">
        <div className="grid2">
          <label className="field">Course block
            <select value={selectedBlock} onChange={(e) => chooseBlock(e.target.value)}>
              <option value="All blocks">All blocks</option>
              {blocks.map((block) => <option key={block} value={block}>{block}</option>)}
            </select>
          </label>
          <label className="field">Exam mode
            <select value={examMode} onChange={(e) => setExamMode(e.target.value)}>
              <option value="tutor">Tutor — explanations after checking answers</option>
              <option value="timed">Timed — explanations after exam submission</option>
            </select>
          </label>
        </div>
        <label className="field" style={{ maxWidth: 420 }}>Question history
          <select value={practiceAttemptFilter} onChange={(e) => setPracticeAttemptFilter(e.target.value)}>
            <option value="all">All questions</option>
            <option value="missed">Previously missed (ever incorrect)</option>
            <option value="unattempted">Never attempted</option>
          </select>
          <span className="small muted">{practiceQuestions.length} questions match your block and attempt history. This filter applies to quick and custom mixed exams.</span>
        </label>
        <div className="row" role="group" aria-label="Exam builder type">
          <button type="button" className={`btn ${examBuildMode === "quick" ? "" : "alt"}`} onClick={() => setExamBuildMode("quick")}>Quick exam</button>
          <button type="button" className={`btn ${examBuildMode === "mixed" ? "" : "alt"}`} onClick={() => setExamBuildMode("mixed")}>Custom mixed exam</button>
        </div>
      </section>
      <div className="grid2" style={{ marginTop: 14, alignItems: "start" }}>
        <section className="panel stack">
          {examBuildMode === "quick" ? <>
            <h2 className="cardTitle">Quick practice</h2>
            <label className="field">Subject
              <select value={subject} onChange={(e) => setSubject(e.target.value)}>
                <option value="All subjects">All subjects</option>
                {scopedSubjects.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <label className="field">Question count
              <select value={questionCount} onChange={(e) => setQuestionCount(e.target.value)}>
                {[5, 10, 20, 40].map((n) => <option key={n} value={n}>{n} questions</option>)}
              </select>
            </label>
            <p className="muted small">{available.length} approved question{available.length === 1 ? "" : "s"} match your block, subject, and attempt-history filters. If fewer than requested are available, a quick exam uses those available.</p>
            <button className="btn full" disabled={!available.length || loadingBank} onClick={() => startSession()}>Start quick exam</button>
          </> : <>
            <h2 className="cardTitle">Build a balanced mixed exam</h2>
            <p className="cardText">Check subjects and the topics you want. Enter the exact number of questions from each subject, such as <b>6 Anatomy + 5 Pathology</b>. Topic selections limit where those questions can come from.</p>
            {!mixSubjectStats.length && <div className="notice">No approved questions match your block and attempt-history filter. Try All questions, another block, or a different history filter.</div>}
            {mixSubjectStats.map(({ subject: name, topics }) => {
              const enabled = Object.prototype.hasOwnProperty.call(mixedCounts, name);
              const plan = mixedPlans.find((p) => p.subject === name);
              const total = topics.reduce((sum, entry) => sum + entry.count, 0);
              return <div key={name} className="mixSubject stack">
                <div className="spread">
                  <label className="row" style={{ fontSize: 14, flex: 1, cursor: "pointer" }}>
                    <input type="checkbox" checked={enabled} onChange={(e) => {
                      const check = e.target.checked;
                      setMixedCounts((prev) => {
                        const next = { ...prev };
                        if (check) next[name] = String(Math.min(5, total));
                        else delete next[name];
                        return next;
                      });
                    }}/>
                    <strong>{name}</strong>
                    <span className="muted small">{total} approved</span>
                  </label>
                  {enabled && <label className="field mixQuota">Questions
                    <input type="number" min="1" max="100" step="1" inputMode="numeric"
                      aria-label={`${name} question count`}
                      value={mixedCounts[name]}
                      onChange={(e) => setMixedCounts((prev) => ({ ...prev, [name]: e.target.value }))}/>
                  </label>}
                </div>
                {enabled && <>
                  <div className="spread">
                    <b className="small muted">Included topics</b>
                    <div className="row" style={{ gap: 6 }}>
                      <button type="button" className="btn alt sm" onClick={() => selectAllTopics(name, topics, true)}>All</button>
                      <button type="button" className="btn alt sm" onClick={() => selectAllTopics(name, topics, false)}>None</button>
                    </div>
                  </div>
                  <div className="mixTopics">
                    {topics.map(({ topic, count }) => {
                      const key = subjectTopicKey(name, topic);
                      return <label className="mixTopic" key={key}>
                        <input type="checkbox" checked={mixedTopicEnabled[key] !== false}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setMixedTopicEnabled((prev) => ({ ...prev, [key]: checked }));
                          }}/>
                        <span>{topic}</span><span className="mixTopicCount">{count}</span>
                      </label>;
                    })}
                  </div>
                  <div className={plan && (!plan.validCount || plan.pool.length < plan.requested) ? "error" : "notice"}>
                    {plan?.pool.length || 0} approved questions match your checked topics. {plan?.validCount ? `Requested: ${plan.requested}.` : "Enter a whole-number quota from 1 to 100."}
                    {plan?.validCount && plan.requested > plan.pool.length ? " Reduce the quota or include more topics." : ""}
                  </div>
                </>}
              </div>;
            })}
            <div className="notice">
              <b>{mixedTotal} questions planned</b>
              {mixedPlans.length ? <div className="tagRow" style={{ marginTop: 8 }}>
                {mixedPlans.map((p) => <span key={p.subject} className="chip">{p.subject}: {p.validCount ? p.requested : "invalid"}/{p.pool.length} available</span>)}
              </div> : <p className="small" style={{ marginBottom: 0 }}>Check at least one subject to build your exam.</p>}
              <p className="small" style={{ marginBottom: 0 }}>Exact quotas are enforced. Maximum 100 per subject and 200 total; questions are never silently replaced with another subject.</p>
              {mixedTotal > 200 && <p className="error">Reduce your total to 200 questions or fewer.</p>}
            </div>
            <button className="btn full" disabled={!mixedReady || loadingBank} onClick={() => startSession()}>
              Start {mixedReady ? `${mixedTotal}-question` : "custom"} mixed exam
            </button>
          </>}
        </section>
        <section className="panel stack">
          <h2 className="cardTitle">How practice works</h2>
          <p className="cardText"><b>Quick exam:</b> Select any block or subject, and start a random practice set.</p>
          <p className="cardText"><b>Custom mixed exam:</b> Include topics with checkboxes and set the precise number of questions from each subject. Questions are drawn only from checked topics.</p>
          <p className="cardText"><b>Tutor mode:</b> Get explanations after checking each answer, with flags and personal notes.</p>
          <p className="cardText"><b>Timed mode:</b> Submit at the end for feedback. The timer allocates 90 seconds per question.</p>
          <p className="cardText"><b>Privacy:</b> Your exam results, notes, and progress stay in this browser; shared questions come from the reviewed library.</p>
          <div className="notice">{dueCount} question{dueCount === 1 ? " is" : "s are"} due for review.</div>
          {session && <button className="btn alt" onClick={() => navigate("exam")}>Resume unfinished session</button>}
        </section>
      </div>
    </>;
  }
  // Keep the exam controls in the exam page, without modifying any other site tab.
  function Exam() {
    if (!session) return <div className="panel"><p>No active session.</p><button className="btn" onClick={() => navigate("practice")}>Create exam</button></div>;
    const q = byId.get(session.ids[session.cursor]);
    if (!q) return <div className="panel">One of your saved questions is no longer available. <button className="btn" onClick={() => { setStore((prev) => ({ ...prev, session: null })); navigate("practice"); }}>Start a new session</button></div>;
    const answer = session.answers[q.id];
    const checked = !!session.checked[q.id];
    const reveal = session.mode === "tutor" && checked;
    const crossed = session.eliminated[q.id] || [];
    const marked = session.highlights?.[q.id] || [];
    const answered = session.ids.filter((id) => Number.isInteger(session.answers[id])).length;
    const flagged = session.ids.filter((id) => records[id]?.flagged).length;
    const remaining = session.ids.length - answered;
    const progress = Math.round(100 * answered / session.ids.length);
    const time = remainingMs === null ? null : [
      Math.floor(remainingMs / 3600000),
      Math.floor((remainingMs % 3600000) / 60000),
      Math.floor((remainingMs % 60000) / 1000)
    ].map((v) => String(v).padStart(2, "0")).join(":");
    const listed = session.ids.map((id, i) => ({ id, i })).filter(({ id }) =>
      examNavFilter === "all" ||
      (examNavFilter === "unanswered" && !Number.isInteger(session.answers[id])) ||
      (examNavFilter === "flagged" && !!records[id]?.flagged)
    );
    function confirmFinish() {
      const warning = remaining
        ? `You have ${remaining} unanswered question${remaining === 1 ? "" : "s"}. `
        : "All questions have answers. ";
      if (window.confirm(`${warning}Submit your exam now? This will end the session and show your results.`)) finishSession();
    }
    function saveAndExit() {
      if (session.mode === "timed" && !window.confirm("Exit to the dashboard? Your timed exam will continue counting down until you return.")) return;
      navigate("dashboard");
    }
    function highlightSelection() {
      const selection = window.getSelection();
      const stem = examStemRef.current;
      if (!stem || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
        setExamToolMessage("Select words in the question stem first, then click Highlight.");
        return;
      }
      const range = selection.getRangeAt(0);
      if (!stem.contains(range.startContainer) || !stem.contains(range.endContainer)) {
        setExamToolMessage("Select text within the question stem, not the answer choices.");
        return;
      }
      try {
        const prefix = range.cloneRange();
        prefix.selectNodeContents(stem);
        prefix.setEnd(range.startContainer, range.startOffset);
        const start = prefix.toString().length;
        const end = start + range.toString().length;
        if (end <= start) return;
        changeSession((s) => ({ highlights: {
          ...(s.highlights || {}),
          [q.id]: [...(s.highlights?.[q.id] || []), { start, end }]
        } }));
        selection.removeAllRanges();
        setExamToolMessage("Selection highlighted. Highlights stay on this device during the session.");
      } catch (error) {
        setExamToolMessage("Could not highlight this selection. Try selecting only stem text.");
      }
    }
    function clearHighlights() {
      changeSession((s) => ({ highlights: { ...(s.highlights || {}), [q.id]: [] } }));
      setExamToolMessage("Highlights cleared for this question.");
    }
    return <div className="examScreen" aria-label="FreeMedTrain exam workspace">
      <div className="examHeader">
        <div className="examIdentity">
          <span className="examIcon" aria-hidden="true">✳</span>
          <div>
            <div className="examBrand">FreeMedTrain <span style={{ opacity: .63 }}> / Exam workspace</span></div>
            <div className="examSubtitle">{session.subject} · {session.mode === "tutor" ? "Tutor mode" : "Timed practice"} · {displayName}</div>
          </div>
        </div>
        <div className="examHeaderActions">
          <div className={`examClock ${remainingMs !== null && remainingMs <= 300000 ? "urgent" : ""}`} role="timer" aria-label={time ? `Time remaining ${time}` : "Untimed exam"}>
            <span>{time ? "Time remaining" : "Practice mode"}</span><strong>{time || "Untimed"}</strong>
          </div>
          <button className="examAction" type="button" onClick={() => setExamToolOpen((v) => !v)} aria-expanded={examToolOpen}>⚙ Tool kit</button>
          <button className="examAction" type="button" onClick={saveAndExit}>Save &amp; exit</button>
          <button className="examAction primary" type="button" onClick={confirmFinish}>Submit exam</button>
        </div>
      </div>
      <div className="examProgress" role="progressbar" aria-label="Questions answered" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><span style={{ width: `${progress}%` }} /></div>
      <div className={`examWork ${examToolOpen ? "" : "noTools"}`}>
        <aside className="examNavigator" aria-label="Question navigation">
          <div className="examNavigatorTitle"><span>Questions</span><span>{session.ids.length} total</span></div>
          <select className="examNavSelect" aria-label="Filter question navigator" value={examNavFilter} onChange={(e) => setExamNavFilter(e.target.value)}>
            <option value="all">All questions</option>
            <option value="unanswered">Unanswered ({remaining})</option>
            <option value="flagged">Flagged ({flagged})</option>
          </select>
          <div className="examNavGrid">
            {listed.map(({ id, i }) => <button
              type="button" key={id}
              className={`examNavNumber ${session.cursor === i ? "active" : ""} ${Number.isInteger(session.answers[id]) ? "answered" : ""} ${records[id]?.flagged ? "flagged" : ""}`}
              aria-label={`Question ${i + 1}${Number.isInteger(session.answers[id]) ? ", answered" : ", unanswered"}${records[id]?.flagged ? ", flagged" : ""}`}
              aria-current={session.cursor === i ? "step" : undefined}
              onClick={() => { setExamToolMessage(""); changeSession(() => ({ cursor: i })); }}
            >{i + 1}</button>)}
          </div>
          {!listed.length && <p className="examToolHelp">No questions match this filter.</p>}
          <div className="examLegend">
            <div className="examLegendLine"><span className="examLegendLabel"><span className="examDot answered"/> Answered</span><strong>{answered}</strong></div>
            <div className="examLegendLine"><span className="examLegendLabel"><span className="examDot"/> Unanswered</span><strong>{remaining}</strong></div>
            <div className="examLegendLine"><span className="examLegendLabel"><span className="examDot flagged"/> Flagged</span><strong>{flagged}</strong></div>
          </div>
          <p className="examToolHelp" style={{ marginTop: 22 }}>Your choices are saved in this browser as you work. Timed practice ends automatically when time runs out.</p>
        </aside>

        <section className="examQuestionPane">
          <div className="examQuestionBody">
            <div className="examQuestionMeta">
              <div><div className="examQuestionLabel">Question {session.cursor + 1} of {session.ids.length}</div><div className="examTopicLabel">{q.block || "Unassigned"} · {q.subject} · {q.topic}</div></div>
              <button className={`examFlagButton ${records[q.id]?.flagged ? "on" : ""}`} type="button" aria-pressed={!!records[q.id]?.flagged} onClick={() => editRecord(q.id, { flagged: !records[q.id]?.flagged })}>{records[q.id]?.flagged ? "⚑ Flagged" : "⚐ Flag question"}</button>
            </div>
            <p className="examStem" style={{ fontSize: examTextSize }} ref={examStemRef}>{renderMarkedStem(q.question_text, marked)}</p>
            <div className="examAnswerHeading">Select one answer · {Number.isInteger(answer) ? `Selected: ${String.fromCharCode(65 + answer)}` : "No answer selected"}</div>
            <div className="examChoiceList">
              {q.answer_choices.map((choice, index) => {
                const selected = answer === index;
                const correct = reveal && index === q.correct_choice_index;
                const wrong = reveal && selected && !correct;
                const isCrossed = crossed.includes(index);
                return <div key={index} className={`examChoiceRow ${selected ? "selected" : ""} ${correct ? "correct" : ""} ${wrong ? "wrong" : ""}`}>
                  <button type="button" className="examChoiceButton" disabled={reveal || isCrossed}
                    aria-pressed={selected} aria-label={`${String.fromCharCode(65 + index)}. ${choice}`}
                    onClick={() => changeSession((s) => ({ answers: { ...s.answers, [q.id]: index } }))}>
                    <span className="examRadio" aria-hidden="true">{selected || correct ? "✓" : ""}</span>
                    <span className="examChoiceText" style={{ fontSize: Math.max(14, examTextSize - 1), textDecoration: isCrossed ? "line-through" : "none", opacity: isCrossed ? .53 : 1 }}><b style={{ marginRight: 7 }}>{String.fromCharCode(65 + index)}.</b>{choice}</span>
                  </button>
                  {!reveal && <button type="button" className="examStrike" title={isCrossed ? "Restore choice" : "Cross out choice"} aria-label={`${isCrossed ? "Restore" : "Cross out"} answer ${String.fromCharCode(65 + index)}`} aria-pressed={isCrossed} onClick={() => changeSession((s) => {
                    const old = s.eliminated[q.id] || [];
                    const next = old.includes(index) ? old.filter((x) => x !== index) : [...old, index];
                    const answers = { ...s.answers };
                    if (next.includes(answers[q.id])) delete answers[q.id];
                    return { eliminated: { ...s.eliminated, [q.id]: next }, answers };
                  })}>S̸</button>}
                </div>;
              })}
            </div>
            {reveal && <div className={`examFeedback ${answer === q.correct_choice_index ? "success" : "error"}`} role="status">
              <strong>{answer === q.correct_choice_index ? "Correct answer" : `Correct answer: ${String.fromCharCode(65 + q.correct_choice_index)}`}</strong>
              <p style={{ marginBottom: 0 }}>{q.explanation}</p>
              {q.source_reference && <p className="examToolHelp">Source: {q.source_reference}</p>}
            </div>}
          </div>
          <div className="examBottomBar">
            <span className="examBottomCount">{session.cursor + 1} of {session.ids.length} questions · {answered} answered</span>
            <div className="examBottomButtons">
              <button className="examBtn" type="button" disabled={session.cursor === 0} onClick={() => { setExamToolMessage(""); changeSession(() => ({ cursor: Math.max(0, session.cursor - 1) })); }}>← Previous</button>
              {session.mode === "tutor" && !checked && <button className="examBtn primary" type="button" disabled={!Number.isInteger(answer)} onClick={() => changeSession((s) => ({ checked: { ...s.checked, [q.id]: true } }))}>Check answer</button>}
              <button className="examBtn primary" type="button" disabled={session.cursor === session.ids.length - 1} onClick={() => { setExamToolMessage(""); changeSession(() => ({ cursor: Math.min(session.ids.length - 1, session.cursor + 1) })); }}>Next →</button>
            </div>
          </div>
        </section>

        {examToolOpen && <aside className="examTools" aria-label="Exam tools">
          <div className="examToolTitle">Tool kit</div>
          <div className="examToolTabs" role="tablist" aria-label="Exam tool tabs">
            {[["tools", "Tools"], ["notes", "Notes"], ["calculator", "Calc"]].map(([key, label]) =>
              <button key={key} type="button" role="tab" aria-selected={examToolTab === key} className={examToolTab === key ? "active" : ""} onClick={() => setExamToolTab(key)}>{label}</button>)}
          </div>
          {examToolTab === "tools" && <>
            <div className="examToolSection">
              <div className="examToolLabel">Highlighter</div>
              <div className="examToolRow">
                <button className="examToolButton" type="button" onMouseDown={(event) => event.preventDefault()} onClick={highlightSelection}>🟨 Highlight</button>
                <button className="examToolButton" type="button" onClick={clearHighlights}>Clear</button>
              </div>
              <p className="examToolHelp">Drag to select words in the question stem, then click Highlight.</p>
              {examToolMessage && <p className="examToolHelp" role="status">{examToolMessage}</p>}
            </div>
            <div className="examToolSection">
              <div className="examToolLabel">Adjust text size</div>
              <div className="examToolRow">
                <button className="examToolButton" type="button" aria-label="Decrease question text size" disabled={examTextSize <= 14} onClick={() => setExamTextSize((v) => Math.max(14, v - 2))}>A −</button>
                <button className="examToolButton" type="button" aria-label="Increase question text size" disabled={examTextSize >= 28} onClick={() => setExamTextSize((v) => Math.min(28, v + 2))}>A +</button>
              </div>
            </div>
            <div className="examToolSection">
              <div className="examToolLabel">Session information</div>
              <div className="examLegendLine"><span>Mode</span><strong>{session.mode === "tutor" ? "Tutor" : "Timed"}</strong></div>
              <div className="examLegendLine"><span>Answered</span><strong>{answered} / {session.ids.length}</strong></div>
              <div className="examLegendLine"><span>Flagged</span><strong>{flagged}</strong></div>
              <p className="examToolHelp">This is a practice exam. No lockdown or proctoring software is active.</p>
            </div>
          </>}
          {examToolTab === "notes" && <>
            <div className="examToolLabel">Notes for question {session.cursor + 1}</div>
            <textarea className="examNote" maxLength={2000} value={records[q.id]?.note || ""} placeholder="Write notes or reminders here..." onChange={(e) => editRecord(q.id, { note: e.target.value })} />
            <p className="examToolHelp">Notes are stored on your device. They are not shared with instructors or other students.</p>
          </>}
          {examToolTab === "calculator" && <>
            <div className="examToolLabel">Basic calculator</div>
            <div className="examCalcDisplay" role="status" aria-label="Calculator display">{examCalculator.display}</div>
            <div className="examCalcGrid">{["C", "±", "÷", "×", "7", "8", "9", "−", "4", "5", "6", "+", "1", "2", "3", "=", "0", "."].map((key) =>
              <button className={`examCalcKey ${["+", "−", "×", "÷"].includes(key) ? "op" : ""} ${key === "=" ? "equals" : ""}`} key={key} type="button" onClick={() => setExamCalculator((c) => calculatorReducer(c, key))}>{key}</button>)}
            </div>
            <p className="examToolHelp">For practice only; use whichever calculator your actual exam permits.</p>
          </>}
        </aside>}
      </div>
    </div>;
  }
  function Results() {
    const result = history.find((h) => h.id === viewedAttemptId) || history[0];
    if (!result) return <div className="panel">No completed exam yet. <button className="btn alt" onClick={() => navigate("attempts")}>Past attempts</button></div>;
    const missed = (result.details || []).filter((entry) => {
      const q = entry.snapshot || byId.get(entry.id);
      return q && entry.selected !== q.correct_choice_index && byId.has(entry.id);
    }).map((entry) => entry.id);
    return <>
      <section className="panel" style={{ textAlign: "center" }}>
        <div className="eyebrow">SAVED EXAM REVIEW</div>
        <h1 style={{ margin: 0 }}>{result.label}</h1>
        <div className="bigScore">{percent(result.correct, result.count)}%</div>
        <p className="muted">{new Date(result.date).toLocaleString()} · {result.correct} of {result.count} correct · {result.answered} answered · {result.durationMinutes} min</p>
        <div className="row" style={{ justifyContent: "center" }}>
          <button className="btn" disabled={!missed.length} onClick={() => startSession(missed, "tutor")}>Practice missed questions again</button>
          <button className="btn alt" onClick={() => navigate("attempts")}>All past attempts</button>
          <button className="btn alt" onClick={() => navigate("dashboard")}>Dashboard</button>
        </div>
      </section>
      <h2 className="sectionTitle">Question-by-question review</h2>
      <p className="muted small">Completed answers and explanations are saved in this browser. Recent reviews include a question snapshot even if the shared bank changes.</p>
      <div className="stack">{(result.details || []).map((entry, i) => {
        const q = entry.snapshot || byId.get(entry.id);
        if (!q) return <div className="panel" key={`${entry.id}-${i}`}>Question {i + 1} is no longer available. Older attempts may have scores without a retained question snapshot.</div>;
        const correct = entry.selected === q.correct_choice_index;
        const answerChoices = Array.isArray(q.answer_choices) ? q.answer_choices : [];
        return <div className="panel" key={`${entry.id}-${i}`}>
          <div className="spread"><span className="chip">{i + 1} · {q.block || "Unassigned"} · {q.subject} · {q.topic}</span><b style={{ color: correct ? "#15805e" : "#b83f4a" }}>{correct ? "✓ Correct" : entry.selected === null ? "— Unanswered" : "✕ Incorrect"}</b></div>
          <h3 style={{ fontSize: 16, lineHeight: 1.55 }}>{q.question_text}</h3>
          <div className="stack" style={{ gap: 7 }}>{answerChoices.map((choice, idx) => <div key={idx} style={{ border: "1px solid #e4eaf4", borderRadius: 8, padding: "9px 12px", background: idx === q.correct_choice_index ? "#e6f7ee" : idx === entry.selected && !correct ? "#fff0f0" : "#fff" }}>
            <b>{String.fromCharCode(65 + idx)}.</b> {choice} {idx === q.correct_choice_index && <b style={{ color: "#197451" }}> · Correct answer</b>}{idx === entry.selected && <span className="small muted"> · Your selection</span>}
          </div>)}</div>
          <p className="cardText" style={{ marginTop: 12 }}><b>Explanation:</b> {q.explanation}</p>
        </div>;
      })}</div>
    </>;
  }
  function PastAttempts() {
    const visible = history.filter((exam) => attemptFilter === "All blocks" ||
      exam.block === attemptFilter || (attemptFilter === "Mixed blocks" && !exam.block));
    const savedBlocks = [...new Set(history.map((exam) => exam.block || "Mixed blocks"))].sort(sortBlocks);
    return <>
      <div className="spread"><div><h1>Past attempts</h1><p className="muted">Review completed exams, your selected answers, and the explanations saved in this browser.</p></div><span className="chip green">{history.length} exams saved</span></div>
      <section className="panel stack">
        <div className="spread">
          <label className="field" style={{ minWidth: 200 }}>Filter by block
            <select value={attemptFilter} onChange={(e) => setAttemptFilter(e.target.value)}><option>All blocks</option>{savedBlocks.map((block) => <option key={block} value={block}>{block}</option>)}</select>
          </label>
          <button className="btn alt" onClick={exportBackup}>Export history backup</button>
        </div>
        {visible.length ? visible.map((exam) => <div className="listItem" key={exam.id}>
          <div style={{ flex: 1 }}>
            <b>{exam.label}</b>
            <div className="small muted" style={{ marginTop: 5 }}>{new Date(exam.date).toLocaleString()} · {exam.block || "Mixed blocks"} · {exam.mode === "timed" ? "Timed" : "Tutor"}</div>
            <div className="tagRow" style={{ marginTop: 9 }}><span className="chip">{exam.count} questions</span><span className="chip grey">{exam.answered} answered</span><span className="chip green">{exam.correct}/{exam.count} correct · {percent(exam.correct, exam.count)}%</span></div>
          </div>
          <button className="btn sm" onClick={() => openSavedAttempt(exam.id)}>Review answers</button>
        </div>) : <p className="muted">{history.length ? "No saved attempts in that block." : "No completed exams yet. Finish a practice exam to save your first attempt."}</p>}
      </section>
      <p className="footNote">Stored separately for each signed-in account on this browser. The most recent {MAX_DETAILED_REVIEWS} exams retain question snapshots; up to {MAX_SAVED_EXAMS} exam summaries are kept. Older reviews may require the question to remain in the shared bank. Export a backup before clearing browser data or switching devices.</p>
    </>;
  }
  function Library() {
    return <>
      <div className="spread"><div><h1>Question bank</h1><p className="muted">Browse reviewed questions organized by block, subject, and topic.</p></div><span className="chip">{filteredLibrary.length} matches</span></div>
      <section className="panel stack">
        <div className="grid4">
          <input className="search" aria-label="Search questions" placeholder="Search block, question, topic, or subject" value={librarySearch} onChange={(e) => { setLibrarySearch(e.target.value); setLibraryLimit(30); }} />
          <select className="search" aria-label="Course block" value={libraryBlock} onChange={(e) => { setLibraryBlock(e.target.value); setLibraryLimit(30); }}>
            <option value="All blocks">All blocks</option>{blocks.map((block) => <option key={block} value={block}>{block}</option>)}
          </select>
          <select className="search" aria-label="Subject" value={librarySubject} onChange={(e) => { setLibrarySubject(e.target.value); setLibraryLimit(30); }}>
            <option value="All subjects">All subjects</option>{subjects.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
          <label className="field">Question history
            <select value={libraryAttemptFilter} onChange={(e) => { setLibraryAttemptFilter(e.target.value); setLibraryLimit(30); }}>
              <option value="all">All questions</option>
              <option value="missed">Previously missed (ever incorrect)</option>
              <option value="unattempted">Never attempted</option>
            </select>
          </label>
        </div>
        <label className="field" style={{ maxWidth: 290 }}>Sort questions by
          <select value={librarySort} onChange={(e) => { setLibrarySort(e.target.value); setLibraryLimit(30); }}>
            <option value="block">Course block → subject → topic</option>
            <option value="subject">Subject → course block</option>
            <option value="topic">Topic A–Z</option>
            <option value="newest">Newest approved first</option>
          </select>
        </label>
        {filteredLibrary.slice(0, libraryLimit).map((q) => <div className="listItem" key={q.id}>
          <div style={{ flex: 1 }}><div className="small muted">{q.block || "Unassigned"} · {q.subject} · {q.topic} {matchesAttemptFilter(q, records, "missed") && " · Previously missed"}</div><p><b>{q.question_text}</b></p></div>
          <button className="btn alt sm" onClick={() => startSession([q.id], "tutor")}>Practice</button>
        </div>)}
        {!filteredLibrary.length && <p className="muted">No questions match these filters. Try All questions or broaden your block, subject, or search.</p>}
        {libraryLimit < filteredLibrary.length && <button className="btn alt" onClick={() => setLibraryLimit((n) => n + 30)}>Show more</button>}
        {limitReached && <p className="notice">Showing only the first {MAX_LOADED_QUESTIONS} approved questions. Server-side pagination will be added when the bank grows.</p>}
      </section>
    </>;
  }
  function Contribute() {
    return <>
      <div className="spread">
        <div><h1>Contribute a question file</h1>
          <p className="muted">Make original medical questions in your own ChatGPT Project, label them by course block, then upload one small JSON file for review.</p>
        </div>
        <span className="chip green">No FreeMedTrain AI charges</span>
      </div>
      <div className="grid" style={{ marginTop: 10 }}>
        <section className="panel stack">
          <span className="chip">1. Prepare</span>
          <h2 className="cardTitle">Your ChatGPT Project</h2>
          <p className="cardText">Use only materials you are allowed to consult. Create original questions instead of copying or closely paraphrasing class exams, commercial question banks, or confidential assessments.</p>
        </section>
        <section className="panel stack">
          <span className="chip">2. Generate</span>
          <h2 className="cardTitle">Copy the prompt</h2>
          <p className="cardText">The prompt requires a block, subject and topic for each question, plus originality, medical accuracy and source checks. Download the resulting JSON.</p>
          <button className="btn alt" onClick={copyPrompt}>Copy ChatGPT question prompt</button>
        </section>
        <section className="panel stack">
          <span className="chip">3. Submit</span>
          <h2 className="cardTitle">Upload the JSON</h2>
          <p className="cardText">We save a single small file and a lightweight database record. A moderator reviews the full batch before anyone can practice it.</p>
        </section>
      </div>
      <section className="panel stack" style={{ marginTop: 16 }}>
        <h2 className="cardTitle">Contribution and copyright requirements</h2>
        <p className="cardText"><b>Original medical concepts are welcome; copied assessment questions are not.</b> Don't submit actual classroom tests, instructor-authored practice questions, copyrighted textbook questions, commercial question-bank items, recalled board questions, confidential examination material, or patient-identifying data. Do not closely rewrite someone else's question to get around this rule.</p>
        <p className="cardText">Student-written and AI-assisted questions must be independently worded, checked for medical accuracy, and based only on permitted material. You must have the right to distribute the submitted questions and comply with your school's policies. Approval is not automatic; moderators may reject or remove submissions.</p>
        <p className="cardText"><b>Block organization:</b> Label each question with its course block, subject and topic (for example: Block 3 → Anatomy → Abdominal Wall). Older files with no block appear as "Unassigned".</p>
      </section>
      <section className="panel stack" style={{ marginTop: 16 }}>
        <div className="spread">
          <h2 className="cardTitle">Submit your question batch</h2>
          <span className="chip grey">JSON · Max 50 questions · 512 KB</span>
        </div>
        <label className="field">Choose your FreeMedTrain_questions.json file
          <input type="file" accept=".json,application/json" onChange={selectQuestionFile} disabled={batchBusy}/>
        </label>
        {fileBatch && <div className="notice">
          <b>{fileBatch.document.title}</b> · {fileBatch.document.questions.length} questions · {Math.round(fileBatch.sizeBytes / 1024)} KB
          <div className="tagRow" style={{ marginTop: 9 }}>
            {[...new Set(fileBatch.document.questions.map((q) => q.block || "Unassigned"))].sort(sortBlocks)
              .map((name) => <span className="chip green" key={name}>{name}</span>)}
            {Object.entries(fileBatch.counts).map(([name, count]) => <span className="chip" key={name}>{name}: {count}</span>)}
          </div>
          <p style={{ marginBottom: 0 }} className="small">Review the questions in ChatGPT before uploading. A successful format check does not verify medical accuracy.</p>
        </div>}
        <label className="field">Optional block override (applies to every question in this upload)
          <input type="text" maxLength={80} value={batchBlockOverride} disabled={!fileBatch || batchBusy}
            onChange={(e) => { setBatchBlockOverride(e.target.value); setBatchRights(false); }}
            placeholder="e.g. Block 3 — leave blank to use the JSON labels"/>
        </label>
        <p className="muted small">Use this only when every question belongs to the same block. Leave it empty if your file contains multiple blocks.</p>
        <label className="row" style={{ fontSize: 13, alignItems: "flex-start" }}>
          <input type="checkbox" checked={batchRights} disabled={!fileBatch || batchBusy} onChange={(e) => setBatchRights(e.target.checked)}/>
          <span>I confirm I am permitted to contribute and distribute these independently written questions, including any AI-assisted content; they are medically reviewed, do not reproduce or closely paraphrase protected assessment content, and contain no confidential exam items or patient-identifying data.</span>
        </label>
        <div className="row">
          <button className="btn" disabled={!fileBatch || !batchRights || batchBusy} onClick={submitQuestionBatch}>
            {batchBusy ? "Uploading…" : retryBatch ? "Retry upload" : "Submit entire batch for review"}
          </button>
          <span className="muted small">Nothing becomes publicly available until a moderator approves it.</span>
        </div>
        {batchError && <div className="error" role="alert">{batchError}</div>}
        {batchNotice && <div className="success" role="status">{batchNotice}</div>}
      </section>
      <section className="panel stack" style={{ marginTop: 16 }}>
        <div className="spread"><h2 className="cardTitle">My submitted batches</h2>
          <button className="btn alt sm" onClick={() => setBatchRefresh((n) => n + 1)}>Refresh status</button>
        </div>
        {batchListError && <div className="error">{batchListError}. The administrator may need to run the batch setup SQL first.</div>}
        {myBatches.map((batch) => <div className="listItem" key={batch.id}>
          <div><b>{batch.title}</b><div className="small muted">{batch.question_count} questions · {dateLabel(batch.submitted_at)} · {batch.id}</div></div>
          <span className={`chip ${batch.status === "approved" ? "green" : batch.status === "rejected" ? "grey" : ""}`}>{batch.status}</span>
        </div>)}
        {!myBatches.length && !batchListError && <p className="muted small">No submitted batches yet.</p>}
      </section>
    </>;
  }

  function EquationReference() {
    const display = filteredEquations.slice(0, equationLimit);
    return <>
      <div className="spread">
        <div><div className="eyebrow">STUDY REFERENCE</div><h1>Equations and formulas</h1>
          <p className="muted">Reviewed equations with explanations, variable definitions, and worked examples, organized by block and topic.</p>
        </div>
        <button className="btn alt" onClick={() => navigate("equation-upload")}>Contribute equations</button>
      </div>
      {equationError && <div className="notice" role="status">{equationError}</div>}
      {equationLoadWarning && <div className="notice">{equationLoadWarning}</div>}
      <section className="panel stack">
        <div className="equationFilters">
          <label className="field">Course block
            <select value={equationBlock} onChange={(e) => { setEquationBlock(e.target.value); setEquationSubject("All subjects"); setEquationTopic("All topics"); setEquationLimit(30); }}>
              <option>All blocks</option>{equationBlocks.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label className="field">Subject
            <select value={eqAvailableSubjects.includes(equationSubject) ? equationSubject : "All subjects"} onChange={(e) => { setEquationSubject(e.target.value); setEquationTopic("All topics"); setEquationLimit(30); }}>
              <option>All subjects</option>{eqAvailableSubjects.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label className="field">Topic
            <select value={eqAvailableTopics.includes(equationTopic) ? equationTopic : "All topics"} onChange={(e) => { setEquationTopic(e.target.value); setEquationLimit(30); }}>
              <option>All topics</option>{eqAvailableTopics.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
        </div>
        <label className="field">Find an equation or keyword
          <input type="search" value={equationSearch} onChange={(e) => { setEquationSearch(e.target.value); setEquationLimit(30); }} placeholder="Search titles, formulas, explanations, or variables" />
        </label>
        <div className="equationModeBar">
          <span className="muted small">{filteredEquations.length} approved equation{filteredEquations.length === 1 ? "" : "s"}{loadingEquations ? " · Loading…" : ""}</span>
          <div className="equationViewControls" aria-label="Equation formatting modes">
            {[ ["cards","Reference cards"], ["compact","Compact view"], ["recall","Recall mode"] ].map(([key, title]) =>
              <button className={`btn ${equationDisplay === key ? "" : "alt"} sm`} key={key} onClick={() => { setEquationDisplay(key); setEquationReveals({}); }}>{title}</button>
            )}
          </div>
        </div>
      </section>
      {display.length ? <div className={`equationCards ${equationDisplay === "compact" ? "listView" : ""}`}>
        {display.map((eq) => {
          const isRecall = equationDisplay === "recall";
          const revealed = !isRecall || !!equationReveals[eq.id];
          return <article className="panel equationCard" key={eq.id}>
            <div className="equationMeta"><span className="chip grey">{eq.block}</span><span className="chip grey">{eq.subject}</span><span className="muted">{eq.topic}</span></div>
            <h2>{eq.name}</h2>
            {revealed ? <div className="equationReadout" aria-label="Equation formula">{eq.formula}</div>
              : <button className="btn alt" onClick={() => setEquationReveals((previous) => ({ ...previous, [eq.id]: true }))}>Reveal equation</button>}
            {revealed && <>
              {equationDisplay !== "compact" ? <p className="equationDescription">{eq.explanation}</p>
                : <details><summary>Explanation</summary><p className="equationDescription">{eq.explanation}</p></details>}
              {eq.variables?.length > 0 && <details open={equationDisplay === "cards" ? true : undefined}>
                <summary>Variable definitions ({eq.variables.length})</summary>
                <div className="equationVariables" style={{ marginTop: 12 }}>
                  {eq.variables.map((item, n) => <div key={`${eq.id}:${n}`}><code>{item.symbol}</code><span>{item.meaning}</span></div>)}
                </div>
              </details>}
              {eq.worked_example && <details><summary>Worked example</summary><p className="equationDescription" style={{ paddingTop: 10 }}>{eq.worked_example}</p></details>}
            </>}
            <div className="equationSource">Source: {eq.source_reference}</div>
          </article>;
        })}
      </div> : <section className="equationEmpty">
        {loadingEquations ? "Loading reviewed equations…" : equations.length ? "No equations match these filters." : "No approved equations have been added yet."}
      </section>}
      {equationLimit < filteredEquations.length && <button className="btn alt" onClick={() => setEquationLimit((n) => n + 30)}>Show more equations</button>}
      <p className="footNote">Equation cards are educational references, not personal medical advice. Check units and assumptions when applying a formula.</p>
    </>;
  }

  function UploadEquations() {
    return <>
      <div className="spread"><div><div className="eyebrow">COMMUNITY CONTRIBUTIONS</div><h1>Upload an equation reference file</h1>
        <p className="muted">Use your own ChatGPT Project to generate original formula cards from permitted course materials, then submit a single small JSON file for review.</p>
      </div><span className="chip grey">Reviewed before publishing</span></div>
      <div className="grid" style={{ marginTop: 12 }}>
        <section className="panel stack"><span className="chip grey">1 · PREPARE</span><h2 className="cardTitle">Use permitted materials</h2>
          <p className="cardText">Use source materials you may lawfully use. Do not upload protected exam content, confidential documents, patient data, or copied textbook explanations.</p>
        </section>
        <section className="panel stack"><span className="chip grey">2 · GENERATE</span><h2 className="cardTitle">Copy the equation prompt</h2>
          <p className="cardText">Ask ChatGPT to prepare new, accurate formula explanations and variable definitions, organized by block and topic.</p>
          <button className="btn alt" onClick={copyEquationPrompt}>Copy ChatGPT equation prompt</button>
        </section>
        <section className="panel stack"><span className="chip grey">3 · SUBMIT</span><h2 className="cardTitle">Upload one JSON file</h2>
          <p className="cardText">A moderator checks the complete batch before its equations appear in the shared reference library.</p>
        </section>
      </div>
      <section className="panel stack" style={{ marginTop: 16 }}>
        <div className="spread"><h2 className="cardTitle">Submit your equations</h2><span className="chip grey">JSON · Up to 50 equations · 512 KB</span></div>
        <label className="field">Choose FreeMedTrain_equations.json
          <input type="file" accept=".json,application/json" onChange={selectEquationFile} disabled={eqBatchBusy}/>
        </label>
        {eqFileBatch && <div className="notice">
          <b>{eqFileBatch.document.title}</b> · {eqFileBatch.document.equations.length} entries · {Math.round(eqFileBatch.sizeBytes / 1024)} KB
          <div className="tagRow" style={{ marginTop: 10 }}>
            {[...new Set(eqFileBatch.document.equations.map((eq) => eq.block))].sort(sortBlocks).map((name) => <span className="chip grey" key={name}>{name}</span>)}
            {Object.entries(eqFileBatch.counts).map(([name, count]) => <span className="chip" key={name}>{name}: {count}</span>)}
          </div>
          <p className="small muted" style={{ marginBottom: 0 }}>The format has passed validation; formula correctness and reuse rights still require review.</p>
        </div>}
        <label className="row" style={{ alignItems: "flex-start", fontSize: 13 }}>
          <input type="checkbox" checked={eqBatchRights} onChange={(e) => setEqBatchRights(e.target.checked)} disabled={!eqFileBatch || eqBatchBusy}/>
          <span>I confirm these formulas and original explanations are medically checked, properly sourced, permitted for sharing, and contain no copied protected explanations, confidential exam content, or identifying patient data.</span>
        </label>
        <div className="row">
          <button className="btn" disabled={!eqFileBatch || !eqBatchRights || eqBatchBusy} onClick={submitEquationBatch}>
            {eqBatchBusy ? "Uploading…" : eqRetryBatch ? "Retry upload" : "Submit equation batch for review"}
          </button>
          <span className="muted small">Submitted references are not visible until approved.</span>
        </div>
        {eqBatchError && <p className="error" role="alert">{eqBatchError}</p>}
        {eqBatchNotice && <p className="success" role="status">{eqBatchNotice}</p>}
      </section>
      <section className="panel stack" style={{ marginTop: 16 }}>
        <div className="spread"><h2 className="cardTitle">My equation submissions</h2>
          <button className="btn alt sm" onClick={() => setEqBatchRefresh((n) => n + 1)}>Refresh status</button>
        </div>
        {eqListError && <div className="notice" role="alert">{eqListError}</div>}
        {eqMyBatches.map((batch) => <div className="listItem" key={batch.id}>
          <div><b>{batch.title}</b><div className="small muted">{batch.equation_count} equations · {dateLabel(batch.submitted_at)} · {batch.id}</div></div>
          <span className={`chip ${batch.status === "approved" ? "green" : "grey"}`}>{batch.status}</span>
        </div>)}
        {!eqMyBatches.length && !eqListError && <p className="muted small">No equation batches submitted yet.</p>}
      </section>
    </>;
  }

  function Progress() {
    const grouped = subjects.map((name) => {
      const group = questions.filter((q) => q.subject === name);
      const stats = group.map((q) => records[q.id] || {});
      return { name, total: group.length, seen: stats.filter((r) => r.attempts > 0).length,
        attempts: stats.reduce((n, r) => n + (r.attempts || 0), 0), right: stats.reduce((n, r) => n + (r.right || 0), 0) };
    });
    return <>
      <h1>Your learning progress</h1>
      <div className="grid4">
        <StatCard label="Total answers" value={attempted}/>
        <StatCard label="Lifetime accuracy" value={`${percent(correctTotal, attempted)}%`}/>
        <StatCard label="Unique questions practiced" value={studyCount}/>
        <StatCard label="Due for review" value={dueCount}/>
      </div>
      <div className="grid2" style={{ marginTop: 16 }}>
        <section className="panel"><h2 className="cardTitle">Subject coverage</h2>{grouped.map((g) => <div className="meterRow" key={g.name}><span>{g.name}</span><div className="progress"><span style={{ width: `${percent(g.seen,g.total)}%` }} /></div><b>{g.seen}/{g.total}</b></div>)}{!grouped.length && <p className="muted small">No questions loaded.</p>}</section>
        <section className="panel"><h2 className="cardTitle">Accuracy by subject</h2>{grouped.map((g) => <div className="meterRow" key={g.name}><span>{g.name}</span><div className="progress"><span style={{ width: `${percent(g.right,g.attempts)}%`, background: "#299b7a" }} /></div><b>{g.attempts ? percent(g.right, g.attempts) + "%" : "—"}</b></div>)}{!grouped.length && <p className="muted small">Complete a session to see analytics.</p>}</section>
      </div>
      <h2 className="sectionTitle">Progress by course block</h2>
      <section className="panel">
        {blocks.map((name) => {
          const group = questions.filter((q) => (q.block || "Unassigned") === name);
          const stats = group.map((q) => records[q.id] || {});
          const seen = stats.filter((r) => r.attempts > 0).length;
          const attempts = stats.reduce((sum, r) => sum + (r.attempts || 0), 0);
          const right = stats.reduce((sum, r) => sum + (r.right || 0), 0);
          return <div className="meterRow" key={name}>
            <span>{name}</span>
            <div className="progress" title={`${seen} of ${group.length} questions practiced`}>
              <span style={{ width: `${percent(seen, group.length)}%` }}/>
            </div>
            <b>{attempts ? `${percent(right, attempts)}%` : "—"}</b>
          </div>;
        })}
        {!blocks.length && <p className="muted small">Course-block progress will appear when questions are available.</p>}
        <p className="muted small">Bars show question coverage; percentages on the right show answer accuracy.</p>
      </section>
      <div className="spread"><h2 className="sectionTitle">Recent exams</h2><button className="btn alt" onClick={() => navigate("attempts")}>All past attempts</button></div>
      <section className="panel" style={{ overflowX: "auto" }}>
        {history.length ? <table className="table"><thead><tr><th>Date</th><th>Session</th><th>Score</th><th>Questions</th><th>Review</th></tr></thead><tbody>{history.slice(0, 10).map((h) => <tr key={h.id}><td>{dateLabel(h.date)}</td><td>{h.label}</td><td><b>{percent(h.correct, h.count)}%</b></td><td>{h.count}</td><td><button className="btn alt sm" onClick={() => openSavedAttempt(h.id)}>Open</button></td></tr>)}</tbody></table> : <p className="muted">No completed exams yet.</p>}
      </section>
    </>;
  }
  function Backup() {
    return <>
      <h1>Settings and backup</h1>
      <div className="grid">
        <section className="panel stack">
          <h2 className="cardTitle">Display name</h2>
          <p className="cardText">This name appears on your dashboard and is saved only in this browser.</p>
          <label className="field">Name
            <input maxLength={60} value={store.displayName} placeholder={user?.email?.split("@")[0] || "Student"} onChange={(e) => setStore((prev) => ({ ...prev, displayName: e.target.value }))} />
          </label>
        </section>
        <section className="panel stack">
          <h2 className="cardTitle">Export progress</h2>
          <p className="cardText">Download scores, saved exam attempts with their recent question snapshots, personal notes, flags, and unfinished exams. This includes only questions captured in your attempts, not the full question bank.</p>
          <button className="btn" onClick={exportBackup}>Download JSON backup</button>
        </section>
        <section className="panel stack">
          <h2 className="cardTitle">Import progress</h2>
          <p className="cardText">Restore a previous FreeMedTrain progress backup on this device.</p>
          <input type="file" accept=".json,application/json" onChange={importBackup} />
          {importMessage && <div className="notice">{importMessage}</div>}
        </section>
      </div>
      <section className="panel" style={{ marginTop: 14 }}>
        <h2 className="cardTitle">Data controls</h2>
        <div className="row">
          <button className="btn alt" onClick={() => { setRefreshIndex((n) => n + 1); setEquationRefresh((n) => n + 1); }}>Refresh shared question bank</button>
          <button className="btn danger" onClick={() => {
            if (window.confirm("Delete all FreeMedTrain progress and notes stored in this browser?")) {
              setStore((prev) => ({ ...EMPTY_STORE, ownerId: prev.ownerId, displayName: prev.displayName }));
              navigate("dashboard");
            }
          }}>Reset local study progress</button>
        </div>
        <p className="footNote">Your account and shared reference material remain available. Detailed reviews and scores stay in this browser; export backups before switching devices or clearing browser storage.</p>
        {localSaveWarning && <p className="error" role="alert">{localSaveWarning}</p>}
      </section>
    </>;
  }

  function StudySidebar() {
    const sections = [
      { title: "YOUR STUDY SPACE", links: [
        ["dashboard", "Dashboard", "01", null],
        ["practice", "Build exam", "02", null],
        ["blocks", "Browse by block", "03", blocks.length],
        ["library", "Question bank", "04", questions.length],
        ["equations", "Equation reference", "05", equations.length],
        ["attempts", "Past attempts", "06", history.length],
        ["progress", "Progress", "07", null]
      ] },
      { title: "CONTRIBUTE & SETTINGS", links: [
        ["contribute", "Upload questions", "08", null],
        ["equation-upload", "Upload equations", "09", null],
        ["backup", "Settings & backup", "10", null]
      ] }
    ];
    return <aside className="studySidebar" aria-label="Study sidebar">
      {sections.map((section) => <React.Fragment key={section.title}>
        <h2 className="sideTitle">{section.title}</h2>
        <nav className="sideMenu" aria-label={section.title}>
          {section.links.map(([key, title, number, count]) => <button key={key} className={page === key ? "active" : ""}
            onClick={() => navigate(key)} aria-current={page === key ? "page" : undefined}>
            <span className="sideNo">{number}</span><span>{title}</span>
            {count != null && <span className="sideCount">{count}</span>}
          </button>)}
        </nav>
      </React.Fragment>)}
      <div className="sideMap">
        <h2 className="sideTitle">YOUR COURSE MAP</h2>
        {allMapBlocks.map((block) => {
          const blockQuestions = questions.filter((q) => q.block === block);
          const blockEquations = equations.filter((eq) => eq.block === block);
          const localSubjects = [...new Set([...blockQuestions.map((q) => q.subject), ...blockEquations.map((eq) => eq.subject)])].sort();
          return <details key={block}>
            <summary><span>{block}</span><small>{blockQuestions.length} Q · {blockEquations.length} Eq</small></summary>
            <div className="sideMapActions">
              <button onClick={() => { setLibraryBlock(block); setLibrarySubject("All subjects"); setLibrarySearch(""); navigate("library"); }}>All questions</button>
              <button onClick={() => { setEquationBlock(block); setEquationSubject("All subjects"); setEquationTopic("All topics"); setEquationSearch(""); navigate("equations"); }}>All equations</button>
            </div>
            {localSubjects.map((name) => {
              const qs = blockQuestions.filter((q) => q.subject === name);
              const eqs = blockEquations.filter((eq) => eq.subject === name);
              const topics = [...new Set([...qs.map((q) => q.topic), ...eqs.map((eq) => eq.topic)])].sort().slice(0, 12);
              return <details key={name}>
                <summary><span>{name}</span><small>{qs.length + eqs.length}</small></summary>
                <div className="sideMapActions">
                  {topics.map((topic) => <button key={topic} onClick={() => {
                    if (qs.some((q) => q.topic === topic)) {
                      setLibraryBlock(block); setLibrarySubject(name); setLibrarySearch(topic); navigate("library");
                    } else {
                      setEquationBlock(block); setEquationSubject(name); setEquationTopic(topic); setEquationSearch(""); navigate("equations");
                    }
                  }}>{topic}</button>)}
                </div>
              </details>;
            })}
          </details>;
        })}
        {!allMapBlocks.length && <p className="muted small" style={{ padding: "0 10px" }}>Course blocks appear as reviewed material is added.</p>}
      </div>
      <div className="sidePrivacy">Your study results and notes stay in this browser. Export a backup before changing devices.</div>
    </aside>;
  }

  return <><style>{CSS}</style><div className={`shell ${page === "exam" && session ? "examShell" : user && localReady ? "workspaceShell" : ""}`}>
    {!(page === "exam" && session) && <header className="top">
      <div className="brand"><span className="brandIcon">✳</span>FreeMedTrain</div>
      {user && <span className="userChip">{displayName}</span>}
    </header>}
    {checking ? <section className="panel">Checking your session...</section> : !user ? <>
      <section className="panel hero"><div className="eyebrow">FREE · OPEN SOURCE · COMMUNITY POWERED</div><h1>Medical education, accessible to everyone.</h1><p>Practice approved clinical and foundational questions, revisit weak areas, and contribute to an independent learning community.</p></section>
      <section className="panel authCard stack">
        <h2 className="cardTitle">{authMode === "signin" ? "Sign in to FreeMedTrain" : "Create your free account"}</h2>
        <p className="cardText">The question bank and equation library are available to signed-in students.</p>
        <form onSubmit={submitAuth} className="stack">
          <label className="field">Email address<input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label className="field">Password<input type="password" required minLength={authMode === "signup" ? 12 : undefined} autoComplete={authMode === "signup" ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          {authMode === "signup" && <p className="small muted">Use a password of at least 12 characters, including the required character types.</p>}
          <button className="btn full" type="submit" disabled={authBusy}>{authBusy ? "Processing..." : authMode === "signin" ? "Sign in" : "Create account"}</button>
        </form>
        <button className="btn alt full" onClick={() => { setAuthMode(authMode === "signin" ? "signup" : "signin"); setAuthError(""); setAuthNotice(""); setPassword(""); }}>
          {authMode === "signin" ? "Create a free account" : "Already registered? Sign in"}
        </button>
        {authError && <div role="alert" className="error">{authError}</div>}
        {authNotice && <div role="status" className="success">{authNotice}</div>}
      </section>
    </> : !localReady ? <section className="panel">Loading your study workspace...</section>
      : page === "exam" && session ? <main className="examMain">{Exam()}</main>
      : <div className="studyLayout">
        {StudySidebar()}
        <main className="workspaceContent">
          <div className="spread topLine">
            <span className="small muted">Signed in as {user.email}</span>
            <button className="btn alt sm" onClick={signOut}>Sign out</button>
          </div>
          {page === "dashboard" && Dashboard()}
          {page === "practice" && PracticeSetup()}
          {page === "blocks" && BlockBrowser()}
          {page === "attempts" && PastAttempts()}
          {page === "exam" && Exam()}
          {page === "results" && Results()}
          {page === "library" && Library()}
          {page === "equations" && EquationReference()}
          {page === "equation-upload" && UploadEquations()}
          {page === "contribute" && Contribute()}
          {page === "progress" && Progress()}
          {page === "backup" && Backup()}
        </main>
      </div>}
    {!(page === "exam" && session) && <footer className="footer">FreeMedTrain is an independent educational project. All community reference material is reviewed before publication. Not affiliated with USMLE, NBME, or NBOME; not a substitute for clinical guidance.</footer>}
  </div></>;
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode><App /></React.StrictMode>
);
