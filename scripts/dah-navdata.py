# Extracts Part 2 of the Designated Airspace Handbook (navaid and intersection/fix coordinates used to designate the
# low-level airways and fixed RNAV routes) into the plain JSON that scripts/data-crypt.mjs seals as
# data/navdah.sealed.json. Run it on each new DAH issue (every 56 days):
#
#   python3 -m pip install pypdf
#   curl -o /tmp/dah.pdf https://www.navcanada.ca/en/dahYYYYMMDD.pdf
#   python3 -I scripts/dah-navdata.py /tmp/dah.pdf /tmp/navdah.json 325 2026-12-24 2027-02-18
#   VIGIE_DATA_KEY=… node scripts/data-crypt.mjs seal /tmp/navdah.json data/navdah.sealed.json
#
# Keep the plain JSON out of the repository (/tmp only). The script refuses to write if any coordinate on those
# pages was not read, or if a fix name is not a five-letter name.
import json, re, sys

pdf, out, issue, effective, nxt = sys.argv[1:6]
import pypdf  # noqa: E402

lines = []
for page in pypdf.PdfReader(pdf).pages:
    lines += (page.extract_text() or '').split('\n')

def find(prefix, after=0):
    return next(i for i, l in enumerate(lines) if i > after and l.startswith(prefix))

i21 = find('2.1 NAVIGATION AID COORDINATES')
i22 = find('2.2 INTERSECTION/FIX COORDINATES', i21)
i3 = find('3. DESIGNATION OF CLASS', i22)
C = r"N(\d\d)°(\d\d)'([\d.]+)\" W(\d{3})°(\d\d)'([\d.]+)\""
entry = re.compile(r"([A-ZÀ-Ý][\wÀ-ÿ.'\- ]*?), ([A-Z]{2}),? ?([A-Z/]*)\s*\.*\s*" + C)
coord = re.compile(C)

def dec(d, m, s):
    return round(int(d) + int(m) / 60 + float(s) / 3600, 6)

def grab(part):
    got, missed = [], []
    for l in part:
        found = list(entry.finditer(l))
        if len(found) != len(coord.findall(l)):
            missed.append(l)
        for m in found:
            g = m.groups()
            got.append([g[0].strip(), g[1], g[2], dec(*g[3:6]), -dec(*g[6:9])])
    return got, missed

nav, m1 = grab(lines[i21:i22])
fix, m2 = grab(lines[i22:i3])
bad = [f[0] for f in fix if not re.fullmatch(r'[A-Za-z]{5}', f[0])]
if m1 or m2 or bad:
    sys.exit(f'not written: {len(m1) + len(m2)} lines with an unread coordinate, odd fix names {bad[:10]}')
json.dump({'issue': int(issue), 'effective': effective, 'next': nxt,
           'navaids': [[n[0], n[1], n[2], n[3], n[4]] for n in nav],
           'fixes': [[f[0].upper(), f[1], f[3], f[4]] for f in fix]},
          open(out, 'w'), separators=(',', ':'), ensure_ascii=False)
print(f'{out}: {len(nav)} navaids, {len(fix)} fixes (issue {issue}, {effective} to {nxt})')
