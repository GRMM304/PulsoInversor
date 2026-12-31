// Informe semanal en PDF (pedido de la usuaria, 30-dic-2026). Cada lunes a las 09:00 (Chile):
//  - Informe general de todos los ejecutivos comerciales → DESTINO_GENERAL.
//  - Un informe individual a cada ejecutivo comercial con su propio trabajo.
// En los informes Jessica Valenzuela aparece como «Oficina 1» y Felipe Jaña como «Oficina 2» (ETIQUETAS).
// Contenido por ejecutivo: ingresos al portal, leads y etapas (alta intención + simulaciones de los últimos 30 días),
// leads sin movimiento, comentarios de la semana, chats de respond.io y reuniones (mismas cifras que el informe del portal).
// Ingresos al portal: tabla portal_sesiones (una sesión = visitas con menos de 30 min entre sí; se registra desde el 30-dic-2026).
import { Doc } from './pdf.js';
import { EQUIPO_PORTAL } from './asesores.js';
import { informeAsesor } from './marketing.js';
import { LISTAS_PDF, codigosListaPdf } from './consentimiento.js';
import { tablaNotas, etapaDe, sinMovimiento, ETAPAS, SIN_MOV_H } from './notas.js';
import { brevo, plantilla, P, DEFAULT_SENDER } from './comun.js';

const TZ = 'America/Santiago';
const DESTINO_GENERAL = [{ email: 'eorrego@grupomm.cl', name: 'Erika' }, { email: 'jvalenzuela@grupomm.cl', name: 'Jessica Valenzuela' }];
const ETIQUETAS = { 'Jessica Valenzuela': 'Oficina 1', 'Felipe Jaña': 'Oficina 2' };
export const etiqueta = (nombre) => ETIQUETAS[nombre] || nombre;
const asesores = () => EQUIPO_PORTAL.filter((p) => p.rol === 'asesor' && p.acceso);

const fecha = (iso) => (iso ? new Date(iso).toLocaleString('es-CL', { timeZone: TZ, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '—');
const dia = (iso) => new Date(iso).toLocaleDateString('es-CL', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });

/* ---------- Ingresos al portal ---------- */
let tablasListas = false;
async function tablas(env) {
  if (tablasListas) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS portal_sesiones (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT, nombre TEXT, inicio TEXT, ultimo TEXT, vistas INTEGER DEFAULT 1)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS portal_sesiones_email ON portal_sesiones (email, ultimo)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS informes_semanales (semana TEXT, destino TEXT, enviado TEXT, PRIMARY KEY (semana, destino))'),
  ]);
  tablasListas = true;
}
// Cada vista del portal: alarga la sesión abierta (menos de 30 min desde la última vista) o abre una nueva. Nunca lanza error.
export async function registrarUso(env, persona) {
  try {
    if (!persona || !persona.email) return;
    await tablas(env);
    const ahora = new Date().toISOString(), corte = new Date(Date.now() - 30 * 60e3).toISOString();
    const r = await env.DB.prepare('UPDATE portal_sesiones SET ultimo = ?, vistas = vistas + 1 WHERE id = (SELECT id FROM portal_sesiones WHERE email = ? AND ultimo >= ? ORDER BY ultimo DESC LIMIT 1)').bind(ahora, persona.email, corte).run();
    if (!r.meta || !r.meta.changes) await env.DB.prepare('INSERT INTO portal_sesiones (email, nombre, inicio, ultimo, vistas) VALUES (?,?,?,?,1)').bind(persona.email, persona.nombre || '', ahora, ahora).run();
  } catch (e) { console.error('portal uso', e.message); }
}

