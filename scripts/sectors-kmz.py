# NAV CANADA "Master Sector Description" KMZ → compact 2D sector data for Vigie (1.41).
# Keeps, per FIR (ACC): the specialties (2D outline) and their sectors with each altitude band's 2D footprint,
# sector frequencies and effective date. Drops every 3D layer (extruded walls), MVA, agreements and delegated airspace.
# CZVR's "2d" sectors are drawn as solids (floor, ceiling and walls): their footprint is the floor face.
# The data is NAV CANADA internal: the plain output stays outside the repository; seal it with
#   VIGIE_DATA_KEY=… node scripts/data-crypt.mjs seal /tmp/sectors.json data/sectors.sealed.json
# Usage: python3 -I scripts/sectors-kmz.py MASTER_SECTOR_DESCRIPTION.kmz /tmp/sectors.json [/tmp/sectors-2d.kml]
# Needs shapely (pip install shapely).
import json, re, sys, zipfile, xml.etree.ElementTree as ET
from shapely.geometry import Polygon, MultiPolygon, mapping
from shapely.ops import unary_union

NS = '{http://www.opengis.net/kml/2.2}'
src, out = sys.argv[1], sys.argv[2]
kml_out = sys.argv[3] if len(sys.argv) > 3 else None
with zipfile.ZipFile(src) as z:
    name = next(n for n in z.namelist() if n.lower().endswith('.kml'))
    root = ET.fromstring(z.read(name))

def tag(e): return e.tag.replace(NS, '')
def txt(e, k): return (e.findtext(NS + k) or '').strip()

# ---- styles: id → (fill, line) as #rrggbb
def kml_color(c):
    c = (c or '').strip()
    if len(c) != 8: return None
    return '#' + c[6:8] + c[4:6] + c[2:4]
styles, maps = {}, {}
for st in root.iter(NS + 'Style'):
    sid = st.get('id')
    if not sid: continue
    poly = st.find(NS + 'PolyStyle'); line = st.find(NS + 'LineStyle')
    styles[sid] = (kml_color(poly.findtext(NS + 'color')) if poly is not None else None, kml_color(line.findtext(NS + 'color')) if line is not None else None)
for sm in root.iter(NS + 'StyleMap'):
    for pair in sm.findall(NS + 'Pair'):
        if pair.findtext(NS + 'key') == 'normal': maps[sm.get('id')] = (pair.findtext(NS + 'styleUrl') or '').lstrip('#')
def style_of(pm):
    u = (pm.findtext(NS + 'styleUrl') or '').lstrip('#')
    u = maps.get(u, u)
    return styles.get(u, (None, None))

# ---- geometry: the horizontal footprint of a placemark (floor face of a solid; plain polygons as they are)
def rings_of(poly):
    outs = []
    for b in ('outerBoundaryIs', 'innerBoundaryIs'):
        for r in poly.findall(NS + b):
            c = r.find('.//' + NS + 'coordinates')
            pts = []
            for tok in (c.text or '').split():
                p = tok.split(',')
                pts.append((float(p[0]), float(p[1]), float(p[2]) if len(p) > 2 else 0.0))
            outs.append((b, pts))
    return outs
def footprint(pm):
    faces = {}
    for poly in pm.iter(NS + 'Polygon'):
        rs = rings_of(poly)
        alts = {round(a, 1) for _, pts in rs for (_, _, a) in pts}
        if len(alts) != 1: continue  # a wall
        outer = [(x, y) for b, pts in rs if b == 'outerBoundaryIs' for (x, y, _) in pts]
        holes = [[(x, y) for (x, y, _) in pts] for b, pts in rs if b == 'innerBoundaryIs']
        if len(outer) < 4: continue
        g = Polygon(outer, holes).buffer(0)
        if not g.is_empty: faces.setdefault(alts.pop(), []).append(g)
    if not faces: return None
    return unary_union(faces[min(faces)])  # the floor face(s)

def to_polys(g, nd=5):
    """shapely → [[ring, …], …] with [lon, lat] rounded; rings closed."""
    if g is None or g.is_empty: return []
    parts = list(g.geoms) if isinstance(g, MultiPolygon) else [g] if isinstance(g, Polygon) else [x for x in getattr(g, 'geoms', []) if isinstance(x, Polygon)]
    out = []
    for p in parts:
        if p.area < 1e-9: continue
        rings = [p.exterior] + list(p.interiors)
        out.append([[[round(x, nd), round(y, nd)] for (x, y) in r.coords] for r in rings])
    return out

