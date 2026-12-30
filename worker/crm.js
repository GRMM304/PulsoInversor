// respond.io → Brevo (CRM). respond.io avisa por webhook cuando se crea o cambia un contacto; el sitio lee el contacto
// completo con la API de respond.io y lo crea o actualiza en Brevo, en la lista "Leads Pulso Inversor (respond.io)".
// Secretos: RESPONDIO_TOKEN (API respond.io), BREVO_CRM_KEY (Brevo con permiso de contactos), WEBHOOK_RESPONDIO (clave de la URL).
import { json } from './comun.js';
import { telefonoChile } from './respondio.js';
import { vincularRefWa } from './refwa.js';
import { consentimientoWhatsapp } from './consentimiento.js';
import { marcarChat } from './marketing.js';
import { enTurnoJessica } from './comun.js';

export const LISTA_LEADS = 7;   // Brevo › Contactos › PULSO INVERSOR › "Leads Pulso Inversor (respond.io)"
export const LISTA_SITIO = 8;   // Brevo › Contactos › PULSO INVERSOR › "Sitio · Dejaron sus datos en los simuladores"
const CANALES = { whatsapp_business: 'WhatsApp', whatsapp: 'WhatsApp', instagram: 'Instagram', facebook: 'Messenger', webchat: 'Chat del sitio', website_chat: 'Chat del sitio' };

const campo = (c, slug) => ((c.custom_fields || []).find((f) => f.name === slug) || {}).value;
export const correoValido = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e || '').trim());

async function contactoRespond(env, id) {
  const r = await fetch(`https://api.respond.io/v2/contact/id:${encodeURIComponent(id)}`, { headers: { Authorization: 'Bearer ' + env.RESPONDIO_TOKEN, accept: 'application/json' } });
  if (!r.ok) throw new Error('respond.io ' + r.status + ': ' + (await r.text()).slice(0, 150));
  return r.json();
}

