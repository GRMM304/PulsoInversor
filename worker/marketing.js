// Panel de marketing de Pulso Inversor (portal de ejecutivos comerciales › Marketing, solo administradores).
// Muestra el flujo completo: anuncio en Meta → landing → WhatsApp (respond.io) → Lorenzo → derivación → respuesta del
// asesor → reunión (Brevo o presencial) → realizada → invirtió, con tiempos de respuesta y comparación de ejecutivos comerciales.
//
// Fuentes:
//  - respond.io (RESPONDIO_TOKEN): el cron sincroniza cada 5 minutos los contactos y sus mensajes en la tabla D1
//    mkt_chats (una fila por contacto con los tiempos ya calculados). El webhook de respond.io (crm.js) marca el
//    contacto como "sucio" para que se revise en la siguiente pasada.
//  - Meta Ads vía Windsor.ai (WINDSOR_API_KEY): una vez por hora, por día y anuncio, en mkt_cache.
//  - D1 propia: recordatorios (reuniones Brevo), presenciales (registradas en el portal), simulaciones, wa_ref.
import { esc, ASESORES, tramosDelDia } from './comun.js';

const RIO = 'https://api.respond.io/v2';
const WINDSOR = 'https://connectors.windsor.ai';
const CUENTA_META = '1643969130792978';
const TZ = 'America/Santiago';
const USUARIO_LORENZO = 76268113;
// Flujo de respond.io que deriva al ejecutivo comercial ("Un ejecutivo de nuestro equipo se comunicará contigo…").
const FLUJO_DERIVACION = 1794867019440218;
// Flujo de seguimiento automático a quien dejó de responder.
const FLUJO_SEGUIMIENTO = 1794930159473108;
// Canales de respond.io del espacio Pulso Inversor.
const CANALES = { 580663: 'WhatsApp', 576906: 'Instagram', 576955: 'Messenger', 580819: 'Chat del sitio' };
// Mensajes con que parte el chat: los anuncios de Meta a WhatsApp y los botones del sitio traen un texto fijo.
const ORIGENES_TEXTO = [
  [/^¡?hola!?\s*quiero?j?\s*agendar una reuni[oó]n!?/i, 'Anuncio Meta a WhatsApp'],
  [/^turno:/i, 'Anuncio Meta · Minería'],
  [/simular cu[aá]nto obtendr/i, 'Anuncio Meta · Simular'],
  [/agendar una reuni[oó]n con un (?:asesor|ejecutivo comercial) de pulso|reuni[oó]n presencial en la oficina/i, 'Sitio web'],
  [/vi el video de/i, 'Landing de video'],
  [/agendar una reuni[oó]n con un ejecutivo/i, 'Botón "agendar con un ejecutivo"'],
];
const DIAS_SINC = 120;                     // solo se sincronizan contactos creados en los últimos 120 días

/* ---------- Tablas ---------- */
let tablasListas = false;
export async function tablasMarketing(env) {
  if (tablasListas) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS mkt_chats (contacto TEXT PRIMARY KEY, creado TEXT, nombre TEXT, email TEXT, telefono TEXT,
      etapa TEXT, asignado TEXT, etiquetas TEXT, monto INTEGER, origen TEXT, canal TEXT, primer_msg TEXT, lorenzo_resp TEXT, derivado TEXT,
      asesor TEXT, asesor_resp TEXT, ultimo_in TEXT, ultimo_out TEXT, esperando TEXT, msgs_in INTEGER, msgs_lorenzo INTEGER, msgs_asesor INTEGER,
      seguimientos INTEGER, revisado TEXT, ultimo_msg TEXT, sucio INTEGER DEFAULT 1)`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_mkt_creado ON mkt_chats(creado)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS mkt_cache (clave TEXT PRIMARY KEY, valor TEXT, actualizado TEXT)'),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS presenciales (id INTEGER PRIMARY KEY AUTOINCREMENT, creado TEXT, autor TEXT, asesor TEXT,
      nombre TEXT, contacto TEXT, inicio TEXT, lugar TEXT, estado TEXT, nota TEXT)`),
  ]);
  // Último mensaje escrito por el ejecutivo comercial (pedido de la usuaria, 22-dic-2026).
  for (const col of ['ult_asesor_txt TEXT', 'ult_asesor_at TEXT']) await env.DB.prepare(`ALTER TABLE mkt_chats ADD COLUMN ${col}`).run().catch(() => {});
  tablasListas = true;
}

/* ---------- Utilidades ---------- */
const sinTildes = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
// "Renato Vargas Soriano" y "Renato Vargas" → "renato vargas"
export const clavePersona = (s) => sinTildes(s).toLowerCase().trim().split(/\s+/).slice(0, 2).join(' ');
const fono = (t) => { let d = String(t || '').replace(/\D/g, ''); if (d.startsWith('56')) d = d.slice(2); if (d.length === 8) d = '9' + d; return /^9\d{8}$/.test(d) ? d : ''; };
const correo = (e) => String(e || '').trim().toLowerCase();
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// Desfase de Chile respecto de UTC (en horas) en un instante dado. Formateador único y caché por hora: crear
// formateadores o usar toLocaleString miles de veces por página supera el límite de CPU del Worker (error 1102).
const FMT_CL = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const cacheDesfase = new Map();
function desfase(ms) {
  const k = Math.floor(ms / 36e5);
  let v = cacheDesfase.get(k);
  if (v == null) {
    const p = Object.fromEntries(FMT_CL.formatToParts(new Date(k * 36e5)).map((x) => [x.type, x.value]));
    v = Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - k * 36e5) / 36e5);
    if (cacheDesfase.size > 5000) cacheDesfase.clear();
    cacheDesfase.set(k, v);
  }
  return v;
}
// Hora de Chile como Date "corrida" (leer con getUTC*).
const local = (ms) => new Date(ms + desfase(ms) * 36e5);
const dd = (n) => String(n).padStart(2, '0');
const diaMes = (ms) => { const l = local(ms); return dd(l.getUTCDate()) + '/' + dd(l.getUTCMonth() + 1); };
// Minutos dentro del turno de quien responde entre dos instantes. quien: 'equipo' (Renato y Pamela, días hábiles
// 9:00–18:00) o 'turno' (Jessica: días hábiles 18:00–24:00, fines de semana y festivos todo el día). Ver comun.js.
export function minutosHabiles(a, b, quien = 'equipo') {
  if (!a || !b || b <= a) return 0;
  const off = desfase(a) * 36e5;
  let total = 0;
  const la = a + off, lb = b + off;                 // "hora local" expresada como UTC
  let dia = Math.floor(la / 864e5) * 864e5;
  for (let i = 0; dia < lb && i < 400; i++, dia += 864e5) {
    const f = new Date(dia).toISOString().slice(0, 10), w = new Date(dia).getUTCDay();
    for (const [d0, d1] of tramosDelDia(quien, f, w)) {
      const ini = Math.max(la, dia + d0 * 36e5), fin = Math.min(lb, dia + d1 * 36e5);
      if (fin > ini) total += (fin - ini) / 6e4;
    }
  }
  return total;
}
// ¿Hay asesor de turno en ese instante? (equipo o Jessica)
const enHorario = (ms) => {
  const l = local(ms), fecha = l.toISOString().slice(0, 10), hora = l.getUTCHours(), dow = l.getUTCDay();
  return [...tramosDelDia('equipo', fecha, dow), ...tramosDelDia('turno', fecha, dow)].some(([x, y]) => hora >= x && hora < y);
};
const turnoDe = (nombre) => (/jessica/i.test(nombre || '') ? 'turno' : 'equipo');

/* ---------- respond.io ---------- */
async function rio(env, ruta, opciones = {}) {
  for (let intento = 0; intento < 4; intento++) {
    const r = await fetch(ruta.startsWith('http') ? ruta : RIO + ruta, { ...opciones, headers: { Authorization: 'Bearer ' + env.RESPONDIO_TOKEN, accept: 'application/json', 'content-type': 'application/json', ...(opciones.headers || {}) } });
    if (r.status === 429) { await espera(1500 * (intento + 1)); continue; }
    const t = await r.text();
    if (!r.ok) throw new Error(`respond.io ${r.status}: ${t.slice(0, 160)}`);
    try { return JSON.parse(t); } catch (e) { return {}; }
  }
  throw new Error('respond.io 429 persistente');
}

async function usuariosRio(env) {
  const d = await rio(env, '/space/user');
  const m = {};
  for (const u of d.items || []) m[u.id] = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
  await guardarCache(env, 'rio_usuarios', m);
  return m;
}

// Resume la conversación de un contacto: tiempos de Lorenzo, derivación y respuesta del ejecutivo comercial.
export function resumirMensajes(msgs, usuarios) {
  const ms = [...msgs].sort((a, b) => Number(a.messageId) - Number(b.messageId));
  const t = (m) => Math.round(Number(m.messageId) / 1000);
  const src = (m) => (m.sender && m.sender.source) || '';
  const entrantes = ms.filter((m) => m.traffic === 'incoming');
  const r = { primer_msg: null, lorenzo_resp: null, derivado: null, asesor: null, asesor_resp: null, ultimo_in: null, ultimo_out: null, esperando: null, msgs_in: entrantes.length, msgs_lorenzo: 0, msgs_asesor: 0, seguimientos: 0, origen: null, canal: null, ultimo_msg: null, ult_asesor_txt: null, ult_asesor_at: null };
  if (ms.length) { r.ultimo_msg = iso(t(ms[ms.length - 1])); r.canal = String(ms[0].channelId || ''); }
  r.msgs_lorenzo = ms.filter((m) => src(m) === 'ai_agent').length;
  r.msgs_asesor = ms.filter((m) => src(m) === 'user').length;
  const ua = ms.filter((m) => src(m) === 'user').pop();
  if (ua) {
    const mm = ua.message || {};
    const txt = mm.text || (/template/i.test(mm.type || '') ? `[Plantilla${mm.template && mm.template.name ? ' ' + mm.template.name : ''}]` : mm.attachment && mm.attachment.type ? `[Archivo: ${mm.attachment.type}]` : mm.type ? `[${mm.type}]` : '');
    r.ult_asesor_txt = String(txt).replace(/\s+/g, ' ').trim().slice(0, 500) || null;
    r.ult_asesor_at = iso(t(ua));
  }
  r.seguimientos = ms.filter((m) => src(m) === 'workflow' && m.sender.workflowId === FLUJO_SEGUIMIENTO).length;
  // Origen del chat
  const primero = ms[0];
  const textoIn = entrantes.slice(0, 3).map((m) => (m.message && m.message.text) || '').join(' ');
  const ref = textoIn.match(/ref\.?\s*([A-Za-zÁÉÍÓÚáéíóú]+)-\w+/i);
  const t1 = ((entrantes[0] && entrantes[0].message && entrantes[0].message.text) || '').trim();
  if (ref) r.origen = 'Landing ' + ref[1].charAt(0).toUpperCase() + ref[1].slice(1).toLowerCase();
  else if (primero && primero.traffic === 'outgoing' && src(primero) === 'api') r.origen = 'Simulador del sitio';
  else if (r.canal && CANALES[r.canal] && r.canal !== '580663') r.origen = CANALES[r.canal];
  else { const o = ORIGENES_TEXTO.find(([re]) => re.test(t1)); if (o) r.origen = o[1]; }
  if (!entrantes.length) return r;
  const t0 = t(entrantes[0]);
  r.primer_msg = iso(t0);
  r.ultimo_in = iso(t(entrantes[entrantes.length - 1]));
  const lz = ms.find((m) => src(m) === 'ai_agent' && t(m) >= t0);
  if (lz) r.lorenzo_resp = iso(t(lz));
  const der = ms.find((m) => src(m) === 'workflow' && m.sender.workflowId === FLUJO_DERIVACION && t(m) >= t0);
  const humano = ms.find((m) => src(m) === 'user' && t(m) >= (der ? t(der) : t0));
  if (der) r.derivado = iso(t(der));
  else if (humano) {
    // Sin mensaje de derivación: se mide desde el último mensaje del cliente antes de que el ejecutivo comercial respondiera.
    const antes = entrantes.filter((m) => t(m) <= t(humano)).pop();
    r.derivado = iso(antes ? t(antes) : t0);
  }
  if (humano) { r.asesor_resp = iso(t(humano)); r.asesor = usuarios[humano.sender.userId] || String(humano.sender.userId); }
  const salientesReales = ms.filter((m) => m.traffic === 'outgoing' && ['user', 'ai_agent'].includes(src(m)));
  if (salientesReales.length) r.ultimo_out = iso(t(salientesReales[salientesReales.length - 1]));
  // Esperando: el último mensaje es del cliente y nadie (asesor o Lorenzo) le contestó después.
  const ultimo = ms[ms.length - 1];
  if (ultimo.traffic === 'incoming') r.esperando = iso(t(entrantes.filter((m) => !r.ultimo_out || t(m) > Date.parse(r.ultimo_out))[0] || ultimo));
  return r;
}

