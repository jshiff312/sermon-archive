#!/usr/bin/env python3
"""
build_sermons.py

Reads every sermon file (.txt or .md) in the "sermons" folder and writes the
files the website loads:

  data/sermons.json            one small record per sermon (title, pastor, date ...)
  data/transcripts/<id>.txt    the transcript, downloaded only when a sermon is opened
  data/index/<letter>.json     a word index, so transcript search works with no server

Run it again whenever you add or change sermon files:

    python3 build_sermons.py

Options:
    --src  sermons     folder that holds your .txt / .md files (subfolders are fine)
    --out  data        folder to write

Needs Python 3.8 or newer. No extra packages.
"""

import argparse
import gzip
import json
import re
import sys
import unicodedata
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path

# ---------------------------------------------------------------------------
# Header fields. Each site field accepts several labels in the text files.
# Labels are not case sensitive.
# ---------------------------------------------------------------------------
FIELDS = {
    "title": ("title", "sermon title"),
    "date": ("date", "sermon date", "preached"),
    "church": ("church", "source"),
    "pastor": ("pastor", "speaker", "preacher"),
    "scripture": ("main scripture passage", "scripture passage", "scripture", "passage"),
    "series": ("series", "sermon series"),
    "category": ("category", "type"),
    "length": ("length", "duration"),
    "link": ("link", "podcast link", "podcast", "audio", "url"),
    "link2": ("link2", "link 2", "episode webpage", "episode page", "episode link", "episode url"),
}
LABEL_TO_FIELD = {label: field for field, labels in FIELDS.items() for label in labels}

# "**Title:** text", "Title: text", "- Title: text" all work.
HEADER_RE = re.compile(
    r"^\s*(?:[-*#>]+\s*)?(?:\*\*|__)?\s*([A-Za-z][A-Za-z0-9 ]{0,40}?)\s*(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*?)\s*$"
)

# Words too common to be worth indexing. The website reads this list from
# sermons.json so the two always agree.
STOPWORDS = sorted(
    """a an and or of to in on at by for with from as is are was were be been it its
    this that these those i you he she we they me him her us them my your his our
    their not no so if but the""".split()
)
STOP = set(STOPWORDS)


# ---------------------------------------------------------------------------
# Text helpers. The website's JavaScript does exactly the same normalising.
# ---------------------------------------------------------------------------
def normalize(text: str) -> str:
    text = unicodedata.normalize("NFD", text)
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = text.lower()
    return re.sub(r"['\u2019\u2018]", "", text)


TOKEN_RE = re.compile(r"[a-z0-9]+")


def tokens(text: str):
    return TOKEN_RE.findall(normalize(text))


def indexable(tok: str) -> bool:
    if len(tok) < 2 or len(tok) > 30:
        return False
    if tok.isdigit() and len(tok) <= 2:
        return False
    return tok not in STOP


def slugify(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "-", text).strip("-") or "sermon"


def parse_date(value: str, filename: str) -> str:
    """Return YYYY-MM-DD, or '' if no date can be found."""
    for text in (value, filename):
        m = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", text or "")
        if m:
            try:
                return date(int(m[1]), int(m[2]), int(m[3])).isoformat()
            except ValueError:
                pass
    for fmt in ("%B %d, %Y", "%b %d, %Y", "%B %d %Y", "%d %B %Y", "%m/%d/%Y"):
        try:
            return datetime.strptime((value or "").strip(), fmt).date().isoformat()
        except ValueError:
            continue
    return ""


def to36(n: int) -> str:
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    if n == 0:
        return "0"
    out = ""
    while n:
        n, r = divmod(n, 36)
        out = digits[r] + out
    return out


def encode_postings(doc_numbers):
    """[3, 5, 9] -> '3,1,3'  (each number is the gap from the previous, in base 36)."""
    out, prev = [], -1
    for d in doc_numbers:
        out.append(to36(d - prev - 1))
        prev = d
    return ",".join(out)


# ---------------------------------------------------------------------------
# Reading one sermon file
# ---------------------------------------------------------------------------
def read_sermon(path: Path):
    raw = path.read_text(encoding="utf-8-sig", errors="replace")
    lines = raw.replace("\r\n", "\n").replace("\r", "\n").split("\n")

    meta = {}
    i = 0
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            if meta:                      # blank line after the header ends it
                i += 1
                break
            i += 1                        # blank lines before the header are ignored
            continue
        if line.strip() == "---":         # optional front-matter fence
            i += 1
            continue
        m = HEADER_RE.match(line)
        field = LABEL_TO_FIELD.get(m.group(1).strip().lower()) if m else None
        if field is None:
            break                         # first non-header line starts the transcript
        meta[field] = m.group(2).strip()
        i += 1

    transcript = "\n".join(lines[i:]).strip()
    transcript = re.sub(r"\n{3,}", "\n\n", transcript)
    return meta, transcript