/* ---------- Datos ---------- */
async function datos(env, desde) {
  await tablas(env); await tablaNotas(env);
  const lista = asesores();
  // Alta intención: dueño = quien recibió el último aviso o la última reasignación.
  const alta = (await env.DB.prepare(`SELECT p.codigo, p.nombre, x.detalle, x.fecha FROM cons_personas p JOIN (
      SELECT e.codigo, e.detalle, e.fecha FROM cons_eventos e WHERE e.tipo IN ('aviso_asesor','asignado') AND e.id = (SELECT z.id FROM cons_eventos z WHERE z.codigo = e.codigo AND z.tipo IN ('aviso_asesor','asignado') ORDER BY z.fecha DESC, z.id DESC LIMIT 1)
    ) x ON x.codigo = p.codigo WHERE p.codigo NOT IN (SELECT codigo FROM cons_secuencia WHERE modo = 'prueba')`).all()).results || [];
  const desde30 = new Date(Date.now() - 30 * 864e5).toISOString();
  const sims = (await env.DB.prepare('SELECT id, nombre, email, creado, grupo, invirtio FROM simulaciones WHERE creado >= ? OR invirtio >= ?').bind(desde30, desde30).all()).results || [];
  const notas = (await env.DB.prepare('SELECT tipo, ref, fecha, autor, texto, etapa FROM notas_lead ORDER BY fecha, id').all()).results || [];
  const porRef = {};
  for (const n of notas) (porRef[n.tipo + ':' + n.ref] ||= []).push(n);
  const nombreAlta = Object.fromEntries(alta.map((a) => [a.codigo, a.nombre]));
  const pdfCods = Object.values(LISTAS_PDF).flat();
  const nombreTodos = Object.fromEntries(((await env.DB.prepare('SELECT codigo, nombre FROM cons_personas WHERE codigo IN (SELECT value FROM json_each(?))').bind(JSON.stringify(pdfCods)).all()).results || []).map((x) => [x.codigo, x.nombre]));
  for (const c in nombreTodos) nombreAlta[c] ||= nombreTodos[c];
  const nombreSim = Object.fromEntries(sims.map((s) => [String(s.id), s.nombre]));
  const ses = (await env.DB.prepare('SELECT email, nombre, inicio, ultimo, vistas FROM portal_sesiones WHERE ultimo >= ? ORDER BY inicio').bind(desde).all()).results || [];
  const out = [];
  for (const a of lista) {
    const leads = [
      ...alta.filter((x) => String(x.detalle || '').includes(a.nombre)).map((x) => ({ tipo: 'Alta intención', nombre: x.nombre || x.codigo, desde: x.fecha, ns: porRef['alta:' + x.codigo] })),
      // Lista entregada en PDF el 21-dic (Renato y Pamela), aunque hoy el contacto sea de otra persona.
      ...(LISTAS_PDF[a.nombre] ? await codigosListaPdf(env, a.nombre) : []).map((c) => ({ tipo: 'Alta intención (PDF 21-dic)', nombre: nombreTodos[c] || c, desde: '2026-12-21T20:00:00.000Z', ns: porRef['alta:' + c] })),
      ...(a.grupo != null ? sims.filter((s) => Number(s.grupo) === a.grupo && !/prueba|test/i.test(s.email || '')).map((s) => ({ tipo: 'Simulación', nombre: s.nombre, desde: s.creado, ns: porRef['sim:' + s.id], invirtio: s.invirtio })) : []),
    ].map((l) => ({ ...l, etapa: l.invirtio ? 'Invirtió' : etapaDe(l.ns), quieto: !l.invirtio && sinMovimiento(l.ns, l.desde), nuevo: Date.parse(l.desde) >= Date.parse(desde) }));
    const coment = notas.filter((n) => n.autor === a.nombre && n.fecha >= desde).map((n) => ({ ...n, lead: (n.tipo === 'alta' ? nombreAlta[n.ref] : nombreSim[n.ref]) || n.ref }));
    const misSes = ses.filter((s) => s.email === a.email);
    let inf = null;
    try { inf = await informeAsesor(env, a.nombre, 'semana'); } catch (e) { console.error('semanal informe', a.nombre, e.message); }
    out.push({ a, leads, coment, ses: misSes, inf });
  }
  // Comentarios de otras personas (administradores) en la semana, para el informe general.
  const otros = notas.filter((n) => n.fecha >= desde && !lista.some((a) => a.nombre === n.autor)).map((n) => ({ ...n, lead: (n.tipo === 'alta' ? nombreAlta[n.ref] : nombreSim[n.ref]) || n.ref }));
  return { filas: out, otros };
}

