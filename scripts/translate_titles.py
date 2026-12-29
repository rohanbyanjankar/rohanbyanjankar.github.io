#!/usr/bin/env python3
"""Machine translation of Nepali publication titles into English, for the "Publications" page.

Titles that recur are named by the rules in title_english.py. The rest are translated here with Meta's
NLLB-200 model (facebook/nllb-200-distilled-600M, licence CC-BY-NC 4.0: non-commercial use), which runs on
the workflow's own machine; nothing is sent to a translation service. A translation is kept only if it carries
the same numbers as the Nepali title, so that a year or a circular number is never shown wrong.

    python scripts/translate_titles.py --count             # how many titles wait
    python scripts/translate_titles.py --translate new.json   # translate them into new.json (needs torch and transformers)
    python scripts/translate_titles.py --merge new.json    # check new.json, add it to data/library/titles_en.json and to the index
"""
from __future__ import annotations

import json
import re
import sys
import time
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from title_english import CACHE, DEVANAGARI, NEPALI_DIGITS, english_name, load_cache, needs_translation, write_recent  # noqa: E402

LIBRARY = Path("data/library/library.json")
MODEL = "facebook/nllb-200-distilled-600M"
BUDGET = 22 * 60
STARTED = time.time()


def waiting_titles(cache):
    items = json.loads(LIBRARY.read_text(encoding="utf-8")).get("items", []) if LIBRARY.exists() else []
    return needs_translation([i["t"] for i in items] + [i.get("c", "") for i in items], cache)


def numbers(text: str) -> Counter:
    return Counter(n.lstrip("0") or "0" for n in re.findall(r"\d+", text.translate(NEPALI_DIGITS)))


def acceptable(nepali: str, english: str) -> bool:
    """A translation is shown only if it is plain English text with the same numbers as the original."""
    english = english.strip()
    if not english or DEVANAGARI.search(english) or len(english) > 400 or re.search(r"[<>{}\\]|https?:", english):
        return False
    if not 0.25 <= len(english) / max(len(nepali), 1) <= 4:
        return False
    words = english.lower().split()
    if any(words[n:n + 3] == words[n + 3:n + 6] for n in range(len(words) - 5)):      # a phrase said twice over: the model lost its way
        return False
    if len(words) >= 6 and Counter(words).most_common(1)[0][1] > max(4, len(words) // 2):
        return False
    return numbers(nepali) == numbers(english)


def tidy(english: str) -> str:
    english = re.sub(r"\s+", " ", english).strip().strip('"“”')
    return english[:1].upper() + english[1:]


def translate(out_path: Path):
    cache = load_cache()
    todo = waiting_titles(cache)
    print(f"{len(todo)} titles wait for an English name", flush=True)
    result = {}
    if todo:
        import torch
        from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

        torch.set_num_threads(4)
        tokenizer = AutoTokenizer.from_pretrained(MODEL, src_lang="npi_Deva")
        model = AutoModelForSeq2SeqLM.from_pretrained(MODEL)
        model.eval()
        english_id = tokenizer.convert_tokens_to_ids("eng_Latn")
        todo.sort(key=len)
        for start in range(0, len(todo), 16):
            if time.time() - STARTED > BUDGET:
                print("the time allowed for one run ran out; the rest is translated on the next run", flush=True)
                break
            batch = todo[start:start + 16]
            sources = [re.sub(r"\s+", " ", t.translate(NEPALI_DIGITS).replace("।", "/")).strip()[:600] for t in batch]
            with torch.no_grad():
                encoded = tokenizer(sources, return_tensors="pt", padding=True, truncation=True, max_length=160)
                made = model.generate(**encoded, forced_bos_token_id=english_id, num_beams=4, max_new_tokens=160, no_repeat_ngram_size=4)
            for nepali, english in zip(batch, tokenizer.batch_decode(made, skip_special_tokens=True)):
                english = tidy(english)
                result[nepali] = english if acceptable(nepali, english) else ""
            if start % 160 == 0:
                kept = sum(1 for v in result.values() if v)
                print(f"  {len(result)} of {len(todo)} done, {kept} kept; for example: {batch[0][:60]} -> {result[batch[0]][:80] or '(not kept)'}", flush=True)
    out_path.write_text(json.dumps({"model": MODEL, "titles": result}, ensure_ascii=False, indent=0) + "\n", encoding="utf-8")
    print(f"{len(result)} titles translated, {sum(1 for v in result.values() if v)} kept, {sum(1 for v in result.values() if not v)} set aside because the numbers or the wording did not hold")


def merge(in_path: Path):
    cache = load_cache()
    wanted = set(waiting_titles(cache))
    incoming = json.loads(in_path.read_text(encoding="utf-8")).get("titles", {})
    added = 0
    for nepali, english in incoming.items():
        if nepali not in wanted or not isinstance(english, str):
            continue                                            # only titles that are in the index and still wait
        cache[nepali] = tidy(english) if english and acceptable(nepali, english) else ""
        added += 1
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    CACHE.write_text(json.dumps({"note": "Machine translations of Nepali titles (model: " + MODEL + "). An empty value marks a translation that was not good enough to show.",
                                 "titles": dict(sorted(cache.items()))}, ensure_ascii=False, indent=0) + "\n", encoding="utf-8")
    library = json.loads(LIBRARY.read_text(encoding="utf-8"))
    named = 0
    for i in library["items"]:
        i.pop("e", None), i.pop("m", None), i.pop("ce", None)
        english, by_machine = english_name(i["t"], cache)
        if english:
            i["e"] = english
            named += 1
            if by_machine:
                i["m"] = 1
        category, _ = english_name(i.get("c", ""), cache)
        if category:
            i["ce"] = category
    LIBRARY.write_text(json.dumps(library, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    write_recent(library)
    print(f"{added} translations checked and added; {named} Nepali titles in the index now have an English name; {len(waiting_titles(cache))} still wait")


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "--translate":
        translate(Path(sys.argv[2]))
    elif len(sys.argv) >= 3 and sys.argv[1] == "--merge":
        merge(Path(sys.argv[2]))
    else:
        print(len(waiting_titles(load_cache())))