def main():
    ap = argparse.ArgumentParser(description="Build the sermon archive data files.")
    ap.add_argument("--src", default="sermons", help="folder with sermon .txt/.md files")
    ap.add_argument("--out", default="data", help="folder to write")
    args = ap.parse_args()

    src, out = Path(args.src), Path(args.out)
    if not src.is_dir():
        sys.exit(f"Folder not found: {src}  (create it and put your sermon files inside)")

    files = sorted(p for p in src.rglob("*") if p.suffix.lower() in (".txt", ".md", ".markdown")
                   and not p.name.startswith(".") and p.name.lower() != "readme.md")
    if not files:
        sys.exit(f"No .txt or .md files found in {src}")

    # ---- parse every file ------------------------------------------------
    sermons, transcripts, warnings, used_ids = [], [], [], set()
    for path in files:
        meta, transcript = read_sermon(path)
        stem = path.stem

        sermon_id = base = slugify(stem)
        n = 2
        while sermon_id in used_ids:
            sermon_id, n = f"{base}-{n}", n + 1
        used_ids.add(sermon_id)

        title = meta.get("title") or re.sub(r"^\d{4}-\d{2}-\d{2}-?", "", stem).replace("-", " ").replace("_", " ").strip()
        when = parse_date(meta.get("date", ""), stem)

        if not meta.get("title"):
            warnings.append(f"{path.name}: no Title, used the file name")
        if not when:
            warnings.append(f"{path.name}: no readable Date (it will sort last)")
        if not meta.get("pastor"):
            warnings.append(f"{path.name}: no Pastor/Speaker")
        if not transcript:
            warnings.append(f"{path.name}: transcript is empty")

        sermons.append({
            "id": sermon_id,
            "title": title,
            "date": when,
            "church": meta.get("church", ""),
            "pastor": meta.get("pastor", ""),
            "scripture": meta.get("scripture", ""),
            "series": meta.get("series", ""),
            "category": meta.get("category", ""),
            "length": meta.get("length", ""),
            "link": meta.get("link", ""),
            "link2": meta.get("link2", ""),
        })
        transcripts.append(transcript)

    # Newest first. The position in this list is the number used in the search index.
    order = sorted(range(len(sermons)), key=lambda k: (sermons[k]["title"].lower()))
    order = sorted(order, key=lambda k: sermons[k]["date"] or "0000", reverse=True)
    sermons = [sermons[k] for k in order]
    transcripts = [transcripts[k] for k in order]

    # ---- clear old output ------------------------------------------------
    (out / "transcripts").mkdir(parents=True, exist_ok=True)
    (out / "index").mkdir(parents=True, exist_ok=True)
    for old in list((out / "transcripts").glob("*.txt")) + list((out / "index").glob("*.json")):
        old.unlink()

    # ---- transcripts + word index ---------------------------------------
    postings = defaultdict(list)
    for number, (sermon, text) in enumerate(zip(sermons, transcripts)):
        (out / "transcripts" / f"{sermon['id']}.txt").write_text(text, encoding="utf-8")
        words = {t for t in tokens(sermon["title"] + " " + text) if indexable(t)}
        for word in words:
            postings[word].append(number)          # numbers arrive in increasing order

    shards = defaultdict(dict)
    for word, docs in postings.items():
        shard = word[0] if word[0].isalpha() else "_"
        shards[shard][word] = encode_postings(docs)

    index_raw = index_gz = biggest_gz = 0
    for shard, table in shards.items():
        blob = json.dumps(dict(sorted(table.items())), separators=(",", ":")).encode("utf-8")
        (out / "index" / f"{shard}.json").write_bytes(blob)
        gz = len(gzip.compress(blob, 6))
        index_raw += len(blob)
        index_gz += gz
        biggest_gz = max(biggest_gz, gz)

    # ---- sermons.json ---------------------------------------------------
    def uniq(key):
        return sorted({s[key] for s in sermons if s[key]}, key=str.lower)

    catalog = {
        "generated": date.today().isoformat(),
        "stopwords": STOPWORDS,
        "lookups": {
            "pastors": uniq("pastor"),
            "churches": uniq("church"),
            "series": uniq("series"),
            "categories": uniq("category"),
        },
        "sermons": sermons,
    }
    blob = json.dumps(catalog, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    (out / "sermons.json").write_bytes(blob)

    # ---- report ---------------------------------------------------------
    total_words = sum(len(t.split()) for t in transcripts)
    print(f"Built {len(sermons)} sermons ({total_words:,} words of transcript)")
    print(f"  sermons.json   {len(blob) / 1024:,.0f} KB  ({len(gzip.compress(blob)) / 1024:,.0f} KB compressed)  loaded on every visit")
    print(f"  search index   {len(shards)} files, {index_raw / 1024:,.0f} KB total "
          f"({index_gz / 1024:,.0f} KB compressed); a search downloads only the letters it needs, "
          f"largest piece {biggest_gz / 1024:,.0f} KB compressed")
    for key, label in (("pastors", "pastors"), ("churches", "churches"), ("series", "series"), ("categories", "categories")):
        print(f"  {label}: {len(catalog['lookups'][key])}")
    if warnings:
        print(f"\n{len(warnings)} thing(s) to check:")
        for w in warnings[:40]:
            print("  -", w)
        if len(warnings) > 40:
            print(f"  ... and {len(warnings) - 40} more")


if __name__ == "__main__":
    main()
