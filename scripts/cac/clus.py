# Groups the letter shapes found in the isolated words of all pages read so far, so that each shape is named once, by
# eye, on a sheet (mont.png): tesseract alone confuses 5 and S, 1 and I, 0 and O on lettering this small.
#   python3 clus.py build [cells]     → /tmp/cac/mont.png, /tmp/cac/clus.json, and the order of the shapes on the sheet
#   python3 clus.py extra <ICAO>      → /tmp/cac/mont2.png: the shapes of that airport's words the first sheet lacks
import sys, json, glob, os, math, collections
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
HMIN, HMAX = 17, 62
def glyphs(page, k):
    im = np.array(Image.open('/tmp/cac/w/%d_%d.png' % (page, k)).convert('L')) < 128
    lab, n = ndi.label(im, structure=np.ones((3, 3))); out = []
    for i, s in enumerate(ndi.find_objects(lab)):
        h = s[0].stop - s[0].start; w = s[1].stop - s[1].start
        if h < 60: continue
        g = (lab[s] == i + 1).astype(np.uint8) * 255
        v = np.array(Image.fromarray(g).resize((32, 32), Image.BILINEAR), float) / 255
        out.append((s[1].start, w / h, ndi.gaussian_filter(v, 1.0), g))
    out.sort(key=lambda t: t[0]); return out
def load():
    items = []
    for fn in sorted(glob.glob('/tmp/cac/lab_*.json')):
        d = json.load(open(fn))
        for o in d['labels']:
            if not (HMIN <= o['h'] <= HMAX): continue
            gs = glyphs(d['page'], o['k'])
            if not gs or len(gs) > 4: continue
            items.append((d['icao'], d['page'], o, gs))
    return items
def cluster(items):
    C = []
    for it in items:
        o = it[2]; ids = []
        for gi, (x, a, v, g) in enumerate(it[3]):
            best = None
            for ci, c in enumerate(C):
                if abs(c['a'] - a) > 0.09: continue
                dd = float(np.mean(np.abs(c['v'] - v)))
                if best is None or dd < best[0]: best = (dd, ci)
            if best and best[0] < 0.07:
                c = C[best[1]]; c['v'] = (c['v'] * c['n'] + v) / (c['n'] + 1); c['a'] = (c['a'] * c['n'] + a) / (c['n'] + 1); c['n'] += 1; ci = best[1]
            else:
                C.append({'a': a, 'v': v, 'n': 1, 'g': g, 'votes': collections.Counter()}); ci = len(C) - 1
            ids.append(ci)
            if o['c'] >= 60 and len(o['t']) == len(it[3]): C[ci]['votes'][o['t'][gi]] += 1
        it[2]['cl'] = ids
    return C
def sheet(C, order, path, cols=16, cw=44, ch=40):
    rows = (len(order) + cols - 1) // cols
    M = Image.new('1', (cols * cw, max(1, rows) * ch), 1)
    for j, ci in enumerate(order):
        g = Image.fromarray(255 - C[ci]['g']).convert('L'); sc = 30.0 / g.size[1]
        g = g.resize((max(2, min(cw - 2, int(g.size[0] * sc))), 30), Image.LANCZOS).point(lambda p: 255 if p > 128 else 0).convert('1')
        M.paste(g, ((j % cols) * cw + (cw - g.size[0]) // 2, (j // cols) * ch + 5))
    M.save(path, optimize=True); return M
if __name__ == '__main__':
    items = load(); C = cluster(items)
    if sys.argv[1] == 'build':
        order = sorted(range(len(C)), key=lambda i: -C[i]['n'])
        keep = [i for i in order if C[i]['n'] >= 2][:int(sys.argv[2]) if len(sys.argv) > 2 else 208]
        print('words', len(items), 'shapes', sum(len(i[3]) for i in items), 'groups', len(C), 'with 2+', sum(1 for c in C if c['n'] >= 2), 'on the sheet', len(keep))
        M = sheet(C, keep, '/tmp/cac/mont.png')
        json.dump({'keep': keep, 'words': [[it[0], it[1], it[2]['k'], it[2]['cl'], it[2]['t'], it[2]['c'], it[2]['lon'], it[2]['lat'], it[2]['near'], it[2]['nd']] for it in items]}, open('/tmp/cac/clus.json', 'w'))
        print('sheet', M.size, os.path.getsize('/tmp/cac/mont.png'), 'bytes')
    else:
        icao = sys.argv[2]; have = set(json.load(open('/tmp/cac/clus.json'))['keep']); order = []
        for it in items:
            if it[0] != icao: continue
            for ci in it[2]['cl']:
                if ci not in have and ci not in order: order.append(ci)
        M = sheet(C, order, '/tmp/cac/mont2.png')
        json.dump({'icao': icao, 'order': order}, open('/tmp/cac/extra_%s.json' % icao, 'w'))
        print(icao, 'more shapes', len(order), 'sheet', M.size, os.path.getsize('/tmp/cac/mont2.png'), 'bytes')
