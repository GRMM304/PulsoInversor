// Rescate de leads sin atender (pedido de la usuaria 2026-12-14): si un lead quedó asignado a Renato o Pamela y nadie
// le escribió en ESPERA_MIN minutos de horario con asesor, la conversación pasa a Jessica Valenzuela.
//  - Cuenta solo minutos con alguien de turno (Renato/Pamela días hábiles 9–18, Jessica tardes, fines de semana y
//    festivos). Entre 0:00 y 9:00 de un día hábil el reloj no corre.
//  - Desde cuándo: la derivación de Lorenzo (mkt_chats.derivado) o la asignación desde un formulario de Meta.
//  - Antes de mover, se revisa en vivo en respond.io: sigue asignado a Renato o Pamela y ningún humano le escribió.
//  - Deja un comentario interno en respond.io, avisa por correo a Jessica (copia al ejecutivo comercial original) y queda registrado.
//  - Solo leads nuevos desde INICIO: los chats antiguos sin respuesta no se mueven de golpe.
// Nunca lanza error.
import { ASESORES, GRUPO_TURNO, brevo, plantilla, P, bloqueResumen, DEFAULT_SENDER, esc } from './comun.js';
import { minutosHabiles } from './marketing.js';

export const ESPERA_MIN = 15;
const INICIO = '2026-12-14T14:50:00Z';
const JESSICA = 76253648;
const DEL_DIA = { 76274645: 'Renato Vargas', 76274731: 'Pamela Herrera' };
const API = 'https://api.respond.io/v2';

