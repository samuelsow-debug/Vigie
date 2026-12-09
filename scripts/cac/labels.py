# Places the lettering of a chart page on the ground (graticule read off the page) and compares it with the names in the
# OpenStreetMap extract of the same airport (/tmp/cac/<ICAO>.osm.json = the app's public /adm2/<ICAO>.json).
# On the taxi charts the names stand beside the pavement, some at the end of a leader line: a position found here says
# roughly where a name is, not which pavement carries it.
import sys, subprocess, json, re, os, math
import numpy as np
import words as WD
SWAP = {'S': '5', 'L': '1', 'I': '1', 'O': '0', 'Q': '0', 'B': '8', 'Z': '2', 'G': '6', 'D': '0', 'T': '7'}
def graticule(page, lat0, lon0):
    g4 = '/tmp/cac/g4_%d' % page
    if not os.path.exists(g4 + '.tsv'):
        subprocess.run(['pdftoppm', '-f', str(page), '-l', str(page), '-r', '400', '-gray', '-png', '-singlefile', '/tmp/cac/cac.pdf', g4], check=True)
        subprocess.run(['tesseract', g4 + '.png', g4, '--psm', '11', 'tsv'], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    T = []
    for ln in open(g4 + '.tsv').read().split('\n')[1:]:
        f = ln.split('\t')
        if len(f) >= 12 and f[0] == '5' and re.fullmatch('[0-9]{2}', f[11].strip()): T.append((int(f[6]) * 1.5, int(f[7]) * 1.5, int(f[8]) * 1.5, int(f[9]) * 1.5, int(f[11])))
    latd, lond = int(abs(lat0)), int(abs(lon0)); mer = []; par = []
    for a in T:
        for b in T:
            if a is b or abs(a[1] - b[1]) > 0.5 * a[3] or not (0 < b[0] - (a[0] + a[2]) < 1.5 * a[3]): continue
            cx = (a[0] + b[0] + b[2]) / 2; cy = (a[1] + a[3] / 2 + b[1] + b[3] / 2) / 2
            if abs(a[4] - lond) <= 1 and a[4] != latd: mer.append((a[4] * 60 + b[4], cx, cy))
            elif abs(a[4] - latd) <= 1: par.append((a[4] * 60 + b[4], cy, cx))
    def fit(v):
        m = np.array([p[0] for p in v], float); x = np.array([p[1] for p in v], float)
        if len(set(m)) < 2: return None
        k, c = np.polyfit(m, x, 1); return k, c, float(np.max(np.abs(k * m + c - x)))
    fm, fp = fit(mer), fit(par)
    if fp and not fm and mer: k = -fp[0] * math.cos(math.radians(lat0)); fm = (k, mer[0][1] - k * mer[0][0], 0)
    if fm and not fp and par: k = -fm[0] / math.cos(math.radians(lat0)); fp = (k, par[0][1] - k * par[0][0], 0)
    return fm, fp, mer, par
def seg_d(p, a, b):
    ax, ay = a; bx, by = b; px, py = p; dx, dy = bx - ax, by - ay; L = dx * dx + dy * dy
    t = 0 if L == 0 else max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L)); return math.hypot(px - ax - t * dx, py - ay - t * dy)
def isolated(W):
    """Words that stand alone (a name on a chart), not part of a sentence."""
    out = []
    for k, w in enumerate(W):
        cy = w['y'] + w['h'] / 2
        if w['n'] > 4: continue
        nb = [v for v in W if v is not w and abs((v['y'] + v['h'] / 2) - cy) < 0.5 * w['h'] and -5 < max(v['x'], w['x']) - min(v['x'] + v['w'], w['x'] + w['w']) < 0.95 * w['h']]
        if any(v['n'] >= 3 for v in nb) or len(nb) >= 2: continue
        out.append((k, w))
    return out
def run(icao, page, show=True):
    osm = json.load(open('/tmp/cac/%s.osm.json' % icao))
    ways = [w for w in osm['ways'] if w['k'] in ('twy', 'tl', 'rwy') and len(w['c']) >= 4 and not w.get('area')]
    lat0 = sum(w['c'][1] for w in ways) / len(ways); lon0 = sum(w['c'][0] for w in ways) / len(ways)
    kx, ky = 111320 * math.cos(math.radians(lat0)), 110540
    P = lambda lon, lat: ((lon - lon0) * kx, (lat - lat0) * ky)
    segs = []
    for w in ways:
        q = [P(w['c'][i], w['c'][i + 1]) for i in range(0, len(w['c']), 2)]
        for a, b in zip(q, q[1:]): segs.append((a, b, w.get('ref') or '', w['k']))
    refs = set(s[2] for s in segs if s[2] and s[3] != 'rwy')
    if not os.path.exists('/tmp/cac/words%d.json' % page): WD.words(page)
    d = json.load(open('/tmp/cac/words%d.json' % page)); W = d['words']
    fm, fp, mer, par = graticule(page, lat0, lon0)
    out = []
    for k, w in isolated(W):
        cx, cy = w['x'] + w['w'] / 2, w['y'] + w['h'] / 2
        o = {'k': k, 'x': round(cx), 'y': round(cy), 'h': w['h'], 'n': w['n'], 't': w['t'], 'c': w['c'], 'lon': None, 'lat': None, 'name': '', 'd': None, 'near': '', 'nd': 0, 'rw': 0}
        if fm and fp:
            lon = -((cx - fm[1]) / fm[0]) / 60; lat = ((cy - fp[1]) / fp[0]) / 60
            p = P(lon, lat); near = sorted((seg_d(p, s[0], s[1]), s[2], s[3]) for s in segs)[:60]
            if not near or near[0][0] > 400: continue          # off the airfield: header, notes, tables
            t = w['t'] if w['c'] >= 35 else ''
            cand = [t] if t else []
            if len(t) >= 2: cand += [t[0] + ''.join(SWAP.get(ch, ch) for ch in t[1:]), t[0] + SWAP.get(t[1], t[1]) + t[2:], t[:-1] + SWAP.get(t[-1], t[-1])]
            hit = None
            for c in cand:
                dd = [n[0] for n in near if n[1] == c and n[2] != 'rwy']
                if c in refs and dd and dd[0] < 130: hit = (c, round(dd[0])); break
            nr = next((n for n in near if n[2] != 'rwy'), near[0])
            o.update(lon=round(lon, 6), lat=round(lat, 6), name=hit[0] if hit else '', d=hit[1] if hit else None, near=nr[1], nd=round(nr[0]), rw=round(min((n[0] for n in near if n[2] == 'rwy'), default=999)))
        out.append(o)
    json.dump({'icao': icao, 'page': page, 'rot': 0, 'grat': bool(fm and fp), 'fit': [fm, fp], 'labels': out, 'refs': sorted(refs)}, open('/tmp/cac/lab_%s_%d.json' % (icao, page), 'w'))
    if show: print(icao, page, 'graticule' if fm and fp else 'no graticule (names only, no positions)', 'meridians', len(mer), 'parallels', len(par), '| isolated words', len(out))
    return out
if __name__ == '__main__':
    run(sys.argv[1], int(sys.argv[2]))
