"""
Teaches the kind guess (server/src/manga/guess.ts): manga, read a page at a time, or a long strip
(a manhwa or a manhua), from a site series' title, people, tags and description.

It learns from series whose site names their kind: those Breader's Suwayomi has kept (asked of its
own database, no site is fetched), and MangaDex's most followed by first language (ja, ko, zh).
Each site is held out in turn to see how it does on one it never saw. It writes the weights the
server reads, server/src/manga/kinds.json.

  uv run --with scikit-learn --with numpy --with scipy --with regex python ai/kinds/train.py

SUWAYOMI (default http://localhost:4567) is the dev Suwayomi; ai/kinds/work/ keeps what's fetched.
"""

import json
import os
import time
import unicodedata
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path

import numpy as np
import regex
from scipy.sparse import hstack
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression

HERE = Path(__file__).resolve().parent
WORK = HERE / 'work'
OUT = HERE.parent.parent / 'server' / 'src' / 'manga' / 'kinds.json'
SUWAYOMI = os.environ.get('SUWAYOMI', 'http://localhost:4567')

# A site's genre naming its kind: the label, never a feature. Comics are left out.
KIND_GENRES = {'manga': 'manga', 'manhwa': 'strip', 'manwha': 'strip', 'manhua': 'strip'}
LEFT_OUT = {'comic', 'comics', 'western', 'oel'}
# The most features kept for each field, by how much they weigh.
KEEP = {'title': 3000, 'people': 3000, 'tags': 400, 'desc': 6000}
C = 5

# The same words as guess.ts: NFKC, lower case, runs of letters and digits.
WORD = regex.compile(r'[\p{L}\p{N}]+')


def words(s):
    return WORD.findall(unicodedata.normalize('NFKC', s or '').lower())


def grams(s):
    out = []
    for w in words(s):
        w = f' {w} '
        for n in (2, 3, 4):
            for i in range(len(w) - n + 1):
                out.append(w[i:i + n])
    return out


def tag_tokens(tags):
    out = []
    for t in tags:
        ws = words(t)
        if ws:
            out.append('t:' + ' '.join(ws))
    return out


def desc_tokens(s):
    ws = words(s)
    return ws + [f'{a} {b}' for a, b in zip(ws, ws[1:])]


FIELDS = {'title': grams, 'people': grams, 'tags': tag_tokens, 'desc': desc_tokens}


def ask(query):
    body = json.dumps({'query': query}).encode()
    req = urllib.request.Request(f'{SUWAYOMI}/api/graphql', body, {'content-type': 'application/json'})
    return json.load(urllib.request.urlopen(req, timeout=120))['data']


def kept_series():
    """Every series dev's Suwayomi has opened (initialized), with its genres."""
    path = WORK / 'series.jsonl'
    if not path.exists():
        q = '{ mangas { nodes { id title author artist genre description initialized source { name } } } }'
        nodes = [n for n in ask(q)['mangas']['nodes'] if n['initialized']]
        path.write_text(''.join(json.dumps(n) + '\n' for n in nodes))
    return [json.loads(line) for line in path.open()]


def dex_series():
    """MangaDex's most followed, read in English, by first language."""
    path = WORK / 'dex.jsonl'
    if path.exists():
        rows = [json.loads(line) for line in path.open()]
        for r in rows:
            r['kind'] = 'manga' if r['kind'] == 'manga' else 'strip'
            r['group'] = 'dex'
        return rows
    rows = []
    lang_kind = {'ja': 'manga', 'ko': 'manhwa', 'zh': 'manhua'}
    for lang in lang_kind:
        for off in range(0, 1500, 100):
            qs = [('limit', '100'), ('offset', str(off)), ('originalLanguage[]', lang), ('includes[]', 'author'),
                  ('includes[]', 'artist'), ('order[followedCount]', 'desc'), ('contentRating[]', 'safe'),
                  ('contentRating[]', 'suggestive'), ('availableTranslatedLanguage[]', 'en')]
            url = 'https://api.mangadex.org/manga?' + urllib.parse.urlencode(qs)
            req = urllib.request.Request(url, headers={'user-agent': 'breader-kinds/1.0'})
            data = json.load(urllib.request.urlopen(req, timeout=60))
            for m in data['data']:
                a = m['attributes']
                title = a['title'].get('en') or next(iter(a['title'].values()), '')
                people = sorted({r['attributes']['name'] for r in m.get('relationships', [])
                                 if r['type'] in ('author', 'artist') and r.get('attributes')})
                tags = [t['attributes']['name'].get('en', '') for t in a.get('tags', [])]
                desc = (a.get('description') or {}).get('en', '')
                rows.append(dict(kind=lang_kind[lang], title=title, people=' '.join(people), tags=tags, desc=desc, src='MangaDex', group='dex'))
            time.sleep(0.3)
    path.write_text(''.join(json.dumps(r) + '\n' for r in rows))
    return dex_series()