# ---- sector folder text: effective date and frequencies
def sector_info(desc):
    eff = re.search(r'EFFECTIVE(?:\s+DATE)?\s*:\s*([^\n]+)', desc or '', re.I)
    freq = []
    m = re.search(r'FREQUENC(?:Y|IES)\s*:\s*\n(.*)', desc or '', re.S | re.I)
    if m:
        for line in m.group(1).splitlines():
            line = line.strip()
            if line.startswith('-'): freq.append(line.lstrip('- ').strip())
            elif line and freq: break
    return (eff.group(1).strip() if eff else None), freq

BAND = re.compile(r'(\d{5})\s*-\s*(\d{5})')
def band_of(s):
    m = BAND.search(s or '')
    return (m.group(0).replace(' ', ''), int(m.group(1)), int(m.group(2))) if m else (None, None, None)
def norm_spec(s): return re.sub(r'(\s+SPECIALTY)+$', '', s.strip(), flags=re.I).strip()
def split_code(s):
    m = re.match(r'^([A-Z0-9]{2})\s+(.+)$', s.strip())
    return (m.group(1), m.group(2).strip()) if m else (None, s.strip())

# ---- walk
firs = {}
def walk(e, path, descs):
    for c in e:
        t = tag(c)
        if t in ('Document', 'Folder'):
            walk(c, path + [txt(c, 'name')], descs + [c.findtext(NS + 'description') or ''])
        elif t == 'Placemark':
            yield_pm(path, descs, c)
def yield_pm(path, descs, pm):
    if len(path) < 2: return
    doc = path[1]; fir = doc[:4].upper()
    rel = [(p, d) for p, d in zip(path[2:], descs[2:]) if p.upper() != 'SECTORIZATION']
    if not rel: return
    top = rel[0][0].upper()
    if re.search(r'3D', ' '.join(p for p, _ in rel), re.I): return
    F = firs.setdefault(fir, {'id': fir, 'doc': re.sub(r'^\w{4}\s*-\s*', '', doc), 'specs': {}})
    fill, line = style_of(pm)
    g = footprint(pm)
    if g is None: return
    if top == 'SPECIALTIES' and len(rel) >= 2:
        S = F['specs'].setdefault(norm_spec(rel[1][0]), {'name': norm_spec(rel[1][0]), 'color': None, 'area': [], 'sectors': {}})
        S['area'].append(g); S['color'] = S['color'] or line or fill
    elif top == 'SECTORS 2D' and len(rel) >= 3:
        S = F['specs'].setdefault(norm_spec(rel[1][0]), {'name': norm_spec(rel[1][0]), 'color': None, 'area': [], 'sectors': {}})
        sec_name, sec_desc = rel[2]
        band, lo, hi = band_of(rel[3][0]) if len(rel) >= 4 else (None, None, None)
        if band is None:  # band written in the sector folder name ("COMOX MTCU 09001-22999") or nowhere
            band, lo, hi = band_of(sec_name)
            if band: sec_name = BAND.sub('', sec_name).strip()
        code, nm = split_code(sec_name)
        eff, freq = sector_info(sec_desc)
        key = f'{code or ""}|{nm}'
        X = S['sectors'].setdefault(key, {'code': code, 'name': nm, 'effective': eff, 'freq': freq, 'color': fill or line, 'layers': {}})
        if freq and not X['freq']: X['freq'] = freq
        L = X['layers'].setdefault(band or '?', {'band': band, 'lo': lo, 'hi': hi, 'g': []})
        L['g'].append(g)
walk(root, [], [])

