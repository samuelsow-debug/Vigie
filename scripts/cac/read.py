# Names every word from the letter shapes named by eye, then compares the names of each airport with those of its
# OpenStreetMap extract. Arguments: the tokens of the first sheet (one per shape, in the order of the sheet; _ = not a
# letter; a lower-case letter = running text, never part of a taxiway name), then for each airport read further
# extra_<ICAO>.json:tokens-file. With an ICAO as last argument, lists that airport's names with their positions
# (metres east / north of the given reference point) when the page has a graticule.
#   python3 read.py toks.txt [extra_CYUL.json:toks2.txt …] [CYUL 45.46784 -73.74229]
import sys, json, re, math, collections
d = json.load(open('/tmp/cac/clus.json')); name = {}
args = sys.argv[1:]; detail = None
if len(args) >= 3 and re.fullmatch('[A-Z0-9]{4}', args[-3]): detail = (args[-3], float(args[-2]), float(args[-1])); args = args[:-3]
for ci, t in zip(d['keep'], open(args[0]).read().split()): name[ci] = None if t == '_' else t
for extra in args[1:]:
    order, toks = extra.split(':')
    for ci, t in zip(json.load(open(order))['order'], open(toks).read().split()): name[ci] = None if t == '_' else t
DES = re.compile('[A-Z]{1,3}[0-9]{0,2}[A-Z]?')
# on the charts but not taxiways: hot spots, services, runway and approach categories, parts of coordinates
NOT = {'HS', 'GND', 'TWR', 'RWY', 'LDA', 'RVO', 'LVO', 'CAT', 'ATC', 'ATB', 'OF', 'TO', 'IS', 'I', 'II', 'III', 'IV', 'VI', 'VII', 'IX', 'PPR', 'PAD'}
per = collections.defaultdict(collections.Counter); pos = collections.defaultdict(list); unread = collections.Counter()
for icao, page, k, cl, t, c, lon, lat, near, nd in d['words']:
    if any(ci not in name for ci in cl): unread[icao] += 1; continue
    if any(name[ci] is None for ci in cl): continue
    s = ''.join(name[ci] for ci in cl)
    if not DES.fullmatch(s) or s in NOT or re.fullmatch('[NW][0-9]+', s): continue
    per[icao][s] += 1
    if lon is not None: pos[icao].append((s, lon, lat, near, nd))
for icao in sorted(per):
    osm = json.load(open('/tmp/cac/%s.osm.json' % icao))
    refs = set(w['ref'] for w in osm['ways'] if w['k'] in ('twy', 'tl') and w.get('ref'))
    names = per[icao]
    co = sorted(n for n in names if n not in refs); oo = sorted(r for r in refs if r not in names)
    print(icao, 'chart', len(names), 'map', len(refs), 'words not read', unread[icao], '| on the chart only:', ' '.join('%s:%d' % (n, names[n]) for n in co), '| on the map only:', ' '.join(oo))
if detail:
    icao, lat0, lon0 = detail; kx, ky = 111320 * math.cos(math.radians(lat0)), 110540
    print(' '.join('%s@%d,%d>%s:%d' % (s, round((lon - lon0) * kx), round((lat - lat0) * ky), near or '-', nd) for s, lon, lat, near, nd in pos[icao]))
