// Generador mínimo de PDF (A4, Helvetica y Helvetica-Bold, WinAnsi) sin dependencias, para los informes semanales.
// Uso: const d = new Doc(); d.titulo('…'); d.texto('…'); d.tabla(['A','B'], [[…]], [0.6, 0.4]); const bytes = d.pdf();
// Devuelve un string binario (un char = un byte), listo para btoa() o para new Uint8Array.

const ANCHO = { ' ': 278, '!': 278, '"': 355, '#': 556, $: 556, '%': 889, '&': 667, "'": 191, '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278,
  ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015, A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667, L: 556, M: 833,
  N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611, '[': 278, '\\': 278, ']': 278, '^': 469, _: 556, '`': 333,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556,
  v: 500, w: 722, x: 500, y: 500, z: 500, '{': 334, '|': 260, '}': 334, '~': 584 };
const BASE = (ch) => ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const anchoCar = (ch) => ANCHO[ch] || ANCHO[BASE(ch)] || (/\d/.test(ch) ? 556 : 556);
export const anchoTexto = (t, size, negrita = false) => [...String(t)].reduce((a, ch) => a + anchoCar(ch), 0) * size / 1000 * (negrita ? 1.07 : 1);

const WIN = { '\u20ac': 0x80, '\u2026': 0x85, '\u2018': 0x91, '\u2019': 0x92, '\u201c': 0x93, '\u201d': 0x94, '\u2022': 0x95, '\u2013': 0x96, '\u2014': 0x97, '\u2192': 0 };
function winAnsi(t) {
  let out = '';
  for (const ch of String(t)) {
    if (ch === '\u2192') { out += '->'; continue; }
    const c = ch.charCodeAt(0);
    if (c >= 32 && c < 127) out += ch;
    else if (c >= 0xa0 && c <= 0xff) out += String.fromCharCode(c);
    else if (WIN[ch]) out += String.fromCharCode(WIN[ch]);
    else if (ch === '\n' || ch === '\t') out += ' ';
    else out += BASE(ch).replace(/[^\x20-\x7e]/g, '?');
  }
  return out.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}
const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((x) => x.toFixed(3)).join(' '); };

// Parte un texto en líneas que caben en ancho (pt).
export function partir(t, ancho, size, negrita = false) {
  const lineas = [];
  for (const parrafo of String(t ?? '').split('\n')) {
    let linea = '';
    for (const pal of parrafo.split(/\s+/).filter(Boolean)) {
      const prueba = linea ? linea + ' ' + pal : pal;
      if (anchoTexto(prueba, size, negrita) <= ancho) { linea = prueba; continue; }
      if (linea) lineas.push(linea);
      // Palabra más larga que el ancho: se corta.
      let resto = pal;
      while (anchoTexto(resto, size, negrita) > ancho && resto.length > 1) {
        let i = resto.length;
        while (i > 1 && anchoTexto(resto.slice(0, i), size, negrita) > ancho) i--;
        lineas.push(resto.slice(0, i)); resto = resto.slice(i);
      }
      linea = resto;
    }
    lineas.push(linea);
  }
  return lineas;
}