# ---- assemble
title = txt(next(iter(root)), 'name') if len(root) else ''
vol = ((next(iter(root)).findtext(NS + 'description') or '').strip().splitlines() or [''])[0]
result = {'title': title, 'volume': vol, 'firs': []}
for fir in sorted(firs):
    F = firs[fir]
    specs = []
    all_areas = []
    for S in F['specs'].values():
        area = unary_union(S['area']) if S['area'] else unary_union([unary_union(L['g']) for X in S['sectors'].values() for L in X['layers'].values()])
        all_areas.append(area)
        secs = []
        for X in S['sectors'].values():
            layers = []
            for L in sorted(X['layers'].values(), key=lambda L: (L['lo'] if L['lo'] is not None else -1, L['hi'] or 0)):
                layers.append({'band': L['band'], 'lo': L['lo'], 'hi': L['hi'], 'polys': to_polys(unary_union(L['g']))})
            secs.append({'code': X['code'], 'name': X['name'], 'effective': X['effective'], 'freq': X['freq'], 'layers': layers})
        secs.sort(key=lambda s: ((s['code'] or 'ZZ'), s['name']))
        specs.append({'name': S['name'], 'area': to_polys(area), 'sectors': secs})
    specs.sort(key=lambda s: s['name'])
    outline = unary_union([a.buffer(0.0005) for a in all_areas]).buffer(-0.0005)
    result['firs'].append({'id': fir, 'doc': F['doc'], 'outline': to_polys(outline.simplify(0.0002)), 'specialties': specs})

with open(out, 'w') as f: json.dump(result, f, separators=(',', ':'))

# ---- optional clean 2D KML: FIR → (outline, Specialties, Sectors → sector → band)
if kml_out:
    from xml.sax.saxutils import escape as esc
    def kc(hex_, a='ff'):
        h = (hex_ or '#888888').lstrip('#'); return a + h[4:6] + h[2:4] + h[0:2]
    def coords(r): return ' '.join(f'{x},{y}' for x, y in r)
    def geom(polys):
        parts = []
        for p in polys:
            inner = ''.join(f'<innerBoundaryIs><LinearRing><coordinates>{coords(r)}</coordinates></LinearRing></innerBoundaryIs>' for r in p[1:])
            parts.append(f'<Polygon><tessellate>1</tessellate><outerBoundaryIs><LinearRing><coordinates>{coords(p[0])}</coordinates></LinearRing></outerBoundaryIs>{inner}</Polygon>')
        return f'<MultiGeometry>{"".join(parts)}</MultiGeometry>'
    def pm(name, polys, color, desc=''):
        return (f'<Placemark><name>{esc(name)}</name>{f"<description>{esc(desc)}</description>" if desc else ""}'
                f'<Style><LineStyle><color>{kc(color)}</color><width>1.5</width></LineStyle><PolyStyle><color>{kc(color, "33")}</color></PolyStyle></Style>{geom(polys)}</Placemark>')
    out_k = ['<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>',
             f'<name>{esc(title)} — 2D sectors and specialties by FIR</name><description>{esc(vol)}. 2D layers only (3D, MVA, agreements and delegated airspace removed).</description>']
    PAL = ['#2563eb', '#dc2626', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4b5563']
    for F in result['firs']:
        for i, S in enumerate(F['specialties']): S['color'] = PAL[i % len(PAL)]
        out_k.append(f'<Folder><name>{F["id"]}</name><description>{esc(F["doc"])}</description>')
        out_k.append(pm(f'{F["id"]} — all specialties (outline)', F['outline'], '#ffffff'))
        out_k.append('<Folder><name>Specialties</name>')
        for S in F['specialties']: out_k.append(pm(S['name'], S['area'], S['color']))
        out_k.append('</Folder><Folder><name>Sectors</name>')
        for S in F['specialties']:
            if not S['sectors']: continue
            out_k.append(f'<Folder><name>{esc(S["name"])}</name>')
            for X in S['sectors']:
                label = f'{X["code"]} {X["name"]}' if X['code'] else X['name']
                info = '\n'.join(filter(None, [f'Effective: {X["effective"]}' if X['effective'] else '', 'Frequencies: ' + ', '.join(X['freq']) if X['freq'] else '']))
                out_k.append(f'<Folder><name>{esc(label)}</name>')
                for L in X['layers']:
                    out_k.append(pm(f'{label} {L["band"] or "(band not given)"}', L['polys'], S['color'], info))
                out_k.append('</Folder>')
            out_k.append('</Folder>')
        out_k.append('</Folder></Folder>')
    out_k.append('</Document></kml>')
    with open(kml_out, 'w') as f: f.write(''.join(out_k))

# summary (names only)
for F in result['firs']:
    n_sec = sum(len(S['sectors']) for S in F['specialties']); n_lay = sum(len(X['layers']) for S in F['specialties'] for X in S['sectors'])
    print(F['id'], len(F['specialties']), 'specialties', n_sec, 'sectors', n_lay, 'bands', 'outline parts', len(F['outline']))
