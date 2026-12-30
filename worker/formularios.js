// Pulso Inversor · Formularios de Meta (Lead Ads) → consolidado, match con asesor y mensajes.
//
// Meta avisa cada respuesta de formulario al mismo webhook de la app de Meta (/api/meta-comentarios, campo "leadgen"
// de la página). Por cada respuesta (pedido de la usuaria 2026-12-11):
//   1) Se guarda en D1 (tabla formularios) → pestaña "Formularios" del portal de ejecutivos comerciales.
//   2) respond.io (desde el 30-dic-2026): contacto nuevo con etiqueta "Formulario Meta", campos estrategia_pulso y
//      monto_pulso, WhatsApp con la plantilla PLANTILLA_ASESOR ({{2}} = «el equipo de asesores») y conversación con
//      Lorenzo, que deriva con los workflows de respond.io. Antes (22–30 dic) iba todo a Jessica Valenzuela.
// Si el contacto ya existe en respond.io, no se le escribe ni se reasigna: solo etiqueta, nota y campos vacíos.
// Si Meta o respond.io fallan, el cron lo reintenta (hasta 5 veces).
//
// Requisitos en Meta (developers.facebook.com, app de comentarios): Webhooks › Page › campo "leadgen" suscrito;
// token de la página con permiso leads_retrieval; la página suscrita a la app con el campo leadgen (botón en el portal).

import { VERSION } from './meta.js';
import { ASESORES, brevo, plantilla, P, boton, esc, DEFAULT_SENDER, SITIO } from './comun.js';
import { telefonoChile, CANAL_WHATSAPP, USUARIO_LORENZO } from './respondio.js';

export const PLANTILLA_ASESOR = 'pulso_formulario_asesor';
const PLANTILLA_EDAD = 'pulso_formulario_meta_edad';
const USUARIOS_RIO = { 'Renato Vargas': 76274645, 'Pamela Herrera': 76274731, 'Jessica Valenzuela': 76253648 };
const ETIQUETA = 'Formulario Meta';
const RIO = 'https://api.respond.io/v2';

let tablaLista = false;
export async function tablaFormularios(env) {
  if (tablaLista) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS formularios (
    leadgen_id TEXT PRIMARY KEY, creado TEXT, recibido TEXT, form_id TEXT, form_nombre TEXT, ad_id TEXT, ad_nombre TEXT, campana TEXT,
    nombre TEXT, telefono TEXT, email TEXT, edad TEXT, monto TEXT, respuestas TEXT, asesor TEXT, estado TEXT, detalle TEXT,
    intentos INTEGER DEFAULT 0, contacto TEXT, historico INTEGER DEFAULT 0)`).run();
  // Casilla «Llamado» del portal (pedido de la usuaria, 22-dic-2026): cuándo y quién la marcó.
  for (const col of ['llamado TEXT', 'llamado_por TEXT']) await env.DB.prepare(`ALTER TABLE formularios ADD COLUMN ${col}`).run().catch(() => {});
  tablaLista = true;
}

/* ---------- Meta ---------- */
let tokenPagina = null;
async function token(env) {
  if (tokenPagina) return tokenPagina;
  try {
    const r = await fetch(`https://graph.facebook.com/${VERSION}/${env.META_PAGE_ID}?fields=access_token&access_token=${encodeURIComponent(env.META_PAGE_TOKEN)}`);
    const d = await r.json();
    tokenPagina = d.access_token || env.META_PAGE_TOKEN;
  } catch (e) { tokenPagina = env.META_PAGE_TOKEN; }
  return tokenPagina;
}
async function graph(env, ruta, { metodo = 'GET', cuerpo, tok } = {}) {
  const t = tok || await token(env);
  const sep = ruta.includes('?') ? '&' : '?';
  const r = await fetch(`https://graph.facebook.com/${VERSION}/${ruta}${metodo === 'GET' ? sep + 'access_token=' + encodeURIComponent(t) : ''}`, metodo === 'GET' ? {} : {
    method: metodo, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...(cuerpo || {}), access_token: t }),
  });
  const txt = await r.text();
  if (!r.ok) throw new Error(`Meta ${r.status}: ${txt.replace(/EAA\w+/g, '[token]').slice(0, 300)}`);
  return txt ? JSON.parse(txt) : {};
}