// Sincronización (cron cada 5 minutos). Devuelve un resumen para el log.
export async function sincronizarMarketing(env, { forzar = false, maxContactos = 60 } = {}) {
  if (!env.RESPONDIO_TOKEN) return null;
  const min = new Date().getUTCMinutes();
  if (!forzar && min % 5 !== 2) return null;
  await tablasMarketing(env);
  const out = { contactos: 0, revisados: 0, errores: 0 };
  // 1) Contactos (más nuevos primero) hasta DIAS_SINC atrás.
  const usuarios = (await leerCache(env, 'rio_usuarios', 24 * 60)) || await usuariosRio(env);
  const limite = Date.now() / 1000 - DIAS_SINC * 86400;
  let url = '/contact/list?limit=100', paginas = 0;
  const filas = [];
  while (url && paginas < 25) {
    const d = await rio(env, url, { method: 'POST', body: JSON.stringify({ search: '', timezone: TZ, filter: { $and: [] } }) });
    const items = d.items || [];
    for (const c of items) if (c.created_at >= limite) filas.push(c);
    paginas++;
    url = items.length && items[items.length - 1].created_at >= limite && d.pagination && d.pagination.next ? d.pagination.next : null;
    if (url) await espera(250);
  }
  out.contactos = filas.length;
  const campo = (c, k) => ((c.custom_fields || []).find((f) => f.name === k) || {}).value;
  const stmts = filas.map((c) => {
    const etiquetas = (c.tags || []).map((x) => (typeof x === 'string' ? x : x && (x.name || x.label))).filter(Boolean).join(', ');
    const asignado = c.assignee ? [c.assignee.firstName, c.assignee.lastName].filter(Boolean).join(' ') : '';
    return env.DB.prepare(`INSERT INTO mkt_chats (contacto, creado, nombre, email, telefono, etapa, asignado, etiquetas, monto, sucio) VALUES (?,?,?,?,?,?,?,?,?,1)
      ON CONFLICT(contacto) DO UPDATE SET nombre=excluded.nombre, email=excluded.email, telefono=excluded.telefono,
      sucio = CASE WHEN mkt_chats.etapa IS NOT excluded.etapa OR mkt_chats.asignado IS NOT excluded.asignado THEN 1 ELSE mkt_chats.sucio END,
      etapa=excluded.etapa, asignado=excluded.asignado, etiquetas=excluded.etiquetas, monto=excluded.monto
      WHERE mkt_chats.nombre IS NOT excluded.nombre OR mkt_chats.email IS NOT excluded.email OR mkt_chats.telefono IS NOT excluded.telefono
        OR mkt_chats.etapa IS NOT excluded.etapa OR mkt_chats.asignado IS NOT excluded.asignado
        OR mkt_chats.etiquetas IS NOT excluded.etiquetas OR mkt_chats.monto IS NOT excluded.monto`)
      .bind(String(c.id), new Date(c.created_at * 1000).toISOString(), [c.firstName, c.lastName].filter(Boolean).join(' ').trim(), correo(c.email), fono(c.phone), c.lifecycle || '', asignado, etiquetas, Number(campo(c, 'monto_pulso')) || null);
  });
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  // 2) Mensajes de los contactos que lo necesitan: nuevos o marcados, activos recientes cada 10 min, el resto 1 vez al día.
  const ahora = Date.now();
  const hace = (min) => new Date(ahora - min * 6e4).toISOString();
  const nuevos = (await env.DB.prepare('SELECT COUNT(*) n FROM mkt_chats WHERE revisado IS NULL').first()).n || 0;
  if (nuevos > maxContactos) maxContactos = Math.min(100, nuevos); // primera carga: más chats por pasada
  const pendientes = (await env.DB.prepare(`SELECT contacto FROM mkt_chats WHERE creado >= ? AND (
      revisado IS NULL OR sucio = 1
      OR (ultimo_msg >= ? AND revisado < ?)
      OR (creado >= ? AND revisado < ?)
      OR revisado < ?)
    ORDER BY (revisado IS NULL) DESC, sucio DESC, ultimo_msg DESC LIMIT ?`)
    .bind(new Date(limite * 1000).toISOString(), hace(3 * 1440), hace(10), hace(14 * 1440), hace(180), hace(1440), maxContactos).all()).results || [];
  for (const { contacto } of pendientes) {
    try {
      const d = await rio(env, `/contact/id:${contacto}/message/list?limit=100`);
      const r = resumirMensajes(d.items || [], usuarios);
      await env.DB.prepare(`UPDATE mkt_chats SET origen=?, canal=?, primer_msg=?, lorenzo_resp=?, derivado=?, asesor=?, asesor_resp=?, ultimo_in=?, ultimo_out=?, esperando=?,
        msgs_in=?, msgs_lorenzo=?, msgs_asesor=?, seguimientos=?, ultimo_msg=?, ult_asesor_txt=?, ult_asesor_at=?, revisado=?, sucio=0 WHERE contacto=?`)
        .bind(r.origen, r.canal, r.primer_msg, r.lorenzo_resp, r.derivado, r.asesor, r.asesor_resp, r.ultimo_in, r.ultimo_out, r.esperando,
          r.msgs_in, r.msgs_lorenzo, r.msgs_asesor, r.seguimientos, r.ultimo_msg, r.ult_asesor_txt, r.ult_asesor_at, new Date().toISOString(), contacto).run();
      out.revisados++;
    } catch (e) {
      out.errores++;
      console.error('marketing chat', contacto, e.message);
      // No se marca como revisado: se reintenta en la próxima pasada. Si respond.io está frenando, se corta aquí.
      if (/429/.test(e.message)) break;
    }
    await espera(400);
  }
  // 3) Meta Ads (una vez por hora).
  if (forzar) Object.assign(out, await actualizarFuentes(env, { forzar: true }));
  return out;
}

// Meta y GA4 (Windsor), en una tarea aparte del cron (min%5 == 4): cada hora, o apenas falten datos.
export async function actualizarFuentes(env, { forzar = false } = {}) {
  if (!forzar && new Date().getUTCMinutes() % 5 !== 4) return null;
  await tablasMarketing(env);
  const out = {};
  const [m, g] = await Promise.all([leerCache(env, 'meta', forzar ? 30 : 60), leerCache(env, 'ga4', forzar ? 30 : 60)]);
  await Promise.all([
    m ? null : actualizarMeta(env).then((r) => { out.meta = r; }, (e) => { out.meta = 'error: ' + e.message; }),
    g ? null : actualizarGa4(env).then((r) => { out.ga4 = r; }, (e) => { out.ga4 = 'error: ' + e.message; }),
  ]);
  return Object.keys(out).length ? out : null;
}

// El webhook de respond.io marca el contacto para revisarlo en la próxima pasada.
export async function marcarChat(env, contacto) {
  if (!contacto) return;
  await tablasMarketing(env);
  await env.DB.prepare('INSERT INTO mkt_chats (contacto, creado, sucio) VALUES (?, ?, 1) ON CONFLICT(contacto) DO UPDATE SET sucio = 1 WHERE mkt_chats.sucio IS NOT 1').bind(String(contacto), new Date().toISOString()).run();
}

/* ---------- Caché ---------- */
async function guardarCache(env, clave, valor) {
  await env.DB.prepare('INSERT INTO mkt_cache (clave, valor, actualizado) VALUES (?,?,?) ON CONFLICT(clave) DO UPDATE SET valor=excluded.valor, actualizado=excluded.actualizado').bind(clave, JSON.stringify(valor), new Date().toISOString()).run();
}
async function leerCache(env, clave, maxMin = Infinity) {
  const f = await env.DB.prepare('SELECT valor, actualizado FROM mkt_cache WHERE clave = ?').bind(clave).first().catch(() => null);
  if (!f || Date.now() - Date.parse(f.actualizado) > maxMin * 6e4) return null;
  try { return Object.assign(JSON.parse(f.valor), { _actualizado: f.actualizado }); } catch (e) { return null; }
}

/* ---------- Meta Ads (Windsor) ---------- */
const CAMPOS_META = ['date', 'campaign', 'campaign_id', 'ad_name', 'ad_id', 'spend', 'impressions', 'reach', 'link_clicks', 'actions_landing_page_view', 'actions_onsite_conversion_messaging_conversation_started_7d', 'actions_lead'];
async function actualizarMeta(env) {
  if (!env.WINDSOR_API_KEY) return 'sin WINDSOR_API_KEY';
  const hasta = new Date().toISOString().slice(0, 10), desde = new Date(Date.now() - 95 * 864e5).toISOString().slice(0, 10);
  const u = new URL(`${WINDSOR}/facebook`);
  u.searchParams.set('api_key', env.WINDSOR_API_KEY);
  u.searchParams.set('date_from', desde);
  u.searchParams.set('date_to', hasta);
  u.searchParams.set('select_accounts', CUENTA_META);
  u.searchParams.set('fields', CAMPOS_META.join(','));
  const r = await fetch(u, { headers: { accept: 'application/json' } });
  const t = await r.text();
  if (!r.ok) throw new Error(`windsor ${r.status}: ${t.slice(0, 120)}`);
  const j = JSON.parse(t);
  const filas = (Array.isArray(j) ? j : j.data || []).filter((x) => Number(x.spend) || Number(x.impressions));
  const n = (v) => Math.round((Number(v) || 0) * 100) / 100;
  const compactas = filas.map((x) => [x.date, x.campaign, x.ad_name, n(x.spend), n(x.impressions), n(x.reach), n(x.link_clicks), n(x.actions_landing_page_view), n(x.actions_onsite_conversion_messaging_conversation_started_7d), n(x.actions_lead)]);
  await guardarCache(env, 'meta', { filas: compactas });
  return compactas.length + ' filas';
}

