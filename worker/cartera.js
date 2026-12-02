// Cartera de propiedades (Excel en Drive: Propiedades_Pulso_Inversor.xlsm, una hoja por modalidad).
//  - Recordatorio mensual: el primer día hábil de cada mes, desde las 9:00 de Chile, a CARTERA_PARA (Paloma y Felipe), para
//    actualizar la cartera en el Excel (y con ella el portafolio de portafolio.pulsoinversor.cl).
//  - Aviso de propiedad nueva: una vez por hora se descarga el Excel (está compartido con enlace) y se compara
//    con la última lista guardada en D1 (tabla cartera); si aparece una propiedad nueva, se avisa a CARTERA_PARA.
//    La primera lectura solo guarda la lista, sin avisar.
// Prueba manual (con la clave del panel): /panel/cartera muestra el Excel leído y el recordatorio; POST envía
// el recordatorio de prueba.
import { DEFAULT_SENDER, C, FUENTE, esc, brevo, plantilla, P, boton } from './comun.js';

export const CARTERA_PARA = [{ email: 'pcarrasco@grupomm.cl', name: 'Paloma Carrasco' }, { email: 'frojas@grupomm.cl', name: 'Felipe Rojas' }];
const EXCEL_ID = '1TxJp6e0_0SuFuHKitp2W6djPF4DN2xqy';
export const EXCEL_URL = `https://drive.google.com/file/d/${EXCEL_ID}/view?usp=sharing`;
const EXCEL_DESCARGA = `https://drive.google.com/uc?export=download&id=${EXCEL_ID}`;
const PORTAFOLIO_URL = 'https://portafolio.pulsoinversor.cl/';
const ZONA = 'America/Santiago';
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function partesChile(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false }).formatToParts(d).map((x) => [x.type, x.value]));
  return { anio: Number(p.year), mes: Number(p.month), dia: Number(p.day), hora: Number(p.hour) % 24, minuto: Number(p.minute), semana: p.weekday };
}
// Primer día hábil (lunes a viernes) del mes.
function primerHabil(anio, mes) {
  for (let d = 1; d <= 7; d++) { const w = new Date(Date.UTC(anio, mes - 1, d)).getUTCDay(); if (w >= 1 && w <= 5) return d; }
  return 1;
}

/* ---------- Lectura del Excel (.xlsm = zip con XML) ---------- */
async function inflar(bytes, metodo) {
  if (metodo === 0) return bytes;
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function leerZip(buf) {
  const b = new Uint8Array(buf), v = new DataView(buf), dec = new TextDecoder();
  let e = b.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('El archivo no es un Excel válido');
  const total = v.getUint16(e + 10, true);
  let p = v.getUint32(e + 16, true);
  const archivos = {};
  for (let i = 0; i < total; i++) {
    const metodo = v.getUint16(p + 10, true), tam = v.getUint32(p + 20, true);
    const ln = v.getUint16(p + 28, true), lx = v.getUint16(p + 30, true), lc = v.getUint16(p + 32, true), local = v.getUint32(p + 42, true);
    const nombre = dec.decode(b.subarray(p + 46, p + 46 + ln));
    archivos[nombre] = { metodo, tam, local };
    p += 46 + ln + lx + lc;
  }
  return async (nombre) => {
    const f = archivos[nombre]; if (!f) return null;
    const ini = f.local + 30 + v.getUint16(f.local + 26, true) + v.getUint16(f.local + 28, true);
    return dec.decode(await inflar(b.subarray(ini, ini + f.tam), f.metodo));
  };
}
const desXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, '&');