// Avisos "leadgen" dentro del webhook de la página.
export function leadsDelAviso(d) {
  const lista = [];
  if (!d || d.object !== 'page') return lista;
  for (const e of d.entry || []) for (const ch of e.changes || []) {
    if (ch.field === 'leadgen' && ch.value && ch.value.leadgen_id) lista.push(String(ch.value.leadgen_id));
  }
  return lista;
}

const formNombres = new Map();
async function nombreFormulario(env, id) {
  if (!id) return '';
  if (!formNombres.has(id)) formNombres.set(id, await graph(env, `${id}?fields=name`).then((f) => f.name || '', () => ''));
  return formNombres.get(id);
}

// Lee los campos del formulario sin depender de cómo se llamen las preguntas.
export function leerCampos(fieldData) {
  const campos = (fieldData || []).map((f) => [String(f.name || ''), (f.values || []).join(', ')]);
  const busca = (re) => (campos.find(([n]) => re.test(n.toLowerCase())) || [])[1] || '';
  const nombre = busca(/^full_name$|nombre_completo|^nombre$/) || [busca(/^first_name$|^nombre$/), busca(/^last_name$|apellido/)].filter(Boolean).join(' ');
  return {
    nombre: nombre.trim(),
    telefono: busca(/phone|tel[eé]fono|celular|whatsapp/),
    email: busca(/e-?mail|correo/),
    edad: busca(/edad|age|años/),
    monto: busca(/monto|invertir|inversi[oó]n|capital/),
    respuestas: campos,
  };
}

// "Hasta 40" → 30; "41 a 50" → 41; "51 y más" → 51; "35" → 35. Sin número → null.
export function edadDesdeTexto(t) {
  const s = String(t || '').toLowerCase();
  if (!s) return null;
  if (/hasta|menos de|menor/.test(s)) return 30;
  const n = s.match(/\d{2}/);
  return n ? parseInt(n[0], 10) : null;
}