/* ---------- PDF ---------- */
function seccionAsesor(doc, x, desde) {
  const nom = etiqueta(x.a.nombre);
  doc.banda(nom);
  // Ingresos al portal
  const dias = new Set(x.ses.map((s) => dia(s.inicio)));
  doc.seccion('Ingresos al portal');
  doc.kpis([[x.ses.length, 'Veces que entró a trabajar'], [dias.size, 'Días distintos'], [x.ses.length ? fecha(x.ses[x.ses.length - 1].ultimo) : '—', 'Último ingreso']]);
  if (x.ses.length) doc.tabla(['Entró', 'Hasta', 'Páginas vistas'], x.ses.map((s) => [fecha(s.inicio), fecha(s.ultimo), String(s.vistas)]), [0.4, 0.4, 0.2]);
  // Leads y etapas
  doc.seccion('Leads y etapas');
  const cuenta = Object.fromEntries(ETAPAS.map((e) => [e, 0]));
  for (const l of x.leads) cuenta[l.etapa] = (cuenta[l.etapa] || 0) + 1;
  const quietos = x.leads.filter((l) => l.quieto);
  doc.kpis([[x.leads.length, 'Leads asignados'], [x.leads.filter((l) => l.nuevo).length, 'Nuevos esta semana'], [quietos.length, `Sin movimiento +${SIN_MOV_H} h`]]);
  doc.tabla(['Etapa', 'Leads'], ETAPAS.map((e) => [e, String(cuenta[e] || 0)]), [0.7, 0.3]);
  if (quietos.length) {
    doc.texto(`Leads abiertos sin ningún registro en las últimas ${SIN_MOV_H} horas${quietos.length > 40 ? ' (los 40 más antiguos de ' + quietos.length + ')' : ''}:`, { antes: 2 });
    doc.tabla(['Persona', 'Tipo', 'Etapa', 'Último registro'], quietos.sort((a, b) => Date.parse(a.desde) - Date.parse(b.desde)).slice(0, 40).map((l) => [l.nombre, l.tipo, l.etapa, l.ns && l.ns.length ? fecha(l.ns[l.ns.length - 1].fecha) : 'Nunca (asignado ' + fecha(l.desde) + ')']), [0.34, 0.18, 0.18, 0.3]);
  }
  // Comentarios
  doc.seccion('Comentarios y cambios de etapa de la semana');
  doc.tabla(['Lead', 'Fecha', 'Etapa', 'Comentario'], x.coment.map((n) => [n.lead, fecha(n.fecha), n.etapa || '—', n.texto || '']), [0.24, 0.18, 0.16, 0.42]);
  // Chats y reuniones
  doc.seccion('Chats y reuniones (respond.io y agenda)');
  if (x.inf && x.inf.kp) doc.tabla(['Indicador', 'Semana'], x.inf.kp.map(([t, v]) => [t, String(v).replace(/<[^>]+>/g, '')]), [0.72, 0.28]);
  else doc.texto('No se pudieron leer los datos de chats y reuniones esta semana.');
}

function resumenEquipo(doc, filas) {
  doc.seccion('Resumen del equipo');
  doc.tabla(['Ejecutivo', 'Ingresos', 'Leads', 'Nuevos', 'Sin mov.', 'Comentarios', 'Chats', 'Reuniones realizadas'], filas.map((x) => {
    const kp = Object.fromEntries((x.inf && x.inf.kp) || []);
    return [etiqueta(x.a.nombre), String(x.ses.length), String(x.leads.length), String(x.leads.filter((l) => l.nuevo).length), String(x.leads.filter((l) => l.quieto).length), String(x.coment.length), String(kp['Chats atendidos'] ?? '—'), String(kp['Reuniones Brevo realizadas'] ?? '—')];
  }), [0.2, 0.1, 0.1, 0.1, 0.1, 0.13, 0.1, 0.17]);
}

export function armarPdf(d, desde, hasta, soloEmail = null) {
  const rango = `${dia(desde)} al ${dia(hasta)}`;
  const doc = new Doc({ pie: `Pulso Inversor · Informe semanal ${rango} · uso interno` });
  const filas = soloEmail ? d.filas.filter((x) => x.a.email === soloEmail) : d.filas;
  doc.titulo(soloEmail && filas[0] ? `Informe semanal · ${etiqueta(filas[0].a.nombre)}` : 'Informe semanal · Ejecutivos comerciales');
  doc.subtitulo(`Pulso Inversor · semana del ${rango} · generado el ${fecha(hasta)}`);
  if (!soloEmail) resumenEquipo(doc, filas);
  for (const x of filas) seccionAsesor(doc, x, desde);
  if (!soloEmail && d.otros.length) {
    doc.banda('Comentarios de administración');
    doc.tabla(['Lead', 'Autor', 'Fecha', 'Etapa', 'Comentario'], d.otros.map((n) => [n.lead, n.autor, fecha(n.fecha), n.etapa || '—', n.texto || '']), [0.2, 0.14, 0.16, 0.14, 0.36]);
  }
  doc.texto('Ingresos al portal: se cuenta una vez cada entrada a trabajar (visitas con menos de 30 minutos entre sí). Leads: contactos de alta intención asignados y simulaciones de los últimos 30 días. «Sin movimiento»: lead abierto sin comentarios ni cambios de etapa en ' + SIN_MOV_H + ' horas.', { antes: 12, size: 8 });
  return doc.pdf();
}

