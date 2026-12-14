'use strict';
/* ---------- ZIP ---------- */
const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = b => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
const utf8 = t => new TextEncoder().encode(t);

// Ohne Kompression schreiben (JPEG ist schon komprimiert)
function zipBlob(files, type = 'application/zip') {
  const parts = [], central = [];
  let offset = 0;
  const num = (...fields) => new Uint8Array(fields.flatMap(([v, len]) => Array.from({ length: len }, (_, i) => (v >>> (8 * i)) & 255)));
  for (const [name, data] of files) {
    const n = utf8(name), crc = crc32(data), size = data.length;
    const common = [[20, 2], [0x800, 2], [0, 2], [0, 2], [33, 2], [crc, 4], [size, 4], [size, 4], [n.length, 2], [0, 2]];
    parts.push(num([0x04034b50, 4], ...common), n, data);
    central.push(num([0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]), n);
    offset += 30 + n.length + size;
  }
  const size = central.reduce((s, p) => s + p.length, 0);
  return new Blob([...parts, ...central, num([0x06054b50, 4], [0, 4], [files.length, 2], [files.length, 2], [size, 4], [offset, 4], [0, 2])], { type });
}

// Liefert Map Name -> Funktion, die den Inhalt entpackt
async function unzip(file) {
  const b = new Uint8Array(await file.arrayBuffer()), v = new DataView(b.buffer);
  let end = b.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error(`„${file.name}“ ist keine gültige Datei.`);
  const out = new Map();
  let p = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), len = v.getUint16(p + 28, true);
    const local = v.getUint32(p + 42, true), name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + len));
    out.set(name, async () => {
      const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const raw = b.subarray(start, start + size);
      if (method === 0) return raw;
      if (method !== 8) throw new Error('Unbekannte Komprimierung in ' + file.name);
      return new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    });
    p += 46 + len + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}