/* ---------- Google Analytics 4 (Windsor) ---------- */
const CUENTA_GA4 = '497913538';
async function windsorGa4(env, campos, desde, hasta) {
  const u = new URL(`${WINDSOR}/googleanalytics4`);
  u.searchParams.set('api_key', env.WINDSOR_API_KEY);
  u.searchParams.set('date_from', desde);
  u.searchParams.set('date_to', hasta);
  u.searchParams.set('select_accounts', CUENTA_GA4);
  u.searchParams.set('fields', campos.join(','));
  const r = await fetch(u, { headers: { accept: 'application/json' } });
  const t = await r.text();
  if (!r.ok) throw new Error(`windsor ga4 ${r.status}: ${t.slice(0, 120)}`);
  const j = JSON.parse(t);
  return Array.isArray(j) ? j : j.data || [];
}
async function actualizarGa4(env) {
  if (!env.WINDSOR_API_KEY) return 'sin WINDSOR_API_KEY';
  const hasta = new Date().toISOString().slice(0, 10), desde = new Date(Date.now() - 95 * 864e5).toISOString().slice(0, 10);
  const [ses, ev] = await Promise.all([
    windsorGa4(env, ['date', 'hostname', 'landing_page', 'session_source_medium', 'sessions', 'active_users', 'engaged_sessions'], desde, hasta),
    windsorGa4(env, ['date', 'hostname', 'event_name', 'event_count'], desde, hasta),
  ]);
  const n = (v) => Number(v) || 0;
  const EVENTOS = ['contacto_whatsapp', 'chat_lorenzo', 'simulador_iniciado', 'simulacion_enviada', 'generate_lead', 'agendar_reunion', 'ver_video', 'video_sonido', 'video_completo',
    'video_inicio', 'video_progreso', 'landing_interes', 'scroll_profundidad', 'tiempo_en_pagina', 'barra_whatsapp_visible'];
  await guardarCache(env, 'ga4', {
    ses: ses.filter((x) => n(x.sessions)).map((x) => [x.date, x.hostname, x.landing_page, x.session_source_medium, n(x.sessions), n(x.active_users), n(x.engaged_sessions)]),
    ev: ev.filter((x) => EVENTOS.includes(x.event_name)).map((x) => [x.date, x.hostname, x.event_name, n(x.event_count)]),
  });
  return ses.length + ' filas sesiones, ' + ev.length + ' eventos';
}

/* ---------- Datos del panel ---------- */
async function datosPanel(env, dias) {
  await tablasMarketing(env);
  const desde = new Date(Date.now() - dias * 864e5).toISOString();
  const [chats, reus, pres, sims, refs, meta, todosChats, ga4] = await Promise.all([
    env.DB.prepare('SELECT * FROM mkt_chats WHERE primer_msg >= ? OR (primer_msg IS NULL AND creado >= ? AND revisado IS NOT NULL) ORDER BY COALESCE(primer_msg, creado) DESC').bind(desde, desde).all(),
    env.DB.prepare('SELECT id, email, telefono, nombre, asesor, inicio, fin, cancelada, realizada, creado FROM recordatorios WHERE inicio >= ? OR creado >= ?').bind(desde, desde).all(),
    env.DB.prepare('SELECT * FROM presenciales WHERE inicio >= ? OR creado >= ? ORDER BY inicio DESC').bind(desde, desde).all(),
    env.DB.prepare('SELECT id, creado, email, telefono, grupo, monto, invirtio, satisfaccion, recomienda, encuesta FROM simulaciones WHERE creado >= ? OR invirtio >= ? OR encuesta >= ?').bind(desde, desde, desde).all(),
    env.DB.prepare('SELECT landing, COUNT(*) n, SUM(contacto IS NOT NULL) vinculados FROM wa_ref WHERE creado >= ? GROUP BY landing').bind(desde).all().catch(() => ({ results: [] })),
    leerCache(env, 'meta'),
    env.DB.prepare('SELECT COUNT(*) n, MAX(revisado) rev, SUM(revisado IS NULL) sin FROM mkt_chats').first(),
    leerCache(env, 'ga4'),
  ]);
  const esPrueba = (e) => /prueba|test|eorrego@|oficina@/i.test(String(e || ''));
  return {
    chats: (chats.results || []).filter((c) => c.msgs_in > 0 || c.revisado == null),
    reus: (reus.results || []).filter((r) => !esPrueba(r.email)),
    pres: pres.results || [],
    sims: (sims.results || []).filter((s) => !esPrueba(s.email)),
    refs: refs.results || [],
    meta: meta ? { filas: (meta.filas || []).filter((f) => f[0] >= desde.slice(0, 10)), actualizado: meta._actualizado } : null,
    estado: todosChats,
    ga4: ga4 ? { ses: (ga4.ses || []).filter((f) => f[0] >= desde.slice(0, 10)), ev: (ga4.ev || []).filter((f) => f[0] >= desde.slice(0, 10)), actualizado: ga4._actualizado } : null,
    desde,
  };
}