/* ---------- respond.io ---------- */
async function rio(env, metodo, ruta, cuerpo) {
  const r = await fetch(RIO + ruta, {
    method: metodo, headers: { Authorization: 'Bearer ' + env.RESPONDIO_TOKEN, 'content-type': 'application/json', accept: 'application/json' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const t = await r.text();
  if (r.status === 404 && metodo === 'GET') return null;
  if (!r.ok) throw new Error(`respond.io ${metodo} ${ruta.split('/').slice(0, 3).join('/')} ${r.status}: ${t.slice(0, 200)}`);
  try { return JSON.parse(t); } catch (e) { return {}; }
}
// «Estrategia Pulso» y «Monto Pulso» desde el formulario. El monto es el piso del tramo («5M a 25M» → 5.000.000,
// «Más de 100M» → 100.000.000), igual que lo guardan los flujos. El formulario no pregunta estrategia: va «Renta de Capital».
const ESTRATEGIA_FORMULARIO = 'Renta de Capital';
function camposPulso(c) {
  const out = [{ name: 'estrategia_pulso', value: ESTRATEGIA_FORMULARIO }];
  const m = String(c.monto || '').replace(/\.(?=\d{3})/g, '').match(/(\d+(?:,\d+)?)/);
  if (m) { const x = parseFloat(m[1].replace(',', '.')); const n = Math.round(x >= 1000 ? x : x * 1e6); if (n > 0) out.push({ name: 'monto_pulso', value: n }); }
  return out;
}
// Guarda los campos de a uno: si respond.io rechaza uno (p. ej. un valor fuera de la lista), los demás quedan igual.
async function guardarCampos(env, id, datos, campos) {
  let ok = 0;
  const base = { firstName: datos.firstName || '', lastName: datos.lastName || '', phone: datos.phone, email: datos.email || undefined };
  for (const f of campos) await rio(env, 'POST', `/contact/create_or_update/${id}`, { ...base, custom_fields: [f] }).then(() => ok++, (e) => console.error('formulario campo', f.name, e.message));
  return ok;
}
// Nota interna en la conversación de respond.io con las respuestas del formulario, para que el ejecutivo comercial las vea en el chat
// (pedido de la usuaria, 22-dic-2026). Los comentarios solo los ve el equipo, no la persona.
function notaFormulario(base, respuestas) {
  const fecha = new Date(base.creado).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const lineas = respuestas.filter(([n]) => !/^formulario meta$/i.test(n)).map(([n, v]) => `• ${n.replace(/_/g, ' ')}: ${v}`);
  return [`Formulario de Meta (${fecha})`, base.form_nombre ? `Formulario: ${base.form_nombre}` : '', base.ad_nombre ? `Anuncio: ${base.ad_nombre}` : '', '', ...lineas].filter((x, i) => x || i === 3).join('\n').slice(0, 1800);
}
let cachePlantillas = null;
export async function plantillasAprobadas(env) {
  if (cachePlantillas && Date.now() - cachePlantillas.t < 10 * 60e3) return cachePlantillas.v;
  // respond.io entrega las plantillas por páginas (10 por defecto): se recorren todas.
  const items = [];
  let ruta = `/space/channel/${CANAL_WHATSAPP}/template?limit=100`;
  for (let i = 0; ruta && i < 10; i++) {
    const d = await rio(env, 'GET', ruta);
    const lote = (d && d.items) || [];
    items.push(...lote);
    const sig = lote.length && d.pagination && d.pagination.next;
    ruta = sig ? sig.replace(RIO, '') : null;
  }
  const v = new Map(items.filter((t) => t.status === 'approved').map((t) => [t.name, t.languageCode || 'es_CL']));
  cachePlantillas = { t: Date.now(), v };
  return v;
}

/* ---------- Proceso de una respuesta ---------- */
// historico = true: solo se guarda en el consolidado (importación de respuestas antiguas, sin mensajes ni asignación).
export async function procesarLead(env, leadgenId, { historico = false } = {}) {
  await tablaFormularios(env);
  const ahora = new Date().toISOString();
  await env.DB.prepare('INSERT OR IGNORE INTO formularios (leadgen_id, recibido, estado, intentos, historico) VALUES (?, ?, ?, 0, ?)').bind(leadgenId, ahora, 'recibido', historico ? 1 : 0).run();
  const fila = await env.DB.prepare('SELECT estado, intentos, historico FROM formularios WHERE leadgen_id = ?').bind(leadgenId).first();
  if (!fila || !['recibido', 'error'].includes(fila.estado)) return { omitido: 'ya procesado' };
  const guardar = (campos) => {
    const k = Object.keys(campos);
    return env.DB.prepare(`UPDATE formularios SET ${k.map((x) => x + ' = ?').join(', ')} WHERE leadgen_id = ?`).bind(...k.map((x) => campos[x]), leadgenId).run();
  };
  let lead;
  try {
    lead = await graph(env, `${leadgenId}?fields=created_time,field_data,ad_id,ad_name,adset_name,campaign_name,form_id,platform`);
  } catch (e) {
    await guardar({ estado: 'error', detalle: 'No se pudo leer en Meta: ' + e.message.slice(0, 250), intentos: (fila.intentos || 0) + 1 });
    return { error: e.message };
  }
  const c = leerCampos(lead.field_data);
  const fono = telefonoChile(c.telefono);
  const base = {
    creado: lead.created_time ? new Date(lead.created_time).toISOString() : ahora, form_id: lead.form_id || '', form_nombre: await nombreFormulario(env, lead.form_id),
    ad_id: lead.ad_id || '', ad_nombre: lead.ad_name || '', campana: lead.campaign_name || '', nombre: c.nombre.slice(0, 120),
    telefono: fono ? fono.slice(3) : String(c.telefono || '').slice(0, 30), email: String(c.email || '').trim().toLowerCase().slice(0, 160),
    edad: c.edad.slice(0, 60), monto: c.monto.slice(0, 80), respuestas: JSON.stringify(c.respuestas).slice(0, 4000),
  };
  if (fila.historico || historico) {
    // Respuestas antiguas: se busca quién la atiende hoy en respond.io (si ya existe), sin tocar nada.
    let asesor = '';
    if (fono) { const ch = await env.DB.prepare('SELECT asesor, asignado FROM mkt_chats WHERE telefono = ? LIMIT 1').bind(fono.slice(3)).first().catch(() => null); asesor = (ch && (ch.asesor || ch.asignado)) || ''; }
    await guardar({ ...base, asesor, estado: 'historico', detalle: 'Importado (sin mensajes)' });
    return { ok: true, historico: true };
  }

  // Desde el 30-dic-2026 (pedido del equipo): el formulario crea el contacto, llena «Estrategia Pulso» y «Monto Pulso»,
  // manda la plantilla PLANTILLA_ASESOR con {{2}} = «el equipo de asesores» y deja la conversación con Lorenzo, que deriva
  // con los workflows de respond.io. Si el contacto ya existía en respond.io, no se le escribe ni se reasigna.
  // (Antes, 22–30 dic: todo a Jessica Valenzuela con su nombre en la plantilla y etapa «Derivado a asesor».)
  const asesor = 'Lorenzo';
  const pasos = [];
  let estado = 'asignado', detalle = '';
  const campos = camposPulso(c);
  try {
    if (!env.RESPONDIO_TOKEN) throw new Error('falta RESPONDIO_TOKEN');
    if (!fono) { estado = 'sin_telefono'; detalle = 'El teléfono del formulario no parece un celular chileno: no se pudo escribir por WhatsApp.'; }
    else {
      const id = encodeURIComponent('phone:' + fono);
      const actual = await rio(env, 'GET', `/contact/${id}`);
      if (actual && actual.id) {
        // Ya existe en respond.io: solo se registra (etiqueta, nota y campos vacíos); sin plantilla ni reasignación.
        const quien = actual.assignee ? [actual.assignee.firstName, actual.assignee.lastName].filter(Boolean).join(' ') : '';
        await rio(env, 'POST', `/contact/${id}/tag`, [ETIQUETA]).catch(() => {});
        await rio(env, 'POST', `/contact/${id}/comment`, { text: notaFormulario(base, c.respuestas) }).catch((e) => console.error('formulario nota', e.message));
        const vacios = campos.filter((f) => !((actual.custom_fields || []).find((x) => x.name === f.name) || {}).value);
        if (vacios.length) await guardarCampos(env, id, actual, vacios);
        await guardar({ ...base, asesor: quien || 'Sin asignar', contacto: String(actual.id), estado: 'ya_en_conversacion', detalle: `Ya existía en respond.io${quien ? ' (con ' + quien + ')' : ''}: no se le escribió ni se reasignó.` });
        return { ok: true, estado: 'ya_en_conversacion' };
      }
      const partes = (c.nombre || '').trim().split(/\s+/);
      const datos = { firstName: partes[0] || '', lastName: partes.slice(1).join(' '), phone: fono, email: base.email || undefined, language: 'es', countryCode: 'CL' };
      const contacto = await rio(env, 'POST', `/contact/create_or_update/${id}`, datos);
      pasos.push('contacto');
      if (await guardarCampos(env, id, datos, campos)) pasos.push('campos');
      await rio(env, 'POST', `/contact/${id}/tag`, [ETIQUETA]).then(() => pasos.push('etiqueta'), (e) => console.error('formulario etiqueta', e.message));
      await rio(env, 'POST', `/contact/${id}/comment`, { text: notaFormulario(base, c.respuestas) }).then(() => pasos.push('nota'), (e) => console.error('formulario nota', e.message));
      const aprobadas = await plantillasAprobadas(env);
      if (aprobadas.has(PLANTILLA_ASESOR)) {
        await rio(env, 'POST', `/contact/${id}/message`, { channelId: CANAL_WHATSAPP, message: { type: 'whatsapp_template', template: {
          name: PLANTILLA_ASESOR, languageCode: aprobadas.get(PLANTILLA_ASESOR),
          components: [{ type: 'body', parameters: [{ type: 'text', text: partes[0] || 'Hola' }, { type: 'text', text: 'el equipo de asesores' }] }],
        } } });
        pasos.push('mensaje');
      } else { estado = 'asignado_sin_mensaje'; detalle = `La plantilla ${PLANTILLA_ASESOR} no está aprobada: quedó con Lorenzo sin mensaje.`; }
      await rio(env, 'POST', `/contact/${id}/conversation/assignee`, { assignee: USUARIO_LORENZO }).then(() => pasos.push('asignado a Lorenzo'), (e) => { pasos.push('sin asignar'); console.error('formulario asignar', e.message); });
      base.contacto = String((contacto && (contacto.contactId || contacto.id)) || '');
    }
  } catch (e) {
    await guardar({ ...base, asesor, estado: 'error', detalle: (pasos.join(' > ') + ' · ' + e.message).slice(0, 300), intentos: (fila.intentos || 0) + 1 });
    return { error: e.message };
  }
  await guardar({ ...base, asesor, estado, detalle: detalle || pasos.join(' > ') });
  return { ok: true, estado, asesor, pasos };
}

const ESTADO_TXT = {
  asignado: 'Asignado y WhatsApp enviado', asignado_sin_mensaje: 'Asignado · falta escribirle', ya_en_conversacion: 'Ya estaba en conversación',
  sin_telefono: 'Sin celular válido', error: 'Error (se reintenta)', recibido: 'Recibido', historico: 'Importado',
};
export const estadoTxt = (e) => ESTADO_TXT[e] || e || '';

async function avisoAsesor(env, f, estado) {
  const p = ASESORES.flatMap((g) => g.personas || []).find((x) => x.nombre === f.asesor);
  if (!p || !p.email) return;
  const filas = JSON.parse(f.respuestas || '[]').map(([n, v]) => `<tr><td style="padding:6px 8px;color:#4E5A56;font-size:13px;border-bottom:1px solid #E3E8E1">${esc(n.replace(/_/g, ' '))}</td><td style="padding:6px 8px;font-size:14px;border-bottom:1px solid #E3E8E1"><strong>${esc(v)}</strong></td></tr>`).join('');
  const qué = estado === 'asignado' ? 'Ya le escribimos por WhatsApp presentándote como su ejecutivo comercial. Revisa el chat en respond.io y sigue la conversación.'
    : estado === 'ya_en_conversacion' ? 'Esta persona ya estaba conversando contigo en respond.io: completó además un formulario. No le enviamos otro mensaje.'
    : estado === 'sin_telefono' ? 'El celular del formulario no es válido, así que no pudimos escribirle por WhatsApp. Contáctala por correo o llamada.'
    : 'Quedó asignada a ti en respond.io, pero todavía no le escribimos: envíale un mensaje (plantilla "hola_comoestas") y preséntate.';
  await brevo(env, {
    sender: { name: 'Pulso Inversor', email: env.SENDER_EMAIL || DEFAULT_SENDER }, to: [{ email: p.email, name: p.nombre }],
    subject: `Nuevo lead de formulario Meta: ${f.nombre || 'sin nombre'}`,
    htmlContent: plantilla({
      preheader: `${f.nombre || 'Una persona'} completó un formulario de Meta y quedó asignada a ti.`,
      eyebrow: 'Formulario de Meta', titulo: `${esc(f.nombre || 'Nuevo lead')} quedó asignado a ti`,
      cuerpo: P(qué) + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 16px">${filas}</table>`
        + P(`<span style="color:#4E5A56;font-size:13px">Formulario: ${esc(f.form_nombre || '—')} · Anuncio: ${esc(f.ad_nombre || '—')}</span>`),
      botones: boton('Abrir respond.io', 'https://app.respond.io/') + ' ' + boton('Ver en el portal', `${SITIO}/asesores?v=formularios`, false),
      pie: 'Aviso interno del equipo de Pulso Inversor.',
    }),
    tags: ['formulario-meta'],
  }, f.email);
}

// Cron: reintenta las respuestas con error (máx. 5 intentos).
export async function reintentarFormularios(env) {
  await tablaFormularios(env);
  const r = await env.DB.prepare("SELECT leadgen_id FROM formularios WHERE estado IN ('error', 'recibido') AND intentos < 5 AND recibido < ? LIMIT 10").bind(new Date(Date.now() - 2 * 60e3).toISOString()).all();
  const ids = (r.results || []).map((x) => x.leadgen_id);
  for (const id of ids) await procesarLead(env, id).catch((e) => console.error('formulario reintento', id, e.message));
  return ids.length ? { reintentados: ids.length } : null;
}

// Cron cada 5 min: respaldo del webhook (22-dic-2026). Meta no está entregando los avisos «leadgen», así que se
// revisan los formularios activos y toda respuesta de los últimos 2 días que no esté en el consolidado se procesa
// completa (match con asesor, respond.io, WhatsApp y aviso), igual que si hubiera llegado por el webhook.
export async function buscarNuevosFormularios(env) {
  if (!env.META_PAGE_TOKEN || !env.META_PAGE_ID) return null;
  await tablaFormularios(env);
  const desde = Math.floor((Date.now() - 2 * 864e5) / 1000);
  const forms = ((await graph(env, `${env.META_PAGE_ID}/leadgen_forms?fields=id,status&limit=100`)).data || []).filter((f) => f.status === 'ACTIVE');
  let nuevos = 0;
  for (const f of forms) {
    const d = await graph(env, `${f.id}/leads?fields=id&limit=100&filtering=${encodeURIComponent(JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: desde }]))}`);
    for (const l of d.data || []) {
      const ya = await env.DB.prepare('SELECT 1 FROM formularios WHERE leadgen_id = ?').bind(String(l.id)).first();
      if (ya) continue;
      nuevos++;
      await procesarLead(env, String(l.id)).catch((e) => console.error('formulario nuevo', l.id, e.message));
    }
  }
  return nuevos ? { nuevos } : null;
}

/* ---------- Diagnóstico y configuración (portal, solo administradores) ---------- */
export async function diagnostico(env) {
  const r = { faltan: ['META_PAGE_TOKEN', 'META_PAGE_ID', 'META_APP_SECRET', 'META_WEBHOOK_TOKEN', 'RESPONDIO_TOKEN'].filter((k) => !env[k]) };
  if (r.faltan.length) return r;
  const t = await token(env);
  r.permisos = await graph(env, `debug_token?input_token=${encodeURIComponent(t)}`, { tok: t }).then((d) => (d.data && d.data.scopes) || [], (e) => 'error: ' + e.message.slice(0, 160));
  r.suscripcion = await graph(env, `${env.META_PAGE_ID}/subscribed_apps`).then((d) => (d.data || []).map((a) => ({ app: a.name || a.id, campos: a.subscribed_fields || [] })), (e) => 'error: ' + e.message.slice(0, 160));
  r.formularios = await graph(env, `${env.META_PAGE_ID}/leadgen_forms?fields=id,name,status,leads_count&limit=100`).then((d) => d.data || [], (e) => 'error: ' + e.message.slice(0, 200));
  r.plantilla = await plantillasAprobadas(env).then((m) => m.has(PLANTILLA_ASESOR), () => null);
  await tablaFormularios(env);
  r.ultimo = await env.DB.prepare('SELECT MAX(recibido) u, COUNT(*) n FROM formularios WHERE historico = 0').first();
  return r;
}

// Suscribe la página a la app con el campo leadgen, sin quitar los campos que ya tenía (feed para comentarios, etc.).
export async function activarLeadgen(env) {
  const d = await graph(env, `${env.META_PAGE_ID}/subscribed_apps`);
  const actuales = new Set(((d.data || [])[0] || {}).subscribed_fields || ['feed']);
  actuales.add('leadgen');
  return graph(env, `${env.META_PAGE_ID}/subscribed_apps`, { metodo: 'POST', cuerpo: { subscribed_fields: [...actuales].join(',') } });
}

// Trae al consolidado las respuestas de los últimos `dias` días de todos los formularios (sin mensajes ni asignación).
export async function importarHistorico(env, dias = 30) {
  await tablaFormularios(env);
  const desde = Math.floor((Date.now() - dias * 864e5) / 1000);
  const forms = (await graph(env, `${env.META_PAGE_ID}/leadgen_forms?fields=id,name&limit=100`)).data || [];
  let n = 0;
  for (const f of forms) {
    let url = `${f.id}/leads?fields=id&limit=100&filtering=${encodeURIComponent(JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: desde }]))}`;
    for (let pag = 0; url && pag < 10; pag++) {
      const d = await graph(env, url);
      for (const l of d.data || []) {
        const ya = await env.DB.prepare('SELECT 1 FROM formularios WHERE leadgen_id = ?').bind(l.id).first();
        if (!ya) { await procesarLead(env, l.id, { historico: true }); n++; }
      }
      const sig = d.paging && d.paging.next;
      url = sig ? sig.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+\//, '').replace(/([?&])access_token=[^&]*&?/, '$1') : null;
    }
  }
  return { importados: n, formularios: forms.length };
}

export async function marcarLlamado(env, leadgenId, si, quien) {
  await tablaFormularios(env);
  return env.DB.prepare('UPDATE formularios SET llamado = ?, llamado_por = ? WHERE leadgen_id = ?').bind(si ? new Date().toISOString() : null, si ? quien : null, leadgenId).run();
}

export async function listaFormularios(env, { asesor, dias }) {
  await tablaFormularios(env);
  const desde = new Date(Date.now() - dias * 864e5).toISOString();
  const q = asesor
    ? env.DB.prepare('SELECT * FROM formularios WHERE COALESCE(creado, recibido) >= ? AND asesor = ? ORDER BY COALESCE(creado, recibido) DESC LIMIT 1000').bind(desde, asesor)
    : env.DB.prepare('SELECT * FROM formularios WHERE COALESCE(creado, recibido) >= ? ORDER BY COALESCE(creado, recibido) DESC LIMIT 2000').bind(desde);
  const filas = (await q.all()).results || [];
  // Etapa actual en respond.io (por teléfono).
  const tels = [...new Set(filas.map((f) => f.telefono).filter(Boolean))];
  const etapas = new Map();
  for (let i = 0; i < tels.length; i += 90) {
    const parte = tels.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT telefono, etapa, asesor_resp FROM mkt_chats WHERE telefono IN (${parte.map(() => '?').join(',')})`).bind(...parte).all().catch(() => ({ results: [] }));
    for (const x of r.results || []) etapas.set(x.telefono, x);
  }
  return filas.map((f) => ({ ...f, rio: etapas.get(f.telefono) || null }));
}