def labelled(series):
    out = []
    for m in series:
        kind = None
        tags = []
        comic = False
        for g in m.get('genre') or []:
            key = g.strip().lower()
            if key in KIND_GENRES:
                if kind is None:
                    kind = KIND_GENRES[key]
            elif key in LEFT_OUT:
                comic = True
            else:
                tags.append(g)
        if kind is None or comic:
            continue
        people = ' '.join(x for x in (m.get('author'), m.get('artist')) if x)
        group = regex.sub(r'[^a-z0-9]', '', m['title'].lower())
        out.append(dict(kind=kind, title=m['title'], people=people, tags=tags, desc=m.get('description') or '',
                        src=m['source']['name'], group=group))
    return out


def vectorizers(vocab=None):
    out = {}
    for field, analyzer in FIELDS.items():
        if vocab is None:
            out[field] = TfidfVectorizer(analyzer=analyzer, min_df=2, sublinear_tf=True)
        else:
            out[field] = TfidfVectorizer(analyzer=analyzer, vocabulary=vocab[field], sublinear_tf=True)
    return out


def matrix(vs, rows, fit):
    mats = []
    for field in FIELDS:
        texts = [r[field] for r in rows]
        if fit:
            mats.append(vs[field].fit_transform(texts))
        else:
            mats.append(vs[field].transform(texts))
    return hstack(mats).tocsr()


def strongest(vs, coef):
    """Each field's features that weigh most, as many as KEEP says."""
    vocab = {}
    start = 0
    for field in FIELDS:
        names = vs[field].get_feature_names_out()
        weights = coef[start:start + len(names)] * vs[field].idf_
        start += len(names)
        order = np.argsort(-np.abs(weights))[:KEEP[field]]
        vocab[field] = sorted(names[i] for i in order)
    return vocab


def fit(rows):
    """Learns on all features, then again on the strongest alone: those are what's shipped."""
    y = [r['kind'] == 'strip' for r in rows]
    vs = vectorizers()
    clf = LogisticRegression(max_iter=3000, C=C).fit(matrix(vs, rows, True), y)
    vs = vectorizers(strongest(vs, clf.coef_[0]))
    clf = LogisticRegression(max_iter=3000, C=C).fit(matrix(vs, rows, True), y)
    return vs, clf


def score(name, train, test):
    vs, clf = fit(train)
    p = clf.predict_proba(matrix(vs, test, False))[:, 1]
    y = np.array([r['kind'] == 'strip' for r in test])
    pred = p >= 0.5
    sure = np.maximum(p, 1 - p)
    line = [f'{name}: {len(test)} series, {(pred == y).mean():.3f} right']
    for bar in (0.8, 0.9, 0.95, 0.98):
        sel = sure >= bar
        if sel.sum():
            line.append(f'at {bar}: {sel.mean():.2f} labelled, {(pred[sel] == y[sel]).mean():.3f} right')
    print('  '.join(line))


def export(vs, clf, rows):
    out = {'intercept': float(clf.intercept_[0]), 'fields': {}, 'checks': []}
    coef = clf.coef_[0]
    start = 0
    for field in FIELDS:
        names = vs[field].get_feature_names_out()
        idf = vs[field].idf_
        out['fields'][field] = {
            'tokens': [str(n) for n in names],
            'idf': [round(float(x), 5) for x in idf],
            'weights': [round(float(x), 5) for x in coef[start:start + len(names)]],
        }
        start += len(names)
    # A few series, from sure to unsure, and the chance sklearn gives each, for guess.ts's test to match.
    some = [dict(r, desc=r['desc'][:400]) for r in rows[::50]]
    chances = clf.predict_proba(matrix(vs, some, False))[:, 1]
    order = np.argsort(chances)
    for i in order[::max(1, len(order) // 8)]:
        r = some[i]
        out['checks'].append({'title': r['title'], 'people': r['people'], 'tags': r['tags'], 'desc': r['desc'],
                              'strip': round(float(chances[i]), 6)})
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(',', ':')) + '\n')
    print(f'wrote {OUT} ({OUT.stat().st_size // 1024} KB)')


def main():
    WORK.mkdir(exist_ok=True)
    sites = labelled(kept_series())
    dex = dex_series()
    print(len(sites), 'site series', Counter((r['src'], r['kind']) for r in sites).most_common())
    for src, n in Counter(r['src'] for r in sites).items():
        if n < 80:
            continue
        test = [r for r in sites if r['src'] == src]
        seen = {r['group'] for r in test}
        train = [r for r in sites if r['src'] != src and r['group'] not in seen] + dex
        score(f'{src} unseen', train, test)
    rows = sites + dex
    export(*fit(rows), rows)


if __name__ == '__main__':
    main()