/* ---------- Vista ---------- */
const NUM = [0, 1, 2].map((d) => new Intl.NumberFormat('es-CL', { maximumFractionDigits: d, minimumFractionDigits: d }));
const fmt = (n, d = 0) => NUM[d].format(Number(n || 0));
const clp = (n) => '$' + NUM[0].format(Math.round(n || 0));
const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');
const mediana = (xs) => { const v = xs.filter((x) => x != null && isFinite(x)).sort((a, b) => a - b); if (!v.length) return null; const m = Math.floor(v.length / 2); return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const promedio = (xs) => { const v = xs.filter((x) => x != null && isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
function dur(min) {
  if (min == null) return '—';
  if (min <= 0) return '0 min';
  if (min < 1) return Math.max(1, Math.round(min * 60)) + ' s';
  if (min < 60) return Math.round(min) + ' min';
  if (min < 60 * 24) { const t = Math.round(min), h = Math.floor(t / 60), m = t % 60; return h + ' h' + (m ? ' ' + m + ' min' : ''); }
  const t = Math.round(min / 60), d = Math.floor(t / 24), h = t % 24; return d + ' d' + (h ? ' ' + h + ' h' : '');
}
const fCorta = (s) => { if (!s) return ''; const ms = Date.parse(s), l = local(ms); return diaMes(ms) + ', ' + dd(l.getUTCHours()) + ':' + dd(l.getUTCMinutes()); };
const kpi = (v, t, extra = '', tono = '') => `<div class="kpi"${tono ? ` style="border-color:${tono}"` : ''}><b>${v}</b><span>${t}</span>${extra ? `<small>${extra}</small>` : ''}</div>`;
const corto = (t, n) => (String(t).length > n ? String(t).slice(0, n - 1) + '…' : String(t));
const semaforo = (minHab) => (minHab == null ? '' : minHab <= 15 ? 'ok' : minHab <= 60 ? 'wait' : 'no');

// Une cada chat con reuniones, presenciales y simulaciones (por correo o teléfono).
function enriquecer(d) {
  const porMail = new Map(), porFono = new Map();
  const idx = (k, m, x) => { if (!k) return; if (!m.has(k)) m.set(k, []); m.get(k).push(x); };
  for (const r of d.reus) { idx(correo(r.email), porMail, { tipo: 'brevo', ...r }); idx(fono(r.telefono), porFono, { tipo: 'brevo', ...r }); }
  for (const p of d.pres) { const c = String(p.contacto || ''); idx(correo(c.includes('@') ? c : ''), porMail, { tipo: 'presencial', ...p }); idx(fono(c.includes('@') ? '' : c), porFono, { tipo: 'presencial', ...p }); }
  const simMail = new Map(), simFono = new Map();
  for (const s of d.sims) { if (s.email) simMail.set(correo(s.email), s); if (fono(s.telefono)) simFono.set(fono(s.telefono), s); }
  for (const c of d.chats) {
    const lista = [...(porMail.get(c.email) || []), ...(porFono.get(c.telefono) || [])];
    const vistos = new Set();
    c.reuniones = lista.filter((r) => { const k = r.tipo + r.id; if (vistos.has(k)) return false; vistos.add(k); return true; });
    c.sim = simMail.get(c.email) || simFono.get(c.telefono) || null;
    const etapa = String(c.etapa || '');
    // «Inversión activa» en respond.io = el lead invirtió (usuaria, 14-dic-2026).
    c.agendo = c.reuniones.some((r) => !r.cancelada && r.estado !== 'cancelada') || /reuni[oó]n agendada|reuni[oó]n realizada|propuesta|invirti|inversi[oó]n activa/i.test(etapa);
    c.realizo = c.reuniones.some((r) => r.realizada === 'si' || r.estado === 'realizada') || /reuni[oó]n realizada|propuesta|invirti|inversi[oó]n activa/i.test(etapa);
    c.invirtio = /invirti|inversi[oó]n activa/i.test(etapa) || !!(c.sim && c.sim.invirtio);
    c.montoInv = c.invirtio ? (c.monto || (c.sim && c.sim.monto) || 0) : 0;
    const t0 = Date.parse(c.primer_msg || c.creado);
    c.tLorenzo = c.lorenzo_resp ? (Date.parse(c.lorenzo_resp) - t0) / 6e4 : null;
    c.tDerivacion = c.derivado ? (Date.parse(c.derivado) - t0) / 6e4 : null;
    c.tAsesor = c.asesor_resp && c.derivado ? (Date.parse(c.asesor_resp) - Date.parse(c.derivado)) / 6e4 : null;
    c.tAsesorHab = c.asesor_resp && c.derivado ? minutosHabiles(Date.parse(c.derivado), Date.parse(c.asesor_resp), turnoDe(c.asesor)) : null;
    if (c.esperando && Date.now() - Date.parse(c.esperando) > 7 * 864e5) c.esperando = null; // más de 7 días: conversación abandonada, no "esperando"
    c.esperaMin = c.esperando ? (Date.now() - Date.parse(c.esperando)) / 6e4 : null;
    c.esperaHab = c.esperando ? minutosHabiles(Date.parse(c.esperando), Date.now(), turnoDe(c.asignado)) : null;
    c.responsable = c.asesor || (c.asignado && !/lorenzo/i.test(c.asignado) ? c.asignado : '');
    c.origenTxt = c.origen || (/formulario meta/i.test(c.etiquetas || '') ? 'Formulario Meta' : 'WhatsApp directo');
    c.fueraHorario = c.primer_msg ? !enHorario(Date.parse(c.primer_msg)) : false;
    if (c.primer_msg) { const ms = Date.parse(c.primer_msg); c._dia = diaMes(ms); c._hora = local(ms).getUTCHours(); }
  }
  return d;
}

function barras(items, etiqueta, valor, { max, color = 'var(--l)' } = {}) {
  const m = max || Math.max(1, ...items.map(valor));
  return `<div class="bars" style="height:150px">${items.map((x) => `<div><div class="par" style="flex-direction:column;justify-content:flex-end;align-items:center;gap:2px"><small style="font-size:10px;color:var(--v);font-weight:700">${valor(x) || ''}</small><i style="height:${Math.round((valor(x) / m) * 85)}%;background:${color};width:70%;max-width:26px" title="${valor(x)}"></i></div><span>${esc(etiqueta(x))}</span></div>`).join('')}</div>`;
}

function embudoHtml(pasos) {
  const max = Math.max(1, ...pasos.map((p) => p[1] || 0));
  return `<div class="card" style="padding:10px 18px">${pasos.map(([t, v, extra], i) => {
    const prev = i ? pasos[i - 1][1] : null;
    const conv = i && prev ? `<span class="pill" title="Paso desde la etapa anterior">${pct(v, prev)}</span>` : '';
    return `<div style="display:grid;grid-template-columns:minmax(170px,260px) 1fr auto;gap:12px;align-items:center;padding:8px 0;border-top:${i ? '1px solid var(--b)' : '0'}">
<div><strong>${esc(t)}</strong>${extra ? `<br><small style="color:var(--g)">${extra}</small>` : ''}</div>
<div style="background:var(--f);border-radius:8px;height:22px;overflow:hidden"><div style="height:100%;width:${Math.max(1, Math.round(((v || 0) / max) * 100))}%;background:${i < 3 ? 'var(--v2)' : 'var(--l)'}"></div></div>
<div style="text-align:right;min-width:110px"><b style="font-size:18px;color:var(--v)">${v == null ? '—' : fmt(v)}</b> ${conv}</div></div>`;
  }).join('')}</div>`;
}

function seccionResumen(d, dias) {
  const ch = d.chats.filter((c) => c.msgs_in > 0);
  const meta = d.meta ? d.meta.filas : [];
  const sum = (i) => meta.reduce((a, f) => a + (Number(f[i]) || 0), 0);
  const gasto = sum(3), impr = sum(4), clics = sum(6), lpv = sum(7), conv = sum(8), formMeta = sum(9);
  const waLanding = d.refs.reduce((a, r) => a + (r.n || 0), 0);
  const gaSes = d.ga4 ? d.ga4.ses.reduce((a, f) => a + f[4], 0) : 0;
  const gaEv = (nombre) => (d.ga4 ? d.ga4.ev.filter((f) => f[2] === nombre).reduce((a, f) => a + f[3], 0) : 0);
  const gaWa = gaEv('contacto_whatsapp') + gaEv('chat_lorenzo');
  const lorenzo = ch.filter((c) => c.lorenzo_resp);
  const derivados = ch.filter((c) => c.derivado);
  const respondidos = derivados.filter((c) => c.asesor_resp);
  const agendo = ch.filter((c) => c.agendo), realizo = ch.filter((c) => c.realizo), inv = ch.filter((c) => c.invirtio);
  const montoInv = inv.reduce((a, c) => a + (Number(c.montoInv) || 0), 0);
  const brevo = d.reus.filter((r) => !r.cancelada), presenciales = d.pres.filter((p) => p.estado !== 'cancelada');
  const esperando = ch.filter((c) => c.esperando && c.esperaMin > 10);
  const medL = mediana(lorenzo.map((c) => c.tLorenzo)), medA = mediana(respondidos.map((c) => c.tAsesorHab)), medAr = mediana(respondidos.map((c) => c.tAsesor));
  let h = `<div class="kpis">
${kpi(gasto ? clp(gasto) : '—', 'Inversión en Meta', impr ? fmt(impr) + ' impresiones' : 'Sin datos de Meta')}
${kpi(fmt(ch.length), 'Chats nuevos', gasto && ch.length ? clp(gasto / ch.length) + ' por chat' : '')}
${kpi(dur(medL), 'Respuesta de Lorenzo', 'mediana · ' + pct(lorenzo.length, ch.length) + ' atendidos')}
${kpi(dur(medA), 'Respuesta del ejecutivo comercial', 'mediana en horario hábil · real ' + dur(medAr), medA != null && medA > 60 ? '#F1B8B0' : '')}
${kpi(fmt(agendo.length), 'Agendaron reunión', pct(agendo.length, ch.length) + ' de los chats')}
${kpi(fmt(inv.length), 'Invirtieron', montoInv ? clp(montoInv) : '')}
${kpi(fmt(esperando.length), 'Esperando respuesta ahora', esperando.length ? 'el más antiguo: ' + dur(Math.max(...esperando.map((c) => c.esperaMin))) : 'Nadie esperando', esperando.length ? '#F1DE8A' : '')}
</div>`;
  h += `<h2>Embudo completo · últimos ${dias} días</h2><p class="sub">Desde el anuncio hasta la inversión. El porcentaje es el paso desde la etapa anterior. Meta cuenta solo la cuenta publicitaria de Pulso Inversor; los chats incluyen todos los orígenes.</p>`;
  h += embudoHtml([
    ['Impresiones en Meta', impr || null, gasto ? clp(gasto) + ' invertidos' : 'Sin datos de Meta'],
    ['Clics al enlace', clics || null, impr ? 'CTR ' + (clics / impr * 100).toFixed(2).replace('.', ',') + '%' : ''],
    ['Visitas a la landing (Meta)', lpv || null, `${gaSes ? fmt(gaSes) + ' sesiones en total en el sitio y landings (GA4) · ' : ''}${fmt(gaWa)} clics a WhatsApp o al chat de Lorenzo (GA4)`],
    ['Chats en WhatsApp', ch.length, `${fmt(conv)} conversaciones atribuidas por Meta · ${fmt(formMeta)} formularios Meta`],
    ['Lorenzo respondió', lorenzo.length, 'mediana ' + dur(medL)],
    ['Lorenzo derivó a un ejecutivo comercial', derivados.length, 'mediana desde el primer mensaje ' + dur(mediana(derivados.map((c) => c.tDerivacion)))],
    ['El ejecutivo comercial respondió', respondidos.length, 'mediana hábil ' + dur(medA)],
    ['Agendaron reunión', agendo.length, `${fmt(brevo.length)} en Brevo · ${fmt(presenciales.length)} presenciales en el período`],
    ['Reunión realizada', realizo.length, ''],
    ['Invirtieron', inv.length, montoInv ? clp(montoInv) : ''],
  ]);
  // Origen de los chats
  const origenes = {};
  for (const c of ch) { const o = c.origenTxt; origenes[o] = origenes[o] || { n: 0, der: 0, ag: 0, inv: 0 }; origenes[o].n++; if (c.derivado) origenes[o].der++; if (c.agendo) origenes[o].ag++; if (c.invirtio) origenes[o].inv++; }
  h += `<div style="display:grid;gap:14px;margin-top:14px"><div class="card"><strong>¿De dónde llegan los chats?</strong><div class="tabla" style="border:0;margin-top:8px"><table><thead><tr><th>Origen</th><th>Chats</th><th>Derivados</th><th>Agendaron</th><th>Invirtieron</th></tr></thead><tbody>${Object.entries(origenes).sort((a, b) => b[1].n - a[1].n).map(([o, x]) => `<tr><td><strong>${esc(o)}</strong></td><td>${x.n}</td><td>${x.der} <small>(${pct(x.der, x.n)})</small></td><td>${x.ag} <small>(${pct(x.ag, x.n)})</small></td><td>${x.inv}</td></tr>`).join('') || '<tr><td colspan="5">Sin chats</td></tr>'}</tbody></table></div>
<p class="ley" style="margin:8px 0 0">El origen se detecta por el primer mensaje del chat (los anuncios de Meta a WhatsApp traen un texto fijo), la referencia de las landings (Oscar/Fadi), el canal (Instagram, Messenger, chat del sitio) o la etiqueta "Formulario Meta" de respond.io. "WhatsApp directo" = no se pudo identificar.</p></div>`;
  // Chats por día
  const porDia = [];
  const nDias = Math.min(dias, 31);
  for (let i = nDias - 1; i >= 0; i--) {
    const dia = diaMes(Date.now() - i * 864e5);
    porDia.push({ dia, n: ch.filter((c) => c._dia === dia).length });
  }
  h += `<div class="card"><strong>Chats nuevos por día</strong>${nDias < dias ? ' <small>(últimos 31 días)</small>' : ''}${barras(porDia, (x) => (nDias > 14 ? x.dia.split(/\D/)[0] : x.dia), (x) => x.n)}</div></div>`;
  return h;
}

function seccionTiempos(d) {
  const ch = d.chats.filter((c) => c.msgs_in > 0);
  const lz = ch.filter((c) => c.tLorenzo != null).map((c) => c.tLorenzo);
  const resp = ch.filter((c) => c.tAsesorHab != null);
  const sinResp = ch.filter((c) => c.derivado && !c.asesor_resp);
  const tramos = [['≤ 5 min', 5], ['≤ 15 min', 15], ['≤ 1 h', 60], ['≤ 4 h', 240], ['≤ 1 día hábil', 540], ['Más', Infinity]];
  const dist = tramos.map(([t, lim], i) => ({ t, n: resp.filter((c) => c.tAsesorHab <= lim && (i === 0 || c.tAsesorHab > tramos[i - 1][1])).length }));
  const fuera = ch.filter((c) => c.fueraHorario);
  const porHora = Array.from({ length: 24 }, (_, hh) => ({ h: hh, n: ch.filter((c) => c._hora === hh).length }));
  let h = `<h2>Tiempos de respuesta</h2><p class="sub">Lorenzo se mide desde el primer mensaje del cliente. El ejecutivo comercial se mide desde que Lorenzo deriva (o desde el último mensaje del cliente, si el ejecutivo comercial tomó el chat directo) hasta su primer mensaje. "Hábil" cuenta solo el turno de quien responde: Renato y Pamela, días hábiles de 9:00 a 18:00; Jessica, días hábiles de 18:00 a 24:00 más fines de semana y festivos.</p>
<div class="kpis">
${kpi(dur(mediana(lz)), 'Lorenzo · mediana', 'promedio ' + dur(promedio(lz)))}
${kpi(dur(mediana(resp.map((c) => c.tAsesorHab))), 'Asesor · mediana hábil', 'promedio hábil ' + dur(promedio(resp.map((c) => c.tAsesorHab))))}
${kpi(dur(mediana(resp.map((c) => c.tAsesor))), 'Asesor · mediana real', 'incluye noches y fines de semana')}
${kpi(pct(resp.filter((c) => c.tAsesorHab <= 15).length, resp.length), 'Respondidos en ≤ 15 min hábiles', resp.length + ' chats respondidos')}
${kpi(fmt(sinResp.length), 'Derivados sin respuesta del ejecutivo comercial', sinResp.length ? 'revisar en "Esperando"' : '', sinResp.length ? '#F1B8B0' : '')}
${kpi(pct(fuera.length, ch.length), 'Chats sin asesor de turno', 'días hábiles de 0:00 a 9:00: los atiende solo Lorenzo')}
</div>
<div class="grid2" style="margin-top:14px">
<div class="card"><strong>¿Cuánto tarda el ejecutivo comercial? (horario hábil)</strong>${barras(dist, (x) => x.t, (x) => x.n, { color: 'var(--v2)' })}</div>
<div class="card"><strong>¿A qué hora escriben? (hora de Chile)</strong>${barras(porHora, (x) => (x.h % 3 ? '' : x.h + 'h'), (x) => x.n)}<p class="ley" style="margin:4px 0 0">Días hábiles: Renato y Pamela de 9:00 a 18:00; Jessica de 18:00 a 24:00. Fines de semana y festivos: Jessica.</p></div>
</div>`;
  return h;
}

function seccionEspera(d) {
  const lista = d.chats.filter((c) => c.esperando && c.esperaMin > 10).sort((a, b) => b.esperaMin - a.esperaMin);
  let h = `<h2>Esperando respuesta ahora (${lista.length})</h2><p class="sub">Chats de los últimos 7 días donde el último mensaje es del cliente y nadie le ha contestado (ni Lorenzo ni un ejecutivo comercial). Se actualiza cada 5 minutos.</p>`;
  if (!lista.length) return h + '<p class="vacio">Nadie está esperando respuesta. ¡Bien!</p>';
  return h + `<div class="tabla"><table><thead><tr><th>Esperando desde</th><th>Persona</th><th>Asignado</th><th>Etapa</th><th>Espera real</th><th>Espera hábil</th></tr></thead><tbody>${lista.map((c) => `<tr data-fila><td>${esc(fCorta(c.esperando))}</td><td><strong>${esc(c.nombre || '(sin nombre)')}</strong><br><small style="color:var(--g)">${esc(c.origenTxt)}</small></td><td>${esc(c.asignado || '—')}</td><td>${esc(c.etapa || '—')}</td><td>${dur(c.esperaMin)}</td><td><span class="pill ${semaforo(c.esperaHab)}">${dur(c.esperaHab)}</span></td></tr>`).join('')}</tbody></table></div>`;
}

function seccionAsesores(d) {
  const ch = d.chats.filter((c) => c.msgs_in > 0);
  const grupos = new Map();
  const g = (nombre) => { const k = clavePersona(nombre); if (!k) return null; if (!grupos.has(k)) grupos.set(k, { nombre, chats: [], reus: [], pres: [], sims: [] }); const x = grupos.get(k); if (String(nombre).length > x.nombre.length) x.nombre = nombre; return x; };
  for (const c of ch) { if (c.responsable && !/lorenzo/i.test(c.responsable)) g(c.responsable).chats.push(c); }
  for (const r of d.reus) { const x = g(r.asesor); if (x) x.reus.push(r); }
  for (const p of d.pres) { const x = g(p.asesor); if (x) x.pres.push(p); }
  for (const s of d.sims) { const a = ASESORES[s.grupo] && ASESORES[s.grupo].personas[0]; const x = a && g(a.nombre); if (x) x.sims.push(s); }
  const filas = [...grupos.values()].map((x) => {
    const resp = x.chats.filter((c) => c.tAsesorHab != null);
    const der = x.chats.filter((c) => c.derivado);
    const ahora = Date.now();
    const reus = x.reus.filter((r) => !r.cancelada);
    const pasadas = reus.filter((r) => Date.parse(r.fin || r.inicio) < ahora);
    const pres = x.pres.filter((p) => p.estado !== 'cancelada');
    const realizadas = pasadas.filter((r) => r.realizada === 'si').length + pres.filter((p) => p.estado === 'realizada').length;
    const noshow = pasadas.filter((r) => r.realizada === 'no').length + pres.filter((p) => p.estado === 'no_asistio').length;
    const inv = x.chats.filter((c) => c.invirtio);
    const invSim = x.sims.filter((s) => s.invirtio && Date.parse(s.invirtio) >= Date.parse(d.desde));
    const enc = x.sims.filter((s) => s.satisfaccion && Date.parse(s.encuesta) >= Date.parse(d.desde));
    return {
      nombre: x.nombre,
      chats: x.chats.length,
      derivados: der.length,
      respondidos: resp.length,
      tasaResp: der.length ? resp.length / der.length : null,
      medHab: mediana(resp.map((c) => c.tAsesorHab)),
      medReal: mediana(resp.map((c) => c.tAsesor)),
      rapidos: resp.length ? resp.filter((c) => c.tAsesorHab <= 15).length / resp.length : null,
      esperando: x.chats.filter((c) => c.esperando && c.esperaMin > 10).length,
      sinResp: der.filter((c) => !c.asesor_resp).length,
      mensajes: x.chats.reduce((a, c) => a + (c.msgs_asesor || 0), 0),
      agendo: x.chats.filter((c) => c.agendo).length,
      reuBrevo: reus.length, presenciales: pres.length, realizadas, noshow,
      asistencia: realizadas + noshow ? realizadas / (realizadas + noshow) : null,
      propuestas: x.chats.filter((c) => /propuesta/i.test(c.etapa || '')).length,
      frios: x.chats.filter((c) => /cold|fuera de alcance/i.test(c.etapa || '')).length,
      invirtieron: Math.max(inv.length, invSim.length),
      monto: Math.max(inv.reduce((a, c) => a + (Number(c.montoInv) || 0), 0), invSim.reduce((a, s) => a + (Number(s.monto) || 0), 0)),
      satisf: enc.length ? promedio(enc.map((s) => Number(s.satisfaccion))) : null,
      nEnc: enc.length,
      conversion: x.chats.length ? x.chats.filter((c) => c.agendo).length / x.chats.length : null,
    };
  }).filter((f) => f.chats || f.reuBrevo || f.presenciales).sort((a, b) => b.chats - a.chats);
  // Mejor valor de cada columna (verde)
  const mejor = (k, menor = false) => { const v = filas.map((f) => f[k]).filter((x) => x != null && (menor || x > 0)); return v.length ? (menor ? Math.min(...v) : Math.max(...v)) : null; };
  const col = (f, k, txt, menor = false) => { const m = mejor(k, menor); return `<td${m != null && f[k] === m && filas.length > 1 ? ' style="background:#EEF6D0;font-weight:800"' : ''}>${txt}</td>`; };
  const p = (x) => (x == null ? '—' : Math.round(x * 100) + '%');
  let h = `<h2>Comparación de ejecutivos comerciales</h2><p class="sub">Cada chat se asigna al ejecutivo comercial que respondió primero (o al asignado en respond.io). En verde, el mejor valor de cada columna. Las reuniones vienen de Brevo y de las presenciales registradas en el portal; las encuestas, de la encuesta posterior a la reunión.</p>`;
  if (!filas.length) return h + '<p class="vacio">Todavía no hay chats atendidos por asesores en este período.</p>';
  h += `<h3 style="color:var(--v);margin:6px 0">Rapidez</h3><div class="tabla"><table><thead><tr><th>Ejecutivo</th><th>Chats</th><th>Derivados</th><th>Respondidos</th><th>Mediana hábil</th><th>Mediana real</th><th>≤ 15 min hábiles</th><th>Sin responder</th><th>Esperando ahora</th><th>Mensajes enviados</th></tr></thead><tbody>
${filas.map((f) => `<tr><td><strong>${esc(f.nombre)}</strong></td>${col(f, 'chats', f.chats)}<td>${f.derivados}</td>${col(f, 'tasaResp', p(f.tasaResp))}${col(f, 'medHab', `<span class="pill ${semaforo(f.medHab)}">${dur(f.medHab)}</span>`, true)}${col(f, 'medReal', dur(f.medReal), true)}${col(f, 'rapidos', p(f.rapidos))}<td>${f.sinResp ? `<span class="pill no">${f.sinResp}</span>` : '0'}</td><td>${f.esperando ? `<span class="pill wait">${f.esperando}</span>` : '0'}</td><td>${f.mensajes}</td></tr>`).join('')}</tbody></table></div>`;
  h += `<h3 style="color:var(--v);margin:18px 0 6px">Resultados</h3><div class="tabla"><table><thead><tr><th>Ejecutivo</th><th>Agendaron</th><th>Chat → reunión</th><th>Reuniones Brevo</th><th>Presenciales</th><th>Realizadas</th><th>No asistieron</th><th>Asistencia</th><th>Propuestas</th><th>Fríos / fuera de alcance</th><th>Invirtieron</th><th>Monto</th><th>Satisfacción</th></tr></thead><tbody>
${filas.map((f) => `<tr><td><strong>${esc(f.nombre)}</strong></td>${col(f, 'agendo', f.agendo)}${col(f, 'conversion', p(f.conversion))}${col(f, 'reuBrevo', f.reuBrevo)}${col(f, 'presenciales', f.presenciales)}${col(f, 'realizadas', f.realizadas)}<td>${f.noshow}</td>${col(f, 'asistencia', p(f.asistencia))}${col(f, 'propuestas', f.propuestas)}<td>${f.frios}</td>${col(f, 'invirtieron', f.invirtieron)}${col(f, 'monto', f.monto ? clp(f.monto) : '—')}${col(f, 'satisf', f.satisf == null ? '—' : f.satisf.toFixed(1).replace('.', ',') + '/5 <small>(' + f.nEnc + ')</small>')}</tr>`).join('')}</tbody></table></div>`;
  // Gráfico de rapidez
  const conDato = filas.filter((f) => f.medHab != null);
  if (conDato.length) h += `<div class="card" style="margin-top:14px"><strong>Mediana de respuesta en horario hábil (minutos)</strong>${barras(conDato, (f) => f.nombre.split(' ')[0], (f) => Math.round(f.medHab), { color: 'var(--v2)' })}</div>`;
  return h;
}

function seccionAnuncios(d) {
  if (!d.meta) return `<h2>Anuncios en Meta</h2><p class="vacio">Todavía no hay datos de Meta (se cargan una vez por hora desde Windsor.ai).</p>`;
  const m = new Map();
  for (const f of d.meta.filas) {
    const k = f[1] + '|' + f[2];
    const x = m.get(k) || { campana: f[1], anuncio: f[2], gasto: 0, impr: 0, clics: 0, lpv: 0, conv: 0, leads: 0, dias: new Set() };
    x.gasto += f[3]; x.impr += f[4]; x.clics += f[6]; x.lpv += f[7]; x.conv += f[8]; x.leads += f[9]; x.dias.add(f[0]);
    m.set(k, x);
  }
  const filas = [...m.values()].sort((a, b) => b.gasto - a.gasto);
  const ch = d.chats.filter((c) => c.msgs_in > 0);
  const camp = new Map();
  for (const x of filas) { const c = camp.get(x.campana) || { campana: x.campana, gasto: 0, impr: 0, clics: 0, lpv: 0, conv: 0, leads: 0 }; for (const k of ['gasto', 'impr', 'clics', 'lpv', 'conv', 'leads']) c[k] += x[k]; camp.set(x.campana, c); }
  // Chats reales en respond.io por campaña, según el mensaje inicial del anuncio.
  const origenCamp = (nombre) => (/miner/i.test(nombre) ? 'Anuncio Meta · Minería' : /whats/i.test(nombre) && !/formulario/i.test(nombre) ? 'Anuncio Meta a WhatsApp' : null);
  const chatsCamp = {};
  for (const c of camp.values()) { const o = origenCamp(c.campana); if (o) chatsCamp[o] = (chatsCamp[o] || 0) + c.gasto; }
  const tablaCamp = [...camp.values()].sort((a, b) => b.gasto - a.gasto).map((c) => {
    const o = origenCamp(c.campana), lista = o ? ch.filter((x) => x.origenTxt === o) : [];
    const parte = o && chatsCamp[o] ? c.gasto / chatsCamp[o] : 0; // si varias campañas comparten el mismo texto, los chats se reparten según inversión
    const n = o ? Math.round(lista.length * parte) : null, ag = o ? Math.round(lista.filter((x) => x.agendo).length * parte) : null;
    return `<tr data-fila><td><strong>${esc(c.campana)}</strong></td><td>${clp(c.gasto)}</td><td>${fmt(c.impr)}</td><td>${fmt(c.clics)}</td><td>${fmt(c.lpv)}</td><td>${fmt(c.conv)}${c.conv ? ' <small>· ' + clp(c.gasto / c.conv) + '</small>' : ''}</td><td>${fmt(c.leads)}${c.leads ? ' <small>· ' + clp(c.gasto / c.leads) + '</small>' : ''}</td><td>${n == null ? '—' : n + (n ? ' <small>· ' + clp(c.gasto / n) + '</small>' : '')}</td><td>${ag == null ? '—' : ag}</td></tr>`;
  }).join('');
  const chatsDe = (anuncio) => { const n = /oscar/i.test(anuncio) ? 'Landing Oscar' : /fadi/i.test(anuncio) ? 'Landing Fadi' : null; return n ? ch.filter((c) => c.origenTxt === n).length : null; };
  return `<h2>Anuncios en Meta</h2><p class="sub">Cuenta "Pulso Inversor | Grupo MM". Datos de Windsor.ai, actualizados ${d.meta.actualizado ? fCorta(d.meta.actualizado) : '—'}. Los anuncios a WhatsApp se cruzan con los chats reales de respond.io por el mensaje con que parte el chat.</p>
<h3 style="color:var(--v);margin:6px 0">Por campaña</h3><div class="tabla"><table><thead><tr><th>Campaña</th><th>Inversión</th><th>Impresiones</th><th>Clics</th><th>Visitas landing</th><th>Conv. WhatsApp (Meta)</th><th>Formularios</th><th>Chats reales (respond.io)</th><th>Agendaron</th></tr></thead><tbody>${tablaCamp}</tbody></table></div>
<p class="ley">"Chats reales" cuenta los chats de respond.io que empezaron con el mensaje del anuncio (Minería: "TURNO…"; WhatsApp: "Quiero agendar una reunión"). Si varias campañas usan el mismo mensaje, se reparten según la inversión.</p>
<h3 style="color:var(--v);margin:18px 0 6px">Por anuncio</h3>
<div class="barra"><input id="buscar" placeholder="Buscar campaña o anuncio" style="max-width:340px"></div>
<div class="tabla"><table><thead><tr><th>Campaña</th><th style="min-width:220px">Anuncio</th><th>Días</th><th>Inversión</th><th>Impresiones</th><th>Clics</th><th>CTR</th><th>CPC</th><th>Visitas landing</th><th>Conv. WhatsApp (Meta)</th><th>Formularios</th><th>Chats con ref.</th></tr></thead><tbody>
${filas.map((x) => { const c = chatsDe(x.anuncio); return `<tr data-fila><td>${esc(x.campana)}</td><td><strong>${esc(x.anuncio)}</strong></td><td>${x.dias.size}</td><td>${clp(x.gasto)}</td><td>${fmt(x.impr)}</td><td>${fmt(x.clics)}</td><td>${x.impr ? (x.clics / x.impr * 100).toFixed(2).replace('.', ',') + '%' : '—'}</td><td>${x.clics ? clp(x.gasto / x.clics) : '—'}</td><td>${fmt(x.lpv)}</td><td>${fmt(x.conv)}${x.conv ? ' <small>· ' + clp(x.gasto / x.conv) + '</small>' : ''}</td><td>${fmt(x.leads)}${x.leads ? ' <small>· ' + clp(x.gasto / x.leads) + '</small>' : ''}</td><td>${c == null ? '—' : c}</td></tr>`; }).join('') || '<tr><td colspan="12">Sin anuncios con gasto en el período.</td></tr>'}</tbody></table></div>`;
}

function seccionSitio(d) {
  if (!d.ga4) return `<h2>Sitio y landings (Google Analytics 4)</h2><p class="vacio">Todavía no hay datos de GA4 (se cargan una vez por hora desde Windsor.ai).</p>`;
  const porHost = new Map();
  const H = (h) => { if (!porHost.has(h)) porHost.set(h, { host: h, ses: 0, usu: 0, eng: 0, ev: {} }); return porHost.get(h); };
  for (const f of d.ga4.ses) { const x = H(f[1]); x.ses += f[4]; x.usu += f[5]; x.eng += f[6]; }
  for (const f of d.ga4.ev) { const x = H(f[1]); x.ev[f[2]] = (x.ev[f[2]] || 0) + f[3]; }
  const hosts = [...porHost.values()].filter((x) => x.ses).sort((a, b) => b.ses - a.ses);
  const e = (x, k) => x.ev[k] || 0;
  const tot = hosts.reduce((a, x) => { a.ses += x.ses; a.usu += x.usu; a.eng += x.eng; for (const [k, v] of Object.entries(x.ev)) a.ev[k] = (a.ev[k] || 0) + v; return a; }, { ses: 0, usu: 0, eng: 0, ev: {} });
  const fuentes = new Map(), paginas = new Map();
  for (const f of d.ga4.ses) { fuentes.set(f[3], (fuentes.get(f[3]) || 0) + f[4]); const k = f[1] + (f[2] || ''); paginas.set(k, (paginas.get(k) || 0) + f[4]); }
  const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
  return `<h2>Sitio y landings (Google Analytics 4)</h2><p class="sub">Propiedad GA4 de Pulso Inversor, vía Windsor.ai, actualizada ${d.ga4.actualizado ? fCorta(d.ga4.actualizado) : '—'}. Los clics a WhatsApp son el evento "contacto_whatsapp" y la apertura del chat de Lorenzo es "chat_lorenzo".</p>
<div class="kpis">
${kpi(fmt(tot.ses), 'Sesiones', fmt(tot.usu) + ' usuarios')}
${kpi(pct(tot.eng, tot.ses), 'Sesiones con interacción', fmt(tot.eng) + ' sesiones')}
${kpi(fmt(e(tot, 'contacto_whatsapp')), 'Clics a WhatsApp', pct(e(tot, 'contacto_whatsapp'), tot.ses) + ' de las sesiones')}
${kpi(fmt(e(tot, 'chat_lorenzo')), 'Abrieron el chat de Lorenzo')}
${kpi(fmt(e(tot, 'simulacion_enviada')), 'Simulaciones enviadas', fmt(e(tot, 'simulador_iniciado')) + ' iniciadas')}
${kpi(fmt(e(tot, 'video_sonido')), 'Activaron el sonido del video', fmt(e(tot, 'ver_video')) + ' vieron video')}
</div>
<h3 style="color:var(--v);margin:16px 0 6px">Por sitio o landing</h3><div class="tabla"><table><thead><tr><th>Dominio</th><th>Sesiones</th><th>Usuarios</th><th>Con interacción</th><th>Clics WhatsApp</th><th>Chat Lorenzo</th><th>Simulaciones</th><th>Agendar</th><th>Video con sonido</th></tr></thead><tbody>
${hosts.map((x) => `<tr><td><strong>${esc(x.host)}</strong></td><td>${fmt(x.ses)}</td><td>${fmt(x.usu)}</td><td>${pct(x.eng, x.ses)}</td><td>${fmt(e(x, 'contacto_whatsapp'))} <small>(${pct(e(x, 'contacto_whatsapp'), x.ses)})</small></td><td>${fmt(e(x, 'chat_lorenzo'))}</td><td>${fmt(e(x, 'simulacion_enviada'))}</td><td>${fmt(e(x, 'agendar_reunion'))}</td><td>${fmt(e(x, 'video_sonido'))}</td></tr>`).join('')}</tbody></table></div>
<div class="grid2" style="margin-top:14px">
<div class="card"><strong>Fuentes de las visitas</strong><div class="tabla" style="border:0;margin-top:8px"><table><thead><tr><th>Fuente / medio</th><th>Sesiones</th></tr></thead><tbody>${top(fuentes, 12).map(([k, v]) => `<tr><td>${esc(k || '(sin dato)')}</td><td>${fmt(v)}</td></tr>`).join('')}</tbody></table></div></div>
<div class="card"><strong>Páginas de entrada</strong><div class="tabla" style="border:0;margin-top:8px"><table><thead><tr><th>Página</th><th>Sesiones</th></tr></thead><tbody>${top(paginas, 12).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${fmt(v)}</td></tr>`).join('')}</tbody></table></div></div>
</div>${seccionTestimonios(d, porHost)}`;
}

// Landings de testimonios (t1 Oscar, t2 Fadi): embudo GA4 + anuncios Meta + clics a WhatsApp con referencia.
const TESTIMONIOS = [
  { host: 't1.pulsoinversor.cl', nombre: 'Oscar', ref: 'testimonio-oscar', anuncio: /testimonio oscar/i },
  { host: 't2.pulsoinversor.cl', nombre: 'Fadi Layous', ref: 'testimonio-fadi', anuncio: /testimonio fadi/i },
];
function seccionTestimonios(d, porHost) {
  const filas = TESTIMONIOS.map((t) => {
    const g = porHost.get(t.host) || { ses: 0, usu: 0, eng: 0, ev: {} };
    const e = (k) => g.ev[k] || 0;
    const m = (d.meta ? d.meta.filas : []).filter((f) => t.anuncio.test(f[2] || ''));
    const gasto = m.reduce((a, f) => a + f[3], 0), impr = m.reduce((a, f) => a + f[4], 0), clics = m.reduce((a, f) => a + f[6], 0), lpv = m.reduce((a, f) => a + f[7], 0);
    const r = d.refs.find((x) => x.landing === t.ref) || { n: 0, vinculados: 0 };
    return { ...t, g, e, gasto, impr, clics, lpv, refN: r.n || 0, refV: r.vinculados || 0 };
  });
  if (!filas.some((x) => x.g.ses || x.gasto)) return '';
  const paso = (t, v, base) => `<tr><td>${t}</td><td><strong>${fmt(v)}</strong></td><td>${base == null ? '' : pct(v, base)}</td></tr>`;
  return `<h3 style="color:var(--v);margin:22px 0 6px">Landings de testimonios</h3><p class="sub">Embudo de cada landing en el periodo elegido. Visitas, interés, barra y video vienen de GA4; gasto y clics del anuncio, de Meta; "Chats que llegaron" son clics a WhatsApp con referencia (ref. Oscar / Fadi) que aparecieron en respond.io. El % se calcula sobre las sesiones.</p>
<div class="grid2">${filas.map((x) => `<div class="card"><strong>${esc(x.nombre)}</strong> <small>· ${esc(x.host)}</small>
<div class="kpis" style="margin-top:8px">${kpi(x.gasto ? clp(x.gasto) : '—', 'Gasto en Meta', x.lpv ? clp(x.gasto / x.lpv) + ' por visita a la landing' : '')}${kpi(fmt(x.e('contacto_whatsapp')), 'Clics a WhatsApp', x.e('contacto_whatsapp') && x.gasto ? clp(x.gasto / x.e('contacto_whatsapp')) + ' por clic' : '')}</div>
<div class="tabla" style="border:0;margin-top:8px"><table><thead><tr><th>Paso</th><th>Cantidad</th><th>%</th></tr></thead><tbody>
${x.gasto ? paso('Impresiones del anuncio', x.impr) + paso('Clics en el anuncio', x.clics) + paso('Visitas a la landing (Meta)', x.lpv) : ''}
${paso('Sesiones (GA4)', x.g.ses)}
${paso('Sesiones con interacción', x.g.eng, x.g.ses)}
${paso('Mostraron interés (50% de scroll o 15 s)', x.e('landing_interes'), x.g.ses)}
${paso('Bajaron por la página', x.e('scroll_profundidad'), x.g.ses)}
${paso('Vieron la barra de WhatsApp', x.e('barra_whatsapp_visible'), x.g.ses)}
${paso('Activaron el sonido del video', x.e('video_sonido'), x.g.ses)}
${paso('Iniciaron el video con sonido', x.e('video_inicio'), x.g.ses)}
${paso('Avance del video (25/50/75%)', x.e('video_progreso'))}
${paso('Video completo', x.e('video_completo'), x.g.ses)}
${paso('Clic a WhatsApp', x.e('contacto_whatsapp'), x.g.ses)}
${paso('Chats que llegaron (ref.)', x.refV, null)}
</tbody></table></div></div>`).join('')}</div>`;
}

function seccionChats(d) {
  const ch = d.chats.filter((c) => c.msgs_in > 0);
  const reu = (c) => {
    const r = c.reuniones.filter((x) => !x.cancelada && x.estado !== 'cancelada').sort((a, b) => Date.parse(b.inicio) - Date.parse(a.inicio))[0];
    if (!r) return /reuni[oó]n agendada/i.test(c.etapa || '') ? '<span class="pill">Agendada (respond.io)</span>' : '—';
    const est = r.realizada === 'si' || r.estado === 'realizada' ? 'ok' : r.realizada === 'no' || r.estado === 'no_asistio' ? 'no' : '';
    return `<span class="pill ${est}">${r.tipo === 'presencial' ? 'Presencial' : 'Brevo'} ${esc(fCorta(r.inicio))}</span>`;
  };
  return `<h2>Chats uno por uno (${ch.length})</h2><p class="sub">Todos los chats del período con su recorrido. Busca por nombre, asesor, origen o etapa.</p>
<div class="barra"><input id="buscar" type="search" placeholder="Buscar" style="max-width:340px"></div>
<div class="tabla"><table><thead><tr><th>Primer mensaje</th><th>Persona</th><th>Origen</th><th>Lorenzo</th><th>Derivado</th><th>Ejecutivo</th><th>1ª respuesta ejecutivo</th><th>Último mensaje del ejecutivo comercial</th><th>Etapa</th><th>Reunión</th><th>Estado</th></tr></thead><tbody>
${ch.map((c) => `<tr data-fila><td>${esc(fCorta(c.primer_msg))}${c.fueraHorario ? '<br><small style="color:var(--g)">sin asesor de turno</small>' : ''}</td><td><strong>${esc(c.nombre || '(sin nombre)')}</strong></td><td>${esc(c.origenTxt)}</td><td>${dur(c.tLorenzo)}</td><td>${c.derivado ? esc(fCorta(c.derivado)) : '—'}</td><td>${esc(c.responsable || '—')}</td><td>${c.tAsesorHab != null ? `<span class="pill ${semaforo(c.tAsesorHab)}">${dur(c.tAsesorHab)} háb.</span><br><small style="color:var(--g)">real ${dur(c.tAsesor)}</small>` : c.derivado ? '<span class="pill no">Sin respuesta</span>' : '—'}</td><td style="min-width:220px;max-width:340px">${c.ult_asesor_at ? `<small style="color:var(--g)">${esc(fCorta(c.ult_asesor_at))}</small><br><span title="${esc(c.ult_asesor_txt || '')}">${esc(corto(c.ult_asesor_txt || '(sin texto)', 140))}</span>` : '—'}</td><td>${esc(c.etapa || '—')}</td><td>${reu(c)}</td><td>${c.invirtio ? '<span class="pill ok">Invirtió</span>' : c.esperando && c.esperaMin > 10 ? `<span class="pill wait">Espera ${dur(c.esperaMin)}</span>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
}

// Pestaña "Mis chats" del portal: cada ejecutivo comercial ve solo los chats de WhatsApp que atiende (respondió o tiene asignados);
// un administrador ve los de todo el equipo o los de un ejecutivo comercial (nombre = null → todos).
export async function vistaChatsPortal(env, nombre, dias) {
  const d = enriquecer(await datosPanel(env, dias));
  const k = nombre ? clavePersona(nombre) : null;
  const mios = (c) => !k || clavePersona(c.responsable) === k || clavePersona(c.asignado) === k;
  d.chats = d.chats.filter((c) => c.msgs_in > 0 && (k ? mios(c) : c.responsable));
  const resp = d.chats.filter((c) => c.tAsesorHab != null);
  const sinResp = d.chats.filter((c) => c.derivado && !c.asesor_resp);
  const esperando = d.chats.filter((c) => c.esperando && c.esperaMin > 10);
  let h = `<div class="kpis">
${kpi(fmt(d.chats.length), 'Chats de WhatsApp', 'derivados por Lorenzo o tomados directo')}
${kpi(dur(mediana(resp.map((c) => c.tAsesorHab))), 'Primera respuesta', 'mediana en horario de turno · real ' + dur(mediana(resp.map((c) => c.tAsesor))))}
${kpi(pct(resp.filter((c) => c.tAsesorHab <= 15).length, resp.length), 'Respondidos en ≤ 15 min', resp.length + ' respondidos')}
${kpi(fmt(sinResp.length), 'Derivados sin respuesta', '', sinResp.length ? '#F1B8B0' : '')}
${kpi(fmt(esperando.length), 'Esperando respuesta ahora', '', esperando.length ? '#F1DE8A' : '')}
${kpi(fmt(d.chats.filter((c) => c.agendo).length), 'Agendaron reunión', pct(d.chats.filter((c) => c.agendo).length, d.chats.length) + ' de los chats')}
</div>`;
  h += seccionEspera(d).replace('<h2>', '<h2 style="margin-top:22px">');
  h += seccionChats(d).replace('Todos los chats del período con su recorrido.', nombre ? 'Tus chats del período con su recorrido.' : 'Chats atendidos por asesores en el período.');
  return h;
}

const SECCIONES = [['resumen', 'Embudo'], ['tiempos', 'Tiempos de respuesta'], ['asesores', 'Comparar asesores'], ['espera', 'Esperando ahora'], ['anuncios', 'Anuncios Meta'], ['sitio', 'Sitio y landings (GA4)'], ['chats', 'Chats uno por uno']];

export async function vistaMarketing(env, url, { publico = false } = {}) {
  const base = publico ? '/?' : '/asesores?v=marketing&';
  const dias = [7, 30, 90].includes(Number(url.searchParams.get('dias'))) ? Number(url.searchParams.get('dias')) : 30;
  const s = SECCIONES.some(([k]) => k === url.searchParams.get('s')) ? url.searchParams.get('s') : 'resumen';
  const d = enriquecer(await datosPanel(env, dias));
  const e = d.estado || {};
  let h = `<h1>Marketing · flujo completo</h1><p class="sub">Anuncio en Meta → landing → WhatsApp → Lorenzo → asesor → reunión (Brevo o presencial) → inversión.</p>
<div class="barra">${[7, 30, 90].map((x) => `<a class="chip ${x === dias ? 'on' : ''}" href="${base}s=${s}&dias=${x}">Últimos ${x} días</a>`).join('')}${publico ? '' : `<form method="post" action="/asesores/marketing/actualizar" style="display:inline"><input type="hidden" name="volver" value="/asesores?v=marketing&s=${s}&dias=${dias}"><button class="btn peq" type="submit" title="Revisa en respond.io los chats con actividad reciente y recarga Meta">Actualizar ahora</button></form>`}</div><div class="barra">${SECCIONES.map(([k, t]) => `<a class="chip ${k === s ? 'on' : ''}" href="${base}s=${k}&dias=${dias}">${t}</a>`).join('')}</div>`;
  if (!e.n) h += `<div class="aviso"><strong>El panel se está llenando.</strong> La primera sincronización con respond.io se hace por partes (60 chats cada 5 minutos). En unos minutos aparecen los datos.</div>`;
  else if (e.sin) h += `<div class="aviso">Primera carga en curso: faltan ${e.sin} de ${e.n} chats por revisar en respond.io. Las cifras de chats, tiempos y ejecutivos comerciales estarán completas en unos minutos.</div>`;
  h += s === 'tiempos' ? seccionTiempos(d) : s === 'asesores' ? seccionAsesores(d) : s === 'espera' ? seccionEspera(d) : s === 'anuncios' ? seccionAnuncios(d) : s === 'sitio' ? seccionSitio(d) : s === 'chats' ? seccionChats(d) : seccionResumen(d, dias);
  h += `<p class="ley" style="margin-top:18px">respond.io revisado por última vez: ${e.rev ? fCorta(e.rev) : '—'} · ${fmt(e.n || 0)} contactos sincronizados.${d.meta && d.meta.actualizado ? ' Meta: ' + fCorta(d.meta.actualizado) + '.' : ' Meta: cargando.'}${d.ga4 && d.ga4.actualizado ? ' GA4: ' + fCorta(d.ga4.actualizado) + '.' : ' GA4: cargando.'}</p>`;
  return h;
}

/* ---------- Reuniones presenciales (registradas por el ejecutivo comercial en el portal) ---------- */
export async function listaPresenciales(env, asesorNombre) {
  await tablasMarketing(env);
  const q = asesorNombre
    ? env.DB.prepare('SELECT * FROM presenciales WHERE asesor = ? ORDER BY inicio DESC LIMIT 200').bind(asesorNombre)
    : env.DB.prepare('SELECT * FROM presenciales ORDER BY inicio DESC LIMIT 300');
  return (await q.all()).results || [];
}

export function bloquePresenciales(lista, { conAsesor, asesores, yo }) {
  const ahora = Date.now();
  const estado = (p) => (p.estado === 'realizada' ? '<span class="pill ok">Realizada</span>' : p.estado === 'no_asistio' ? '<span class="pill no">No asistió</span>' : p.estado === 'cancelada' ? '<span class="pill no">Cancelada</span>' : Date.parse(p.inicio) < ahora ? '<span class="pill wait">Por confirmar</span>' : '<span class="pill">Agendada</span>');
  const acciones = (p) => (p.estado ? '' : ['realizada', 'no_asistio', 'cancelada'].map((e) => `<form method="post" action="/asesores/presencial/estado" style="display:inline"><input type="hidden" name="id" value="${p.id}"><input type="hidden" name="estado" value="${e}"><button class="btn peq${e === 'realizada' ? ' p' : ''}" type="submit">${e === 'realizada' ? 'Se realizó' : e === 'no_asistio' ? 'No asistió' : 'Cancelar'}</button></form>`).join(' '));
  const sel = conAsesor ? `<div><label>Asesor</label><select name="asesor" required>${asesores.map((a) => `<option>${esc(a)}</option>`).join('')}</select></div>` : '';
  return `<h2>Reuniones presenciales</h2><p class="sub" style="margin-top:-4px">Registra aquí las reuniones que agendas en persona o por teléfono (fuera de la agenda de Brevo). Así cuentan en tus métricas y en el panel de marketing. Usa el mismo celular o correo con que la persona escribió por WhatsApp.</p>
<div class="card"><form method="post" action="/asesores/presencial"><div class="form">
<div><label>Nombre</label><input name="nombre" required maxlength="120"></div>
<div><label>Celular o correo</label><input name="contacto" required maxlength="120" placeholder="+56 9 … o correo"></div>
<div><label>Fecha y hora</label><input type="datetime-local" name="inicio" required></div>
<div><label>Lugar</label><input name="lugar" maxlength="160" placeholder="Oficina, café, etc."></div>
${sel}<div><label>Nota (opcional)</label><input name="nota" maxlength="300"></div>
</div><button class="btn p" style="margin-top:12px" type="submit">Registrar reunión presencial</button></form></div>
${lista.length ? `<div class="tabla" style="margin-top:12px"><table><thead><tr><th>Fecha</th><th>Persona</th>${conAsesor ? '<th>Ejecutivo</th>' : ''}<th>Lugar</th><th>Estado</th><th></th></tr></thead><tbody>${lista.map((p) => `<tr data-fila><td><strong>${esc(fCorta(p.inicio))}</strong></td><td>${esc(p.nombre)}<br><small style="color:var(--g)">${esc(p.contacto)}</small></td>${conAsesor ? `<td>${esc(p.asesor)}</td>` : ''}<td>${esc(p.lugar || '—')}${p.nota ? `<br><small style="color:var(--g)">${esc(p.nota)}</small>` : ''}</td><td>${estado(p)}</td><td>${yo.rol === 'admin' || p.asesor === yo.nombre ? acciones(p) : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="vacio">Aún no hay reuniones presenciales registradas.</p>'}`;
}

// Convierte "2026-12-12T15:30" (hora de Chile) a ISO UTC.
function localChileAIso(v) {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const aprox = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return new Date(aprox - desfase(aprox) * 36e5).toISOString();
}

export async function guardarPresencial(request, env, yo, asesoresValidos) {
  await tablasMarketing(env);
  const f = await request.formData();
  const v = (k, n) => String(f.get(k) || '').trim().slice(0, n);
  const inicio = localChileAIso(v('inicio', 20));
  const asesor = yo.rol === 'admin' && asesoresValidos.includes(v('asesor', 120)) ? v('asesor', 120) : yo.nombre;
  if (v('nombre', 120) && v('contacto', 120) && inicio) {
    await env.DB.prepare('INSERT INTO presenciales (creado, autor, asesor, nombre, contacto, inicio, lugar, nota) VALUES (?,?,?,?,?,?,?,?)')
      .bind(new Date().toISOString(), yo.email, asesor, v('nombre', 120), v('contacto', 120), inicio, v('lugar', 160), v('nota', 300)).run();
  }
}

export async function estadoPresencial(request, env, yo) {
  await tablasMarketing(env);
  const f = await request.formData();
  const id = parseInt(f.get('id'), 10), e = String(f.get('estado') || '');
  if (!['realizada', 'no_asistio', 'cancelada'].includes(e)) return;
  const p = await env.DB.prepare('SELECT asesor FROM presenciales WHERE id = ?').bind(id).first();
  if (p && ((yo.rol === 'admin' && yo.perfil !== 'marketing') || p.asesor === yo.nombre)) await env.DB.prepare('UPDATE presenciales SET estado = ? WHERE id = ?').bind(e, id).run();
}

/* ---------- Informe del ejecutivo comercial (botón en el portal: diario, semanal o mensual) ----------
   Solo con lo que el ejecutivo comercial registra en respond.io (etapas, respuestas) y en el portal (reuniones, presenciales,
   invirtió). Sin datos de Meta ni de inversión publicitaria. nombre = null → todo el equipo (solo administradores). */
export const PERIODOS_INFORME = { dia: { dias: 1, txt: 'Informe diario', rango: 'últimas 24 horas' }, semana: { dias: 7, txt: 'Informe semanal', rango: 'últimos 7 días' }, mes: { dias: 30, txt: 'Informe mensual', rango: 'últimos 30 días' } };
export async function informeAsesor(env, nombre, periodo) {
  const per = PERIODOS_INFORME[periodo] || PERIODOS_INFORME.dia;
  const d = enriquecer(await datosPanel(env, per.dias));
  const k = nombre ? clavePersona(nombre) : null;
  const esMio = (n) => !k || clavePersona(n) === k;
  const chats = d.chats.filter((c) => c.msgs_in > 0 && (k ? esMio(c.responsable) || esMio(c.asignado) : c.responsable));
  const desde = Date.now() - per.dias * 864e5, ahora = Date.now();
  const reus = d.reus.filter((r) => !/@grupomm\.cl$/i.test(r.email || '') && esMio(r.asesor) && Date.parse(r.inicio) >= desde && Date.parse(r.inicio) <= ahora + 30 * 864e5);
  const pres = d.pres.filter((p) => esMio(p.asesor));
  const resp = chats.filter((c) => c.tAsesorHab != null);
  const sinResp = chats.filter((c) => c.derivado && !c.asesor_resp);
  const esperando = chats.filter((c) => c.esperando && c.esperaMin > 10);
  const pasadas = reus.filter((r) => !r.cancelada && Date.parse(r.fin || r.inicio) < ahora);
  const porConfirmar = pasadas.filter((r) => !r.realizada);
  const etapas = {};
  for (const c of chats) etapas[c.etapa || 'Sin etapa'] = (etapas[c.etapa || 'Sin etapa'] || 0) + 1;
  const V = '#0E2C28', G = '#4E5A56', B = '#E3E8E1', F = 'Helvetica, Arial, sans-serif';
  const cel = (t, al = 'left') => `<td align="${al}" style="padding:7px 8px;font-size:13px;color:#1F2523;border-bottom:1px solid ${B};font-family:${F};vertical-align:top">${t}</td>`;
  const tabla = (cab, filas) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:6px 0 16px"><tr>${cab.map((x) => `<th align="left" style="padding:7px 8px;font-size:11px;color:${G};text-transform:uppercase;letter-spacing:.5px;border-bottom:2px solid ${B};font-family:${F}">${esc(x)}</th>`).join('')}</tr>${filas.join('')}</table>`;
  const h2 = (t) => `<h2 style="margin:22px 0 4px;font-size:17px;color:${V};font-family:${F}">${esc(t)}</h2>`;
  const kp = [
    ['Chats atendidos', fmt(chats.length)],
    ['Primera respuesta (mediana)', dur(mediana(resp.map((c) => c.tAsesorHab)))],
    ['Respondidos en ≤ 15 min', pct(resp.filter((c) => c.tAsesorHab <= 15).length, resp.length)],
    ['Derivados sin respuesta', fmt(sinResp.length)],
    ['Esperando respuesta ahora', fmt(esperando.length)],
    ['Agendaron reunión', fmt(chats.filter((c) => c.agendo).length)],
    ['Reuniones Brevo realizadas', fmt(pasadas.filter((r) => r.realizada === 'si').length)],
    ['No se presentaron', fmt(pasadas.filter((r) => r.realizada === 'no').length)],
    ['Reuniones por confirmar', fmt(porConfirmar.length)],
    ['Presenciales registradas', fmt(pres.length)],
    ['Invirtieron', fmt(chats.filter((c) => c.invirtio).length)],
  ];
  let cuerpo = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${kp.map(([t, v]) => `<tr>${cel(esc(t))}${cel(`<strong>${v}</strong>`, 'right')}</tr>`).join('')}</table>`;
  if (Object.keys(etapas).length) cuerpo += h2('Etapas en respond.io') + tabla(['Etapa', 'Chats'], Object.entries(etapas).sort((a, b) => b[1] - a[1]).map(([e, n]) => `<tr>${cel(esc(e))}${cel(String(n))}</tr>`));
  if (esperando.length || sinResp.length) cuerpo += h2('Pendientes ahora') + tabla(['Persona', 'Situación', 'Desde'], [...esperando.map((c) => `<tr>${cel(`<strong>${esc(c.nombre || '(sin nombre)')}</strong>`)}${cel('Esperando respuesta')}${cel(esc(fCorta(c.esperando)))}</tr>`), ...sinResp.filter((c) => !esperando.includes(c)).map((c) => `<tr>${cel(`<strong>${esc(c.nombre || '(sin nombre)')}</strong>`)}${cel('Derivado sin respuesta')}${cel(esc(fCorta(c.derivado)))}</tr>`)]);
  if (porConfirmar.length) cuerpo += h2('Reuniones por confirmar en el portal') + tabla(['Fecha', 'Persona'], porConfirmar.map((r) => `<tr>${cel(esc(fCorta(r.inicio)))}${cel(esc(r.nombre || r.email))}</tr>`));
  cuerpo += h2('Leads uno por uno') + (chats.length > 100 ? `<p style="font-family:${F};font-size:13px;color:${G}">Se muestran los 100 más recientes de ${chats.length}.</p>` : '') + (chats.length ? tabla(['Persona', 'Primer mensaje', 'Etapa', '1ª respuesta', 'Reunión'], chats.slice(0, 100).map((c) => {
    const r = c.reuniones.filter((x) => !x.cancelada && x.estado !== 'cancelada')[0];
    return `<tr>${cel(`<strong>${esc(c.nombre || '(sin nombre)')}</strong><br><span style="color:${G}">${esc(c.origenTxt)}${k ? '' : ' · ' + esc(c.responsable || '')}</span>`)}${cel(esc(fCorta(c.primer_msg)))}${cel(esc(c.etapa || '—'))}${cel(c.tAsesorHab != null ? dur(c.tAsesorHab) : c.derivado ? 'Sin respuesta' : '—')}${cel(r ? (r.tipo === 'presencial' ? 'Presencial ' : 'Brevo ') + esc(fCorta(r.inicio)) + (r.realizada === 'si' || r.estado === 'realizada' ? ' · realizada' : '') : c.agendo ? 'Agendada' : '—')}</tr>`;
  })) : `<p style="font-family:${F};font-size:14px;color:${G}">Sin chats en este período.</p>`);
  if (pres.length) cuerpo += h2('Reuniones presenciales') + tabla(['Fecha', 'Persona', 'Lugar', 'Estado'], pres.map((p) => `<tr>${cel(esc(fCorta(p.inicio)))}${cel(esc(p.nombre))}${cel(esc(p.lugar || '—'))}${cel(esc(p.estado === 'realizada' ? 'Realizada' : p.estado === 'no_asistio' ? 'No asistió' : p.estado === 'cancelada' ? 'Cancelada' : 'Agendada'))}</tr>`));
  const quien = nombre || 'Todo el equipo';
  return { asunto: `${per.txt} · ${quien} · Pulso Inversor`, titulo: `${per.txt} · ${quien}`, rango: per.rango, cuerpo, kp, nChats: chats.length };
}

// Inicio del portal (22-dic-2026): métricas reales de cada ejecutivo comercial desde respond.io, presenciales y formularios de Meta.
// Antes el Inicio solo contaba simulaciones de la web y reuniones de Brevo, y los ejecutivos comerciales veían todo en cero.
export async function resumenInicio(env, nombre, dias) {
  const d = enriquecer(await datosPanel(env, Math.max(dias, 56)));
  const k = nombre ? clavePersona(nombre) : null;
  const esMio = (n) => (k ? clavePersona(n || '') === k : true);
  const ahora = Date.now(), desde = ahora - dias * 864e5;
  const t = (c) => Date.parse(c.primer_msg || c.creado);
  const todos = d.chats.filter((c) => c.msgs_in > 0 && (k ? esMio(c.responsable) || esMio(c.asignado) : c.responsable));
  const chats = todos.filter((c) => t(c) >= desde);
  const resp = chats.filter((c) => c.tAsesorHab != null);
  const pres = d.pres.filter((p) => esMio(p.asesor));
  const presP = pres.filter((p) => Date.parse(p.inicio) >= desde && p.estado !== 'cancelada');
  const sem = [];
  for (let w = 7; w >= 0; w--) {
    const fin = ahora - w * 7 * 864e5, ini = fin - 7 * 864e5;
    sem.push({ ini, chats: todos.filter((c) => t(c) >= ini && t(c) < fin).length, reus: todos.filter((c) => c.agendo && t(c) >= ini && t(c) < fin).length + pres.filter((p) => p.estado === 'realizada' && Date.parse(p.inicio) >= ini && Date.parse(p.inicio) < fin).length });
  }
  let form = { total: 0, porLlamar: 0 };
  try {
    form = (await env.DB.prepare(`SELECT COUNT(*) total, SUM(llamado IS NULL) porLlamar FROM formularios WHERE ${k ? 'asesor = ?' : "COALESCE(asesor,'') <> ''"}`).bind(...(k ? [nombre] : [])).first()) || form;
  } catch (e) { /* tabla aún sin crear */ }
  return {
    chats: chats.length,
    derivados: chats.filter((c) => c.derivado).length,
    sinResp: chats.filter((c) => c.derivado && !c.asesor_resp).length,
    esperando: todos.filter((c) => c.esperando && c.esperaMin > 10).length,
    mediana: dur(mediana(resp.map((c) => c.tAsesorHab))),
    rapidos: pct(resp.filter((c) => c.tAsesorHab <= 15).length, resp.length),
    agendo: chats.filter((c) => c.agendo).length,
    realizo: chats.filter((c) => c.realizo).length,
    invirtio: chats.filter((c) => c.invirtio).length,
    presenciales: presP.length,
    proxPres: pres.filter((p) => Date.parse(p.inicio) >= ahora - 30 * 60e3 && p.estado !== 'cancelada').sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio)),
    formTotal: Number(form.total) || 0, formPorLlamar: Number(form.porLlamar) || 0,
    semanas: sem,
  };
}