async function rio(env, metodo, ruta, cuerpo) {
  const r = await fetch(API + ruta, { method: metodo, headers: { Authorization: 'Bearer ' + env.RESPONDIO_TOKEN, accept: 'application/json', 'content-type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`${metodo} ${ruta.split('/').slice(0, 3).join('/')} ${r.status}: ${t.slice(0, 150)}`);
  try { return JSON.parse(t); } catch (e) { return {}; }
}

let lista = false;
async function tabla(env) {
  if (lista) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS rescates (contacto TEXT PRIMARY KEY, fecha TEXT, de TEXT, desde TEXT, minutos INTEGER, nombre TEXT, estado TEXT)').run();
  lista = true;
}

const minutosConTurno = (a, b) => minutosHabiles(a, b, 'equipo') + minutosHabiles(a, b, 'turno');

export async function rescatarLeads(env, ahora = Date.now()) {
  try {
    if (!env.RESPONDIO_TOKEN) return null;
    await tabla(env);
    const desde = new Date(Math.max(Date.parse(INICIO), ahora - 48 * 3600e3)).toISOString();
    const nombres = Object.values(DEL_DIA);
    const marca = nombres.map(() => '?').join(',');
    const cand = ((await env.DB.prepare(`SELECT contacto, nombre, telefono, asignado AS asesor, derivado AS inicio FROM mkt_chats
      WHERE asignado IN (${marca}) AND asesor_resp IS NULL AND derivado IS NOT NULL AND derivado >= ? AND contacto NOT IN (SELECT contacto FROM rescates)`).bind(...nombres, desde).all()).results || []);
    // Formularios de Meta asignados directo (no pasan por la derivación de Lorenzo).
    const forms = await env.DB.prepare(`SELECT contacto, nombre, telefono, asesor, recibido AS inicio FROM formularios
      WHERE estado IN ('asignado','asignado_sin_mensaje') AND asesor IN (${marca}) AND contacto IS NOT NULL AND recibido >= ? AND contacto NOT IN (SELECT contacto FROM rescates)`).bind(...nombres, desde).all().catch(() => ({ results: [] }));
    const vistos = new Set();
    const lista_ = [...cand, ...(forms.results || [])].filter((c) => c.contacto && !vistos.has(String(c.contacto)) && vistos.add(String(c.contacto)))
      .map((c) => ({ ...c, min: minutosConTurno(Date.parse(c.inicio), ahora) })).filter((c) => c.min >= ESPERA_MIN)
      .sort((a, b) => b.min - a.min).slice(0, 5);
    const out = [];
    for (const c of lista_) {
      try {
        const k = await rio(env, 'GET', `/contact/id:${c.contacto}`);
        const de = k.assignee && DEL_DIA[Number(k.assignee.id)];
        if (!de) { await marcar(env, c, 'ya_no_asignado'); continue; }
        // Si el ejecutivo comercial ya avanzó la etapa (reunión, propuesta, Inversión activa…), el lead está atendido.
        if (k.lifecycle && !/derivado|consulta|nuevo|recopilaci|calificaci|conversaci/i.test(k.lifecycle)) { await marcar(env, c, 'atendido'); continue; }
        const msgs = ((await rio(env, 'GET', `/contact/id:${c.contacto}/message/list?limit=50`)).items || []);
        const t0 = Date.parse(c.inicio);
        const atendido = msgs.some((m) => m.traffic === 'outgoing' && m.sender && m.sender.source === 'user' && Number(m.messageId) / 1000 >= t0 - 60e3);
        if (atendido) { await marcar(env, c, 'atendido'); continue; }
        await rio(env, 'POST', `/contact/id:${c.contacto}/conversation/assignee`, { assignee: JESSICA });
        const min = Math.round(c.min);
        await rio(env, 'POST', `/contact/id:${c.contacto}/comment`, { text: `Reasignado automáticamente a Jessica Valenzuela: ${de} no respondió en ${min} minutos de horario de atención.` }).catch((e) => console.error('rescate comentario', e.message));
        await env.DB.prepare('INSERT OR REPLACE INTO rescates (contacto, fecha, de, desde, minutos, nombre, estado) VALUES (?,?,?,?,?,?,?)').bind(String(c.contacto), new Date(ahora).toISOString(), de, c.inicio, min, c.nombre || '', 'reasignado').run();
        await env.DB.prepare('UPDATE mkt_chats SET sucio = 1 WHERE contacto = ?').bind(String(c.contacto)).run().catch(() => {});
        await aviso(env, c, de, min).catch((e) => console.error('rescate aviso', e.message));
        out.push({ contacto: c.contacto, de, min });
      } catch (e) { console.error('rescate', c.contacto, String(e.message || e).slice(0, 160)); }
    }
    return out.length ? out : null;
  } catch (e) {
    console.error('rescate', String(e.message || e).slice(0, 200));
    return null;
  }
}

async function marcar(env, c, estado) {
  await env.DB.prepare('INSERT OR REPLACE INTO rescates (contacto, fecha, de, desde, minutos, nombre, estado) VALUES (?,?,?,?,?,?,?)').bind(String(c.contacto), new Date().toISOString(), c.asesor || '', c.inicio, Math.round(c.min), c.nombre || '', estado).run();
}

async function aviso(env, c, de, min) {
  if (!env.BREVO_API_KEY) return;
  const j = ASESORES[GRUPO_TURNO].personas[0];
  const orig = [...ASESORES[0].personas, ...ASESORES[1].personas].find((a) => a.nombre === de);
  const nombre = c.nombre || 'Lead sin nombre';
  await brevo(env, {
    sender: { name: 'Pulso Inversor', email: DEFAULT_SENDER },
    to: [{ email: j.email, name: j.nombre }], cc: orig ? [{ email: orig.email, name: orig.nombre }] : undefined,
    subject: `Lead para ti: ${nombre} (sin respuesta en ${min} min)`,
    htmlContent: plantilla({ preheader: `${de} no alcanzó a responder. Escríbele ahora.`, eyebrow: 'Lead reasignado', titulo: `${esc(nombre)} te espera en WhatsApp`,
      cuerpo: P(`Este lead estaba asignado a ${esc(de)} y nadie le respondió en ${min} minutos de horario de atención. Ya quedó asignado a ti en respond.io.`)
        + bloqueResumen([`Nombre: ${nombre}`, `Teléfono: ${c.telefono ? '+56 ' + String(c.telefono).replace(/^\+?56/, '') : '—'}`, `Asignado antes a: ${de}`])
        + P(`<a href="https://app.respond.io/space/contact/${esc(c.contacto)}">Abrir la conversación en respond.io</a>`),
      pie: `Aviso automático: los leads sin respuesta en ${ESPERA_MIN} minutos pasan a Jessica.` }),
  });
}