// Devuelve [{ hoja, filas: [{ nombre, datos: [[encabezado, valor], ...] }] }]. Encabezados en la fila 4, datos desde la 5.
export async function leerCartera(buf) {
  const leer = await leerZip(buf);
  const ss = ((await leer('xl/sharedStrings.xml')) || '').match(/<si>[\s\S]*?<\/si>/g)?.map((si) => desXml((si.match(/<t[^>]*>([^<]*)<\/t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join(''))) || [];
  const wb = await leer('xl/workbook.xml');
  const rels = await leer('xl/_rels/workbook.xml.rels');
  const hojas = [...wb.matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)].map(([, n, id]) => {
    const t = rels.match(new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`)) || rels.match(new RegExp(`Target="([^"]+)"[^>]*Id="${id}"`));
    return { hoja: desXml(n), ruta: 'xl/' + t[1].replace(/^\/?xl\//, '') };
  });
  const out = [];
  for (const h of hojas) {
    const x = await leer(h.ruta); if (!x) continue;
    const filas = {};
    for (const [, r, cuerpo] of x.matchAll(/<row [^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
      for (const [, col, attrs, inner] of cuerpo.matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const val = (inner || '').match(/<v>([^<]*)<\/v>/), ins = (inner || '').match(/<t[^>]*>([^<]*)<\/t>/);
        const txt = / t="s"/.test(attrs) && val ? ss[Number(val[1])] : val ? desXml(val[1]) : ins ? desXml(ins[1]) : '';
        if (String(txt).trim()) (filas[r] ||= {})[col] = String(txt).trim();
      }
    }
    const enc = filas[4] || {};
    const props = Object.keys(filas).map(Number).filter((r) => r >= 5 && filas[r].A).sort((a, b) => a - b)
      .map((r) => ({ nombre: filas[r].A, datos: Object.keys(enc).filter((c) => c !== 'A' && filas[r][c] != null).map((c) => [enc[c], filas[r][c]]) }));
    out.push({ hoja: h.hoja, filas: props });
  }
  return out;
}

async function descargarCartera() {
  const r = await fetch(EXCEL_DESCARGA, { redirect: 'follow' });
  if (!r.ok) throw new Error('Drive respondió ' + r.status);
  const buf = await r.arrayBuffer();
  if (new Uint8Array(buf)[0] !== 0x50) throw new Error('Drive no entregó el Excel (¿cambió el permiso del enlace?)');
  return leerCartera(buf);
}

/* ---------- Formato de valores para el correo ---------- */
const PORCENTAJE = /rentabilidad|cobertura|respaldo|descuento|inversi[oó]n real/i;
function formatear(enc, v) {
  const n = Number(v);
  if (/fecha/i.test(enc) && n > 30000 && n < 80000) { const d = new Date(Date.UTC(1899, 11, 30) + n * 864e5); return d.toISOString().slice(0, 10).split('-').reverse().join('/'); }
  if (!Number.isNaN(n) && v !== '' && n > 0 && n < 1.5 && PORCENTAJE.test(enc) && !/UF/.test(enc)) return (n * 100).toLocaleString('es-CL', { maximumFractionDigits: 1 }) + '%';
  if (!Number.isNaN(n) && v !== '' && /tasaci[oó]n activo|valor|puja|uf|hip|hipoteca/i.test(enc) && n >= 1.5) return n.toLocaleString('es-CL', { maximumFractionDigits: 1 }) + ' UF';
  if (/^https?:/.test(v)) return 'enlace';
  return v;
}
const clave = (hoja, nombre) => `${hoja.trim().toLowerCase()}|${nombre.trim().toLowerCase().replace(/\s+/g, ' ')}`;
const pie = 'Aviso automático de Pulso Inversor sobre el Excel Propiedades_Pulso_Inversor.xlsm.';
// Propiedades que siguen en el Excel pero ya no van en el portafolio: se marcan en naranjo en el recordatorio y en el panel.
const NO_VA = ['fundo alhué', 'santa rosa'];
const noVa = (nombre) => NO_VA.includes(nombre.trim().toLowerCase().replace(/\s+/g, ' '));
const MARCA = 'background:#fde3c8;color:#8a3b00;border-radius:6px;padding:2px 8px;font-weight:bold';
const resumenHojas = (cartera) => cartera.map((h) => `${esc(h.hoja)}: <strong style="color:${C.verde}">${h.filas.length}</strong>` +
  h.filas.filter((f) => noVa(f.nombre)).map((f) => ` <span style="${MARCA}">${esc(f.nombre)} · ya no va</span>`).join('')).join('<br>');
const caja = (html) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.fondo};border-radius:14px;margin:8px 0 22px"><tr><td style="padding:18px 20px;font-family:${FUENTE};color:${C.texto};font-size:15px;line-height:1.7">${html}</td></tr></table>`;

/* ---------- Recordatorio mensual ---------- */
export function armarRecordatorio(cartera, ahora = partesChile()) {
  const mes = MESES[ahora.mes - 1], Mes = mes[0].toUpperCase() + mes.slice(1);
  const cuerpo = P(`Hola Paloma y Felipe:`) +
    P(`Comenzó ${mes} y toca actualizar la cartera de propiedades del mes: plazos, fechas de inicio y término, montos, tasaciones, propiedades nuevas y las que ya salieron.`) +
    P(`La cartera se actualiza en el Excel de Drive. Cuando esté lista, avísenle a Claude para que el portafolio (<a href="${PORTAFOLIO_URL}" style="color:${C.verde2}">portafolio.pulsoinversor.cl</a>) quede con los mismos datos.`) +
    (cartera ? P('Así está hoy el Excel (en naranjo, las propiedades que siguen en el Excel pero ya no van en el portafolio):') + caja(resumenHojas(cartera)) : '');
  const html = plantilla({
    preheader: `Actualizar la cartera de propiedades de ${mes}`, eyebrow: 'Recordatorio mensual', titulo: `Cartera de propiedades · ${Mes} ${ahora.anio}`, cuerpo,
    botones: boton('Abrir el Excel de la cartera', EXCEL_URL) + boton('Ver el portafolio', PORTAFOLIO_URL, false),
    pie: 'Recordatorio automático del primer día hábil de cada mes. ' + pie,
  });
  return { html, asunto: `Actualizar la cartera de propiedades · ${Mes} ${ahora.anio}` };
}
export async function enviarRecordatorio(env, ahora = partesChile()) {
  let cartera = null; try { cartera = await descargarCartera(); } catch (e) { console.error('cartera', e); }
  const { html, asunto } = armarRecordatorio(cartera, ahora);
  await brevo(env, { sender: { email: DEFAULT_SENDER, name: 'Pulso Inversor' }, to: CARTERA_PARA, subject: asunto, htmlContent: html, tags: ['cartera-recordatorio'] });
  return { asunto };
}

/* ---------- Aviso de propiedad nueva ---------- */
export function armarAviso(nuevas) {
  const bloques = nuevas.map(({ hoja, fila }) => caja(
    `<strong style="font-size:17px;color:${C.verde}">${esc(fila.nombre)}</strong><br><span style="color:${C.gris}">${esc(hoja)}</span><br>` +
    fila.datos.filter(([e]) => e && !/\(link\)/i.test(e)).map(([e, v]) => `${esc(e)}: <strong style="color:${C.verde}">${esc(formatear(e, v))}</strong>`).join('<br>'))).join('');
  const uno = nuevas.length === 1;
  const html = plantilla({
    preheader: uno ? `${nuevas[0].fila.nombre} entró a la cartera` : `${nuevas.length} propiedades nuevas en la cartera`,
    eyebrow: 'Cartera de propiedades', titulo: uno ? 'Hay una propiedad nueva en el Excel' : `Hay ${nuevas.length} propiedades nuevas en el Excel`,
    cuerpo: P(uno ? 'Se agregó esta propiedad a la cartera:' : 'Se agregaron estas propiedades a la cartera:') + bloques +
      P(`El portafolio no la incluye todavía: pídanle a Claude que la sume a <a href="${PORTAFOLIO_URL}" style="color:${C.verde2}">portafolio.pulsoinversor.cl</a>, con su foto, tasación y ficha.`),
    botones: boton('Abrir el Excel de la cartera', EXCEL_URL) + boton('Ver el portafolio', PORTAFOLIO_URL, false),
    pie,
  });
  return { html, asunto: uno ? `Propiedad nueva en la cartera: ${nuevas[0].fila.nombre}` : `${nuevas.length} propiedades nuevas en la cartera` };
}

async function tabla(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS cartera (clave TEXT PRIMARY KEY, valor TEXT, actualizado TEXT)`).run();
}
const leerEstado = async (env, k) => (await env.DB.prepare(`SELECT valor FROM cartera WHERE clave = ?`).bind(k).first())?.valor ?? null;
const guardarEstado = (env, k, v) => env.DB.prepare(`INSERT INTO cartera (clave, valor, actualizado) VALUES (?, ?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor, actualizado = excluded.actualizado`).bind(k, v, new Date().toISOString()).run();

export async function revisarNuevas(env) {
  const cartera = await descargarCartera();
  const actuales = cartera.flatMap((h) => h.filas.map((fila) => ({ hoja: h.hoja, fila, k: clave(h.hoja, fila.nombre) })));
  if (!actuales.length) return { omitido: 'Excel sin propiedades' };
  const antes = await leerEstado(env, 'propiedades');
  const lista = JSON.stringify(actuales.map((a) => a.k));
  if (antes === null) { await guardarEstado(env, 'propiedades', lista); return { linea_base: actuales.length }; }
  const vistas = new Set(JSON.parse(antes));
  const nuevas = actuales.filter((a) => !vistas.has(a.k));
  if (nuevas.length) {
    const { html, asunto } = armarAviso(nuevas);
    await brevo(env, { sender: { email: DEFAULT_SENDER, name: 'Pulso Inversor' }, to: CARTERA_PARA, subject: asunto, htmlContent: html, tags: ['cartera-nueva'] });
  }
  // Se guarda la lista actual (si una propiedad sale y vuelve a entrar, se avisa de nuevo).
  if (nuevas.length || vistas.size !== actuales.length) await guardarEstado(env, 'propiedades', lista);
  return nuevas.length ? { avisadas: nuevas.map((n) => n.fila.nombre) } : null;
}

// Llamado desde el cron cada minuto.
export async function cartera(env) {
  const ahora = partesChile();
  const res = {};
  // Propiedades nuevas: una vez por hora (minuto 7).
  if (ahora.minuto === 7) {
    await tabla(env);
    try { const r = await revisarNuevas(env); if (r) res.nuevas = r; } catch (e) { res.error_excel = String(e.message || e); }
  }
  // Recordatorio: primer día hábil del mes, desde las 9:00 (reintenta hasta las 12:59).
  if (ahora.dia === primerHabil(ahora.anio, ahora.mes) && ahora.hora >= 9 && ahora.hora <= 12) {
    await tabla(env);
    const k = `recordatorio-${ahora.anio}-${String(ahora.mes).padStart(2, '0')}`;
    if (!(await leerEstado(env, k))) {
      await guardarEstado(env, k, 'enviando');
      try { res.recordatorio = await enviarRecordatorio(env, ahora); await guardarEstado(env, k, 'enviado'); }
      catch (e) { await env.DB.prepare(`DELETE FROM cartera WHERE clave = ?`).bind(k).run(); throw e; }
    }
  }
  return Object.keys(res).length ? res : null;
}

// Vista para el panel: lo que se lee del Excel y cómo se ve el recordatorio.
export async function vistaCartera() {
  const cartera = await descargarCartera();
  const { html } = armarRecordatorio(cartera);
  const tablaHojas = cartera.map((h) => `<h3>${esc(h.hoja)} (${h.filas.length})</h3><ul>${h.filas.map((f) => (noVa(f.nombre) ? `<li><span style="${MARCA}">${esc(f.nombre)} · ya no va en el portafolio</span></li>` : `<li>${esc(f.nombre)}</li>`)).join('')}</ul>`).join('');
  return `<!DOCTYPE html><meta charset="utf-8"><title>Cartera</title><body style="font-family:${FUENTE};max-width:760px;margin:30px auto;padding:0 16px">
    <h1>Cartera leída desde el Excel</h1>${tablaHojas}
    <form method="post"><button style="padding:10px 18px;border-radius:999px">Enviar recordatorio de prueba a Paloma y Felipe</button></form>
    <h2>Recordatorio mensual</h2>${html}</body>`;
}
