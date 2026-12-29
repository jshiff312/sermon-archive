/*
 * Sermon Archive
 *
 * Loads data/sermons.json (small, one record per sermon) when the page opens.
 * Transcripts are downloaded one at a time, only when a sermon is opened or
 * when an exact-phrase search needs to double-check a handful of them.
 * Word search covers sermon titles and transcripts, using the pre-built index in data/index/ (see build_sermons.py).
 */
(() => {
  'use strict';

  const DATA_DIR = './data';
  const PAGE_SIZES = [25, 50, 100, 'all'];   // choices in the "Per page" menu
  const DEFAULT_PAGE_SIZE = 25;
  const PAGE_SIZE_KEY = 'sermonArchivePageSize';
  const PHRASE_CHECK_LIMIT = 150;  // most transcripts downloaded to verify an exact phrase
  const FETCH_PARALLEL = 6;
  const TRANSCRIPT_CACHE_MAX = 200;
  const END = 1e9;                 // "to the end of the chapter / book"

  /* =====================================================================
   * Small helpers
   * ===================================================================== */
  const $ = (selector) => document.querySelector(selector);
  const fmt = (n) => n.toLocaleString('en-US');

  // Must match normalize() in build_sermons.py.
  function normalize(text) {
    return String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/['\u2019\u2018]/g, '');
  }
  const tokenize = (text) => normalize(text).match(/[a-z0-9]+/g) || [];

  let STOP = new Set();
  // Must match indexable() in build_sermons.py.
  function isIndexable(tok) {
    if (tok.length < 2 || tok.length > 30) return false;
    if (tok.length <= 2 && /^\d+$/.test(tok)) return false;
    return !STOP.has(tok);
  }

  function formatDate(iso, long = true) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return '';
    return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-US', {
      year: 'numeric', month: long ? 'long' : 'short', day: 'numeric',
    });
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /* =====================================================================
   * "Listened" checkmarks: saved only in this browser, never sent anywhere
   * ===================================================================== */
  const LISTENED_KEY = 'sermonArchiveListened';
  let listened = loadListened();

  function loadListened() {
    try {
      const saved = JSON.parse(localStorage.getItem(LISTENED_KEY));
      if (Array.isArray(saved)) return new Set(saved);
    } catch (err) { /* storage unavailable or unreadable: start empty */ }
    return new Set();
  }

  // Updates every checkbox for this sermon, in the list and the reading view.
  function syncListenedBoxes() {
    const view = document.querySelector('sermon-view');
    for (const root of [document, view?.root]) {
      for (const box of root?.querySelectorAll('input[data-listened]') || []) box.checked = listened.has(box.dataset.listened);
    }
  }

  function setListened(id, on) {
    // Re-read first so marks made in another open tab are not overwritten.
    try { if (localStorage.getItem(LISTENED_KEY) !== null) listened = loadListened(); } catch (err) { /* keep what we have */ }
    if (on) listened.add(id); else listened.delete(id);
    try { localStorage.setItem(LISTENED_KEY, JSON.stringify([...listened])); } catch (err) { /* lasts until the page closes */ }
    syncListenedBoxes();
  }

  function listenedBox(sermon, text) {
    const label = el('label', 'listened-box');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.dataset.listened = sermon.id;
    box.checked = listened.has(sermon.id);
    box.addEventListener('change', () => setListened(sermon.id, box.checked));
    if (!text) box.setAttribute('aria-label', `Listened to ${sermon.title}`);
    label.title = 'Listened';
    label.append(box);
    if (text) label.append(text);
    return label;
  }

  // Keeps other open tabs up to date.
  addEventListener('storage', (e) => {
    if (e.key === LISTENED_KEY || e.key === null) { listened = loadListened(); syncListenedBoxes(); }
  });

  /* =====================================================================
   * Scripture references
   * "James 5:14" finds a sermon on "James 5:13-16"; "1 Cor 11" finds "1 Corinthians 11:27-31".
   * ===================================================================== */
  const BOOKS = [
    ['Genesis', 'gen', 'ge', 'gn'], ['Exodus', 'exod', 'exo', 'ex'], ['Leviticus', 'lev', 'lv'],
    ['Numbers', 'num', 'nu', 'nm'], ['Deuteronomy', 'deut', 'deu', 'dt'], ['Joshua', 'josh', 'jos'],
    ['Judges', 'judg', 'jdg', 'jg'], ['Ruth', 'rut', 'ru'],
    ['1 Samuel', '1 sam', '1 sa', '1 sm'], ['2 Samuel', '2 sam', '2 sa', '2 sm'],
    ['1 Kings', '1 kgs', '1 ki', '1 kin'], ['2 Kings', '2 kgs', '2 ki', '2 kin'],
    ['1 Chronicles', '1 chron', '1 chr', '1 ch'], ['2 Chronicles', '2 chron', '2 chr', '2 ch'],
    ['Ezra', 'ezr'], ['Nehemiah', 'neh'], ['Esther', 'esth', 'est'], ['Job', 'jb'],
    ['Psalms', 'psalm', 'ps', 'psa', 'pss'], ['Proverbs', 'prov', 'pro', 'prv', 'pr'],
    ['Ecclesiastes', 'eccles', 'eccl', 'ecc', 'ec'],
    ['Song of Solomon', 'song of songs', 'song', 'sos', 'song of sol', 'songs of solomon', 'canticles'],
    ['Isaiah', 'isa'], ['Jeremiah', 'jer', 'je'], ['Lamentations', 'lam'], ['Ezekiel', 'ezek', 'eze', 'ezk'],
    ['Daniel', 'dan', 'dn'], ['Hosea', 'hos'], ['Joel', 'jl'], ['Amos'], ['Obadiah', 'obad', 'ob'],
    ['Jonah', 'jon', 'jnh'], ['Micah', 'mic'], ['Nahum', 'nah'], ['Habakkuk', 'hab', 'hb'],
    ['Zephaniah', 'zeph', 'zep'], ['Haggai', 'hag', 'hg'], ['Zechariah', 'zech', 'zec'], ['Malachi', 'mal'],
    ['Matthew', 'matt', 'mat', 'mt'], ['Mark', 'mrk', 'mk', 'mr'], ['Luke', 'luk', 'lk'], ['John', 'jhn', 'jn'],
    ['Acts', 'act', 'acts of the apostles'], ['Romans', 'rom', 'rm'],
    ['1 Corinthians', '1 cor', '1 co'], ['2 Corinthians', '2 cor', '2 co'],
    ['Galatians', 'gal', 'ga'], ['Ephesians', 'eph', 'ephes'], ['Philippians', 'phil', 'php'],
    ['Colossians', 'col'], ['1 Thessalonians', '1 thess', '1 thes', '1 th'],
    ['2 Thessalonians', '2 thess', '2 thes', '2 th'], ['1 Timothy', '1 tim', '1 ti'],
    ['2 Timothy', '2 tim', '2 ti'], ['Titus', 'tit'], ['Philemon', 'philem', 'phm'], ['Hebrews', 'heb'],
    ['James', 'jas', 'jm'], ['1 Peter', '1 pet', '1 pe', '1 pt'], ['2 Peter', '2 pet', '2 pe', '2 pt'],
    ['1 John', '1 jn', '1 jhn', '1 jo'], ['2 John', '2 jn', '2 jhn', '2 jo'], ['3 John', '3 jn', '3 jhn', '3 jo'],
    ['Jude', 'jud'], ['Revelation', 'rev', 'revelations', 'revelation of john', 'rv'],
  ];
  const BOOK_INDEX = new Map();
  BOOKS.forEach((names, i) => names.forEach((name) => BOOK_INDEX.set(name.toLowerCase(), i)));

  function bookIndex(text) {
    let t = text.toLowerCase().replace(/\./g, ' ').replace(/\s+/g, ' ').trim();
    t = t.replace(/^(?:the )?(?:book of )?/, '');
    t = t.replace(/^(?:1st|first|i)\b\s*/, '1 ').replace(/^(?:2nd|second|ii)\b\s*/, '2 ').replace(/^(?:3rd|third|iii)\b\s*/, '3 ');
    t = t.replace(/^(\d)\s*(?=[a-z])/, '$1 ').trim();
    return BOOK_INDEX.get(t);
  }

  const BOOK_PART = /^\s*((?:[1-3][\s.]*|(?:i{1,3}|first|second|third)\b[\s.]*)?[A-Za-z][A-Za-z. ]*?)\s*(?=\d|$)/i;
  const NUMBER_PART = /^(\d+)(?:\s*:\s*(\d+))?(?:\s*[-\u2013\u2014]\s*(?:(\d+)\s*:\s*)?(\d+))?/;

  /** "1 Corinthians 11:27-31; James 5:13-16" -> [{b, s:[chapter,verse], e:[chapter,verse]}, ...] */
  function parsePassages(text) {
    const out = [];
    const parts = String(text || '').split(/;|\n|,\s*(?=(?:\d\s*)?[A-Za-z])/);
    for (const part of parts) {
      const m = BOOK_PART.exec(part);
      if (!m) continue;
      const b = bookIndex(m[1]);
      if (b === undefined) continue;
      const n = NUMBER_PART.exec(part.slice(m[0].length));
      if (!n) { out.push({ b, s: [0, 0], e: [END, END] }); continue; }   // whole book
      const c1 = +n[1];
      const v1 = n[2] ? +n[2] : 0;
      let c2, v2;
      if (n[4]) {
        if (n[3]) { c2 = +n[3]; v2 = +n[4]; }                        // 5:13-6:2
        else if (n[2]) { c2 = c1; v2 = +n[4]; }                      // 5:13-16
        else { c2 = +n[4]; v2 = END; }                               // 5-7
      } else if (n[2]) { c2 = c1; v2 = v1; }                         // 5:14
      else { c2 = c1; v2 = END; }                                    // 5 (whole chapter)
      out.push({ b, s: [c1, v1], e: [c2, v2] });
    }
    return out;
  }

  const cmp = (a, b) => (a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[1] === b[1] ? 0 : a[1] < b[1] ? -1 : 1);
  const overlaps = (q, s) => q.b === s.b && cmp(q.s, s.e) <= 0 && cmp(s.s, q.e) <= 0;

  function makeScriptureMatcher(query) {
    const q = query.trim();
    if (!q) return null;
    const queryRefs = parsePassages(q);
    const queryText = normalize(q).replace(/[^a-z0-9]+/g, ' ').trim();
    return (sermon) => {
      if (queryRefs.length && sermon.refs.length) return queryRefs.some((qr) => sermon.refs.some((sr) => overlaps(qr, sr)));
      return !!queryText && sermon.scriptureNorm.includes(queryText);
    };
  }

  /* =====================================================================
   * Word and phrase search
   *   grace            -> sermons containing the word
   *   love lord        -> sermons containing both words
   *   "forgive us"     -> sermons containing that exact phrase
   *   forgiv*          -> forgive, forgiven, forgiveness ...
   * ===================================================================== */
  function parseQuery(raw) {
    const phrases = [];
    const terms = [];
    const rest = String(raw || '').replace(/["\u201c\u201d]([^"\u201c\u201d]+)["\u201c\u201d]/g, (_, p) => {
      const toks = tokenize(p);
      if (toks.length > 1) phrases.push(toks); else toks.forEach((t) => terms.push({ t, prefix: false }));
      return ' ';
    });
    for (const word of rest.replace(/["\u201c\u201d]/g, ' ').split(/\s+/).filter(Boolean)) {
      const toks = tokenize(word);
      toks.forEach((t, i) => terms.push({ t, prefix: word.endsWith('*') && i === toks.length - 1 }));
    }
    return { terms, phrases, active: terms.length > 0 || phrases.length > 0 };
  }

  const wordSource = (tok) => tok.split('').join("['\u2019]?");
  const phraseSource = (toks) => '\\b' + toks.map(wordSource).join('[^a-z0-9]+') + '\\b';

  function highlightRegex(q) {
    const parts = q.phrases.map(phraseSource);
    for (const { t, prefix } of q.terms) {
      if (isIndexable(t)) parts.push('\\b' + wordSource(t) + (prefix ? "[A-Za-z0-9'\u2019]*" : '') + '\\b');
    }
    return parts.length ? new RegExp(parts.join('|'), 'gi') : null;
  }

  /* ---- index shards (one small file per first letter, fetched on demand) ---- */
  const shardCache = new Map();
  const shardLetter = (tok) => (/[a-z]/.test(tok[0]) ? tok[0] : '_');

  function loadShard(letter) {
    if (!shardCache.has(letter)) {
      const promise = fetch(`${DATA_DIR}/index/${letter}.json`).then((r) => (r.ok ? r.json() : {}));
      shardCache.set(letter, promise);
      promise.catch(() => shardCache.delete(letter));
    }
    return shardCache.get(letter);
  }

  function decodePostings(text) {
    const out = [];
    let prev = -1;
    for (const part of text.split(',')) { prev += parseInt(part, 36) + 1; out.push(prev); }
    return out;
  }

  async function postingsFor({ t, prefix }) {
    const shard = await loadShard(shardLetter(t));
    if (!prefix) return shard[t] ? decodePostings(shard[t]) : [];
    const found = new Set();
    for (const key of Object.keys(shard)) {
      if (key.startsWith(t)) decodePostings(shard[key]).forEach((d) => found.add(d));
    }
    return [...found];
  }

  /* ---- transcripts ---- */
  const transcriptCache = new Map();
  function getTranscript(sermon) {
    if (!transcriptCache.has(sermon.id)) {
      if (transcriptCache.size >= TRANSCRIPT_CACHE_MAX) transcriptCache.delete(transcriptCache.keys().next().value);
      const promise = fetch(`${DATA_DIR}/transcripts/${encodeURIComponent(sermon.id)}.txt`).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.text();
      });
      transcriptCache.set(sermon.id, promise);
      promise.catch(() => transcriptCache.delete(sermon.id));
    }
    return transcriptCache.get(sermon.id);
  }

  async function mapLimit(items, limit, fn) {
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    });
    await Promise.all(workers);
  }

  function makeSnippet(text, match) {
    const start = Math.max(0, match.index - 70);
    const end = Math.min(text.length, match.index + match[0].length + 90);
    let before = text.slice(start, match.index).replace(/\s+/g, ' ');
    let after = text.slice(match.index + match[0].length, end).replace(/\s+/g, ' ');
    if (start > 0) before = '\u2026' + before.replace(/^\S*\s/, '');
    if (end < text.length) after = after.replace(/\s\S*$/, '') + '\u2026';
    return { before, match: match[0], after };
  }

  /** Returns { list, snippets, note } where list keeps the order of `base`. */
  async function searchTranscripts(q, base, isCurrent, onProgress) {
    const words = [];
    const seen = new Set();
    const addWord = (t, prefix) => {
      const key = (prefix ? '*' : '') + t;
      if (isIndexable(t) && !seen.has(key)) { seen.add(key); words.push({ t, prefix }); }
    };
    q.terms.forEach(({ t, prefix }) => addWord(t, prefix));
    q.phrases.forEach((toks) => toks.forEach((t) => addWord(t, false)));

    if (!words.length) {
      return { list: [], snippets: new Map(), note: 'Add at least one less common word (not "the", "and", and similar).' };
    }

    const lists = await Promise.all(words.map(postingsFor));
    if (!isCurrent()) return null;

    lists.sort((a, b) => a.length - b.length);
    let candidates = new Set(lists[0]);
    for (const l of lists.slice(1)) {
      const have = new Set(l);
      candidates = new Set([...candidates].filter((d) => have.has(d)));
    }
    let list = base.filter((s) => candidates.has(s.n));
    const snippets = new Map();
    let note = '';

    if (q.phrases.length && list.length) {
      if (list.length > PHRASE_CHECK_LIMIT) {
        note = `${fmt(list.length)} sermons contain all of those words. Showing them without checking the exact phrase; add a more unusual word to narrow it.`;
      } else {
        const regexes = q.phrases.map((toks) => new RegExp(phraseSource(toks), 'i'));
        const verified = new Set();
        let done = 0;
        await mapLimit(list, FETCH_PARALLEL, async (sermon) => {
          if (!isCurrent()) return;
          try {
            const text = await getTranscript(sermon);
            const inText = regexes.map((re) => re.exec(text));
            const inTitle = regexes.map((re) => re.exec(sermon.title));
            // every phrase must appear in the title or in the transcript
            if (regexes.every((_, i) => inText[i] || inTitle[i])) {
              verified.add(sermon.n);
              if (inText[0]) snippets.set(sermon.n, makeSnippet(text, inText[0]));
            }
          } catch (err) { /* a missing file counts as no match */ }
          done += 1;
          onProgress(`Checking exact wording: ${done} of ${list.length} transcripts\u2026`);
        });
        if (!isCurrent()) return null;
        list = list.filter((s) => verified.has(s.n));
      }
    }
    return { list, snippets, note };
  }

  /* =====================================================================
   * Transcript text -> paragraphs
   * Lines like "[12:30] Speaker 1: text" get a time stamp; speaker names
   * show only when the transcript has more than one speaker.
   * ===================================================================== */
  function toParagraphs(text) {
    const rows = [];
    const speakers = new Set();
    for (const line of text.split(/\n+/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const m = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(?:(Speaker\s*\w+)\s*:\s*)?([\s\S]*)$/i.exec(trimmed);
      const row = m ? { stamp: m[1], speaker: m[2] || '', text: m[3] } : { stamp: '', speaker: '', text: trimmed };
      if (row.speaker) speakers.add(row.speaker.toLowerCase());
      rows.push(row);
    }
    const showSpeakers = speakers.size > 1;
    const out = [];
    for (const row of rows) {
      const chunks = chunkText(row.text);
      chunks.forEach((chunk, i) => out.push({
        stamp: i === 0 ? row.stamp : '',
        speaker: i === 0 && showSpeakers ? row.speaker : '',
        text: chunk,
      }));
    }
    return out;
  }

  // Long unbroken blocks are split at sentence ends so they are readable.
  function chunkText(text) {
    if (text.length <= 1200) return [text];
    const sentences = text.match(/[^.!?]+(?:[.!?]+["\u201d')\]]*|$)\s*/g) || [text];
    const chunks = [];
    let current = '';
    for (const s of sentences) {
      current += s;
      if (current.length >= 800) { chunks.push(current.trim()); current = ''; }
    }
    if (current.trim()) chunks.push(current.trim());
    return chunks;
  }

  function appendHighlighted(parent, text, regex) {
    if (!regex) { parent.append(text); return; }
    regex.lastIndex = 0;
    let last = 0;
    let m;
    while ((m = regex.exec(text))) {
      if (m[0] === '') { regex.lastIndex += 1; continue; }
      if (m.index > last) parent.append(text.slice(last, m.index));
      parent.append(el('mark', '', m[0]));
      last = m.index + m[0].length;
    }
    if (last < text.length) parent.append(text.slice(last));
  }

  /* =====================================================================
   * Reading view (a custom element so its styles stay separate from the page)
   * ===================================================================== */
  const VIEW_CSS = `
:host { display:block; color:var(--ink); }
article { overflow-wrap:anywhere; }
h1 { font:700 clamp(1.8rem,4vw,2.7rem)/1.15 Georgia,serif; margin:0 0 1rem; }
.meta { color:var(--muted); font-size:.95rem; margin:.4rem 0; }
.meta strong { color:var(--ink); font-weight:600; }
a { color:var(--accent); text-underline-offset:3px; display:inline-block; padding:.55rem 0; margin-right:1rem; }
section { border-top:1px solid var(--border); margin-top:1.5rem; padding-top:.75rem; }
h2 { color:var(--accent); font:700 1.3rem/1.4 Georgia,serif; margin:.5rem 0 1rem; }
p { font-size:1.08rem; line-height:1.65; margin:.65rem 0; }
.stamp { color:var(--muted); font-size:.85rem; margin-right:.6em; white-space:nowrap; }
.speaker { font-weight:700; margin-right:.4em; }
.notice { color:var(--muted); }
mark { color:inherit; background:#ffe08a; border-radius:3px; padding:0 1px; }
mark.current { background:#ffc83d; outline:2px solid var(--accent); }
.controls { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin:16px 0; }
.controls button { font:inherit; color:var(--ink); background:white; border:1px solid var(--border); border-radius:8px; padding:8px 12px; min-height:44px; cursor:pointer; text-align:left; }
.controls button[aria-pressed=true] { background:var(--tint); }
.controls button:disabled { opacity:.45; cursor:default; }
.listened-box { display:inline-flex; align-items:center; gap:8px; min-height:44px; padding:0 4px; cursor:pointer; }
.listened-box input { width:20px; height:20px; margin:0; accent-color:var(--accent); }
.match-status { color:var(--muted); font-size:.95rem; }
.large-text p:not(.meta) { font-size:1.4rem; line-height:1.65; }
button:focus-visible, a:focus-visible { outline:3px solid var(--accent); outline-offset:2px; }
@media (max-width:750px) { p:not(.meta) { font-size:1rem; } }
@media print {
  :host { color:black; } .controls { display:none!important; }
  mark, mark.current { background:none; outline:none; }
  h2 { break-after:avoid; } p { break-inside:avoid; }
  .large-text p:not(.meta), p:not(.meta) { font-size:11pt; line-height:1.4; }
}
`;

  // Only full http(s) addresses are linked. Blank or relative values are ignored.
  function safeHttpUrl(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    try {
      const url = new URL(text);
      return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
    } catch (err) { return ''; }
  }

  class SermonView extends HTMLElement {
    constructor() {
      super();
      this.root = this.attachShadow({ mode: 'open' });
      this.root.innerHTML = `<style>${VIEW_CSS}</style><article aria-label="Sermon"></article>`;
      this.article = this.root.querySelector('article');
      this.marks = [];
      this.currentMark = -1;
    }

    set sermon(s) {
      const a = this.article;
      a.replaceChildren(el('h1', '', s.title));

      const meta = (label, value) => {
        if (!value) return;
        const p = el('p', 'meta');
        p.append(el('strong', '', `${label}: `), value);
        a.append(p);
      };
      meta('Pastor', s.pastor);
      meta('Church', s.church);
      meta('Date', formatDate(s.date));
      meta('Scripture', s.scripture);
      meta('Series', s.series);
      meta('Category', s.category);
      meta('Length', s.length);

      const podcast = safeHttpUrl(s.link);
      const episode = safeHttpUrl(s.link2);
      const links = [];
      if (podcast) {
        const isApple = new URL(podcast).hostname === 'podcasts.apple.com';
        links.push([podcast, isApple ? 'Listen on Apple Podcasts' : 'Listen to the podcast']);
      }
      if (episode) links.push([episode, 'Episode Webpage']);
      for (const [href, text] of links) {
        const anchor = el('a', '', text);
        anchor.href = href;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        a.append(anchor);
      }

      const controls = el('div', 'controls');
      const large = el('button', '', 'Larger text');
      large.type = 'button';
      large.setAttribute('aria-pressed', 'false');
      large.addEventListener('click', () => {
        const on = this.article.classList.toggle('large-text');
        large.textContent = on ? 'Normal text' : 'Larger text';
        large.setAttribute('aria-pressed', String(on));
      });
      const print = el('button', '', 'Print sermon');
      print.type = 'button';
      print.addEventListener('click', () => window.print());
      controls.append(listenedBox(s, 'Listened'), large, print);
      a.append(controls);

      this.matchBar = el('div', 'controls');
      this.matchBar.hidden = true;
      a.append(this.matchBar);

      this.transcriptSection = el('section');
      this.transcriptSection.append(el('h2', '', 'Transcript'), el('p', 'notice', 'Loading transcript\u2026'));
      a.append(this.transcriptSection);
    }

    setTitleHighlight(regex) {
      const heading = this.article.querySelector('h1');
      if (!heading || !regex) return;
      const text = heading.textContent;
      heading.replaceChildren();
      appendHighlighted(heading, text, regex);
    }

    setError(message) {
      this.transcriptSection.querySelector('.notice').textContent = message;
    }

    setTranscript(text, regex) {
      const section = this.transcriptSection;
      section.replaceChildren(el('h2', '', 'Transcript'));
      if (!text.trim()) { section.append(el('p', 'notice', 'No transcript is available for this sermon.')); return; }

      for (const row of toParagraphs(text)) {
        const p = document.createElement('p');
        if (row.stamp) p.append(el('span', 'stamp', row.stamp));
        if (row.speaker) p.append(el('span', 'speaker', `${row.speaker}:`));
        appendHighlighted(p, row.text, regex);
        section.append(p);
      }

      this.marks = [...section.querySelectorAll('mark')];
      this.currentMark = -1;
      if (!this.marks.length) return;

      const status = el('span', 'match-status');
      status.setAttribute('aria-live', 'polite');
      const prev = el('button', '', 'Previous match');
      const next = el('button', '', 'Next match');
      prev.type = next.type = 'button';
      const go = (delta) => {
        const n = this.marks.length;
        if (this.currentMark >= 0) this.marks[this.currentMark].classList.remove('current');
        this.currentMark = (this.currentMark + delta + n) % n;
        const mark = this.marks[this.currentMark];
        mark.classList.add('current');
        mark.scrollIntoView({ block: 'center' });
        status.textContent = `Match ${this.currentMark + 1} of ${n}`;
      };
      prev.addEventListener('click', () => go(-1));
      next.addEventListener('click', () => go(1));
      this.matchBar.replaceChildren(status, prev, next);
      this.matchBar.hidden = false;
      status.textContent = `${this.marks.length} ${this.marks.length === 1 ? 'match' : 'matches'} highlighted`;
      go(1);
    }
  }
  customElements.define('sermon-view', SermonView);

  /* =====================================================================
   * Previous / next arrows beside the reading view
   * ===================================================================== */
  const NAV_CSS = `
.sermon-navigation-shell { min-width:0; }
.sermon-navigation-shell > .sermon-navigation-arrow { display:none; }
.sermon-navigation-shell.navigation-active { display:grid; grid-template-columns:44px minmax(0,1fr) 44px; gap:8px; align-items:start; }
.sermon-navigation-shell.navigation-active > .sermon-navigation-arrow {
  display:flex; align-items:center; justify-content:center; position:sticky; top:calc(50vh - 22px); align-self:start; z-index:2;
  width:44px; height:44px; padding:0; border:1px solid var(--accent); border-radius:50%;
  background:var(--accent); color:white; cursor:pointer; box-shadow:0 2px 5px #0002;
}
.sermon-navigation-arrow > svg { display:block; width:20px; height:20px; flex:none; pointer-events:none; }
.sermon-navigation-shell > .sermon-navigation-arrow:disabled { opacity:.35; cursor:default; }
.sermon-navigation-shell > .sermon-navigation-arrow:focus-visible { outline:3px solid var(--accent-light); outline-offset:2px; }
@media screen and (max-width:750px) {
  #reading .sermon-navigation-shell.navigation-active { margin-inline:-20px; grid-template-columns:32px minmax(0,1fr) 32px; gap:4px; }
  #reading .sermon-navigation-shell.navigation-active > .sermon-navigation-arrow { width:32px; }
}
@media print {
  .sermon-navigation-shell.navigation-active { display:block; margin:0; }
  .sermon-navigation-shell > .sermon-navigation-arrow { display:none!important; }
}
`;

  function makeNavigationShell(detail, onStep) {
    const shell = el('div', 'sermon-navigation-shell');
    const style = el('style', '', NAV_CSS);

    const arrow = (direction, label) => {
      const button = el('button', 'sermon-navigation-arrow');
      button.type = 'button';
      button.title = label;
      button.setAttribute('aria-label', label);
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', direction === -1 ? 'M16 5 L8 12 L16 19' : 'M8 5 L16 12 L8 19');
      for (const [k, v] of Object.entries({ fill: 'none', stroke: 'currentColor', 'stroke-width': '2.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) path.setAttribute(k, v);
      svg.append(path);
      button.append(svg);
      button.addEventListener('click', () => { if (!button.disabled) onStep(direction); });
      return button;
    };

    const prev = arrow(-1, 'Previous sermon');
    const next = arrow(1, 'Next sermon');
    detail.before(shell);
    shell.append(style, prev, detail, next);

    return {
      update(active, index, count) {
        shell.classList.toggle('navigation-active', active && count > 1);
        prev.disabled = !active || index <= 0;
        next.disabled = !active || index < 0 || index >= count - 1;
      },
    };
  }

  /* =====================================================================
   * The page
   * ===================================================================== */
  const app = $('#app');
  const resultsEl = $('#results');
  const statusEl = $('#status');
  const detailEl = $('#detail');
  const searchInput = $('#search');
  const scriptureInput = $('#scripture');
  const clearButton = $('#clear');
  const backButton = $('#back');
  const filterSummary = $('#filter-summary');
  const filtersEl = $('#filters');
  const filtersDetails = filterSummary.closest('details');

  const WELCOME = 'Select a sermon to read its transcript.';
  const state = { search: '', scripture: '', sort: 'oldest', pastor: '', church: '', series: '', category: '', listened: '' };
  const FILTERS = [
    { key: 'pastor', label: 'Pastor', lookup: 'pastors' },
    { key: 'church', label: 'Church', lookup: 'churches' },
    { key: 'series', label: 'Series', lookup: 'series' },
    { key: 'category', label: 'Category', lookup: 'categories' },
  ];

  let sermons = [];
  let byId = new Map();
  let currentList = [];
  let snippets = new Map();
  let pageSize = DEFAULT_PAGE_SIZE;
  let page = 0;                     // current page, counting from 0
  let pagers = [];
  let selected = null;
  let selectedRow = null;
  let refreshToken = 0;
  let savedScroll = 0;
  let selects = [];
  let navigation;

  const wide = matchMedia('(min-width: 751px)');
  const isNarrow = () => !wide.matches;

  let detailsOpenOnNarrow = filtersDetails.open;
  if (wide.matches) filtersDetails.open = true;
  wide.addEventListener('change', (e) => {
    if (e.matches) { detailsOpenOnNarrow = filtersDetails.open; filtersDetails.open = true; }
    else filtersDetails.open = detailsOpenOnNarrow;
  });

  /* ---- filtering and sorting ---- */
  function applyMetadataFilters(all) {
    const scriptureMatch = makeScriptureMatcher(state.scripture);
    return all.filter((s) =>
      (!state.pastor || s.pastor === state.pastor) &&
      (!state.church || s.church === state.church) &&
      (!state.series || s.series === state.series) &&
      (!state.category || s.category === state.category) &&
      (!state.listened || listened.has(s.id) === (state.listened === 'yes')) &&
      (!scriptureMatch || scriptureMatch(s)));
  }

  function sortList(list) {
    const dir = state.sort === 'oldest' ? 1 : -1;
    return list.slice().sort((a, b) => {
      if (!a.date !== !b.date) return a.date ? -1 : 1;          // undated sermons last
      if (a.date !== b.date) return a.date < b.date ? -dir : dir;
      return a.title.localeCompare(b.title);
    });
  }

  function updateFilterChrome() {
    const active = FILTERS.filter((f) => state[f.key]).length + (state.listened ? 1 : 0);
    filterSummary.textContent = active ? `Filters (${active} active)` : 'Filters';
    clearButton.hidden = !(active || state.search.trim() || state.scripture.trim());
  }

  /* ---- results list ---- */
  function makeRow(s) {
    const button = el('button', 'sermon-row');
    button.type = 'button';
    button.dataset.id = s.id;
    button.setAttribute('aria-pressed', String(s === selected));
    button.append(el('span', 'row-title', s.title));

    const line = el('span', 'row-line');
    if (s.date) line.append(el('span', '', formatDate(s.date, false)));
    if (s.pastor) line.append(el('span', '', s.pastor));
    if (line.childElementCount) button.append(line);

    const snippet = snippets.get(s.n);
    if (snippet) {
      const extra = el('span', 'row-extra');
      extra.append(snippet.before, el('mark', '', snippet.match), snippet.after);
      button.append(extra);
    } else if (s.scripture) {
      button.append(el('span', 'row-extra', s.scripture));
    }
    button.addEventListener('click', () => openSermon(s, button));
    if (s === selected) selectedRow = button;
    const item = el('div', 'sermon-item');
    item.append(listenedBox(s), button);
    return item;
  }

  // How many sermons one page holds ("All" = the whole list on a single page).
  const perPage = () => (pageSize === 'all' ? Math.max(currentList.length, 1) : pageSize);

  function renderResults() {
    selectedRow = null;
    const size = perPage();
    const pages = Math.max(1, Math.ceil(currentList.length / size));
    page = Math.min(page, pages - 1);
    const first = page * size;
    resultsEl.replaceChildren(...currentList.slice(first, first + size).map(makeRow));
    if (!currentList.length) resultsEl.textContent = 'No matching sermons. Try another search or clear the filters.';
    updatePagers(pages);
    updateNavigation();
  }

  /* ---- pages ---- */
  function loadPageSize() {
    try {
      const raw = localStorage.getItem(PAGE_SIZE_KEY);
      const saved = raw === 'all' ? 'all' : Number(raw);
      if (PAGE_SIZES.includes(saved)) return saved;
    } catch (err) { /* storage unavailable: use the default */ }
    return DEFAULT_PAGE_SIZE;
  }

  function goToPage(n) {
    const pages = Math.max(1, Math.ceil(currentList.length / perPage()));
    page = Math.min(Math.max(n, 0), pages - 1);
    renderResults();
    pagers[0].root.scrollIntoView({ block: 'start' });
  }

  function setPageSize(size) {
    const firstShown = page * perPage();      // keep the same sermons in view
    pageSize = size;
    try { localStorage.setItem(PAGE_SIZE_KEY, String(size)); } catch (err) { /* not saved */ }
    page = size === 'all' ? 0 : Math.floor(firstShown / size);
    renderResults();
  }

  // Compact page controls. ":not(#_)" lets these rules win over the site's general button/select styles.
  const PAGER_CSS = `
nav.pager:not(#_) { display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:6px 8px; margin:8px 0; padding:0; }
nav.pager:not(#_) label { display:inline-flex; flex:0 0 auto; align-items:center; gap:4px; width:auto; margin:0; font-size:.875rem; white-space:nowrap; }
nav.pager:not(#_) :is(button, select) { flex:0 0 auto; width:auto; min-width:0; min-height:34px; height:34px; margin:0; padding:0 8px; font-size:.875rem; line-height:1; }
nav.pager:not(#_) select { width:4.75em !important; min-width:0 !important; max-width:4.75em !important; flex:0 0 4.75em !important; padding:0 4px; }
nav.pager:not(#_)[hidden], nav.pager:not(#_) [hidden] { display:none; }
`;

  function makePager() {
    const root = el('nav', 'pager');
    root.setAttribute('aria-label', 'Pages of results');

    const prev = el('button', '', 'Prev');
    const next = el('button', '', 'Next');
    prev.type = next.type = 'button';
    prev.setAttribute('aria-label', 'Previous page');
    next.setAttribute('aria-label', 'Next page');

    const pageSelect = document.createElement('select');
    pageSelect.setAttribute('aria-label', 'Page number');
    const count = el('span');
    const pageLabel = el('label');
    pageLabel.append('Page ', pageSelect, ' of ', count);

    const sizeSelect = document.createElement('select');
    sizeSelect.setAttribute('aria-label', 'Sermons per page');
    for (const n of PAGE_SIZES) sizeSelect.add(new Option(n === 'all' ? 'All' : String(n), String(n)));
    const sizeLabel = el('label');
    sizeLabel.append('Per page ', sizeSelect);

    root.append(prev, pageLabel, next, sizeLabel);
    prev.addEventListener('click', () => goToPage(page - 1));
    next.addEventListener('click', () => goToPage(page + 1));
    pageSelect.addEventListener('change', () => goToPage(Number(pageSelect.value)));
    sizeSelect.addEventListener('change', () => setPageSize(sizeSelect.value === 'all' ? 'all' : Number(sizeSelect.value)));
    return { root, prev, next, pageLabel, pageSelect, count, sizeSelect };
  }

  function updatePagers(pages) {
    const visible = currentList.length > PAGE_SIZES[0];
    for (const p of pagers) {
      p.root.hidden = !visible;
      if (!visible) continue;
      p.prev.hidden = p.next.hidden = p.pageLabel.hidden = pages <= 1;
      if (p.pageSelect.options.length !== pages) {
        p.pageSelect.replaceChildren(...Array.from({ length: pages }, (_, i) => new Option(String(i + 1), String(i))));
      }
      p.pageSelect.value = String(page);
      p.pageSelect.disabled = pages <= 1;
      p.count.textContent = fmt(pages);
      p.prev.disabled = page <= 0;
      p.next.disabled = page >= pages - 1;
      p.sizeSelect.value = String(pageSize);
    }
  }

  function setList(list, message) {
    currentList = list;
    page = 0;
    statusEl.textContent = message;
    if (selected && !list.includes(selected)) clearSelection();
    renderResults();
  }

  async function refresh() {
    const token = ++refreshToken;
    const isCurrent = () => token === refreshToken;
    updateFilterChrome();

    const base = sortList(applyMetadataFilters(sermons));
    const q = parseQuery(state.search);
    snippets = new Map();
    const summary = (n) => `${fmt(n)} of ${fmt(sermons.length)} sermons`;

    if (!q.active) { setList(base, summary(base.length)); return; }

    statusEl.textContent = 'Searching transcripts\u2026';
    try {
      const result = await searchTranscripts(q, base, isCurrent, (msg) => { if (isCurrent()) statusEl.textContent = msg; });
      if (!result || !isCurrent()) return;
      snippets = result.snippets;
      setList(result.list, result.note || summary(result.list.length));
    } catch (err) {
      if (isCurrent()) setList([], 'Word search is not available right now. Check your connection and try again.');
    }
  }

  /* ---- reading a sermon ---- */
  function clearSelection() {
    selected = null;
    selectedRow = null;
    detailEl.replaceChildren(el('p', 'welcome', WELCOME));
    app.classList.remove('reading');
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }

  function updateNavigation() {
    const index = selected ? currentList.indexOf(selected) : -1;
    navigation.update(!!selected, index, currentList.length);
  }

  async function openSermon(s, row) {
    if (!(isNarrow() && app.classList.contains('reading'))) savedScroll = window.scrollY;
    selected = s;
    const index = currentList.indexOf(s);
    if (index >= 0 && Math.floor(index / perPage()) !== page) { page = Math.floor(index / perPage()); renderResults(); }
    selectedRow = row || resultsEl.querySelector(`[data-id="${CSS.escape(s.id)}"]`);
    for (const b of resultsEl.querySelectorAll('button[aria-pressed]')) b.setAttribute('aria-pressed', String(b === selectedRow));

    const view = new SermonView();
    view.sermon = s;
    const highlight = highlightRegex(parseQuery(state.search));
    view.setTitleHighlight(highlight);
    detailEl.replaceChildren(view);
    app.classList.add('reading');
    updateNavigation();
    history.replaceState(null, '', `#${encodeURIComponent(s.id)}`);

    if (isNarrow()) { window.scrollTo(0, 0); backButton.focus({ preventScroll: true }); }
    else detailEl.scrollIntoView({ block: 'start' });

    try {
      const text = await getTranscript(s);
      if (selected !== s) return;
      view.setTranscript(text, highlight);
    } catch (err) {
      if (selected === s) view.setError('This transcript could not be loaded. Check your connection and try again.');
    }
  }

  function step(direction) {
    const index = currentList.indexOf(selected);
    const target = currentList[index + direction];
    if (!target) return;
    openSermon(target);
    requestAnimationFrame(() => detailEl.scrollIntoView({ block: 'start', behavior: 'instant' }));
  }

  /* ---- controls ---- */
  function addSelect(labelText, options, onChange) {
    const label = el('label', '', labelText);
    const select = document.createElement('select');
    for (const [value, text] of options) select.add(new Option(text, value));
    select.addEventListener('change', () => onChange(select.value));
    label.append(select);
    filtersEl.append(label);
    selects.push(select);
    return select;
  }

  function debounce(fn, ms) {
    let timer;
    return () => { clearTimeout(timer); timer = setTimeout(fn, ms); };
  }

  function openFromHash() {
    const id = decodeURIComponent(location.hash.slice(1));
    const s = byId.get(id);
    if (s && s !== selected) openSermon(s);
  }

  async function start() {
    navigation = makeNavigationShell(detailEl, step);
    $('#more')?.remove();                      // replaced by the page controls
    pageSize = loadPageSize();
    document.head.append(el('style', '', PAGER_CSS));
    pagers = [makePager(), makePager()];
    resultsEl.before(pagers[0].root);
    resultsEl.after(pagers[1].root);
    try {
      const response = await fetch(`${DATA_DIR}/sermons.json`, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();

      STOP = new Set(data.stopwords || []);
      sermons = data.sermons.map((s, n) => ({
        ...s,
        n,
        refs: parsePassages(s.scripture),
        scriptureNorm: normalize(s.scripture).replace(/[^a-z0-9]+/g, ' ').trim(),
      }));
      byId = new Map(sermons.map((s) => [s.id, s]));
      if (data.generated) $('#last-updated').textContent = `Last updated: ${formatDate(data.generated)}`;

      addSelect('Sort by date', [['oldest', 'Oldest first'], ['newest', 'Newest first']], (v) => { state.sort = v; refresh(); });
      for (const f of FILTERS) {
        const values = data.lookups[f.lookup] || [];
        if (!values.length) continue;
        addSelect(f.label, [['', 'All'], ...values.map((v) => [v, v])], (v) => { state[f.key] = v; refresh(); });
        selects[selects.length - 1].dataset.filter = f.key;
      }

      addSelect('Listened', [['', 'All'], ['yes', 'Listened'], ['no', 'Not listened']], (v) => { state.listened = v; refresh(); })
        .dataset.filter = 'listened';

      searchInput.addEventListener('input', debounce(() => { state.search = searchInput.value; refresh(); }, 300));
      scriptureInput.addEventListener('input', debounce(() => { state.scripture = scriptureInput.value; refresh(); }, 150));
      clearButton.addEventListener('click', () => {
        Object.assign(state, { search: '', scripture: '', pastor: '', church: '', series: '', category: '', listened: '' });
        searchInput.value = '';
        scriptureInput.value = '';
        for (const s of selects) if (s.dataset.filter) s.value = '';
        refresh();
      });
      backButton.addEventListener('click', () => {
        app.classList.remove('reading');
        selectedRow?.focus({ preventScroll: true });
        window.scrollTo(0, savedScroll);
      });
      addEventListener('hashchange', openFromHash);

      await refresh();
      openFromHash();
    } catch (err) {
      statusEl.textContent = `Unable to load the sermon list (${err instanceof Error ? err.message : err}). ` +
        'If you opened this file straight from your computer, it needs to be served from a web host or a local web server.';
    }
  }

  start();
})();