async function brevoContacto(env, cuerpo) {
  const r = await fetch('https://api.brevo.com/v3/contacts', { method: 'POST', headers: { 'api-key': env.BREVO_CRM_KEY, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(cuerpo) });
  if (r.ok || r.status === 204) return { ok: true };
  return { ok: false, status: r.status, error: (await r.text()).slice(0, 200) };
}

// Pasa un contacto de respond.io a Brevo. Se identifica por correo si lo tiene; si no, por su ID de respond.io.
export async function sincronizarContacto(env, id, extra = {}) {
  const c = await contactoRespond(env, id);
  const fono = telefonoChile(c.phone);
  const asesor = c.assignee ? [c.assignee.firstName, c.assignee.lastName].filter(Boolean).join(' ') : '';
  const atributos = {
    NOMBRE: c.firstName || '', APELLIDOS: c.lastName || '',
    ORIGEN: 'respond.io', RESPONDIO_ID: String(c.id),
    ETAPA: c.lifecycle || '', ASESOR: asesor,
    ESTRATEGIA: campo(c, 'estrategia_pulso') || '', RANGO_EDAD: campo(c, 'rango_de_edad_pulso') || '',
  };
  const monto = Number(campo(c, 'monto_pulso')); if (monto) atributos.MONTO = monto;
  if (extra.canal) atributos.CANAL = CANALES[extra.canal] || extra.canal;
  if (fono) { atributos.SMS = fono; atributos.WHATSAPP = fono; }
  const etiquetas = (c.tags || []).map((t) => (typeof t === 'string' ? t : t && (t.name || t.label))).filter(Boolean);
  atributos.ETIQUETAS = etiquetas.join(', ');
  const cuerpo = { attributes: atributos, listIds: [LISTA_LEADS], updateEnabled: true, ext_id: 'rio-' + c.id };
  if (correoValido(c.email)) cuerpo.email = String(c.email).trim().toLowerCase();
  let r = await brevoContacto(env, cuerpo);
  // Brevo no acepta un teléfono que ya tiene otro contacto: se reintenta sin teléfono para no perder el lead.
  if (!r.ok && /SMS|WHATSAPP|duplicate/i.test(r.error || '')) {
    delete atributos.SMS; delete atributos.WHATSAPP;
    r = await brevoContacto(env, cuerpo);
  }
  const etapa = etapaDesdeRespond(c.lifecycle, asesor);
  const neg = etapa ? await avanzarNegocio(env, cuerpo.email ? { email: cuerpo.email } : { extId: 'rio-' + c.id }, etapa, { nombre: [c.firstName, c.lastName].filter(Boolean).join(' '), estrategia: atributos.ESTRATEGIA, monto: atributos.MONTO }) : null;
  let brevoId = null;
  try { brevoId = (await brevoApi(env, 'GET', cuerpo.email ? '/contacts/' + encodeURIComponent(cuerpo.email) : '/contacts/' + encodeURIComponent('rio-' + c.id) + '?identifierType=ext_id')).id; } catch (e) { /* sin ID: no hay notas */ }
  return { ...r, id: c.id, conCorreo: !!cuerpo.email, negocio: neg, brevoId, contacto: c, etiquetas };
}

// ---------- Historial de respond.io en Brevo (notas en la ficha del contacto) ----------
let cacheUsuarios = null;
async function usuariosRespond(env) {
  if (cacheUsuarios && Date.now() - cacheUsuarios.t < 30 * 60e3) return cacheUsuarios.v;
  const r = await fetch('https://api.respond.io/v2/space/user?limit=100', { headers: { Authorization: 'Bearer ' + env.RESPONDIO_TOKEN, accept: 'application/json' } });
  const d = r.ok ? await r.json() : { items: [] };
  const v = Object.fromEntries((d.items || []).map((u) => [String(u.id), [u.firstName, u.lastName].filter(Boolean).join(' ')]));
  cacheUsuarios = { t: Date.now(), v };
  return v;
}
const nombreCanal = (c) => CANALES[c] || c || '';
const horaChile = (ms) => new Date(ms).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const textoEn = (o, prof = 0) => {
  if (!o || typeof o !== 'object' || prof > 3) return '';
  for (const k of ['text', 'comment', 'body', 'content']) if (typeof o[k] === 'string' && o[k].trim()) return o[k].trim();
  for (const v of Object.values(o)) { const x = textoEn(v, prof + 1); if (x) return x; }
  return '';
};

async function nota(env, brevoId, texto) {
  if (!brevoId || !texto) return;
  await brevoApi(env, 'POST', '/crm/notes', { text: texto.slice(0, 6000), contactIds: [brevoId] });
}

// Transcripción de la conversación desde que se abrió (máximo 100 mensajes).
async function transcripcion(env, contactoId, desdeMs) {
  const r = await fetch(`https://api.respond.io/v2/contact/id:${contactoId}/message/list?limit=100`, { headers: { Authorization: 'Bearer ' + env.RESPONDIO_TOKEN, accept: 'application/json' } });
  if (!r.ok) return { lineas: [], desde: null, hasta: null };
  const d = await r.json();
  const usuarios = await usuariosRespond(env);
  const ts = (m) => Number(((m.status || [])[0] || {}).timestamp) || 0;
  const msgs = (d.items || []).filter((m) => !desdeMs || ts(m) >= desdeMs - 60e3).sort((a, b) => ts(a) - ts(b));
  const lineas = msgs.map((m) => {
    const quien = m.traffic === 'incoming' ? 'Cliente' : (m.sender && m.sender.userId && usuarios[String(m.sender.userId)]) || (m.sender && m.sender.source === 'workflow' ? 'Flujo automático' : 'Pulso Inversor');
    const msg = m.message || {};
    const texto = msg.text || (msg.type && msg.type !== 'text' ? `[${msg.type}]` : '');
    return `${horaChile(ts(m))} · ${quien}: ${texto}`;
  }).filter((l) => !/: $/.test(l));
  return { lineas, desde: msgs.length ? ts(msgs[0]) : null, hasta: msgs.length ? ts(msgs[msgs.length - 1]) : null };
}

async function registrarHistorial(env, d, evento, canal, r) {
  if (!r || !r.brevoId) return;
  const c = r.contacto || {};
  const ev = String(evento || '').toLowerCase();
  if (ev === 'contact.created') return nota(env, r.brevoId, `🆕 Nuevo contacto en respond.io${canal ? ' por ' + nombreCanal(canal) : ''}.`);
  if (/lifecycle/.test(ev)) return nota(env, r.brevoId, `🔄 Etapa en respond.io: ${c.lifecycle || 'sin etapa'}.`);
  if (/assignee/.test(ev)) return nota(env, r.brevoId, c.assignee ? `👤 Conversación asignada a ${[c.assignee.firstName, c.assignee.lastName].filter(Boolean).join(' ')}.` : '👤 Conversación sin asignar.');
  if (/tag/.test(ev)) return nota(env, r.brevoId, `🏷️ Etiquetas en respond.io: ${r.etiquetas && r.etiquetas.length ? r.etiquetas.join(', ') : 'ninguna'}.`);
  if (/comment/.test(ev)) { const t = textoEn(d.comment || d.data || d); return nota(env, r.brevoId, `📝 Comentario interno en respond.io: ${t || '(sin texto)'}`); }
  if (/call/.test(ev)) { const x = d.call || d.data || d; const dur = Number(x.duration || x.durationInSeconds || 0); return nota(env, r.brevoId, `📞 Llamada por respond.io${dur ? ' · ' + Math.round(dur / 60) + ' min' : ''}${x.status ? ' · ' + x.status : ''}.`); }
  if (/conversation/.test(ev) && /open/.test(ev)) {
    await env.DB.prepare('INSERT INTO rio_conversaciones (contacto, abierta, canal) VALUES (?, ?, ?) ON CONFLICT(contacto) DO UPDATE SET abierta = excluded.abierta, canal = excluded.canal').bind(String(c.id), new Date().toISOString(), canal || '').run().catch(() => {});
    let previo = null; try { previo = await brevoApi(env, 'GET', '/contacts/' + r.brevoId); } catch (e) { /* nada */ }
    const n = Number((previo && previo.attributes && previo.attributes.CONVERSACIONES) || 0) + 1;
    await brevoApi(env, 'PUT', '/contacts/' + r.brevoId + '?identifierType=contact_id', { attributes: { CONVERSACIONES: n, ULTIMA_CONVERSACION: new Date().toISOString().slice(0, 10) } }).catch((e) => console.error('crm conv', e.message));
    return nota(env, r.brevoId, `💬 Conversación abierta en respond.io${canal ? ' por ' + nombreCanal(canal) : ''}.`);
  }
  if (/conversation/.test(ev) && /clos/.test(ev)) {
    const fila = await env.DB.prepare('SELECT * FROM rio_conversaciones WHERE contacto = ?').bind(String(c.id)).first().catch(() => null);
    const desde = fila && fila.abierta ? Date.parse(fila.abierta) : Date.now() - 24 * 3600e3;
    const t = await transcripcion(env, c.id, desde);
    const via = nombreCanal(canal || (fila && fila.canal));
    const cabecera = `💬 Conversación cerrada en respond.io${via ? ' (' + via + ')' : ''}${t.desde ? ' · ' + horaChile(t.desde) + ' a ' + horaChile(t.hasta) : ''} · ${t.lineas.length} mensajes`;
    await nota(env, r.brevoId, cabecera + (t.lineas.length ? '\n\n' + t.lineas.join('\n') : ''));
    await env.DB.prepare('DELETE FROM rio_conversaciones WHERE contacto = ?').bind(String(c.id)).run().catch(() => {});
  }
}

// POST /api/respondio-webhook?token=...  (respond.io › Integraciones › Webhooks)
export async function recibirRespondio(request, env, url) {
  if (request.method !== 'POST') return json({ ok: false }, 405);
  if (!env.WEBHOOK_RESPONDIO || url.searchParams.get('token') !== env.WEBHOOK_RESPONDIO) return json({ ok: false, error: 'no_autorizado' }, 401);
  if (!env.RESPONDIO_TOKEN || !env.BREVO_CRM_KEY) return json({ ok: false, error: 'sin_configurar' }, 503);
  let d; try { d = await request.json(); } catch (e) { return json({ ok: false, error: 'json_invalido' }, 400); }
  // respond.io envía el contacto dentro del aviso; se toma su ID y se lee completo desde la API.
  const contacto = d.contact || (d.data && d.data.contact) || d;
  const id = contacto && (contacto.id || contacto.contactId) || d.contactId;
  // El canal llega en los avisos de conversación (y de mensajes): se busca cualquier "channel" con su tipo.
  const buscarCanal = (o, prof = 0) => {
    if (!o || typeof o !== 'object' || prof > 4) return '';
    for (const [k, v] of Object.entries(o)) {
      if (/channel/i.test(k) && v && typeof v === 'object' && (v.source || v.type)) return v.source || v.type;
      if (/channel.?(source|type)/i.test(k) && typeof v === 'string') return v;
    }
    for (const v of Object.values(o)) { const x = buscarCanal(v, prof + 1); if (x) return x; }
    return '';
  };
  const canal = buscarCanal(d);
  if (/conversation/i.test(String(d.event_type || d.event || ''))) console.log('respondio conversación · claves', Object.keys(d).join(','), '· canal', canal || '?');
  console.log('respondio webhook', d.event_type || d.event || d.type || '?', 'contacto', id || '?', 'canal', canal || '-');
  if (!id) return json({ ok: true, omitido: 'sin contacto' });
  await marcarChat(env, id).catch((e) => console.error('marketing marcar', e.message)); // panel de marketing: revisar este chat
  try {
    const r = await sincronizarContacto(env, id, { canal });
    // Turno de Jessica (tarde, fines de semana y festivos): si el flujo de respond.io deriva a Renato o Pamela, se le
    // reasigna la conversación a ella (pedido de la usuaria 2026-12-11).
    // 30-dic-2026 (pedido del equipo): los webhooks de respond.io solo registran datos; no asignan ni cambian etapas.
    // La derivación la hacen Lorenzo y los workflows de respond.io (rotación de 20 min y horario). turnoJessica queda sin uso.
    await registrarHistorial(env, d, d.event_type || d.event || d.type, canal, r).catch((e) => console.error('crm historial', e.message));
    // Landings de campaña: si el primer mensaje trae "(ref. T1-XXXX)", se une el contacto al clic del anuncio.
    // Se revisa en cualquier aviso, pero solo mientras haya referencias sin vincular de los últimos 3 días.
    const v = await vincularRefWa(env, r.id, r.brevoId);
    if (v) console.log('ref wa vinculada', v.ref, v.landing, 'contacto', id);
    // Campaña de activación: une el chat con la persona de la base y registra aceptación, rechazo o BAJA.
    const cs = await consentimientoWhatsapp(env, r.contacto);
    if (cs && cs.eventos) console.log('consentimiento whatsapp', cs.codigo, cs.eventos, 'eventos');
    console.log('respondio → brevo', id, JSON.stringify({ ok: r.ok, conCorreo: r.conCorreo, negocio: r.negocio }));
    return json({ ok: true });
  } catch (e) {
    console.error('respondio → brevo', id, e.message);
    return json({ ok: false }, 200); // 200 para que respond.io no desactive el webhook por un error puntual
  }
}

// ---------- Turno de Jessica ----------
const USUARIO_JESSICA = 76253648;
const ASESORES_DIA = [76274645, 76274731]; // Renato Vargas, Pamela Herrera
async function turnoJessica(env, c) {
  if (!c || !c.id || !c.assignee || !ASESORES_DIA.includes(Number(c.assignee.id)) || !enTurnoJessica()) return;
  // Solo chats que el flujo acaba de derivar: etapa "Derivado a asesor" (o sin etapa avanzada).
  if (c.lifecycle && !/derivado|consulta nueva|recopilaci/i.test(c.lifecycle)) return;
  const r = await fetch(`https://api.respond.io/v2/contact/id:${c.id}/conversation/assignee`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + env.RESPONDIO_TOKEN, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ assignee: USUARIO_JESSICA }),
  });
  console.log('turno jessica', c.id, 'de', c.assignee.firstName, '→ Jessica', r.status, r.ok ? '' : (await r.text()).slice(0, 150));
}

