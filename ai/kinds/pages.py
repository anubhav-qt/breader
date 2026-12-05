"""
Measures the pages behind the kind guess's page rule (server/src/manga/guess.ts, pagesLean): for
45 manga and 45 strips dev's Suwayomi has kept, 3 pages from the middle of the first chapter, each
one's size and how much of it is in colour, then how many of each kind each rule's answer gives.

  uv run --with pillow --with numpy python ai/kinds/pages.py

Needs ai/kinds/work/series.jsonl (train.py). Fetches the pages through SUWAYOMI (default
http://localhost:4567): a few seconds a series.
"""

import io
import json
import os
import random
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

WORK = Path(__file__).resolve().parent / 'work'
SUWAYOMI = os.environ.get('SUWAYOMI', 'http://localhost:4567')
KINDS = {'manga': 'manga', 'manhwa': 'strip', 'manwha': 'strip', 'manhua': 'strip'}
EACH = 45
# As guess.ts and looks.ts have them.
STRIP_TALL = 2.2
GREY = 0.03
CHROMA = 40


def ask(query, variables):
    body = json.dumps({'query': query, 'variables': variables}).encode()
    req = urllib.request.Request(f'{SUWAYOMI}/api/graphql', body, {'content-type': 'application/json'})
    data = json.load(urllib.request.urlopen(req, timeout=90))
    if data.get('errors'):
        raise RuntimeError(data['errors'][0].get('message'))
    return data['data']


def measure(path):
    data = urllib.request.urlopen(SUWAYOMI + path, timeout=90).read()
    im = Image.open(io.BytesIO(data))
    w, h = im.size
    small = max(1, min(1280, round(64 * h / w)))
    a = np.asarray(im.convert('RGB').resize((64, small)), dtype=np.int16)
    colour = float(((a.max(2) - a.min(2)) > CHROMA).mean())
    return {'w': w, 'h': h, 'colour': colour}


def middle_pages(series_id):
    chapters = ask('mutation($id:Int!){fetchChapters(input:{mangaId:$id}){chapters{id chapterNumber sourceOrder}}}',
                   {'id': series_id})['fetchChapters']['chapters']
    numbered = [c for c in chapters if c['chapterNumber'] >= 0] or chapters
    first = min(numbered, key=lambda c: (c['chapterNumber'], c['sourceOrder']))
    pages = ask('mutation($id:Int!){fetchChapterPages(input:{chapterId:$id}){pages}}',
                {'id': first['id']})['fetchChapterPages']['pages']
    start = len(pages) // 2
    return [measure(p) for p in pages[start:start + 3]]


def rule(pages):
    if any(p['h'] / p['w'] >= STRIP_TALL for p in pages):
        return 'tall'
    grey = sum(p['colour'] < GREY for p in pages)
    if grey * 2 >= len(pages):
        return 'grey'
    return 'colour'


def main():
    rows = [json.loads(line) for line in (WORK / 'series.jsonl').open()]
    random.Random(7).shuffle(rows)
    picked = []
    counts = Counter()
    for m in rows:
        kind = next((KINDS[g.strip().lower()] for g in m.get('genre') or [] if g.strip().lower() in KINDS), None)
        if kind and counts[kind] < EACH:
            counts[kind] += 1
            picked.append((kind, m['id']))

    def one(pick):
        kind, series_id = pick
        try:
            return kind, rule(middle_pages(series_id))
        except Exception as err:
            print('skipped', series_id, str(err)[:80])
            return None

    with ThreadPoolExecutor(6) as pool:
        answers = [a for a in pool.map(one, picked) if a]
    print(Counter(answers))


if __name__ == '__main__':
    main()