export class Doc {
  constructor({ pie = '' } = {}) {
    this.W = 595.28; this.H = 841.89; this.M = 42; this.paginas = []; this.pie = pie; this.nueva();
  }
  get ancho() { return this.W - 2 * this.M; }
  nueva() { this.ops = []; this.paginas.push(this.ops); this.y = this.H - this.M; }
  espacio(alto) { if (this.y - alto < this.M + 24) this.nueva(); }
  _txt(x, y, t, size, negrita, color) { this.ops.push(`BT /${negrita ? 'F2' : 'F1'} ${size} Tf ${rgb(color)} rg ${x.toFixed(2)} ${y.toFixed(2)} Td (${winAnsi(t)}) Tj ET`); }
  _rect(x, y, w, h, color) { this.ops.push(`${rgb(color)} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`); }
  _linea(x1, y1, x2, color = '#E3E8E1', grosor = 0.6) { this.ops.push(`${rgb(color)} RG ${grosor} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y1.toFixed(2)} l S`); }
  bloque(t, { size = 10, negrita = false, color = '#1F2523', antes = 0, despues = 4, x = this.M, ancho = this.ancho } = {}) {
    const ls = partir(t, ancho, size, negrita), lh = size * 1.32;
    this.y -= antes;
    for (const l of ls) { this.espacio(lh); this.y -= lh; this._txt(x, this.y + size * 0.28, l, size, negrita, color); }
    this.y -= despues;
  }
  titulo(t) { this.bloque(t, { size: 18, negrita: true, color: '#224C3F', despues: 2 }); }
  subtitulo(t) { this.bloque(t, { size: 10, color: '#4E5A56', despues: 10 }); }
  seccion(t) { this.espacio(40); this.bloque(t, { size: 13, negrita: true, color: '#224C3F', antes: 10, despues: 2 }); this._linea(this.M, this.y, this.W - this.M, '#96A724', 1.2); this.y -= 6; }
  banda(t) {
    this.espacio(60); this.y -= 8;
    const h = 24; this._rect(this.M, this.y - h, this.ancho, h, '#224C3F'); this._txt(this.M + 10, this.y - h + 8, t, 13, true, '#FFFFFF'); this.y -= h + 8;
  }
  texto(t, o = {}) { this.bloque(t, { size: 9.5, color: '#4E5A56', ...o }); }
  // cols: títulos; filas: arrays de celdas (texto); props: proporciones del ancho.
  tabla(cols, filas, props) {
    const size = 8.6, lh = size * 1.3, pad = 4;
    const ws = (props || cols.map(() => 1 / cols.length)).map((p) => p * this.ancho);
    const cab = () => {
      this.espacio(lh + 2 * pad + 14);
      const alto = lh + 2 * pad;
      this._rect(this.M, this.y - alto, this.ancho, alto, '#EEF1EC');
      let x = this.M; cols.forEach((c, i) => { this._txt(x + pad, this.y - pad - size, partir(c, ws[i] - 2 * pad, size, true)[0] || '', size, true, '#4E5A56'); x += ws[i]; });
      this.y -= alto;
    };
    cab();
    if (!filas.length) { this.bloque('Sin registros.', { size: 8.6, color: '#4E5A56', antes: 4 }); return; }
    for (const f of filas) {
      const partes = f.map((c, i) => partir(c == null ? '' : String(c), ws[i] - 2 * pad, size, i === 0));
      const alto = Math.max(...partes.map((p) => p.length)) * lh + 2 * pad;
      if (this.y - alto < this.M + 24) { this.nueva(); cab(); }
      let x = this.M;
      partes.forEach((ls, i) => { ls.forEach((l, k) => this._txt(x + pad, this.y - pad - size - k * lh, l, size, i === 0, '#1F2523')); x += ws[i]; });
      this.y -= alto; this._linea(this.M, this.y, this.W - this.M);
    }
    this.y -= 6;
  }
  // Indicadores en grilla de 3 columnas: [[valor, etiqueta], …]
  kpis(items) {
    const cols = 3, w = this.ancho / cols, h = 42;
    for (let i = 0; i < items.length; i += cols) {
      this.espacio(h + 6);
      items.slice(i, i + cols).forEach(([v, t], k) => {
        const x = this.M + k * w;
        this._rect(x + 2, this.y - h, w - 4, h, '#F4F6F2');
        this._txt(x + 10, this.y - 18, String(v), 14, true, '#224C3F');
        this._txt(x + 10, this.y - 32, partir(t, w - 20, 8, false)[0] || '', 8, false, '#4E5A56');
      });
      this.y -= h + 6;
    }
    this.y -= 4;
  }
  pdf() {
    const objs = [];
    const add = (s) => { objs.push(s); return objs.length; };
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const pagesId = objs.length + 1; objs.push(null);
    const kids = [];
    const total = this.paginas.length;
    this.paginas.forEach((ops, i) => {
      const pie = `BT /F1 7.5 Tf ${rgb('#8A948F')} rg ${this.M} 24 Td (${winAnsi(this.pie)}) Tj ET BT /F1 7.5 Tf ${(this.W - this.M - 40).toFixed(2)} 24 Td (${winAnsi('Página ' + (i + 1) + ' de ' + total)}) Tj ET`;
      const cont = ops.join('\n') + '\n' + pie;
      const c = add(`<< /Length ${cont.length} >>\nstream\n${cont}\nendstream`);
      kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${this.W} ${this.H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`));
    });
    objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
    const cat = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offs = [];
    objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    out += `trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return out;
  }
}