// ---------- Reuniones → Brevo (CRM) ----------
// Cada cambio de una reunión deja: campos con el estado actual (REUNION_ESTADO, REUNION_FECHA, REUNION_ASESOR,
// REUNIONES_REALIZADAS) y una nota en el historial del contacto. Nunca lanza error.
const fechaChile = (iso) => new Date(iso).toLocaleString('es-CL', { timeZone: 'America/Santiago', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hour12: false });

export async function brevoApi(env, metodo, ruta, cuerpo) {
  const r = await fetch('https://api.brevo.com/v3' + ruta, { method: metodo, headers: { 'api-key': env.BREVO_CRM_KEY, 'content-type': 'application/json', accept: 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`Brevo ${metodo} ${ruta.split('?')[0]} ${r.status}: ${t.slice(0, 150)}`);
  try { return t ? JSON.parse(t) : {}; } catch (e) { return {}; }
}

export async function crmReunion(env, { email, nombre, estado, inicio, asesor, detalle, soloNota }) {
  if (!env.BREVO_CRM_KEY || !correoValido(email)) return { omitido: true };
  const correo = String(email).trim().toLowerCase();
  try {
    let previo = null;
    try { previo = await brevoApi(env, 'GET', '/contacts/' + encodeURIComponent(correo)); } catch (e) { /* contacto nuevo */ }
    const realizadas = Number((previo && previo.attributes && previo.attributes.REUNIONES_REALIZADAS) || 0) + (estado === 'Realizada' ? 1 : 0);
    const partes = String(nombre || '').trim().split(/\s+/);
    const attrs = { REUNION_ESTADO: estado, REUNION_ASESOR: asesor || '', REUNIONES_REALIZADAS: realizadas };
    if (inicio) attrs.REUNION_FECHA = new Date(inicio).toISOString().slice(0, 10);
    if (!previo && partes[0]) { attrs.NOMBRE = partes[0]; attrs.APELLIDOS = partes.slice(1).join(' '); }
    if (!soloNota) await brevoApi(env, 'POST', '/contacts', { email: correo, attributes: attrs, updateEnabled: true });
    const etapaNeg = { Agendada: 'Reunión agendada', Realizada: 'Reunión realizada' }[estado];
    if (etapaNeg) await avanzarNegocio(env, { email: correo }, etapaNeg, { nombre });
    const c = previo && previo.id ? previo : await brevoApi(env, 'GET', '/contacts/' + encodeURIComponent(correo));
    const icono = { Agendada: '📅', Cancelada: '✖️', Reagendada: '🔁', Realizada: '✅', 'No se presentó': '⚠️', 'Grabación': '🎥' }[estado] || '📅';
    const texto = `${icono} ${estado === 'Grabación' ? 'Grabación de la reunión' : 'Reunión ' + estado.toLowerCase()}${asesor ? ' con ' + asesor : ''}${inicio ? ' · ' + fechaChile(inicio) + ' h' : ''}${detalle ? ' · ' + detalle : ''}`;
    if (c && c.id) await brevoApi(env, 'POST', '/crm/notes', { text: texto, contactIds: [c.id] });
    return { ok: true };
  } catch (e) {
    console.error('crm reunion', estado, e.message);
    return { ok: false, error: e.message };
  }
}

// ---------- Embudo de negocios (Brevo CRM) ----------
// Un negocio por persona en el pipeline de Pulso Inversor. Avanza solo hacia adelante; las etapas manuales
// (Evaluando operación, No avanzó) las mueve el ejecutivo comercial en Brevo. Si alguien que "No avanzó" agenda otra reunión, se reactiva.
export const ETAPAS_EMBUDO = ['Nuevo lead', 'En conversación', 'Derivado a asesor', 'Reunión agendada', 'Reunión realizada', 'Evaluando operación', 'Invirtió', 'No avanzó'];
const norm = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s*\(.*\)\s*/g, '').trim();
let cacheEmbudo = null;
export async function embudo(env) {
  if (cacheEmbudo && Date.now() - cacheEmbudo.t < 10 * 60e3) return cacheEmbudo.v;
  const todos = await brevoApi(env, 'GET', '/crm/pipeline/details/all');
  const p = (Array.isArray(todos) ? todos : []).find((x) => (x.stages || []).some((s) => norm(s.name) === 'nuevo lead'));
  const v = p ? { id: p.pipeline, etapas: Object.fromEntries(ETAPAS_EMBUDO.map((n) => [n, ((p.stages || []).find((s) => norm(s.name) === norm(n)) || {}).id]).filter(([, id]) => id)) } : null;
  cacheEmbudo = { t: Date.now(), v };
  return v;
}

// Etapa de respond.io → etapa del embudo
export function etapaDesdeRespond(lifecycle, asesor) {
  const l = norm(lifecycle);
  // Etapas avanzadas que el ejecutivo comercial marca en respond.io: el negocio avanza y conversiones.js lo informa a Meta.
  // «Inversión activa» en respond.io = el lead invirtió (usuaria, 14-dic-2026).
  if (/invirti|inversion activa|inversionista|cliente|ganad|cerrad/.test(l)) return 'Invirtió';
  if (/propuesta|evaluando/.test(l)) return 'Evaluando operación';
  if (/reunion.*realiz|realizad/.test(l)) return 'Reunión realizada';
  if (/reunion.*agend|agendad/.test(l)) return 'Reunión agendada';
  if (/derivado/.test(l) || /renato|pamela/i.test(asesor || '')) return 'Derivado a asesor';
  if (/recopilacion|calificacion|conversacion/.test(l)) return 'En conversación';
  if (/consulta|nuevo|lead/.test(l)) return 'Nuevo lead';
  return null;
}

// Avanza (o crea) el negocio de una persona. persona = { email } o { extId }.
export async function avanzarNegocio(env, persona, etapa, { nombre, estrategia, monto } = {}) {
  if (!env.BREVO_CRM_KEY || !etapa) return { omitido: true };
  try {
    const e = await embudo(env);
    if (!e || !e.etapas[etapa]) return { omitido: 'sin embudo o etapa ' + etapa };
    // Contacto en Brevo
    let contacto = null;
    if (correoValido(persona.email)) {
      const correo = String(persona.email).trim().toLowerCase();
      try { contacto = await brevoApi(env, 'GET', '/contacts/' + encodeURIComponent(correo)); } catch (x) {
        const p = String(nombre || '').trim().split(/\s+/);
        await brevoApi(env, 'POST', '/contacts', { email: correo, attributes: { NOMBRE: p[0] || '', APELLIDOS: p.slice(1).join(' ') }, updateEnabled: true });
        contacto = await brevoApi(env, 'GET', '/contacts/' + encodeURIComponent(correo));
      }
    } else if (persona.extId) {
      try { contacto = await brevoApi(env, 'GET', '/contacts/' + encodeURIComponent(persona.extId) + '?identifierType=ext_id'); } catch (x) { contacto = null; }
    }
    if (!contacto || !contacto.id) return { omitido: 'sin contacto' };
    // Negocio existente de esa persona en el embudo
    const r = await brevoApi(env, 'GET', `/crm/deals?filters[linkedContactsIds]=${contacto.id}&limit=50`);
    const negocios = (r.items || []).filter((d) => d.attributes && d.attributes.pipeline === e.id);
    const actual = negocios[0];
    const idx = (n) => ETAPAS_EMBUDO.indexOf(n);
    const nombreEtapa = (id) => Object.keys(e.etapas).find((k) => e.etapas[k] === id);
    if (!actual) {
      const titulo = [nombre || [contacto.attributes && contacto.attributes.NOMBRE, contacto.attributes && contacto.attributes.APELLIDOS].filter(Boolean).join(' ') || contacto.email || 'Lead', estrategia].filter(Boolean).join(' · ');
      const attrs = { pipeline: e.id, deal_stage: e.etapas[etapa] };
      if (monto) attrs.amount = Math.round(monto);
      const n = await brevoApi(env, 'POST', '/crm/deals', { name: titulo.slice(0, 120), attributes: attrs });
      await brevoApi(env, 'PATCH', `/crm/deals/link-unlink/${n.id}`, { linkContactIds: [contacto.id] });
      return { ok: true, creado: etapa };
    }
    const ahora = nombreEtapa(actual.attributes.deal_stage);
    const reactivar = ahora === 'No avanzó' && idx(etapa) >= idx('Reunión agendada') && etapa !== 'No avanzó';
    if (ahora === 'Invirtió' || (!reactivar && idx(etapa) <= idx(ahora))) return { ok: true, sinCambio: ahora };
    const attrs = { deal_stage: e.etapas[etapa] };
    if (monto && !actual.attributes.amount) attrs.amount = Math.round(monto);
    await brevoApi(env, 'PATCH', `/crm/deals/${actual.id}`, { attributes: attrs });
    return { ok: true, de: ahora, a: etapa };
  } catch (x) {
    console.error('crm negocio', etapa, x.message);
    return { ok: false, error: x.message };
  }
}

// ---------- Simuladores del sitio → lista de Brevo ----------
// Quien desbloquea los simuladores o envía una simulación queda en la lista LISTA_SITIO, con SITIO_FECHA (y, si simuló,
// ESTRATEGIA y MONTO). Sirve para que las automatizaciones de correo (p. ej. la campaña de activación) lo saquen de su
// secuencia apenas deja sus datos en el sitio. No cambia el nombre de un contacto que ya existe. Nunca lanza error.
export async function marcarSitio(env, { email, nombre, estrategia, monto } = {}) {
  if (!env.BREVO_CRM_KEY || !correoValido(email)) return { omitido: true };
  const correo = String(email).trim().toLowerCase();
  const attrs = { SITIO_FECHA: new Date().toISOString().slice(0, 10) };
  if (estrategia) attrs.ESTRATEGIA = String(estrategia).slice(0, 80);
  if (monto) attrs.MONTO = Math.round(monto);
  try {
    let existe = true;
    try { await brevoApi(env, 'GET', '/contacts/' + encodeURIComponent(correo)); } catch (e) { existe = false; }
    if (!existe) {
      const p = String(nombre || '').trim().split(/\s+/);
      if (p[0]) { attrs.NOMBRE = p[0]; attrs.APELLIDOS = p.slice(1).join(' '); }
    }
    await brevoApi(env, 'POST', '/contacts', { email: correo, attributes: attrs, listIds: [LISTA_SITIO], updateEnabled: true });
    return { ok: true, nuevo: !existe };
  } catch (e) {
    console.error('brevo sitio', e.message);
    return { ok: false, error: e.message };
  }
}
