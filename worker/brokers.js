// Programa Brokers: captación de brokers y asesores financieros (pedido de la usuaria 2026-12-14; «brokers», nunca «socios», 15-dic).
// Landing en brokers.pulsoinversor.cl (archivo brokers/index.html; socios.pulsoinversor.cl redirige). El formulario hace POST /api/brokers:
//  - guarda la postulación en D1 (tabla socios, nombre interno),
//  - avisa por correo al equipo (sin agenda directa: un ejecutivo llama),
//  - envía un acuse de recibo a quien postuló.
// En el portal de asesores: pestaña «Brokers» (administradores y marketing) con búsqueda y CSV.
import { brevo, plantilla, P, bloqueResumen, DEFAULT_SENDER, esc } from './comun.js';

export const DOMINIO_BROKERS = 'brokers.pulsoinversor.cl';
export const DOMINIO_ANTIGUO = 'socios.pulsoinversor.cl';
// Quién recibe el aviso de cada postulación (administradores de Grupo MM).
const AVISO_A = [
  { email: 'eorrego@grupomm.cl', name: 'Erika Orrego' },
  { email: 'ibarboza@grupomm.cl', name: 'Iván Barboza' },
  { email: 'frojas@grupomm.cl', name: 'Felipe Rojas' },
  { email: 'ebarria@grupomm.cl', name: 'Eric Barría' },
];
const PERFILES = ['Broker o corredor de propiedades', 'Ejecutivo bancario', 'Asesor financiero', 'Planificador patrimonial', 'Corredor de seguros', 'Otro ejecutivo comercial', 'Otro'];
const CARTERAS = ['Menos de 20', 'Entre 20 y 100', 'Entre 100 y 500', 'Más de 500'];

