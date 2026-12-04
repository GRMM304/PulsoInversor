// CRM de Brevo → API de conversiones de Meta (eventos "offline").
// Cada 30 minutos revisa el embudo "Pulso Inversor" y avisa a Meta, una sola vez por negocio:
//   - Invirtió          → Purchase, con el monto del negocio en CLP si está cargado.
//   - Reunión realizada / Evaluando operación → CompleteRegistration (una vez), si no vino de la agenda de Brevo.
//   - Reunión agendada  → Schedule, si no vino de la agenda de Brevo (esas las envía reuniones.js).
// Meta solo acepta eventos de hasta 7 días: los cambios de etapa más antiguos se marcan como "antiguo" y no se envían.
// Registro en D1 (tabla meta_crm) para no repetir. Nunca lanza error.
import { brevoApi, embudo, correoValido } from './crm.js';
import { eventoMeta } from './meta.js';

const SIETE_DIAS = 7 * 24 * 3600e3;
// El origen de todo es respond.io (etapa del contacto → negocio en Brevo → aquí). "Evaluando operación"
// (Propuesta enviada en respond.io) implica que hubo reunión: cuenta como reunión realizada si no se informó antes.
const REGLAS = {
  'Invirtió': { evento: 'Purchase', prefijo: 'negocio-invirtio-' },
  'Evaluando operación': { evento: 'CompleteRegistration', prefijo: 'negocio-realizada-' },
  'Reunión realizada': { evento: 'CompleteRegistration', prefijo: 'negocio-realizada-' },
  'Reunión agendada': { evento: 'Schedule', prefijo: 'negocio-agendada-' },
};

async function negociosDelEmbudo(env, pipeline) {
  const todos = [];
  for (let offset = 0; offset < 2000; offset += 50) {
    const r = await brevoApi(env, 'GET', `/crm/deals?limit=50&offset=${offset}&sort=desc`);
    const items = r.items || [];
    todos.push(...items.filter((d) => d.attributes && d.attributes.pipeline === pipeline));
    if (items.length < 50) break;
  }
  return todos;
}

export async function conversionesCrm(env, { forzar = false, simular = false } = {}) {
  if (!env.BREVO_CRM_KEY || !env.DB) return { omitido: true };
  if (!forzar && new Date().getUTCMinutes() % 30 !== 0) return null;
  const resumen = { enviados: 0, antiguos: 0, yaEnviados: 0, sinContacto: 0, deAgenda: 0, detalle: [] };
  try {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS meta_crm (evento_id TEXT PRIMARY KEY, estado TEXT, fecha TEXT)').run();
    const e = await embudo(env);
    if (!e) return { omitido: 'sin embudo' };
    const etapaDe = Object.fromEntries(Object.entries(e.etapas).map(([n, id]) => [id, n]));
    for (const d of await negociosDelEmbudo(env, e.id)) {
      const etapa = etapaDe[d.attributes.deal_stage];
      const regla = REGLAS[etapa];
      if (!regla) continue;
      const eventoId = regla.prefijo + d.id;
      if (await env.DB.prepare('SELECT 1 FROM meta_crm WHERE evento_id = ?').bind(eventoId).first()) { resumen.yaEnviados++; continue; }
      const cuando = d.attributes.stage_updated_at || d.attributes.last_updated_date || d.attributes.created_at;
      const marcar = (estado) => (simular ? null : env.DB.prepare('INSERT OR IGNORE INTO meta_crm (evento_id, estado, fecha) VALUES (?, ?, ?)').bind(eventoId, estado, new Date().toISOString()).run());
      if (!cuando || Date.now() - Date.parse(cuando) > SIETE_DIAS) { resumen.antiguos++; await marcar('antiguo'); continue; }
      const cid = (d.linkedContactsIds || [])[0];
      let c = null;
      if (cid) { try { c = await brevoApi(env, 'GET', '/contacts/' + cid); } catch (x) { c = null; } }
      const a = (c && c.attributes) || {};
      const persona = {
        email: c && correoValido(c.email) ? c.email : '',
        telefono: a.SMS || a.WHATSAPP || a.TELEFONO || '',
        nombre: [a.NOMBRE || a.FIRSTNAME, a.APELLIDOS || a.LASTNAME].filter(Boolean).join(' '),
        // Clic del anuncio guardado por la referencia de WhatsApp de las landings (worker/refwa.js).
        fbc: a.META_FBC || '', fbp: a.META_FBP || '',
      };
      if (!persona.email && !persona.telefono) { resumen.sinContacto++; await marcar('sin contacto'); continue; }
      // Reuniones que vinieron de la agenda de Brevo: ya las informaron reuniones.js (Schedule) y seguimiento.js (realizada).
      if (regla.evento === 'CompleteRegistration' && Number(a.REUNIONES_REALIZADAS || 0) > 0) { resumen.deAgenda++; await marcar('de agenda'); continue; }
      if (regla.evento === 'Schedule' && a.REUNION_FECHA) { resumen.deAgenda++; await marcar('de agenda'); continue; }
      const monto = Number(d.attributes.amount || 0);
      const datos = { content_name: 'CRM · ' + etapa };
      if (regla.evento === 'Purchase') { datos.currency = 'CLP'; datos.value = monto > 0 ? Math.round(monto) : 0; }
      resumen.detalle.push({ negocio: d.id, etapa, evento: regla.evento, conMonto: monto > 0 });
      if (simular) continue;
      const r = await eventoMeta(env, { nombreEvento: regla.evento, eventoId, persona, datos, cuando });
      if (r && r.ok) { resumen.enviados++; await marcar('enviado'); }
    }
    return resumen;
  } catch (x) {
    console.error('conversiones crm', x.message);
    return { ok: false, error: x.message };
  }
}
