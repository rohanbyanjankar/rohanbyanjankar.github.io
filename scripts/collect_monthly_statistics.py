#!/usr/bin/env python3
"""Keep the text of NRB's monthly "Banking and Financial Statistics".

Nepal Rastra Bank publishes the monthly statistics of banks and financial institutions as one PDF a month.
This script takes the list of those files from the publications index (data/library/library.json), downloads
the months it does not hold yet, newest first, and keeps the text of the opening pages (the major financial
indicators and the combined statements) under data/nrb/monthly_statistics/pages/, one small file a month.
build_macro_database.py reads the indicators from that text, so a month is downloaded only once.

    python scripts/collect_monthly_statistics.py
    MONTHLY_LIMIT=60 python scripts/collect_monthly_statistics.py     # more months in one run

Needs the pdftotext program (poppler-utils).
"""
from __future__ import annotations

import gzip
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from check_releases import make_session  # noqa: E402

LIBRARY = Path("data/library/library.json")
OUT = Path("data/nrb/monthly_statistics")
PAGES = OUT / "pages"
FIRST_PAGES = 16            # the indicators and the combined statements sit in the opening pages
LIMIT = int(os.environ.get("MONTHLY_LIMIT", "60"))
BUDGET = 13 * 60
PAUSE = 1.5
STARTED = time.time()


def months_published():
    """{'2083-07': item}: the newest post for each month of the Bikram Sambat calendar."""
    if not LIBRARY.exists():
        return {}
    found = {}
    for item in json.loads(LIBRARY.read_text(encoding="utf-8")).get("items", []):
        if item.get("a") != "NRB" or item.get("c") != "Monthly Statistics" or not str(item.get("f", "")).lower().endswith(".pdf"):
            continue
        m = re.match(r"\s*(20[5-9]\d)\s*[-–]\s*(\d{1,2})\b", item.get("t", ""))
        if not m or not 1 <= int(m.group(2)) <= 12:
            continue
        key = f"{m.group(1)}-{int(m.group(2)):02d}"
        if key not in found or item.get("d", "") > found[key].get("d", ""):
            found[key] = item
    return found


def page_text(pdf: Path) -> str:
    run = subprocess.run(["pdftotext", "-layout", "-f", "1", "-l", str(FIRST_PAGES), str(pdf), "-"], capture_output=True, timeout=180)
    if run.returncode != 0:
        raise RuntimeError(run.stderr.decode("utf-8", "replace")[:200] or "pdftotext failed")
    return run.stdout.decode("utf-8", "replace")


def main():
    if not shutil.which("pdftotext"):
        print("Monthly statistics: the pdftotext program is not installed; nothing was read.")
        return
    published = months_published()
    PAGES.mkdir(parents=True, exist_ok=True)
    held = {p.name[:7] for p in PAGES.glob("*.txt.gz")}
    index_path = OUT / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else {}
    wanted = [k for k in sorted(published, reverse=True) if k not in held][:LIMIT]
    print(f"Monthly statistics: {len(published)} months published, {len(held)} held, {len(wanted)} to read now")
    session, done, failed = make_session(), 0, []
    for key in wanted:
        if time.time() - STARTED > BUDGET:
            print("  the time allowed for one run ran out; the rest is read on the next run")
            break
        item = published[key]
        try:
            time.sleep(PAUSE)
            r = session.get(item["f"], timeout=(15, 240))
            r.raise_for_status()
            if not r.content.startswith(b"%PDF"):
                raise RuntimeError("the address did not return a PDF")
            with tempfile.TemporaryDirectory() as tmp:
                pdf = Path(tmp) / "month.pdf"
                pdf.write_bytes(r.content)
                text = page_text(pdf)
            if len(text.strip()) < 2000:
                raise RuntimeError("the file has no readable text in its opening pages")
            with open(PAGES / f"{key}.txt.gz", "wb") as raw, gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as z:
                z.write(text.encode("utf-8"))
            index[key] = {"title": item["t"], "file": item["f"], "page": item["u"], "posted": item.get("d", ""), "bytes": len(r.content)}
            done += 1
            print(f"  {key}: {len(r.content):,} bytes, {len(text):,} characters of text kept", flush=True)
        except Exception as exc:                                # noqa: BLE001
            failed.append(key)
            print(f"  {key}: not read ({str(exc)[:100]})", flush=True)
    index_path.write_text(json.dumps(dict(sorted(index.items())), ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    left = len([k for k in published if k not in held]) - done
    print(f"Monthly statistics: {done} months read, {len(failed)} failed, {max(left, 0)} still to read")


if __name__ == "__main__":
    main()