let lista = false;
async function tabla(env) {
  if (lista) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS socios (id INTEGER PRIMARY KEY AUTOINCREMENT, creado TEXT, nombre TEXT, email TEXT, telefono TEXT,
    empresa TEXT, perfil TEXT, cartera TEXT, mensaje TEXT, publicidad INTEGER, utm TEXT, pagina TEXT, estado TEXT DEFAULT 'nuevo')`).run();
  lista = true;
}

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const txt = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

export async function postularBroker(request, env, ctx) {
  if (request.method !== 'POST') return json({ ok: false }, 405);
  let d;
  try { d = await request.json(); } catch (e) { return json({ ok: false, error: 'datos' }, 400); }
  if (d.sitio) return json({ ok: true, evento: 'x' }); // trampa para robots
  const nombre = txt(d.nombre, 120), email = txt(d.email, 160).toLowerCase(), empresa = txt(d.empresa, 120), mensaje = String(d.mensaje || '').trim().slice(0, 1000);
  let tel = txt(d.telefono, 20).replace(/\D/g, '').replace(/^56/, '');
  const perfil = PERFILES.includes(d.perfil) ? d.perfil : '', cartera = CARTERAS.includes(d.cartera) ? d.cartera : '';
  if (!nombre || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || tel.length < 8 || !perfil || !cartera) return json({ ok: false, error: 'faltan datos' }, 400);
  tel = '+56' + tel;
  const utm = d.utm && typeof d.utm === 'object' ? JSON.stringify(Object.fromEntries(Object.entries(d.utm).slice(0, 8).map(([k, v]) => [txt(k, 30), txt(v, 120)]))) : '';
  await tabla(env);
  const creado = new Date().toISOString();
  const r = await env.DB.prepare('INSERT INTO socios (creado, nombre, email, telefono, empresa, perfil, cartera, mensaje, publicidad, utm, pagina) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(creado, nombre, email, tel, empresa, perfil, cartera, mensaje, d.publicidad ? 1 : 0, utm, txt(d.pagina, 300)).run();
  const id = r.meta && r.meta.last_row_id;
  const correos = avisos(env, { id, nombre, email, tel, empresa, perfil, cartera, mensaje, publicidad: !!d.publicidad, utm }).catch((e) => console.error('brokers aviso', e.message));
  if (ctx && ctx.waitUntil) ctx.waitUntil(correos); else await correos;
  return json({ ok: true, evento: 'broker-' + id });
}

async function avisos(env, s) {
  if (!env.BREVO_API_KEY) return;
  const sender = { name: 'Pulso Inversor', email: env.SENDER_EMAIL || DEFAULT_SENDER };
  const origen = (() => { try { const u = JSON.parse(s.utm || '{}'); return [u.utm_source, u.utm_campaign].filter(Boolean).join(' · '); } catch (e) { return ''; } })();
  await brevo(env, {
    sender, to: AVISO_A, replyTo: { email: s.email, name: s.nombre },
    subject: `Nuevo broker interesado: ${s.nombre} (${s.perfil})`,
    htmlContent: plantilla({
      preheader: `${s.perfil} · cartera ${s.cartera}. Llámalo pronto.`, eyebrow: 'Programa para ejecutivos comerciales', titulo: `${esc(s.nombre)} postuló al programa para ejecutivos comerciales`,
      cuerpo: P('Llegó una postulación desde brokers.pulsoinversor.cl. Un ejecutivo debe llamarlo para conocer su cartera y explicarle el convenio.')
        + bloqueResumen([`Nombre: ${s.nombre}`, `Teléfono: ${s.tel}`, `Correo: ${s.email}`, `Empresa: ${s.empresa || '—'}`, `A qué se dedica: ${s.perfil}`, `Clientes en cartera: ${s.cartera}`, `Acepta publicidad: ${s.publicidad ? 'sí' : 'no'}`, ...(origen ? [`Origen: ${origen}`] : [])])
        + (s.mensaje ? P('<strong>Comentarios:</strong> ' + esc(s.mensaje)) : '')
        + P('<a href="https://www.pulsoinversor.cl/asesores?v=brokers">Ver todas las postulaciones en el portal</a>'),
      pie: 'Aviso automático del programa para ejecutivos comerciales de Pulso Inversor. Responde este correo para escribirle directamente.',
    }),
    tags: ['brokers-aviso'],
  });
  await brevo(env, {
    sender, to: [{ email: s.email, name: s.nombre }],
    subject: 'Recibimos tu postulación al programa para ejecutivos comerciales de Pulso Inversor',
    htmlContent: plantilla({
      preheader: 'Un ejecutivo de Pulso Inversor te contactará pronto.', eyebrow: 'Programa para ejecutivos comerciales', titulo: `Hola ${esc(s.nombre.split(' ')[0])}, recibimos tus datos`,
      cuerpo: P('Gracias por tu interés en el programa para ejecutivos comerciales de Pulso Inversor. Un ejecutivo te llamará pronto para conocer tu cartera y explicarte cómo trabajamos: comisiones, material, capacitación y acompañamiento en tus reuniones.')
        + P('Mientras tanto, puedes conocer las estrategias que ofrecerías a tus clientes en <a href="https://www.pulsoinversor.cl/inversiones">www.pulsoinversor.cl/inversiones</a>.'),
      pie: 'Pulso Inversor SpA · Una empresa de Grupo Matchmaking. Operaciones bajo contratos civiles firmados ante notario. Toda inversión tiene riesgos.',
    }),
    tags: ['brokers-acuse'],
  });
}

/* ---------- Portal de asesores: pestaña Brokers ---------- */
export async function vistaBrokers(env, url) {
  await tabla(env);
  const filas = (await env.DB.prepare('SELECT * FROM socios ORDER BY id DESC LIMIT 1000').all()).results || [];
  const f = (iso) => new Date(iso).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const ult30 = filas.filter((s) => Date.parse(s.creado) >= Date.now() - 30 * 864e5).length;
  let h = `<h1>Programa para ejecutivos comerciales</h1><p class="sub">Ejecutivos comerciales (brokers, ejecutivos bancarios, asesores financieros y otros) que postularon en <a href="https://${DOMINIO_BROKERS}/" target="_blank" rel="noopener">${DOMINIO_BROKERS}</a>. Cada postulación avisa por correo a los administradores; un ejecutivo debe llamar.</p>
<div class="barra"><span class="chip on">${filas.length} en total</span><span class="chip">${ult30} en los últimos 30 días</span><a class="btn peq" href="/asesores/brokers.csv">Descargar CSV</a><input id="buscar" type="search" placeholder="Buscar…" style="max-width:280px"></div>`;
  if (!filas.length) return h + '<p class="vacio">Todavía no hay postulaciones.</p>';
  h += `<div class="tabla"><table><thead><tr><th>Fecha</th><th>Nombre</th><th>Contacto</th><th>A qué se dedica</th><th>Cartera</th><th>Comentarios</th><th>Origen</th></tr></thead><tbody>${filas.map((s) => {
    let o = ''; try { const u = JSON.parse(s.utm || '{}'); o = [u.utm_source, u.utm_campaign].filter(Boolean).join(' · '); } catch (e) {}
    return `<tr data-fila><td>${esc(f(s.creado))}</td><td><strong>${esc(s.nombre)}</strong>${s.empresa ? '<br><small>' + esc(s.empresa) + '</small>' : ''}</td><td><a href="tel:${esc(s.telefono)}">${esc(s.telefono)}</a><br><small><a href="mailto:${esc(s.email)}">${esc(s.email)}</a></small></td><td>${esc(s.perfil)}</td><td>${esc(s.cartera)}</td><td><small>${esc(s.mensaje || '—')}</small></td><td><small>${esc(o || 'directo')}</small>${s.publicidad ? '<br><span class="pill ok">Acepta publicidad</span>' : ''}</td></tr>`;
  }).join('')}</tbody></table></div>`;
  return h;
}

export async function csvBrokers(env) {
  await tabla(env);
  const filas = (await env.DB.prepare('SELECT * FROM socios ORDER BY id DESC').all()).results || [];
  const c = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const out = [['Fecha', 'Nombre', 'Correo', 'Teléfono', 'Empresa', 'A qué se dedica', 'Cartera', 'Comentarios', 'Acepta publicidad', 'UTM'].map(c).join(';'),
    ...filas.map((s) => [s.creado, s.nombre, s.email, s.telefono, s.empresa, s.perfil, s.cartera, s.mensaje, s.publicidad ? 'sí' : 'no', s.utm].map(c).join(';'))];
  return new Response('﻿' + out.join('\r\n'), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="brokers-pulso.csv"', 'cache-control': 'no-store' } });
}