/* ---------- XLSX schreiben ---------- */
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const colName = i => (i >= 26 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + i % 26);
const xml = t => String(t).replace(/[^\t\n\r\x20-퟿-�\u{10000}-\u{10FFFF}]/gu, '')
  .replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function xlsxBlob(rows, widths) {
  const NS = 'http://schemas.openxmlformats.org/', M = NS + 'spreadsheetml/2006/main', R = NS + 'officeDocument/2006/relationships';
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const cell = (t, r, c) => t === '' ? '' : `<c r="${colName(c)}${r + 1}" t="inlineStr" s="${r ? 1 : 2}"><is><t xml:space="preserve">${xml(t)}</t></is></c>`;
  const last = Math.max(2000, rows.length + 500);
  const list = (col, values) => `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${col}2:${col}${last}"><formula1>"${values}"</formula1></dataValidation>`;
  const sheet = `${head}<worksheet xmlns="${M}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>` +
    `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" style="1" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((t, c) => cell(t, r, c)).join('')}</row>`).join('')}</sheetData>` +
    `<dataValidations count="2">${list('B', Object.keys(LEVELS).join(','))}${list('C', 'Freitext,Auswahl,Reihenfolge,Lückentext,Lückenwahl,Zuordnen,Zuordnen fest')}</dataValidations></worksheet>`;
  const styles = `${head}<styleSheet xmlns="${M}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders>' +
    '<cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/>' +
    '<xf xfId="0" numFmtId="49" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
    '<xf xfId="0" numFmtId="49" fontId="1" applyNumberFormat="1" applyFont="1"/></cellXfs></styleSheet>';
  const type = (part, t) => `<Override PartName="/xl/${part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${t}+xml"/>`;
  const rel = (id, t, target) => `<Relationship Id="${id}" Type="${R}/${t}" Target="${target}"/>`;
  const rels = x => `${head}<Relationships xmlns="${NS}package/2006/relationships">${x}</Relationships>`;
  return zipBlob([
    ['[Content_Types].xml', `${head}<Types xmlns="${NS}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${type('workbook.xml', 'sheet.main')}${type('worksheets/sheet1.xml', 'worksheet')}${type('styles.xml', 'styles')}</Types>`],
    ['_rels/.rels', rels(rel('rId1', 'officeDocument', 'xl/workbook.xml'))],
    ['xl/workbook.xml', `${head}<workbook xmlns="${M}" xmlns:r="${R}"><sheets><sheet name="Karten" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', rels(rel('rId1', 'worksheet', 'worksheets/sheet1.xml') + rel('rId2', 'styles', 'styles.xml'))],
    ['xl/styles.xml', styles],
    ['xl/worksheets/sheet1.xml', sheet]
  ].map(([n, t]) => [n, utf8(t)]), XLSX_TYPE);
}

/* ---------- XLSX lesen ---------- */
async function readXlsx(file) {
  const zip = await unzip(file);
  const doc = async name => zip.has(name) ? new DOMParser().parseFromString(new TextDecoder().decode(await zip.get(name)()), 'application/xml') : null;
  const all = (node, tag) => [...node.getElementsByTagNameNS('*', tag)];
  const unescape = t => t.replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\r\n?/g, '\n');
  const text = node => unescape(all(node, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join(''));
  const sst = await doc('xl/sharedStrings.xml');
  const shared = sst ? all(sst, 'si').map(text) : [];
  const sheets = [...zip.keys()].filter(n => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
  for (const name of sheets) {
    const rows = [];
    for (const row of all(await doc(name), 'row')) {
      const cells = [];
      for (const c of all(row, 'c')) {
        const letters = (c.getAttribute('r') || '').replace(/\d/g, '');
        const col = letters ? [...letters].reduce((s, ch) => s * 26 + ch.charCodeAt(0) - 64, 0) - 1 : cells.length;
        const t = c.getAttribute('t'), v = all(c, 'v')[0]?.textContent ?? '';
        cells[col] = t === 's' ? shared[Number(v)] || '' : t === 'inlineStr' ? text(c) : t === 'str' ? unescape(v)
          : v === '' || t === 'b' || t === 'e' ? v : String(Number(Number(v).toPrecision(15))).replace('.', ',');   // Zahlen mit Komma
      }
      rows[(Number(row.getAttribute('r')) || rows.length + 1) - 1] = Array.from(cells, x => x || '');
    }
    const table = Array.from(rows, r => r || []);
    const head = (table[0] || []).map(h => h.trim().toLowerCase());
    if (head.some(h => h.startsWith('kategorie')) && head.includes('frage')) return table;
  }
  throw new Error('Kein Blatt mit den Spalten „Kategorie“ und „Frage“ gefunden.');
}

/* ---------- Export ---------- */
const TYPE_NAMES = c => c.type === 'gap' ? (c.mode === 'type' ? 'Lückentext' : 'Lückenwahl')
  : { free: 'Freitext', choice: 'Auswahl', order: 'Reihenfolge', match: c.fixed ? 'Zuordnen fest' : 'Zuordnen' }[c.type];
const answersOf = c => c.type === 'free' ? [c.answer]
  : c.type === 'choice' ? c.options.map(o => (o.ok ? '*' : '') + o.text)
  : c.type === 'order' ? c.items
  : c.type === 'match' ? c.pairs.map(p => p.join(' = '))
  : c.mode === 'type' ? [] : c.extra || [];
const bytesOf = data => Uint8Array.from(atob(data.split(',')[1]), ch => ch.charCodeAt(0));
function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function exportExcel() {
  const list = cards('', true).slice().sort((a, b) => catName(a.cat).localeCompare(catName(b.cat), 'de'));
  const images = [], found = new Set(), missing = [];
  for (const id of usedImages()) {
    const data = await imgGet(id);
    if (isImage(data)) { images.push([id + '.jpg', bytesOf(data)]); found.add(id); } else missing.push(id);
  }
  const n = Math.max(12, ...list.map(c => answersOf(c).length));
  const rows = [['Kategorie', 'Niveau', 'Typ', 'Frage', ...Array.from({ length: n }, (_, i) => `Antwort ${i + 1}`), 'Bild', 'ID']];
  for (const c of list) {
    const a = answersOf(c);
    rows.push([catName(c.cat), levelOf(c), TYPE_NAMES(c), c.question, ...Array.from({ length: n }, (_, i) => String(a[i] ?? '')),
      IMG_ID.test(c.img || '') ? c.img + '.jpg' : '', c.id]);
  }
  const date = dayKey().replace(/-/g, '.');
  download(xlsxBlob(rows, [20, 9, 14, 50, ...Array(n).fill(18), 22, 20]), `Karten_${date}.xlsx`);
  if (images.length) setTimeout(() => download(zipBlob(images), `Bilder_${date}.zip`), 600);
  return `${list.length} Karten, ${images.length} Bilder exportiert.` +
    (missing.length ? ` ${missing.length} Bilder fehlen auf diesem Gerät, bitte erst synchronisieren.` : '');
}

/* ---------- Import ---------- */
const baseName = n => n.split(/[\\/]/).pop().trim().toLowerCase();

// Ordnet jedem Dateinamen aus der Spalte „Bild“ eine Bild-ID zu
async function loadImages(good, zipFile) {
  const zip = new Map();
  if (zipFile) for (const [name, get] of await unzip(zipFile)) if (!name.endsWith('/')) zip.set(baseName(name), get);
  const ids = new Map(), missing = [];
  for (const name of new Set(good.map(g => g.img).filter(Boolean))) {
    const key = baseName(name), stem = key.replace(/\.[a-z0-9]+$/, '');
    const stored = IMG_ID.test(stem) ? await imgGet(stem) : null;
    try {
      if (!zip.has(key)) {
        if (stored) ids.set(name, stem); else missing.push(name);
        continue;
      }
      const bytes = await zip.get(key)();
      if (stored && bytesOf(stored).join() === bytes.join()) { ids.set(name, stem); continue; }
      // neu oder ausgetauscht: neue ID, damit der Sync das Bild überträgt
      let data;
      if (IMG_ID.test(stem) && !stored && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.length < 670000) {
        let s = ''; bytes.forEach(x => s += String.fromCharCode(x));
        data = 'data:image/jpeg;base64,' + btoa(s);
        await imgPut(stem, data); ids.set(name, stem);
      } else {
        data = await shrink(new Blob([bytes]));
        const id = uid();
        await imgPut(id, data); ids.set(name, id);
      }
    } catch (e) { missing.push(name); }
  }
  return { ids, missing };
}

function excelBox() {
  const out = el('div');
  const note = t => el('div', { className: 'small', textContent: t });
  const file = el('input', { type: 'file', multiple: true, accept: '.xlsx,.zip' });
  file.onchange = async () => {
    try {
      const files = [...file.files];
      const sheet = files.find(f => /\.xlsx$/i.test(f.name)), zip = files.find(f => /\.zip$/i.test(f.name));
      if (!sheet) throw new Error('Bitte die Karten-Datei (.xlsx) mit auswählen.');
      const { good, bad } = readRows(await readXlsx(sheet));
      out.replaceChildren(el('p', { textContent: `${good.length} Karten bereit, ${bad.length} fehlerhafte Zeilen` }),
        ...bad.slice(0, 15).map(note));
      if (!good.length) return;
      out.append(btn(`${good.length} Karten importieren`, async e => {
        e.target.disabled = true;
        try {
          const img = await loadImages(good, zip);
          const r = applyImport(good.map(g => g.img && img.ids.has(g.img) ? { ...g, card: { ...g.card, img: img.ids.get(g.img) } } : g));
          out.replaceChildren(el('p', { textContent: `Fertig: ${r.added} neu, ${r.changed} aktualisiert.` }),
            ...(r.deleted ? [note(`${r.deleted} in der App gelöschte Karten übersprungen.`)] : []),
            ...(img.missing.length ? [note(`Bilder nicht gefunden: ${img.missing.slice(0, 10).join(', ')}`)] : []));
          file.value = '';
        } catch (err) { alert('Import fehlgeschlagen: ' + err.message); }
      }, 'main'));
    } catch (e) { out.replaceChildren(note(e.message)); }
  };
  const status = el('div', { className: 'small' });
  return el('div', { className: 'box form' }, el('div', {}, el('strong', { textContent: 'Excel-Datei' })),
    btn('Nach Excel exportieren', async () => {
      try { status.textContent = await exportExcel(); } catch (e) { alert('Export fehlgeschlagen: ' + e.message); }
    }, 'main'), status,
    el('p', { textContent: 'Importieren: Karten (.xlsx) und bei Bedarf Bilder (.zip) zusammen auswählen.' }), file, out);
}
