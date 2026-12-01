// Builds a Simalungun → Indonesian word list from the text PDF of the Balai Bahasa
// dictionary (Kamus Bahasa Simalungun–Indonesia, Edisi Kedua, 2015).
// Output: public/data/smg-kamus.json
//
//   npm run build:kamus
//
// The PDF marks each part of an entry with a font: headwords are bold, part-of-speech labels
// and Simalungun example sentences are italic, Indonesian meanings are regular, and the
// pronunciation sits in [brackets] in its own "fonetis" font. pdf.js numbers fonts in the
// order it meets them, so fonts are recognised by their real names, not their ids.
import fs from 'node:fs';
import path from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SOURCE = path.join(ROOT, 'public/assets/aistudio/KAMUS-SIMALUNGUN-INDONESIA_e0d70b76.pdf');
const OUT = path.join(ROOT, 'public/data/smg-kamus.json');

const FIRST_PAGE = 19; // pages before this are the preface and usage guide (entry "a" is on page 19)
const POS = new Set(['a', 'n', 'v', 'adv', 'pron', 'p', 'num']);
// Labels for where a word comes from (Raya, Sipispis, Toba, Karo, Melayu) and for figurative use.
const LABELS = new Set(['Ry', 'Sp', 'Tb', 'Kr', 'Mly', 'ki', 'pb']);

/** Real font name → part of an entry. Book Antiqua is only used for the running header. */
function fontKind(name) {
  if (/fonetis/i.test(name)) return 'phon';
  if (/^TimesNewRoman.*Bold/i.test(name)) return 'head';
  if (/^TimesNewRoman.*Italic/i.test(name)) return 'ital';
  if (/^TimesNewRoman/i.test(name)) return 'reg';
  return 'skip';
}

/** One page → runs of text, each tagged head | ital | phon | reg. */
function pageRuns(items, kindOf) {
  const body = items.filter((i) => i.str.trim() && kindOf(i.fontName) !== 'skip');
  const runs = [];
  let inPhon = false;
  for (const i of body) {
    let kind;
    const s = i.str;
    if (s.includes('[')) inPhon = true;
    kind = inPhon ? 'phon' : kindOf(i.fontName);
    if (kind === 'phon' && !inPhon) kind = 'reg'; // stray glyphs from the phonetic font
    if (s.includes(']')) inPhon = false;
    const last = runs[runs.length - 1];
    if (last && last.kind === kind) last.text += ' ' + s;
    else runs.push({ kind, text: s });
  }
  for (const r of runs) r.text = r.text.replace(/\s+/g, ' ').replace(/(\w)- (\w)/g, '$1$2').trim();
  return runs;
}

const clean = (s) => s.replace(/\s+/g, ' ').replace(/\s+([,;:.])/g, '$1').trim();

/** Runs → entries. Every bold run starts a (sub)entry. */
function parseEntries(runs) {
  const entries = [];
  let cur = null;
  let afterExample = false;
  for (const r of runs) {
    if (r.kind === 'head') {
      // A bold run can hold several headwords: "banggir [...], marbanggir".
      // Homonyms are numbered ("1 gio", "gio2"); the big letter that opens a section ("A") is skipped.
      const words = r.text
        .replace(/^[A-Z]\s+(?=[a-z])/, '')
        .split(/[,;]/)
        .map((w) => w.trim().replace(/^\d+\s*|\s*\d+$/g, ''))
        .filter(Boolean);
      for (let w of words) {
        // "mardiateihon v": a part-of-speech label printed in bold with the headword.
        let pos = '';
        const tail = w.match(/^(.+?)\s+(\S+)$/);
        if (tail && POS.has(tail[2])) [w, pos] = [tail[1], tail[2]];
        if (!/^[a-zA-Z'-]+( [a-zA-Z'-]+)*$/.test(w) || w.length > 40) continue;
        cur = { w: w.toLowerCase(), pos, label: '', senses: [], ex: [], glossBuf: '' };
        entries.push(cur);
      }
      afterExample = false;
      continue;
    }
    if (!cur) continue;
    if (r.kind === 'phon') continue;
    if (r.kind === 'ital') {
      const t = r.text.trim();
      const words = t.split(/\s+/);
      if (words.every((w) => POS.has(w) || LABELS.has(w))) {
        // "Ry v": label and part of speech; a lone label later on belongs to a further sense.
        for (const w of words) {
          if (LABELS.has(w) && !cur.label) cur.label = w;
          if (POS.has(w) && !cur.pos) cur.pos = w;
        }
        afterExample = false;
      } else {
        cur.ex.push([clean(t.replace(/:$/, '')), '']);
        afterExample = true;
      }
      continue;
    }
    // Regular text: either a meaning or the Indonesian translation of the example before it.
    let text = r.text;
    if (afterExample && cur.ex.length) {
      const cut = text.search(/;/);
      const translation = cut === -1 ? text : text.slice(0, cut);
      cur.ex[cur.ex.length - 1][1] = clean(translation).replace(/[:,]$/, '');
      text = cut === -1 ? '' : text.slice(cut + 1);
      afterExample = false;
    }
    cur.glossBuf += ' ' + text;
  }
  for (const e of entries) {
    // "1 tidak 2 bukan: ..." → senses; the part after ":" introduces an example.
    const buf = clean(e.glossBuf.replace(/^[\s,;]+/, ''));
    e.senses = buf
      .split(/;|(?:^|\s)\d+\s+(?=\D)/)
      .map((s) => clean(s.split(':')[0]).replace(/^[,.\s]+|[,.\s]+$/g, ''))
      .filter((s) => s && /[a-z]/i.test(s) && s.length < 80);
    delete e.glossBuf;
  }
  // "banggir [..], marbanggir a basi": a headword with no meaning shares the next one's.
  for (let i = entries.length - 2; i >= 0; i--) {
    if (!entries[i].senses.length && entries[i + 1].senses.length && !entries[i].pos) {
      entries[i].senses = entries[i + 1].senses;
      entries[i].pos = entries[i + 1].pos;
      entries[i].label = entries[i + 1].label;
    }
  }
  return entries.filter((e) => e.senses.length);
}

const doc = await getDocument({ data: new Uint8Array(fs.readFileSync(SOURCE)), verbosity: 0 }).promise;
const runs = [];
for (let n = FIRST_PAGE; n <= doc.numPages; n++) {
  const page = await doc.getPage(n);
  await page.getOperatorList(); // loads the page's fonts so their real names can be read
  const { items } = await page.getTextContent();
  if (items.some((i) => /PUSTAKA ACUAN/.test(i.str))) break; // bibliography after the last letter
  const kindOf = (id) => fontKind(page.commonObjs.has(id) ? page.commonObjs.get(id).name.replace(/^[A-Z]{6}\+/, '') : '');
  runs.push(...pageRuns(items, kindOf));
}
const entries = parseEntries(runs);

// Compact rows: [headword, part of speech, senses, label ("Ry", "Tb", ...) or "", first example or null]
const rows = entries.map((e) => [e.w, e.pos, e.senses, e.label, e.ex[0] || null]);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(
  OUT,
  JSON.stringify({
    source: 'Kamus Bahasa Simalungun–Indonesia, Edisi Kedua (Balai Bahasa Provinsi Sumatera Utara, 2015)',
    entries: rows,
  })
);
console.log(`${rows.length} entries → ${path.relative(ROOT, OUT)} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
