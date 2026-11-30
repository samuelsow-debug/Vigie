// Map imports: finding KML inside KMZ/ZIP archives (any depth) and grouping content by Canadian FIR.
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { canadianFirs, extractKml, firAt, firFromName, repPoint } from '../src/kml';

const kml = (name: string) => `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${name}</name></Document></kml>`;

describe('Extracting KML from what the user adds', () => {
  it('reads a plain .kml', async () => {
    const r = await extractKml('sectors.kml', new TextEncoder().encode(kml('a')));
    expect(r.parts.map(p => p.path)).toEqual(['sectors.kml']);
    expect(r.parts[0].text).toContain('<kml');
  });
  it('reads every KML in a KMZ that holds several', async () => {
    const z = new JSZip(); z.file('doc.kml', kml('d')); z.file('layers/low.kml', kml('l'));
    const r = await extractKml('czyz.kmz', await z.generateAsync({ type: 'uint8array' }));
    expect(r.parts.map(p => p.path)).toEqual(['czyz.kmz › doc.kml', 'czyz.kmz › layers/low.kml']);
  });
  it('a single-KML KMZ keeps the file name', async () => {
    const z = new JSZip(); z.file('doc.kml', kml('d'));
    const r = await extractKml('fir.kmz', await z.generateAsync({ type: 'uint8array' }));
    expect(r.parts.map(p => p.path)).toEqual(['fir.kmz']);
  });
  it('walks a ZIP with folders, nested KMZ and nested ZIP; ignores macOS junk and other files', async () => {
    const kmz = new JSZip(); kmz.file('doc.kml', kml('n')); kmz.file('extra.kml', kml('e'));
    const inner = new JSZip(); inner.file('deep/x.kml', kml('x'));
    const z = new JSZip();
    z.file('CZUL/sectors.kml', kml('s'));
    z.file('CZUL/high.kmz', await kmz.generateAsync({ type: 'uint8array' }));
    z.file('more.zip', await inner.generateAsync({ type: 'uint8array' }));
    z.file('__MACOSX/CZUL/._sectors.kml', 'junk');
    z.file('readme.txt', 'hello');
    const r = await extractKml('package.zip', await z.generateAsync({ type: 'uint8array' }));
    expect(r.parts.map(p => p.path)).toEqual([
      'package.zip › CZUL/high.kmz › doc.kml', 'package.zip › CZUL/high.kmz › extra.kml',
      'package.zip › CZUL/sectors.kml', 'package.zip › more.zip › deep/x.kml',
    ]);
    expect(r.skipped).toEqual([]);
  });
  it('recognises an archive or a KML by content when the extension is missing or wrong', async () => {
    const z = new JSZip(); z.file('a.kml', kml('a'));
    expect((await extractKml('download', await z.generateAsync({ type: 'uint8array' }))).parts).toHaveLength(1);
    expect((await extractKml('export.xml', new TextEncoder().encode(kml('b')))).parts).toHaveLength(1);
  });
  it('reports what it could not use', async () => {
    expect((await extractKml('notes.txt', new TextEncoder().encode('hello'))).skipped).toEqual(['notes.txt (not KML, KMZ or ZIP)']);
    const z = new JSZip(); z.file('a.txt', 'x');
    expect((await extractKml('empty.zip', await z.generateAsync({ type: 'uint8array' }))).skipped).toEqual(['empty.zip (no KML inside)']);
  });
});

describe('Grouping by FIR', () => {
  it('reads FIR codes anywhere and city names only in file/folder names', () => {
    expect(firFromName('CZYZ_sectors.kml', false)).toBe('CZYZ');
    expect(firFromName('Toronto FIR', true)).toBe('CZYZ');
    expect(firFromName('Toronto Pearson', false)).toBeNull();
    expect(firFromName('Montréal – secteurs', true)).toBe('CZUL');
    expect(firFromName('Gander oceanic', true)).toBe('CZQX');
    expect(firFromName('XCZYZX', false)).toBeNull();
  });
  const fc = { features: [
    { properties: { IDENT: 'CZUL', NAME: 'MONTREAL FIR', TYPE_CODE: 'FIR' }, geometry: { type: 'Polygon', coordinates: [[[-79, 44], [-60, 44], [-60, 60], [-79, 60], [-79, 44]]] } },
    { properties: { IDENT: 'CZYZ', NAME: 'TORONTO FIR', TYPE_CODE: 'FIR' }, geometry: { type: 'Polygon', coordinates: [[[-95, 41], [-79, 41], [-79, 52], [-95, 52], [-95, 41]]] } },
    { properties: { IDENT: 'CZUL', NAME: 'MONTREAL CTA', TYPE_CODE: 'CTA' }, geometry: { type: 'Polygon', coordinates: [[[-180, -90], [180, -90], [180, 90], [-180, 90], [-180, -90]]] } },
  ] };
  it('uses only FIR polygons from the FAA boundary data', () => {
    const firs = canadianFirs(fc);
    expect(firs.map(f => f.code).sort()).toEqual(['CZUL', 'CZYZ']);
    expect(firAt([-73.7, 45.5], firs)).toBe('CZUL');   // Montréal
    expect(firAt([-79.6, 43.7], firs)).toBe('CZYZ');   // Toronto
    expect(firAt([-123.2, 49.2], firs)).toBeNull();    // outside both
  });
  it('picks a representative point for lines and polygons', () => {
    expect(repPoint({ type: 'LineString', coordinates: [[-80, 45], [-78, 47]] })).toEqual([-79, 46]);
    expect(repPoint({ type: 'Point', coordinates: [-75, 45] })).toEqual([-75, 45]);
  });
});
