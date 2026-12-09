# Reads the lettering of one chart page: glyph-sized ink blobs are grouped into words and each word is read on its own.
# The taxi charts of the Canadian Airport Charts carry their taxiway names as drawn outlines, not as text, so the page is
# rendered (pdftoppm, 600 dpi) and read (tesseract). Working directory: /tmp/cac (cac.pdf = the publication).
import sys, subprocess, json, re, os, math
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
DPI = 600
PT = DPI / 72
def render(page):
    out = '/tmp/cac/r%d' % page
    if not os.path.exists(out + '.png'):
        subprocess.run(['pdftoppm', '-f', str(page), '-l', str(page), '-r', str(DPI), '-gray', '-png', '-singlefile', '/tmp/cac/cac.pdf', out], check=True)
    return np.array(Image.open(out + '.png').convert('L'))
def words(page):
    img = render(page); ink = img < 140
    lab, n = ndi.label(ink, structure=np.ones((3, 3)))
    sl = ndi.find_objects(lab); area = ndi.sum(ink, lab, index=np.arange(1, n + 1))
    G = []
    for i, s in enumerate(sl):
        h = s[0].stop - s[0].start; w = s[1].stop - s[1].start
        if not (2.1 * PT <= h <= 9.5 * PT): continue
        if w > 3.6 * h or w < 0.07 * h: continue
        fill = area[i] / (w * h)
        if fill < (0.12 if w <= 1.4 * h else 0.25): continue
        G.append([s[1].start, s[0].start, w, h, i + 1])
    G.sort(key=lambda g: (g[1] + g[3] / 2))
    par = list(range(len(G)))
    def find(a):
        while par[a] != a: par[a] = par[par[a]]; a = par[a]
        return a
    for a in range(len(G)):
        xa, ya, wa, ha, _ = G[a]
        for b in range(a + 1, len(G)):
            xb, yb, wb, hb, _ = G[b]
            if (yb + hb / 2) - (ya + ha / 2) > 0.4 * ha: break
            if abs(ha - hb) > 0.3 * max(ha, hb): continue
            gap = max(xa, xb) - min(xa + wa, xb + wb)
            if -3 <= gap <= 0.42 * max(ha, hb): par[find(a)] = find(b)
    groups = {}
    for a in range(len(G)): groups.setdefault(find(a), []).append(G[a])
    W = []
    for gs in groups.values():
        gs.sort(); x0 = min(g[0] for g in gs); y0 = min(g[1] for g in gs); x1 = max(g[0] + g[2] for g in gs); y1 = max(g[1] + g[3] for g in gs)
        if len(gs) > 6 or x1 - x0 > 5 * (y1 - y0): continue
        W.append({'x': x0, 'y': y0, 'w': x1 - x0, 'h': y1 - y0, 'n': len(gs), 'ids': [g[4] for g in gs]})
    lst1 = []; lst8 = []
    os.makedirs('/tmp/cac/w', exist_ok=True)
    for k, wd in enumerate(W):
        pad = 24; cw = wd['w'] + 2 * pad; ch = wd['h'] + 2 * pad
        sub = lab[wd['y']:wd['y'] + wd['h'], wd['x']:wd['x'] + wd['w']]
        m = np.isin(sub, wd['ids'])
        can = np.full((ch, cw), 255, np.uint8); can[pad:pad + wd['h'], pad:pad + wd['w']][m] = 0
        im = Image.fromarray(can); sc = 96.0 / wd['h']
        im = im.resize((max(8, int(cw * sc)), max(8, int(ch * sc))), Image.LANCZOS)
        fn = '/tmp/cac/w/%d_%d.png' % (page, k); im.save(fn)
        (lst1 if wd['n'] == 1 and wd['w'] <= 1.4 * wd['h'] else lst8).append((k, fn))
    wl = 'tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    for psm, lst in ((10, lst1), (8, lst8)):
        if not lst: continue
        open('/tmp/cac/list.txt', 'w').write('\n'.join(fn for _, fn in lst) + '\n')
        subprocess.run(['tesseract', '/tmp/cac/list.txt', '/tmp/cac/out', '--psm', str(psm), '-c', wl, 'tsv'], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        res = {}
        for ln in open('/tmp/cac/out.tsv').read().split('\n')[1:]:
            f = ln.split('\t')
            if len(f) < 12 or f[0] != '5': continue
            pg = int(f[1]); t, c = res.get(pg, ('', 100.0)); res[pg] = (t + f[11].strip(), min(c, float(f[10])))
        for j, (k, _) in enumerate(lst):
            t, c = res.get(j + 1, ('', 0.0)); W[k]['t'] = t; W[k]['c'] = round(c)
    for wd in W: wd.pop('ids', None); wd.setdefault('t', ''); wd.setdefault('c', 0)
    json.dump({'page': page, 'size': [int(img.shape[1]), int(img.shape[0])], 'words': W}, open('/tmp/cac/words%d.json' % page, 'w'))
    return img, W
if __name__ == '__main__':
    for p in sys.argv[1:]:
        img, W = words(int(p))
        good = [w for w in W if w['t'] and w['c'] >= 50]
        hs = sorted(round(w['h'] / PT, 1) for w in good)
        print(p, 'words', len(W), 'read', len(good), 'heights pt', hs[len(hs) // 10] if hs else 0, hs[len(hs) // 2] if hs else 0, hs[-len(hs) // 10] if hs else 0)
