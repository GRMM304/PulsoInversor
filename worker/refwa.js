// Referencia de WhatsApp de las landings de campaña (t1 = Oscar, t2 = Fadi: "ref. Oscar-XXXX" / "ref. Fadi-XXXX").
// 1) Al hacer clic en WhatsApp, la landing agrega "(ref. Oscar-4F7K)" al mensaje y envía aquí la referencia
//    junto con el clic del anuncio de Meta (_fbc/_fbp): POST /api/ref-wa.
// 2) Cuando el mensaje llega a respond.io, el webhook (crm.js) busca la referencia en los mensajes del cliente
//    y la deja en su ficha de Brevo: REF_WA, LANDING_ORIGEN, META_FBC y META_FBP.
// 3) conversiones.js manda META_FBC/META_FBP con cada evento del CRM (Schedule, CompleteRegistration, Purchase),
//    así Meta lo atribuye al anuncio aunque el teléfono de WhatsApp no sea el de Facebook.
import { brevoApi } from './crm.js';

export const PATRON_REF = /ref\.?\s*([a-z0-9]{1,10}-[a-z0-9]{4})\b/i;
const ORIGENES_OK = /^https:\/\/([a-z0-9-]+\.)?pulsoinversor\.cl$/;
const limpio = (v, n, re) => { const s = String(v || '').trim().slice(0, n); return re && !re.test(s) ? '' : s; };

let tablaLista = false;
async function tabla(env) {
  if (tablaLista) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS wa_ref (ref TEXT PRIMARY KEY, landing TEXT, fbc TEXT, fbp TEXT, utm TEXT, creado TEXT, contacto TEXT, vinculado TEXT)').run();
  tablaLista = true;
}

export async function guardarRefWa(request, env) {
  const origen = request.headers.get('origin') || '';
  const cors = ORIGENES_OK.test(origen) ? { 'access-control-allow-origin': origen } : {};
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' } });
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  let d; try { d = JSON.parse((await request.text()).slice(0, 4000)); } catch (e) { return new Response(null, { status: 400, headers: cors }); }
  const ref = limpio(d.ref, 15, /^[A-Za-z0-9]{1,10}-[A-Z0-9]{4}$/).toUpperCase();
  if (!ref) return new Response(null, { status: 400, headers: cors });
  await tabla(env);
  await env.DB.prepare('INSERT OR IGNORE INTO wa_ref (ref, landing, fbc, fbp, utm, creado) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(ref, limpio(d.landing, 60, /^[a-z0-9-]+$/), limpio(d.fbc, 300, /^fb\.\d\.\d+\.\S+$/), limpio(d.fbp, 120, /^fb\.\d\.\d+\.\d+$/), limpio(d.utm, 300), new Date().toISOString()).run();
  return new Response(null, { status: 204, headers: cors });
}

// Busca una referencia en los mensajes del cliente y la deja en Brevo. Solo trabaja si hay referencias
// sin vincular de los últimos 3 días (si no, no llama a respond.io). Nunca lanza error.
export async function vincularRefWa(env, contactoId, brevoId) {
  try {
    if (!contactoId || !brevoId) return null;
    await tabla(env);
    const desde = new Date(Date.now() - 3 * 864e5).toISOString();
    const hay = await env.DB.prepare('SELECT 1 FROM wa_ref WHERE contacto IS NULL AND creado >= ? LIMIT 1').bind(desde).first();
    if (!hay) return null;
    if (await env.DB.prepare('SELECT 1 FROM wa_ref WHERE contacto = ?').bind(String(contactoId)).first()) return null;
    const r = await fetch(`https://api.respond.io/v2/contact/id:${contactoId}/message/list?limit=50`, { headers: { Authorization: 'Bearer ' + env.RESPONDIO_TOKEN, accept: 'application/json' } });
    if (!r.ok) return null;
    const items = ((await r.json()).items || []).filter((m) => m.traffic === 'incoming');
    let ref = '';
    for (const m of items) { const x = PATRON_REF.exec(String((m.message || {}).text || '')); if (x) { ref = x[1].toUpperCase(); break; } }
    if (!ref) return null;
    const fila = await env.DB.prepare('SELECT * FROM wa_ref WHERE ref = ? AND contacto IS NULL').bind(ref).first();
    if (!fila) return null;
    await env.DB.prepare('UPDATE wa_ref SET contacto = ?, vinculado = ? WHERE ref = ?').bind(String(contactoId), new Date().toISOString(), ref).run();
    const attributes = { REF_WA: ref, LANDING_ORIGEN: fila.landing || '' };
    if (fila.fbc) attributes.META_FBC = fila.fbc;
    if (fila.fbp) attributes.META_FBP = fila.fbp;
    await brevoApi(env, 'PUT', '/contacts/' + brevoId + '?identifierType=contact_id', { attributes });
    await brevoApi(env, 'POST', '/crm/notes', { text: `🔗 Llegó por WhatsApp desde la landing ${fila.landing || '?'} (ref. ${ref})${fila.fbc ? ', con clic de un anuncio de Meta' : ''}.`, contactIds: [brevoId] }).catch(() => {});
    return { ref, landing: fila.landing };
  } catch (e) {
    console.error('ref wa', String(e.message || e).slice(0, 200));
    return null;
  }
}