/* ---------- Envío ---------- */
async function enviar(env, para, asunto, titulo, intro, pdf, archivo) {
  await brevo(env, {
    sender: { name: 'Pulso Inversor', email: env.SENDER_EMAIL || DEFAULT_SENDER }, to: para, subject: asunto,
    htmlContent: plantilla({ preheader: intro, eyebrow: 'Informe semanal', titulo, cuerpo: P(intro) + P('El informe va adjunto en PDF.'), pie: 'Informe interno del equipo de Pulso Inversor.' }),
    attachment: [{ name: archivo, content: btoa(pdf) }], tags: ['informe-semanal'],
  });
}

// Genera y envía todo. semana = clave para no repetir (fecha del lunes). Devuelve a quién se envió.
export async function enviarSemanal(env, { semana, forzar = false, soloGeneral = false } = {}) {
  await tablas(env);
  const hasta = new Date().toISOString(), desde = new Date(Date.now() - 7 * 864e5).toISOString();
  semana = semana || new Date().toLocaleDateString('sv-SE', { timeZone: TZ });
  const ya = async (dest) => !forzar && !!(await env.DB.prepare('SELECT 1 FROM informes_semanales WHERE semana = ? AND destino = ?').bind(semana, dest).first());
  const marca = (dest) => env.DB.prepare('INSERT OR REPLACE INTO informes_semanales (semana, destino, enviado) VALUES (?,?,?)').bind(semana, dest, new Date().toISOString()).run();
  const d = await datos(env, desde);
  const rango = `${dia(desde)} al ${dia(hasta)}`, enviados = [];
  if (!(await ya('general'))) {
    await enviar(env, DESTINO_GENERAL, `Informe semanal ejecutivos comerciales · ${rango}`, 'Informe semanal del equipo', `Resumen de la semana del ${rango}: ingresos al portal, leads y etapas, comentarios, chats y reuniones de cada ejecutivo comercial.`, armarPdf(d, desde, hasta), `Informe semanal Pulso Inversor ${semana}.pdf`);
    await marca('general'); enviados.push('general');
  }
  if (!soloGeneral) for (const x of d.filas) {
    if (await ya(x.a.email)) continue;
    const nom = etiqueta(x.a.nombre);
    await enviar(env, [{ email: x.a.email, name: x.a.nombre }], `Tu informe semanal · ${rango}`, `Tu semana · ${nom}`, `Tu trabajo de la semana del ${rango}: ingresos al portal, tus leads y sus etapas, tus comentarios, chats y reuniones.`, armarPdf(d, desde, hasta, x.a.email), `Informe semanal ${nom} ${semana}.pdf`)
      .then(() => marca(x.a.email).then(() => enviados.push(nom)), (e) => console.error('semanal envío', nom, e.message));
  }
  return enviados;
}

// Desde el cron de cada minuto: lunes entre 09:00 y 09:09 (hora de Chile). La tabla evita envíos repetidos.
export async function cronSemanal(env) {
  const ahora = new Date();
  const partes = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(ahora).map((p) => [p.type, p.value]));
  if (partes.weekday !== 'Mon' || Number(partes.hour) !== 9 || Number(partes.minute) > 9) return null;
  return enviarSemanal(env);
}

// Vista previa para administradores generales: /asesores/semanal.pdf (general) o ?e=correo (individual).
export async function pdfVistaPrevia(env, url) {
  const hasta = new Date().toISOString(), desde = new Date(Date.now() - 7 * 864e5).toISOString();
  const d = await datos(env, desde);
  const e = String(url.searchParams.get('e') || '').toLowerCase() || null;
  const pdf = armarPdf(d, desde, hasta, e);
  const bytes = Uint8Array.from(pdf, (c) => c.charCodeAt(0));
  return new Response(bytes, { headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline; filename="informe-semanal.pdf"', 'cache-control': 'no-store' } });
}
