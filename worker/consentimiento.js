// Consentimiento de la base de la campaña de activación (pedido de la usuaria 2026-12-14).
// Objetivo: saber quién aceptó, quién no, quién nos marcó como spam, quién abrió, y poder auditar a quien después
// retira su consentimiento. Sin landing: el botón del correo pasa por /c/s/<token> (registra y redirige al instante)
// y abre el WhatsApp de Lorenzo con un mensaje ya escrito que trae el código de la persona.
//
// Piezas:
//  - cons_personas: una fila por persona de la base (código corto para WhatsApp + token largo para los enlaces).
//  - cons_eventos: historial que NUNCA se borra ni se sobrescribe (cada cambio es una fila nueva). El estado de la
//    persona se recalcula desde ahí.
//  - /c/s/<token>  clic en «Sí, acepto y quiero conversar con un ejecutivo comercial»  → evento acepto_clic → wa.me con el mensaje y el código.
//  - /c/p/<token>  «Quiero ver todas las propiedades» → portafolio con ventana emergente de consentimiento
//    (portafolio.pulsoinversor.cl/api/consentimiento) → acepto_clic + aviso al ejecutivo comercial.
//  - /c/n/<token>  clic en «No quiero recibir más» → página con botón (los antivirus de correo abren enlaces solos;
//    sin el botón darían de baja a gente que no lo pidió) → evento rechazo + bloqueo en Brevo.
//  - /api/brevo-consentimiento?token=…  webhook de Brevo: entregado, abierto, clic, rebotes, spam, desuscrito.
//  - webhook de respond.io (crm.js): une el chat por código o teléfono; detecta «acepto», «Sí, acepto», «No acepto»
//    y «BAJA» en los mensajes de la persona.
//  - Portal › Consentimientos (solo administradora general): resumen, buscador, línea de tiempo, retiro manual,
//    comprobante imprimible, importación de la base y descargas (Brevo, exclusiones de Meta, historial).
// Ningún texto público menciona a Red Capital (regla de la usuaria).
import { notasDe, celdaNotas, etapaDe, sinMovimiento, resumenEtapas, attrFila } from './notas.js';
import { esc, WHATSAPP, json, brevo, plantilla, P, bloqueResumen, ASESORES, GRUPO_TURNO, DEFAULT_SENDER } from './comun.js';
import { telefonoChile } from './respondio.js';
import { PIEZAS } from './secuencia.js';

export const VERSION_TEXTO = 'v2 · 2026-12-18 (Pulso Inversor y Grupo MatchMaking)';
export const BOTON_SI = 'Sí, acepto y quiero conversar con un ejecutivo comercial';
// Texto exacto de la casilla de la ventana del portafolio (debe coincidir con portafolio/index.html).
const TEXTO_PORTAFOLIO = 'Sí, autorizo a Pulso Inversor y a Grupo MatchMaking a usar mis datos para contactarme por WhatsApp y correo con información sobre alternativas para hacer crecer mi capital. Sé que puedo retirar esta autorización cuando quiera, escribiendo BAJA. Política de privacidad: www.pulsoinversor.cl/privacidad';
export const TEXTO_CONSENTIMIENTO = 'Al hacer clic aceptas que Pulso Inversor y Grupo MatchMaking te contacten por WhatsApp y correo con información sobre alternativas para hacer crecer tu capital. Puedes retirar tu consentimiento cuando quieras escribiendo BAJA. Política de privacidad: www.pulsoinversor.cl/privacidad';
const CAMPANA = 'activacion-dic-2026';
const SITIO = 'https://www.pulsoinversor.cl';
const MENSAJE_WA = (codigo) => `Hola, quiero conversar con un ejecutivo comercial de Pulso Inversor. Acepto recibir información de Pulso Inversor y Grupo MatchMaking por WhatsApp y correo. (cód. ${codigo})`;
export const PATRON_COD = /c[oó]d\.?\s*(PI-[A-Z0-9]{6})\b/i;

export const ESTADOS = {
  sin_respuesta: ['Sin respuesta', ''], entregado: ['Entregado', ''], abrio: ['Abrió', 'wait'],
  interesado: ['Usó una herramienta', 'wait'], acepto_clic: ['Aceptó (clic)', 'ok'], acepto_whatsapp: ['Aceptó por WhatsApp', 'ok'], confirmado: ['Confirmó', 'ok'],
  rechazo: ['No aceptó', 'no'], revoco: ['Retiró consentimiento', 'no'], desuscrito: ['Se desuscribió', 'no'],
  spam: ['Marcó spam', 'no'], rebotado: ['Correo rebotó', 'no'],
};
const TIPOS = {
  importado: 'Cargado en la base', entregado: 'Correo entregado', abierto: 'Abrió el correo', clic_correo: 'Clic en el correo',
  acepto_clic: 'Clic en «Sí, acepto y quiero conversar»', clic_sospechoso: 'Clic automático (antivirus o vista previa)',
  vio_baja: 'Abrió la página de «No quiero recibir más»', clic_herramienta: 'Clic en una herramienta del correo', aviso_asesor: 'Aviso inmediato al ejecutivo comercial', asignado: 'Asignado a un ejecutivo comercial', whatsapp_vinculado: 'Chat de WhatsApp vinculado',
  acepto_whatsapp: 'Escribió por WhatsApp aceptando', whatsapp_sin_aceptar: 'Escribió por WhatsApp (sin texto de aceptación)',
  confirmo: 'Confirmó en WhatsApp («Sí, acepto»)', rechazo: 'No aceptó', revoco: 'Retiró su consentimiento',
  desuscrito: 'Se desuscribió del correo', spam: 'Marcó el correo como spam', rebote_duro: 'Correo rebotó (dirección inválida)',
  rebote_blando: 'Correo rebotó (temporal)', bloqueado: 'Brevo bloqueó el envío', nota: 'Nota manual',
};
// Eventos que deciden el consentimiento: vale el último. Si no hay ninguno, el estado es el del último contacto.
const DECISIVOS = { acepto_clic: 'acepto_clic', acepto_whatsapp: 'acepto_whatsapp', confirmo: 'confirmado', rechazo: 'rechazo', revoco: 'revoco', desuscrito: 'desuscrito', spam: 'spam' };
const NO_CONTACTAR = ['rechazo', 'revoco', 'desuscrito', 'spam'];
const YA_ACEPTO = ['acepto_clic', 'acepto_whatsapp', 'confirmado'];

const ALFA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const azar = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => ALFA[b % ALFA.length]).join('');
const ahora = () => new Date().toISOString();
const fono9 = (t) => { const x = telefonoChile(t); return x ? x.slice(3) : ''; };
const correoOk = (e) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(e);

let lista = false;
export async function tablasConsentimiento(env) {
  if (lista) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS cons_personas (codigo TEXT PRIMARY KEY, token TEXT UNIQUE, email TEXT UNIQUE, nombre TEXT, telefono TEXT, rut TEXT, campana TEXT, creado TEXT, contacto TEXT, ult_msg TEXT, estado TEXT, actualizado TEXT)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS cons_personas_tel ON cons_personas (telefono)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS cons_personas_contacto ON cons_personas (contacto)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS cons_eventos (id INTEGER PRIMARY KEY AUTOINCREMENT, codigo TEXT, fecha TEXT, tipo TEXT, canal TEXT, detalle TEXT, ip TEXT, ua TEXT, version TEXT, origen TEXT UNIQUE, autor TEXT)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS cons_eventos_codigo ON cons_eventos (codigo, fecha)'),
  ]);
  lista = true;
}

// Agrega un evento (nunca modifica los anteriores) y recalcula el estado. origen evita duplicados (ID del aviso).
export async function evento(env, codigo, tipo, { canal = '', detalle = '', ip = '', ua = '', origen = null, fecha = null, autor = '' } = {}) {
  const r = await env.DB.prepare('INSERT OR IGNORE INTO cons_eventos (codigo, fecha, tipo, canal, detalle, ip, ua, version, origen, autor) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind(codigo, fecha || ahora(), tipo, canal, String(detalle).slice(0, 1500), ip, String(ua).slice(0, 300), DECISIVOS[tipo] ? VERSION_TEXTO : '', origen, autor).run();
  if (r.meta && r.meta.changes === 0) return false;
  await recalcular(env, codigo);
  if (NO_CONTACTAR.includes(DECISIVOS[tipo] || tipo)) await noContactar(env, codigo, tipo).catch((e) => console.error('consent bloqueo', e.message));
  return true;
}

async function recalcular(env, codigo) {
  const evs = (await env.DB.prepare('SELECT tipo FROM cons_eventos WHERE codigo = ? ORDER BY fecha, id').bind(codigo).all()).results || [];
  let decisivo = '', contacto = 'sin_respuesta';
  for (const { tipo } of evs) {
    if (DECISIVOS[tipo]) decisivo = DECISIVOS[tipo];
    if (tipo === 'rebote_duro') contacto = 'rebotado';
    else if (tipo === 'entregado' && contacto === 'sin_respuesta') contacto = 'entregado';
    else if (tipo === 'clic_herramienta') contacto = 'interesado';
    else if ((tipo === 'abierto' || tipo === 'clic_correo' || tipo === 'vio_baja') && contacto !== 'rebotado' && contacto !== 'interesado') contacto = 'abrio';
  }
  await env.DB.prepare('UPDATE cons_personas SET estado = ?, actualizado = ? WHERE codigo = ?').bind(decisivo || contacto, ahora(), codigo).run();
}

// Quien no acepta, retira, se desuscribe o marca spam sale de todo: bloqueado en Brevo y etiquetado en respond.io.
async function noContactar(env, codigo, tipo) {
  const p = await env.DB.prepare('SELECT email, contacto, telefono FROM cons_personas WHERE codigo = ?').bind(codigo).first();
  if (!p) return;
  // Se bloquea en las dos cuentas de Brevo: la del sitio (BREVO_CRM_KEY) y la de envío de la campaña (BREVO_CAMPANA_KEY,
  // cuenta Plan Business de 40.000 correos/mes, desde el 17-dic-2026). Si se dio de baja en una, queda fuera también de la otra.
  if (p.email) {
    await Promise.all([env.BREVO_CRM_KEY, env.BREVO_CAMPANA_KEY].filter(Boolean).map((clave) =>
      fetch('https://api.brevo.com/v3/contacts/' + encodeURIComponent(p.email), { method: 'PUT', headers: { 'api-key': clave, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ emailBlacklisted: true }) })
        .then(async (r) => { if (!r.ok && r.status !== 404) console.error('consent brevo', r.status, (await r.text()).slice(0, 150)); })
        .catch((e) => console.error('consent brevo', e.message))));
  }
  const id = p.contacto ? 'id:' + p.contacto : p.telefono ? 'phone:%2B56' + p.telefono : '';
  if (id && env.RESPONDIO_TOKEN) {
    await fetch(`https://api.respond.io/v2/contact/${id}/tag`, { method: 'POST', headers: { Authorization: 'Bearer ' + env.RESPONDIO_TOKEN, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(['No contactar']) })
      .then(async (r) => { if (!r.ok && r.status !== 404) console.error('consent respond', r.status, (await r.text()).slice(0, 150)); });
  }
}

/* ---------- Enlaces del correo ---------- */
const PAGINA = (titulo, cuerpo) => new Response(`<!DOCTYPE html><html lang="es-CL"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(titulo)} · Pulso Inversor</title><link rel="icon" href="/assets/img/favicon-32.png">
<style>body{margin:0;background:#F3F5F2;font-family:Inter,Helvetica,Arial,sans-serif;color:#1F2523}.c{max-width:460px;margin:60px auto;background:#fff;border:1px solid #E3E8E1;border-radius:20px;padding:28px}h1{font-size:22px;color:#0E2C28;margin:0 0 10px}p{line-height:1.55}button,a.b{display:inline-block;border:0;border-radius:999px;padding:13px 20px;font:inherit;font-weight:800;cursor:pointer;background:#0E2C28;color:#fff;text-decoration:none}a.s{color:#1E5746;margin-left:12px}</style></head>
<body><div class="c"><p style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#1E5746;font-weight:800">Pulso Inversor</p>${cuerpo}</div></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });

const BOT = /bot|crawl|spider|preview|scanner|safelinks|barracuda|proofpoint|mimecast|google-?image|python|curl|wget|headless|go-http|java\/|okhttp/i;
function huella(request) {
  const h = request.headers;
  const ua = h.get('user-agent') || '';
  return { ip: h.get('cf-connecting-ip') || '', ua, sospechoso: request.method === 'HEAD' || !ua || BOT.test(ua) || !h.get('accept-language') };
}

// Herramientas que pueden abrir los correos (/c/h/<token>?a=<destino>). Los simuladores reciben ?pi=<token> y
// precargan nombre, correo y teléfono (corrección 5.2: no volver a pedir datos que ya tenemos).
const DESTINOS = {
  renta: { txt: 'Simulador Renta de Capital', url: (t) => `${SITIO}/simuladores?pi=${t}#sim-proyecta`, alta: true },
  produccion: { txt: 'Simulador Producción de Capital', url: (t) => `${SITIO}/simuladores?pi=${t}#sim-asistido-pc`, alta: true },
  arquitectura: { txt: 'Simulador Arquitectura de Capital', url: (t) => `${SITIO}/simuladores?pi=${t}#sim-asistido-ac`, alta: true },
  simuladores: { txt: 'Página de simuladores', url: (t) => `${SITIO}/simuladores?pi=${t}`, alta: true },
  como: { txt: 'Cómo funciona', url: () => `${SITIO}/como-funciona` },
  // Cajas de /inversiones (correo 1): abren la estrategia desplegada. Informativos: no avisan al ejecutivo comercial ni sacan de la secuencia.
  inv_renta: { txt: 'Estrategia Renta de Capital', url: () => `${SITIO}/inversiones#renta-de-capital` },
  inv_produccion: { txt: 'Estrategia Producción de Capital', url: () => `${SITIO}/inversiones#produccion-de-capital` },
  inv_arquitectura: { txt: 'Estrategia Arquitectura de Capital', url: () => `${SITIO}/inversiones#arquitectura-de-capital` },
  // Con op: la ficha de esa propiedad (todas tienen ficha, con botón «Ver portafolio completo»).
  portafolio: { txt: 'Portafolio', url: (t, op) => (op ? `https://portafolio.pulsoinversor.cl/fichas/${op}` : 'https://portafolio.pulsoinversor.cl/'), alta: true },
};

// Aviso inmediato cuando alguien muestra alta intención (corrección 11). Una vez cada 12 horas por persona.
// Desde el 29-dic-2026 (pedido de la usuaria) los avisos van en ciclo: 10 a Jessica Valenzuela, luego 5 a Felipe Jaña, y vuelve a empezar.
// La posición en el ciclo sale de cuántos avisos se han enviado desde REPARTO_DESDE.
// Antes: 28–29 dic en partes iguales entre Renato, Pamela y Jessica; 21–28 dic solo Jessica.
const FELIPE_JANA = { email: 'fjana@grupomm.cl', nombre: 'Felipe Jaña' };
const CICLO = () => [[ASESORES[GRUPO_TURNO].personas[0], 10], [FELIPE_JANA, 5]];
const REPARTO_DESDE = '2026-12-29T18:49:00.000Z';
// Lotes de 5 para Renato y Pamela (pedido de la usuaria, 30-dic-2026): desde que sale la ola 2 (4-ene-2027 09:00) reciben
// los primeros avisos, 5 cada uno. No reciben más hasta que registren en el portal (etapa o comentario) qué pasó con
// cada uno de esos 5; entonces les llegan 5 más, y así. Mientras tanto los avisos siguen el ciclo Jessica/Felipe.
export const LOTE = { desde: '2027-01-04T12:00:00.000Z', n: 5 };
const LOTE_PERSONAS = () => [ASESORES[0].personas[0], ASESORES[1].personas[0]];
export async function estadoLote(env, nombre) {
  const asig = (await env.DB.prepare("SELECT codigo, MIN(fecha) f FROM cons_eventos WHERE tipo = 'aviso_asesor' AND fecha >= ? AND detalle LIKE '% → ' || ? GROUP BY codigo")
    .bind(LOTE.desde, nombre).all()).results || [];
  let pendientes = [];
  if (asig.length) {
    const con = new Set(((await env.DB.prepare('SELECT DISTINCT ref FROM notas_lead WHERE tipo = ? AND autor = ? AND ref IN (SELECT value FROM json_each(?))')
      .bind('alta', nombre, JSON.stringify(asig.map((x) => x.codigo))).all().catch(() => ({ results: [] }))).results || []).map((x) => x.ref));
    pendientes = asig.filter((x) => !con.has(x.codigo)).map((x) => x.codigo);
  }
  const k = asig.length, enLote = k % LOTE.n;
  // Puede recibir si el lote actual no está lleno, o si está lleno y ya registró todos.
  const puede = Date.now() >= Date.parse(LOTE.desde) && (enLote !== 0 || pendientes.length === 0);
  return { asignados: k, pendientes, puede, faltanEnLote: enLote === 0 ? (pendientes.length ? 0 : LOTE.n) : LOTE.n - enLote };
}
async function siguienteAsesor(env) {
  for (const per of LOTE_PERSONAS()) if ((await estadoLote(env, per.nombre).catch(() => ({ puede: false }))).puede) return per;
  // Posición en el ciclo: solo cuentan los avisos que fueron a Jessica o Felipe.
  const ciclo = CICLO();
  const n = (await env.DB.prepare("SELECT COUNT(*) n FROM cons_eventos WHERE tipo = 'aviso_asesor' AND fecha >= ? AND (detalle LIKE '% → ' || ? OR detalle LIKE '% → ' || ?)")
    .bind(REPARTO_DESDE, ciclo[0][0].nombre, ciclo[1][0].nombre).first('n')) || 0;
  const largo = ciclo.reduce((a, [, k]) => a + k, 0);
  let pos = n % largo;
  for (const [persona, k] of ciclo) { if (pos < k) return persona; pos -= k; }
  return ciclo[0][0];
}
async function avisoAsesor(env, codigo, motivo) {
  const desde = new Date(Date.now() - 12 * 3600e3).toISOString();
  if (await env.DB.prepare("SELECT 1 FROM cons_eventos WHERE codigo = ? AND tipo = 'aviso_asesor' AND fecha >= ?").bind(codigo, desde).first()) return;
  const p = await env.DB.prepare('SELECT * FROM cons_personas WHERE codigo = ?').bind(codigo).first();
  if (!p || !env.BREVO_API_KEY) return;
  const elegido = await siguienteAsesor(env);
  const para = [{ email: elegido.email, name: elegido.nombre }];
  const nombre = p.nombre || p.email;
  await brevo(env, {
    sender: { name: 'Pulso Inversor', email: DEFAULT_SENDER }, to: para,
    subject: `🔥 Alta intención: ${nombre} · ${motivo}`,
    htmlContent: plantilla({ preheader: motivo, eyebrow: 'Campaña de activación · aviso inmediato', titulo: `${esc(nombre)} acaba de mostrar interés`,
      cuerpo: P('Escríbele ahora: los leads que se atienden en los primeros minutos son los que más avanzan.') + bloqueResumen([`Qué hizo: ${motivo}`, `Nombre: ${nombre}`, `Correo: ${p.email}`, `Teléfono: ${p.telefono ? '+56 ' + p.telefono : 'no lo tenemos'}`, `Código: ${p.codigo}`])
        + P(p.telefono ? `<a href="https://wa.me/56${esc(p.telefono)}">Abrir su WhatsApp</a> · ` : '') + P(`Si ya escribió al WhatsApp de Pulso, lo verás en respond.io con el código ${esc(p.codigo)}.`),
      pie: 'Aviso automático de la campaña de activación. No respondas este correo.' }),
  }, p.email);
  await evento(env, codigo, 'aviso_asesor', { canal: 'interno', detalle: `${motivo} → ${para.map((x) => x.name).join(', ')}` });
}

export async function precarga(env, url) {
  const t = String(url.searchParams.get('pi') || '');
  if (!/^[A-Z0-9]{12}$/.test(t)) return json({}, 400);
  await tablasConsentimiento(env);
  const p = await env.DB.prepare('SELECT nombre, email, telefono, estado FROM cons_personas WHERE token = ?').bind(t).first();
  if (!p || NO_CONTACTAR.includes(p.estado)) return json({}, 404);
  return new Response(JSON.stringify({ nombre: p.nombre || '', email: p.email, telefono: p.telefono || '' }), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
}

// GET /c/s/<token> · /c/n/<token> · POST /c/n/<token> · GET /c/h/<token>?a=<destino>
export async function rutaConsentimiento(request, env, url, ctx) {
  const tarde = (pr) => (ctx && ctx.waitUntil ? ctx.waitUntil(pr.catch((e) => console.error('consent aviso', e.message))) : pr.catch(() => {}));
  const mh = url.pathname.match(/^\/c\/h\/([A-Z0-9]{12})\/?$/);
  if (mh) {
    const d = DESTINOS[url.searchParams.get('a')] || DESTINOS.simuladores;
    const op = /^[a-z0-9-]{1,80}$/.test(url.searchParams.get('op') || '') ? url.searchParams.get('op') : '';
    await tablasConsentimiento(env);
    const p = await env.DB.prepare('SELECT codigo, estado FROM cons_personas WHERE token = ?').bind(mh[1]).first();
    const ok = p && !NO_CONTACTAR.includes(p.estado);
    if (p) {
      const hu = huella(request);
      const motivo = d.txt + (op ? ' · ' + op : '');
      await evento(env, p.codigo, hu.sospechoso ? 'clic_sospechoso' : 'clic_herramienta', { canal: 'correo', detalle: motivo, ip: hu.ip, ua: hu.ua }).catch((e) => console.error('consent herramienta', e.message));
      if (ok && !hu.sospechoso && d.alta) tarde(avisoAsesor(env, p.codigo, 'Abrió ' + motivo));
    }
    let destino = d.url(ok ? mh[1] : '', op).replace('?pi=#', '#').replace(/\?pi=$/, '');
    // UTM para Analytics (sin datos personales): utm_content = la pieza y el enlace (?c=c1-renta).
    const pieza = /^[a-z0-9-]{1,40}$/.test(url.searchParams.get('c') || '') ? url.searchParams.get('c') : 'sin-pieza';
    const [base, ancla] = destino.split('#');
    destino = base + (base.includes('?') ? '&' : '?') + `utm_source=brevo&utm_medium=email&utm_campaign=${CAMPANA}&utm_content=${pieza}` + (ancla ? '#' + ancla : '');
    return new Response(null, { status: 302, headers: { location: destino, 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  }
  // /c/p/<token>: «Quiero ver todas las propiedades» (pedido de la usuaria, 18-dic-2026). Abre el portafolio con
  // ?pc=<token>: ahí una ventana emergente pide el consentimiento antes de mostrarlo (ver consentimientoPortafolio).
  const mp = url.pathname.match(/^\/c\/p\/([A-Z0-9]{12})\/?$/);
  if (mp) {
    await tablasConsentimiento(env);
    const p = await env.DB.prepare('SELECT codigo, estado FROM cons_personas WHERE token = ?').bind(mp[1]).first();
    const pieza = /^[a-z0-9-]{1,40}$/.test(url.searchParams.get('c') || '') ? url.searchParams.get('c') : 'sin-pieza';
    const pide = p && !NO_CONTACTAR.includes(p.estado) && !YA_ACEPTO.includes(p.estado);
    if (p && pide) { const hu = huella(request); if (!hu.sospechoso) await evento(env, p.codigo, 'clic_herramienta', { canal: 'correo', detalle: 'Portafolio completo (ventana de consentimiento)', ip: hu.ip, ua: hu.ua }).catch(() => {}); }
    const destino = `https://portafolio.pulsoinversor.cl/?${p ? 'pc=' + mp[1] + '&' : ''}utm_source=brevo&utm_medium=email&utm_campaign=${CAMPANA}&utm_content=${pieza}`;
    return new Response(null, { status: 302, headers: { location: destino, 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  }
  const m = url.pathname.match(/^\/c\/([sn])\/([A-Z0-9]{12})\/?$/);
  if (!m) return PAGINA('Enlace no válido', '<h1>Este enlace no es válido</h1><p>Si quieres conversar con nosotros, escríbenos por <a href="https://wa.me/' + WHATSAPP + '">WhatsApp</a>.</p>');
  await tablasConsentimiento(env);
  const p = await env.DB.prepare('SELECT codigo, nombre FROM cons_personas WHERE token = ?').bind(m[2]).first();
  const wa = 'https://wa.me/' + WHATSAPP + '?text=' + encodeURIComponent(p ? MENSAJE_WA(p.codigo) : 'Hola, quiero conversar con un ejecutivo comercial de Pulso Inversor.');
  const hu = huella(request);
  if (m[1] === 's') {
    if (p && !hu.sospechoso) tarde(avisoAsesor(env, p.codigo, 'Aceptó y quiere conversar con un ejecutivo comercial (va al WhatsApp)'));
    if (p) await evento(env, p.codigo, hu.sospechoso ? 'clic_sospechoso' : 'acepto_clic', { canal: 'correo', detalle: hu.sospechoso ? 'Clic sin señales de una persona (no cuenta como aceptación)' : 'Botón «' + BOTON_SI + '». Texto bajo el botón: ' + TEXTO_CONSENTIMIENTO, ip: hu.ip, ua: hu.ua }).catch((e) => console.error('consent si', e.message));
    return new Response(null, { status: 302, headers: { location: wa, 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  }
  if (!p) return PAGINA('Listo', '<h1>Listo</h1><p>No volverás a recibir correos nuestros desde este enlace.</p>');
  if (request.method === 'POST') {
    await evento(env, p.codigo, 'rechazo', { canal: 'correo', detalle: 'Confirmó «No quiero recibir más información» en la página del correo.', ip: hu.ip, ua: hu.ua });
    return PAGINA('Listo', '<h1>Listo, no te escribiremos más</h1><p>Registramos tu decisión y quitamos tus datos de nuestras comunicaciones. Si algún día quieres conversar, puedes escribirnos por <a href="https://wa.me/' + WHATSAPP + '">WhatsApp</a>.</p>');
  }
  if (!hu.sospechoso) await evento(env, p.codigo, 'vio_baja', { canal: 'correo', ip: hu.ip, ua: hu.ua }).catch(() => {});
  return PAGINA('No recibir más información', `<h1>¿No quieres recibir más información?</h1><p>${p.nombre ? esc(String(p.nombre).split(' ')[0]) + ', c' : 'C'}onfirma y no volveremos a escribirte por correo ni por WhatsApp.</p>
<form method="post"><button type="submit">Sí, no quiero recibir más</button><a class="s" href="${esc(wa)}">Prefiero conversar</a></form>`);
}

/* ---------- Webhook de Brevo ---------- */
const MAPA_BREVO = { delivered: 'entregado', opened: 'abierto', unique_opened: 'abierto', click: 'clic_correo', hard_bounce: 'rebote_duro', hardbounce: 'rebote_duro', soft_bounce: 'rebote_blando', softbounce: 'rebote_blando', spam: 'spam', complaint: 'spam', unsubscribed: 'desuscrito', unsubscribe: 'desuscrito', blocked: 'bloqueado', invalid_email: 'rebote_duro' };
// Brevo manda los avisos en paquetes de cientos de eventos. Se procesan por conjunto (unas pocas consultas por cada
// 200 eventos) porque Cloudflare corta cada ejecución en 1.000 consultas: antes se hacían 4 por evento y se perdía todo
// lo que pasaba de ~250 (21-dic-2026, ola 1).
export async function webhookBrevoConsentimiento(request, env, url) {
  if (request.method !== 'POST') return json({ ok: false }, 405);
  if (!env.WEBHOOK_CONSENTIMIENTO || url.searchParams.get('token') !== env.WEBHOOK_CONSENTIMIENTO) return json({ ok: false }, 401);
  let d; try { d = await request.json(); } catch (e) { return json({ ok: false }, 400); }
  await tablasConsentimiento(env);
  const n = await registrarEventosBrevo(env, Array.isArray(d) ? d : [d]);
  return json({ ok: true, registrados: n });
}

export async function registrarEventosBrevo(env, lista) {
  const evs = [];
  for (const x of lista) {
    const tipo = MAPA_BREVO[String(x.event || '').toLowerCase().replace(/[\s-]/g, '_')];
    const email = String(x.email || '').trim().toLowerCase();
    if (!tipo || !email) continue;
    // Los clics en los botones /c/ ya quedan registrados con más detalle: no se duplican.
    if (tipo === 'clic_correo' && /pulsoinversor\.cl\/c\//.test(String(x.URL || x.link || x.url || ''))) continue;
    const ts = Number(x.ts_event || x.ts_epoch || x.ts || 0);
    let fecha = ahora();
    try { fecha = ts ? new Date(ts > 1e12 ? ts : ts * 1000).toISOString() : (x.date ? new Date(String(x.date).replace(' ', 'T')).toISOString() : ahora()); } catch (e) { /* fecha inválida: ahora */ }
    const detalle = [x['campaign name'] || x.camp_name || x.subject || '', x.reason || '', x.URL || x.link || ''].filter(Boolean).join(' · ').slice(0, 1500);
    const origen = ['brevo', x.event, email, x.camp_id || x['message-id'] || x.id || '', ts || x.date || ''].join('|');
    evs.push({ email, tipo, fecha, detalle, origen, ua: String(x.user_agent || '').slice(0, 300) });
  }
  let n = 0;
  for (let i = 0; i < evs.length; i += 200) n += await registrarLote(env, evs.slice(i, i + 200)).catch((e) => { console.error('consent brevo lote', e.message); return 0; });
  return n;
}

async function registrarLote(env, evs) {
  const correos = [...new Set(evs.map((e) => e.email))];
  const per = (await env.DB.prepare('SELECT codigo, email FROM cons_personas WHERE email IN (SELECT value FROM json_each(?))').bind(JSON.stringify(correos)).all()).results || [];
  const cod = Object.fromEntries(per.map((p) => [p.email, p.codigo]));
  const ya = new Set(((await env.DB.prepare('SELECT origen FROM cons_eventos WHERE origen IN (SELECT value FROM json_each(?))').bind(JSON.stringify(evs.map((e) => e.origen))).all()).results || []).map((r) => r.origen));
  const nuevos = [], vistos = new Set();
  for (const e of evs) {
    if (!cod[e.email] || ya.has(e.origen) || vistos.has(e.origen)) continue;
    vistos.add(e.origen);
    nuevos.push({ c: cod[e.email], f: e.fecha, t: e.tipo, d: e.detalle, v: DECISIVOS[e.tipo] ? VERSION_TEXTO : '', o: e.origen, u: e.ua });
  }
  if (!nuevos.length) return 0;
  await env.DB.prepare(`INSERT OR IGNORE INTO cons_eventos (codigo, fecha, tipo, canal, detalle, ip, ua, version, origen, autor)
    SELECT value->>'c', value->>'f', value->>'t', 'correo', value->>'d', '', value->>'u', value->>'v', value->>'o', '' FROM json_each(?)`).bind(JSON.stringify(nuevos)).run();
  await recalcularVarios(env, [...new Set(nuevos.map((x) => x.c))]);
  for (const x of nuevos) if (NO_CONTACTAR.includes(DECISIVOS[x.t] || x.t)) await noContactar(env, x.c, x.t).catch((e) => console.error('consent bloqueo', e.message));
  return nuevos.length;
}

// Igual que recalcular(), para muchas personas con dos consultas.
async function recalcularVarios(env, codigos) {
  if (!codigos.length) return;
  const evs = (await env.DB.prepare('SELECT codigo, tipo FROM cons_eventos WHERE codigo IN (SELECT value FROM json_each(?)) ORDER BY fecha, id').bind(JSON.stringify(codigos)).all()).results || [];
  const est = {};
  for (const c of codigos) est[c] = { decisivo: '', contacto: 'sin_respuesta' };
  for (const { codigo, tipo } of evs) {
    const x = est[codigo]; if (!x) continue;
    if (DECISIVOS[tipo]) x.decisivo = DECISIVOS[tipo];
    if (tipo === 'rebote_duro') x.contacto = 'rebotado';
    else if (tipo === 'entregado' && x.contacto === 'sin_respuesta') x.contacto = 'entregado';
    else if (tipo === 'clic_herramienta') x.contacto = 'interesado';
    else if ((tipo === 'abierto' || tipo === 'clic_correo' || tipo === 'vio_baja') && x.contacto !== 'rebotado' && x.contacto !== 'interesado') x.contacto = 'abrio';
  }
  const filas = codigos.map((c) => ({ c, e: est[c].decisivo || est[c].contacto }));
  await env.DB.prepare("UPDATE cons_personas SET estado = (SELECT value->>'e' FROM json_each(?1) WHERE value->>'c' = cons_personas.codigo), actualizado = ?2 WHERE codigo IN (SELECT value->>'c' FROM json_each(?1))").bind(JSON.stringify(filas), ahora()).run();
}

/* ---------- WhatsApp (desde el webhook de respond.io en crm.js) ---------- */
const ACEPTA = /\bacepto\b/i;
const CONFIRMA = /^\s*(s[ií]\s*,?\s*acepto|acepto)\s*[.!]*\s*$/i;
const NO_ACEPTA = /^\s*no\s*,?\s*acepto\s*[.!]*\s*$/i;
const BAJA = /^\s*(baja|stop|darme de baja|dar(me)? de baja|no quiero (recibir|que me (escriban|contacten))|no me (escriban|contacten)( m[aá]s)?|elimin(en|ar) mis datos|borr(en|ar) mis datos)\b/i;

export async function consentimientoWhatsapp(env, c) {
  try {
    if (!c || !c.id || !env.RESPONDIO_TOKEN) return null;
    await tablasConsentimiento(env);
    const tel = fono9(c.phone);
    let p = await env.DB.prepare('SELECT codigo, contacto, ult_msg FROM cons_personas WHERE contacto = ?').bind(String(c.id)).first();
    if (!p && tel) p = await env.DB.prepare('SELECT codigo, contacto, ult_msg FROM cons_personas WHERE telefono = ? AND contacto IS NULL').bind(tel).first();
    // Sin persona conocida: solo se leen los mensajes si hay clics recientes esperando su WhatsApp.
    if (!p) {
      const hay = await env.DB.prepare("SELECT 1 FROM cons_eventos e JOIN cons_personas p ON p.codigo = e.codigo WHERE e.tipo = 'acepto_clic' AND p.contacto IS NULL AND e.fecha >= ? LIMIT 1").bind(new Date(Date.now() - 7 * 864e5).toISOString()).first();
      if (!hay) return null;
    }
    const r = await fetch(`https://api.respond.io/v2/contact/id:${c.id}/message/list?limit=50`, { headers: { Authorization: 'Bearer ' + env.RESPONDIO_TOKEN, accept: 'application/json' } });
    if (!r.ok) return null;
    const entrantes = ((await r.json()).items || []).filter((x) => x.traffic === 'incoming' && x.messageId).sort((a, b) => Number(a.messageId) - Number(b.messageId));
    if (!p) {
      for (const x of entrantes) {
        const k = PATRON_COD.exec(String((x.message || {}).text || ''));
        if (k) { p = await env.DB.prepare('SELECT codigo, contacto, ult_msg FROM cons_personas WHERE codigo = ?').bind(k[1].toUpperCase()).first(); if (p) break; }
      }
      if (!p) return null;
    }
    if (!p.contacto) {
      await env.DB.prepare('UPDATE cons_personas SET contacto = ? WHERE codigo = ?').bind(String(c.id), p.codigo).run();
      await evento(env, p.codigo, 'whatsapp_vinculado', { canal: 'whatsapp', detalle: `Contacto ${c.id} de respond.io${tel ? ' · +56 ' + tel : ''}`, origen: 'rio-vinc|' + c.id });
    }
    let ult = Number(p.ult_msg || 0), n = 0;
    for (const x of entrantes) {
      const mid = Number(x.messageId);
      if (mid <= ult) continue;
      ult = mid;
      const texto = String((x.message || {}).text || '').trim();
      if (!texto) continue;
      const base = { canal: 'whatsapp', detalle: 'Mensaje de la persona: «' + texto.slice(0, 600) + '»', origen: 'rio|' + mid, fecha: new Date(mid / 1000).toISOString() };
      let tipo = '';
      if (BAJA.test(texto)) tipo = 'revoco';
      else if (NO_ACEPTA.test(texto)) tipo = 'rechazo';
      else if (CONFIRMA.test(texto)) tipo = 'confirmo';
      else if (PATRON_COD.test(texto)) tipo = ACEPTA.test(texto) ? 'acepto_whatsapp' : 'whatsapp_sin_aceptar';
      if (tipo && await evento(env, p.codigo, tipo, base)) n++;
    }
    await env.DB.prepare('UPDATE cons_personas SET ult_msg = ? WHERE codigo = ?').bind(String(ult), p.codigo).run();
    return { codigo: p.codigo, eventos: n };
  } catch (e) {
    console.error('consent whatsapp', String(e.message || e).slice(0, 200));
    return null;
  }
}

/* ---------- Importar la base ---------- */
function partirCsv(texto) {
  const lineas = String(texto).replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lineas.length) return [];
  const sep = (lineas[0].match(/;/g) || []).length > (lineas[0].match(/,/g) || []).length ? ';' : ',';
  const celdas = (l) => { const out = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === sep && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map((s) => s.trim()); };
  const cab = celdas(lineas[0]).map((h) => h.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''));
  const col = (re) => cab.findIndex((h) => re.test(h));
  const ie = col(/e-?mail|correo/), inom = col(/^nombre|name|^fn$/), iape = col(/apellido|^ln$/), itel = col(/tel|fono|celular|phone|movil/), irut = col(/^rut/);
  if (ie < 0) return null;
  return lineas.slice(1).map(celdas).map((c) => ({ email: String(c[ie] || '').toLowerCase(), nombre: [c[inom] || '', iape >= 0 ? c[iape] || '' : ''].join(' ').trim().toLowerCase().replace(/(^|\s)\S/g, (x) => x.toUpperCase()), telefono: itel >= 0 ? fono9(c[itel]) : '', rut: irut >= 0 ? String(c[irut] || '').slice(0, 15) : '' }));
}

export async function importarBase(env, texto, autor) {
  await tablasConsentimiento(env);
  const filas = partirCsv(texto);
  if (filas === null) return { error: 'El archivo no tiene una columna de correo (email o correo).' };
  let nuevos = 0, repetidos = 0, excluidos = 0;
  const vistos = new Set();
  const validas = [];
  for (const f of filas) {
    if (!correoOk(f.email) || /@(redcapital\.cl|grupomm\.cl)$/.test(f.email) || /prueba|test/.test(f.email) || vistos.has(f.email)) { excluidos++; continue; }
    vistos.add(f.email); validas.push(f);
  }
  const fecha = ahora();
  for (let i = 0; i < validas.length; i += 400) {
    const lote = validas.slice(i, i + 400).map((f) => ({ ...f, codigo: 'PI-' + azar(6), token: azar(12) }));
    const res = await env.DB.batch(lote.map((f) => env.DB.prepare("INSERT OR IGNORE INTO cons_personas (codigo, token, email, nombre, telefono, rut, campana, creado, estado, actualizado) VALUES (?,?,?,?,?,?,?,?, 'sin_respuesta', ?)")
      .bind(f.codigo, f.token, f.email, f.nombre.slice(0, 120), f.telefono, f.rut, CAMPANA, fecha, fecha)));
    const nuevosLote = lote.filter((_, j) => res[j].meta && res[j].meta.changes > 0);
    repetidos += lote.length - nuevosLote.length; nuevos += nuevosLote.length;
    if (nuevosLote.length) await env.DB.batch(nuevosLote.map((f) => env.DB.prepare("INSERT INTO cons_eventos (codigo, fecha, tipo, canal, detalle, autor) VALUES (?, ?, 'importado', 'base', ?, ?)").bind(f.codigo, fecha, 'Origen: leads de formularios de Meta 2025', autor)));
  }
  return { nuevos, repetidos, excluidos };
}

/* ---------- Portal (solo administradora general) ---------- */
const fecha = (iso) => (iso ? new Date(iso).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '—');
const pill = (e) => { const [t, c] = ESTADOS[e] || [e || '—', '']; return `<span class="pill ${c}">${esc(t)}</span>`; };
const csv = (filas) => '﻿' + filas.map((f) => f.map((v) => { const s = String(v == null ? '' : v); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(';')).join('\n');
const descarga = (nombre, contenido) => new Response(contenido, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${nombre}"`, 'cache-control': 'no-store' } });

// Métricas por correo de la secuencia (pedido de la usuaria, 22-dic-2026: diferenciar cada correo y ver el total).
// Cada evento se asigna a un correo: los de Brevo (entregado, abierto, rebotes, desuscritos) por el nombre de la
// campaña; los clics en los botones /c/, aceptaciones, WhatsApp y avisos, al último correo que recibió esa persona
// antes del evento. Se excluyen las personas de prueba (modo 'prueba' en la secuencia).
const ORDEN_PIEZAS = ['01', '02', '05', '03', '06', '04', '04B'];
const T_CLIC = "'clic_correo','clic_herramienta','acepto_clic','vio_baja'";
const SIN_PRUEBA = "codigo NOT IN (SELECT codigo FROM cons_secuencia WHERE modo = 'prueba')";
const cuenta = (tipos) => `COUNT(DISTINCT CASE WHEN tipo IN (${tipos}) THEN codigo END)`;
const COLS = [['entregado', "'entregado'"], ['abrio', "'abierto'," + T_CLIC], ['clic', T_CLIC], ['acepto_clic', "'acepto_clic'"], ['aviso_asesor', "'aviso_asesor'"],
  ['whatsapp_vinculado', "'whatsapp_vinculado'"], ['rebote', "'rebote_duro','rebote_blando'"], ['baja', "'desuscrito','spam','rechazo'"], ['desuscrito', "'desuscrito'"], ['spam', "'spam'"], ['rechazo', "'rechazo'"]]
  .map(([k, t]) => `${cuenta(t)} AS ${k}`).join(', ');
const SQL_POR_CORREO = `WITH ev AS (
  SELECT e.codigo, e.tipo, COALESCE(CASE ${ORDEN_PIEZAS.map((p) => `WHEN e.detalle LIKE '%${PIEZAS[p].nombre.replace(/'/g, "''")}%' THEN '${p}'`).join(' ')} END,
    (SELECT v.pieza FROM cons_envios v WHERE v.codigo = e.codigo AND v.fecha <= e.fecha ORDER BY v.fecha DESC LIMIT 1)) AS pieza
  FROM cons_eventos e
  WHERE e.tipo IN ('entregado','abierto',${T_CLIC},'rebote_duro','rebote_blando','desuscrito','spam','rechazo','whatsapp_vinculado','aviso_asesor') AND e.${SIN_PRUEBA}
), x AS (SELECT * FROM ev WHERE pieza IS NOT NULL)
SELECT pieza, ${COLS} FROM x GROUP BY pieza UNION ALL SELECT 'TOTAL', ${COLS} FROM x`;
const SQL_ENVIOS = `SELECT pieza, COUNT(*) enviado, COUNT(DISTINCT codigo) personas FROM cons_envios WHERE ${SIN_PRUEBA} GROUP BY pieza
UNION ALL SELECT 'TOTAL', COUNT(*), COUNT(DISTINCT codigo) FROM cons_envios WHERE ${SIN_PRUEBA}`;

function tablaPorCorreo(filas, envios) {
  const m = {};
  for (const r of [...filas, ...envios]) Object.assign((m[r.pieza] ||= {}), r);
  const piezas = ORDEN_PIEZAS.filter((p) => m[p] && m[p].enviado);
  if (!piezas.length) return '<p class="sub">Todavía no sale ningún correo de la secuencia.</p>';
  const n = (v) => (v || 0).toLocaleString('es-CL');
  const t = (a, b) => (b ? (Math.round(((a || 0) / b) * 1000) / 10).toLocaleString('es-CL') + '%' : '—');
  const fila = (nombre, d, total) => `<tr${total ? ' style="font-weight:700;background:#F3F5F2"' : ''}><td>${nombre}</td><td>${n(d.enviado)}${total && d.personas ? `<br><small>a ${n(d.personas)} personas</small>` : ''}</td><td>${n(d.entregado)}</td>
<td>${n(d.abrio)}<br><small>${t(d.abrio, d.entregado)}</small></td><td>${n(d.clic)}<br><small style="white-space:nowrap">CTR ${t(d.clic, d.entregado)}<br>CTOR ${t(d.clic, d.abrio)}</small></td>
<td>${n(d.acepto_clic)}</td><td>${n(d.aviso_asesor)}</td><td>${n(d.whatsapp_vinculado)}</td><td>${n(d.rebote)}</td><td>${n(d.baja)}<br><small style="white-space:nowrap">${n(d.desuscrito)} desuscritos<br>${n(d.spam)} spam · ${n(d.rechazo)} no aceptó</small></td></tr>`;
  return `<div class="tabla"><table><tr><th>Correo</th><th>Enviados</th><th>Entregados</th><th>Abrieron</th><th>Clics</th><th>Aceptaron</th><th>Alta intención</th><th>WhatsApp</th><th>Rebotes</th><th>Bajas</th></tr>
${piezas.map((p) => fila(`<strong>${esc(PIEZAS[p].nombre)}</strong><br><small>«${esc(PIEZAS[p].asunto.replace(/\{\{[^}]*\}\}/g, 'Nombre'))}»</small>`, m[p])).join('')}
${fila('Total campaña<br><small>personas distintas</small>', m.TOTAL || {}, true)}</table></div>
<p class="sub" style="margin-top:8px">Aperturas, entregas, rebotes y bajas se asignan por la campaña de Brevo; los clics en los botones, aceptaciones, WhatsApp y avisos, al último correo que recibió la persona antes de hacerlos. En el total cada persona cuenta una vez aunque haya abierto varios correos. Las aperturas son referenciales: los iPhone las marcan solos. Sin las personas de prueba.</p>`;
}

const SQL_RECEPTIVOS = "SELECT codigo FROM cons_eventos WHERE tipo IN ('clic_correo','acepto_clic','clic_herramienta','vio_baja','acepto_whatsapp','confirmo') UNION SELECT codigo FROM cons_eventos WHERE tipo = 'abierto' GROUP BY codigo HAVING COUNT(DISTINCT detalle) >= 2";

export async function rutaConsentimientoAdmin(request, env, url, yo) {
  await tablasConsentimiento(env);
  const p = url.pathname, m = request.method;
  if (p === '/asesores/consentimientos/importar' && m === 'POST') {
    const f = await request.formData();
    const archivo = f.get('archivo');
    const texto = archivo && typeof archivo.text === 'function' ? await archivo.text() : String(f.get('texto') || '');
    const r = await importarBase(env, texto, yo.nombre);
    const msg = r.error || `Cargados ${r.nuevos} contactos nuevos · ${r.repetidos} ya estaban · ${r.excluidos} excluidos (sin correo válido, internos, pruebas o repetidos).`;
    return Response.redirect(url.origin + '/asesores?v=consentimientos&msg=' + encodeURIComponent(msg), 303);
  }
  if (p === '/asesores/consentimientos/registrar' && m === 'POST') {
    const f = await request.formData();
    const codigo = String(f.get('codigo') || '').toUpperCase();
    const tipo = ['revoco', 'rechazo', 'confirmo', 'nota'].includes(String(f.get('tipo'))) ? String(f.get('tipo')) : 'nota';
    const canal = ['correo', 'telefono', 'whatsapp', 'presencial', 'otro'].includes(String(f.get('canal'))) ? String(f.get('canal')) : 'otro';
    const detalle = String(f.get('detalle') || '').trim().slice(0, 1000);
    if (await env.DB.prepare('SELECT 1 FROM cons_personas WHERE codigo = ?').bind(codigo).first()) {
      await evento(env, codigo, tipo, { canal, detalle: (detalle || 'Sin detalle') + ' · registrado en el portal', autor: yo.nombre });
    }
    return Response.redirect(url.origin + '/asesores?v=consentimientos&c=' + encodeURIComponent(codigo), 303);
  }
  if (p === '/asesores/consentimientos/brevo.csv') {
    const r = (await env.DB.prepare("SELECT email, nombre, codigo, token FROM cons_personas WHERE estado NOT IN ('rechazo','revoco','desuscrito','spam','rebotado') ORDER BY creado").all()).results || [];
    return descarga('base-para-brevo.csv', csv([['EMAIL', 'NOMBRE', 'CONS_CODIGO', 'CONS_TOKEN'], ...r.map((x) => [x.email, x.nombre, x.codigo, x.token])]));
  }
  if (p === '/asesores/consentimientos/receptivos.csv') {
    const r = (await env.DB.prepare(`SELECT email, nombre, telefono, codigo, token, estado FROM cons_personas WHERE codigo IN (${SQL_RECEPTIVOS}) AND estado NOT IN ('rechazo','revoco','desuscrito','spam','rebotado')`).all()).results || [];
    return descarga('base-receptiva.csv', csv([['EMAIL', 'NOMBRE', 'TELEFONO', 'CONS_CODIGO', 'CONS_TOKEN', 'ESTADO'], ...r.map((x) => [x.email, x.nombre, x.telefono ? '+56' + x.telefono : '', x.codigo, x.token, (ESTADOS[x.estado] || [x.estado])[0]])]));
  }
  if (p === '/asesores/consentimientos/exclusiones.csv') {
    const r = (await env.DB.prepare("SELECT email, telefono FROM cons_personas WHERE estado IN ('rechazo','revoco','desuscrito','spam')").all()).results || [];
    return descarga('excluir-en-meta.csv', csv([['email', 'phone', 'country'], ...r.map((x) => [x.email, x.telefono ? '569' + x.telefono.slice(1) : '', 'CL'])]).replace(/;/g, ','));
  }
  if (p === '/asesores/consentimientos/historial.csv') {
    const r = (await env.DB.prepare('SELECT e.fecha, p.codigo, p.email, p.telefono, p.nombre, e.tipo, e.canal, e.detalle, e.ip, e.ua, e.version, e.autor FROM cons_eventos e JOIN cons_personas p ON p.codigo = e.codigo ORDER BY e.fecha').all()).results || [];
    return descarga('historial-consentimientos.csv', csv([['Fecha (UTC)', 'Código', 'Correo', 'Teléfono', 'Nombre', 'Evento', 'Canal', 'Detalle', 'IP', 'Navegador', 'Versión del texto', 'Registrado por'], ...r.map((x) => [x.fecha, x.codigo, x.email, x.telefono, x.nombre, TIPOS[x.tipo] || x.tipo, x.canal, x.detalle, x.ip, x.ua, x.version, x.autor])]));
  }
  if (p === '/asesores/consentimientos/comprobante') {
    const codigo = String(url.searchParams.get('c') || '').toUpperCase();
    const per = await env.DB.prepare('SELECT * FROM cons_personas WHERE codigo = ?').bind(codigo).first();
    if (!per) return null;
    const evs = (await env.DB.prepare('SELECT * FROM cons_eventos WHERE codigo = ? ORDER BY fecha, id').bind(codigo).all()).results || [];
    return new Response(`<!DOCTYPE html><html lang="es-CL"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Comprobante de consentimiento ${esc(codigo)}</title>
<style>body{font-family:Helvetica,Arial,sans-serif;color:#1F2523;max-width:900px;margin:30px auto;padding:0 20px;font-size:13px}h1{font-size:20px;color:#0E2C28}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top}th{background:#F3F5F2}@media print{button{display:none}}</style></head><body>
<button onclick="print()">Imprimir o guardar como PDF</button><h1>Comprobante de consentimiento · Pulso Inversor</h1>
<p><strong>Titular:</strong> ${esc(per.nombre || '—')} · ${esc(per.email)}${per.telefono ? ' · +56 ' + esc(per.telefono) : ''}${per.rut ? ' · RUT ' + esc(per.rut) : ''}<br><strong>Código:</strong> ${esc(codigo)} · <strong>Estado actual:</strong> ${esc((ESTADOS[per.estado] || [per.estado])[0])}<br><strong>Texto de consentimiento (${esc(VERSION_TEXTO)}):</strong> ${esc(TEXTO_CONSENTIMIENTO)}<br><strong>Emitido:</strong> ${fecha(ahora())} (hora de Chile). El historial es de solo agregar: ningún registro se modifica ni se borra.</p>
<table><tr><th>Fecha (Chile)</th><th>Evento</th><th>Canal</th><th>Detalle</th><th>IP / navegador</th></tr>${evs.map((e) => `<tr><td>${fecha(e.fecha)}</td><td>${esc(TIPOS[e.tipo] || e.tipo)}</td><td>${esc(e.canal)}</td><td>${esc(e.detalle)}${e.autor ? '<br><em>Registrado por ' + esc(e.autor) + '</em>' : ''}</td><td>${esc(e.ip)}${e.ua ? '<br><small>' + esc(e.ua) + '</small>' : ''}</td></tr>`).join('')}</table></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
  return null;
}

const BLOQUE_CORREO = `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px auto;text-align:center"><tr><td>
<a href="${SITIO}/c/s/{{ contact.CONS_TOKEN }}" style="display:inline-block;background:#C7D95D;color:#0E2C28;font-family:Helvetica,Arial,sans-serif;font-weight:800;font-size:16px;text-decoration:none;padding:15px 26px;border-radius:999px">${BOTON_SI}</a>
<p style="font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:1.5;color:#4E5A56;max-width:440px;margin:12px auto 0">Al hacer clic aceptas que Pulso Inversor y Grupo MatchMaking te contacten por WhatsApp y correo con información sobre alternativas para hacer crecer tu capital. Puedes retirar tu consentimiento cuando quieras escribiendo BAJA. <a href="${SITIO}/privacidad" style="color:#1E5746">Política de privacidad</a></p>
<p style="font-family:Helvetica,Arial,sans-serif;font-size:12px;margin:14px 0 0"><a href="${SITIO}/c/n/{{ contact.CONS_TOKEN }}" style="color:#4E5A56">No quiero recibir más información</a></p>
</td></tr></table>`;

export async function vistaConsentimientos(env, url) {
  await tablasConsentimiento(env);
  const codigo = String(url.searchParams.get('c') || '').toUpperCase();
  if (codigo) return detalle(env, codigo);
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 80);
  const est = Object.keys(ESTADOS).includes(url.searchParams.get('estado')) ? url.searchParams.get('estado') : '';
  const msg = String(url.searchParams.get('msg') || '').slice(0, 300);
  const [porEstado, abrieron, clics, wa, entregados, clicadores, receptivos, herramientas] = await Promise.all([
    env.DB.prepare('SELECT estado, COUNT(*) n FROM cons_personas GROUP BY estado').all(),
    env.DB.prepare("SELECT COUNT(DISTINCT codigo) n FROM cons_eventos WHERE tipo IN ('abierto','clic_correo','acepto_clic','vio_baja')").first(),
    env.DB.prepare("SELECT COUNT(DISTINCT codigo) n FROM cons_eventos WHERE tipo = 'acepto_clic'").first(),
    env.DB.prepare("SELECT COUNT(*) n FROM cons_personas WHERE contacto IS NOT NULL").first(),
    env.DB.prepare("SELECT COUNT(DISTINCT codigo) n FROM cons_eventos WHERE tipo = 'entregado'").first(),
    env.DB.prepare("SELECT COUNT(DISTINCT codigo) n FROM cons_eventos WHERE tipo IN ('clic_correo','acepto_clic','clic_herramienta','vio_baja') AND codigo IN (SELECT codigo FROM cons_eventos WHERE tipo = 'entregado')").first(),
    env.DB.prepare(`SELECT COUNT(*) n FROM (${SQL_RECEPTIVOS})`).first(),
    env.DB.prepare("SELECT detalle, COUNT(DISTINCT codigo) n FROM cons_eventos WHERE tipo = 'clic_herramienta' GROUP BY detalle ORDER BY n DESC LIMIT 8").all(),
  ]);
  const porCorreo = await Promise.all([env.DB.prepare(SQL_POR_CORREO).all(), env.DB.prepare(SQL_ENVIOS).all()]).then(([a, b]) => tablaPorCorreo(a.results || [], b.results || []), (e) => `<p class="sub">No se pudieron calcular las métricas por correo (${esc(e.message)}).</p>`);
  const tasa = (a, b) => (b ? (Math.round((a / b) * 1000) / 10).toLocaleString('es-CL') + '%' : '—');
  const c = Object.fromEntries((porEstado.results || []).map((x) => [x.estado, x.n]));
  const total = Object.values(c).reduce((a, b) => a + b, 0);
  const pct = (n) => (total ? Math.round((n / total) * 1000) / 10 + '%' : '');
  const k = (v, t, x = '') => `<div class="kpi"><b>${v.toLocaleString('es-CL')}</b><span>${t}</span>${x ? `<small>${x}</small>` : ''}</div>`;
  const aceptaron = (c.acepto_clic || 0) + (c.acepto_whatsapp || 0) + (c.confirmado || 0);
  const noContactar = (c.rechazo || 0) + (c.revoco || 0) + (c.desuscrito || 0) + (c.spam || 0);
  const where = [], args = [];
  if (est) { where.push('estado = ?'); args.push(est); }
  if (q) { where.push('(email LIKE ? OR nombre LIKE ? OR telefono LIKE ? OR codigo LIKE ? OR rut LIKE ?)'); const l = '%' + q + '%'; args.push(l, l, l.replace(/\D/g, '') || l, l.toUpperCase(), l); }
  const filas = (await env.DB.prepare(`SELECT codigo, nombre, email, telefono, estado, actualizado, contacto FROM cons_personas ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY actualizado DESC LIMIT 200`).bind(...args).all()).results || [];
  return `<h1>Consentimientos · base de la campaña de activación</h1>
<p class="sub">Quién aceptó, quién no, quién nos marcó como spam, quién abrió y quién retiró su consentimiento. El historial nunca se borra: cada cambio queda como un registro nuevo con fecha, canal y evidencia. Solo lo ve la administradora general.</p>
${msg ? `<div class="aviso">${esc(msg)}</div>` : ''}
<div class="kpis">${k(total, 'Personas en la base')}${k(abrieron.n || 0, 'Abrieron el correo', 'referencial: los iPhone marcan aperturas solos')}${k(aceptaron, 'Aceptaron', pct(aceptaron) + ' · ' + (c.confirmado || 0) + ' confirmaron en WhatsApp')}${k(wa.n || 0, 'Llegaron a WhatsApp', (clics.n || 0) + ' hicieron clic en «Sí»')}${k(noContactar, 'No contactar', `${c.rechazo || 0} no aceptaron · ${c.revoco || 0} retiraron · ${c.desuscrito || 0} desuscritos · ${c.spam || 0} spam`)}${k(c.rebotado || 0, 'Correos rebotados')}</div>
<h2>Clics</h2>
<div class="kpis">${k(entregados.n || 0, 'Correos entregados', 'personas distintas')}<div class="kpi"><b>${tasa(clicadores.n || 0, entregados.n || 0)}</b><span>Tasa de clics (CTR)</span><small>clics sobre entregados · ${clicadores.n || 0} personas</small></div><div class="kpi"><b>${tasa(clicadores.n || 0, abrieron.n || 0)}</b><span>Clics sobre aperturas (CTOR)</span><small>referencia de la reunión: 1–3% esperado, 4% muy bueno</small></div>${k(receptivos.n || 0, 'Base receptiva', 'abrió 2 o más correos o hizo clic')}</div>
${(herramientas.results || []).length ? `<p class="sub" style="margin-top:12px"><strong>Herramientas más usadas:</strong> ${(herramientas.results || []).map((h) => esc(h.detalle) + ' (' + h.n + ')').join(' · ')}</p>` : ''}
<h2>Por correo</h2>
${porCorreo}
<h2>Buscar</h2>
<form class="barra" method="get" action="/asesores"><input type="hidden" name="v" value="consentimientos"><input name="q" value="${esc(q)}" placeholder="Correo, nombre, teléfono, RUT o código" style="max-width:340px">
<select name="estado" style="width:auto"><option value="">Todos los estados</option>${Object.entries(ESTADOS).map(([e, [t]]) => `<option value="${e}"${e === est ? ' selected' : ''}>${t} (${c[e] || 0})</option>`).join('')}</select><button class="btn p peq">Buscar</button></form>
<div class="tabla"><table><tr><th>Persona</th><th>Correo</th><th>Teléfono</th><th>Estado</th><th>Último cambio</th><th></th></tr>
${filas.map((f) => `<tr><td>${esc(f.nombre || '—')}<br><small>${esc(f.codigo)}</small></td><td>${esc(f.email)}</td><td>${f.telefono ? '+56 ' + esc(f.telefono) : '—'}${f.contacto ? ' <span class="pill ok">WhatsApp</span>' : ''}</td><td>${pill(f.estado)}</td><td>${fecha(f.actualizado)}</td><td><a class="btn peq" href="/asesores?v=consentimientos&c=${esc(f.codigo)}">Historial</a></td></tr>`).join('') || '<tr><td colspan="6" class="vacio">Sin resultados.</td></tr>'}</table></div>
${filas.length === 200 ? '<p class="sub">Se muestran las 200 más recientes. Usa el buscador o descarga el historial completo.</p>' : ''}
<h2>Descargas</h2><div class="barra"><a class="btn" href="/asesores/consentimientos/brevo.csv">Base para Brevo (sin los que no se contactan)</a><a class="btn" href="/asesores/consentimientos/receptivos.csv">Base receptiva (para campañas siguientes)</a><a class="btn" href="/asesores/consentimientos/exclusiones.csv">Excluir en Meta (no contactar)</a><a class="btn" href="/asesores/consentimientos/historial.csv">Historial completo (auditoría)</a></div>
<h2>Cargar la base</h2>
<div class="card"><form method="post" action="/asesores/consentimientos/importar" enctype="multipart/form-data"><p class="sub">Archivo CSV con columna de correo (y si tiene: nombre, apellido, teléfono, RUT). Se excluyen correos inválidos, internos y de prueba. Cada persona recibe un código y un enlace propio. Si alguien ya está cargado, no se toca.</p>
<input type="file" name="archivo" accept=".csv,text/csv" required style="max-width:420px"> <button class="btn p" style="margin-top:10px">Cargar</button></form></div>
<h2>Cómo se arma el correo</h2>
<div class="card"><p><strong>1. Brevo:</strong> importa «Base para Brevo». Crea los atributos <code>CONS_CODIGO</code> y <code>CONS_TOKEN</code> (texto). En el correo pega este bloque tal cual (botón, texto de consentimiento ${esc(VERSION_TEXTO)} y enlace para no recibir más). Si cambian el texto, hay que cambiarlo también en el sistema con una versión nueva.</p>
<iframe title="Vista previa del bloque del correo" srcdoc="${esc('<body style=&quot;margin:0;background:#fff&quot;>' + BLOQUE_CORREO + '</body>')}" style="width:100%;height:210px;border:1px dashed #cdd6c9;border-radius:12px;background:#fff"></iframe>
<div class="barra" style="margin-top:10px"><button class="btn p peq" data-copiar="${esc(BLOQUE_CORREO)}">Copiar el bloque HTML para Brevo</button></div>
<p><strong>Enlaces a las herramientas</strong> (registran el clic, avisan al ejecutivo comercial de turno y abren el simulador con los datos ya llenos; solo pide la edad):</p>
${Object.entries(DESTINOS).map(([k2, d]) => `<div class="enlace"><code>${SITIO}/c/h/{{ contact.CONS_TOKEN }}?a=${k2}${k2 === 'portafolio' ? '&amp;op=SLUG-DE-LA-FICHA' : ''}</code><span>${esc(d.txt)}</span></div>`).join('')}
<p><strong>2. Brevo › Configuración › Webhooks (marketing):</strong> URL <code>${SITIO}/api/brevo-consentimiento?token=</code> + el token que está en Cloudflare (secreto <code>WEBHOOK_CONSENTIMIENTO</code>). Eventos: entregado, abierto, clic, rebote duro y blando, spam, desuscrito.</p>
<p><strong>3. respond.io (Lorenzo):</strong> Lorenzo no pregunta nada sobre el consentimiento: la persona ya aceptó al hacer clic en <strong>«${esc(BOTON_SI)}»</strong>, con el texto de autorización debajo del botón, y eso queda registrado con fecha y versión del texto. El mensaje que se abre en WhatsApp lo repite y trae el «cód. PI-», y Lorenzo sigue su flujo normal. Si alguien escribe BAJA, queda registrado y etiquetado «No contactar» automáticamente.</p></div>`;
}

// Pestaña «Alta intención» para quienes no son administradores generales (pedido de la usuaria, 22-dic-2026): cada
// asesor ve solo los contactos cuyo aviso inmediato le llegó a él o ella (el nombre queda en el detalle del aviso);
// los demás administradores ven todos. Nada del resto de la base de consentimientos.
export async function vistaAltaIntencion(env, yo, volver = '/asesores?v=consentimientos') {
  await tablasConsentimiento(env);
  const propio = yo.rol !== 'admin';
  // El contacto es de quien recibió el último aviso, salvo que después se haya reasignado (evento 'asignado').
  const filas = (await env.DB.prepare(`SELECT p.codigo, p.nombre, p.email, p.telefono, p.estado, p.contacto, COUNT(CASE WHEN e.tipo = 'aviso_asesor' THEN 1 END) avisos,
    MIN(CASE WHEN e.tipo = 'aviso_asesor' THEN e.fecha END) primero, MAX(e.fecha) ultimo, GROUP_CONCAT(CASE WHEN e.tipo = 'aviso_asesor' THEN e.detalle END, '|') motivos
    FROM cons_eventos e JOIN cons_personas p ON p.codigo = e.codigo
    WHERE e.tipo IN ('aviso_asesor','asignado') AND e.${SIN_PRUEBA}
    GROUP BY p.codigo ${propio ? `HAVING (SELECT z.detalle FROM cons_eventos z WHERE z.codigo = p.codigo AND z.tipo IN ('aviso_asesor','asignado') ORDER BY z.fecha DESC, z.id DESC LIMIT 1) LIKE '%' || ? || '%'` : "HAVING COUNT(CASE WHEN e.tipo = 'aviso_asesor' THEN 1 END) > 0"}
    ORDER BY ultimo DESC LIMIT 300`).bind(...(propio ? [yo.nombre] : [])).all()).results || [];
  // Cada acción con su día y hora (el aviso sale una vez cada 12 horas, pero aquí se ven todas).
  const acc = {};
  if (filas.length) for (const x of (await env.DB.prepare(`SELECT codigo, fecha, tipo, detalle FROM cons_eventos WHERE codigo IN (SELECT value FROM json_each(?))
    AND tipo IN ('clic_herramienta','acepto_clic','whatsapp_vinculado') ORDER BY fecha`).bind(JSON.stringify(filas.map((f) => f.codigo))).all()).results || []) (acc[x.codigo] ||= []).push(x);
  const notas = await notasDe(env, 'alta', filas.map((f) => f.codigo));
  // Desde cuándo es suyo: la última asignación (aviso o reasignación).
  const asign = {};
  if (filas.length) for (const x of (await env.DB.prepare("SELECT codigo, MAX(fecha) f FROM cons_eventos WHERE tipo IN ('aviso_asesor','asignado') AND codigo IN (SELECT value FROM json_each(?)) GROUP BY codigo").bind(JSON.stringify(filas.map((f) => f.codigo))).all()).results || []) asign[x.codigo] = x.f;
  for (const f of filas) { f.etapa = etapaDe(notas[f.codigo]); f.quieto = sinMovimiento(notas[f.codigo], asign[f.codigo] || f.ultimo); }
  const hora = (iso) => new Date(iso).toLocaleString('es-CL', { timeZone: 'America/Santiago', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const que = (x) => x.tipo === 'acepto_clic' ? 'Aceptó y pidió ver el portafolio' : x.tipo === 'whatsapp_vinculado' ? 'Escribió por WhatsApp' : String(x.detalle || '').replace(/ \(ventana de consentimiento\)$/, '');
  const hoy = new Date().toLocaleDateString('es-CL', { timeZone: 'America/Santiago' });
  const deHoy = filas.filter((f) => new Date(f.ultimo).toLocaleDateString('es-CL', { timeZone: 'America/Santiago' }) === hoy).length;
  const k = (v, t, x = '') => `<div class="kpi"><b>${v.toLocaleString('es-CL')}</b><span>${t}</span>${x ? `<small>${x}</small>` : ''}</div>`;
  const motivos = (f) => (acc[f.codigo] || []).length
    ? acc[f.codigo].map((x) => `<span style="white-space:nowrap"><b>${esc(hora(x.fecha))}</b></span> · ${esc(que(x))}`).join('<br>')
    : [...new Set(String(f.motivos || '').split('|').map((x) => x.split(' → ')[0].replace(/^Abrió /, '')))].map(esc).join('<br>');
  let lote = '';
  if (propio && LISTAS_PDF[yo.nombre]) {
    const e = await estadoLote(env, yo.nombre).catch(() => null);
    if (e) lote = `<div class="aviso"><strong>Recibes contactos de alta intención de a ${LOTE.n}.</strong> ${Date.now() < Date.parse(LOTE.desde) ? 'Los primeros llegan cuando salga la segunda ola de correos (lunes 4 de enero, 09:00).' : e.puede ? `Te ${e.faltanEnLote === 1 ? 'falta 1 contacto' : 'faltan ' + e.faltanEnLote + ' contactos'} para completar tu lote actual.` : `Para recibir ${LOTE.n} más, registra en «Seguimiento» qué pasó con ${e.pendientes.length === 1 ? 'el contacto que te falta' : 'los ' + e.pendientes.length + ' que te faltan'}.`}</div>`;
  }
  return `<h1>Alta intención</h1>${lote}
<p class="sub">${propio ? 'Contactos de la campaña de correos que mostraron interés y cuyo aviso te llegó a ti' : 'Contactos de la campaña de correos que mostraron interés (todos los avisos)'}: abrieron una propiedad o un simulador desde el correo, o aceptaron ver el portafolio. Escríbeles pronto: los que se atienden en los primeros minutos son los que más avanzan.</p>
<div class="kpis">${k(filas.length, 'Contactos')}${k(deHoy, 'Con aviso hoy')}${k(filas.filter((f) => f.telefono).length, 'Con teléfono')}${k(filas.filter((f) => f.contacto).length, 'Ya escribieron por WhatsApp')}</div>
${resumenEtapas(filas, 'tabla-alta')}<div class="tabla" style="margin-top:6px"><table id="tabla-alta"><tr><th>Persona</th><th>Teléfono</th><th>Qué hizo · día y hora (Chile)</th><th>Primer aviso</th><th>Estado</th><th>Seguimiento</th></tr>
${filas.map((f) => `<tr${attrFila(f.etapa, f.quieto)}><td><strong>${esc(f.nombre || '—')}</strong><br><small>${esc(f.email)} · ${esc(f.codigo)}</small></td>
<td>${f.telefono ? `<a href="https://wa.me/56${esc(f.telefono)}" target="_blank" rel="noopener">+56 ${esc(f.telefono)}</a>` : '<small>Sin teléfono: escribir por correo</small>'}${f.contacto ? `<br><a class="pill ok" href="https://app.respond.io/space/contact/${esc(f.contacto)}" target="_blank" rel="noopener">En respond.io</a>` : ''}</td>
<td><small>${motivos(f)}</small></td><td>${fecha(f.primero)}${f.avisos > 1 ? `<br><small>${f.avisos} avisos · último ${fecha(f.ultimo)}</small>` : ''}</td><td>${NO_CONTACTAR.includes(f.estado) ? '<span class="pill no">No contactar</span>' : pill(f.estado)}</td>${celdaNotas('alta', f.codigo, notas[f.codigo], volver, true, { quieto: f.quieto, autor: yo.nombre })}</tr>`).join('') || '<tr><td colspan="6" class="vacio">Todavía no tienes contactos de alta intención.</td></tr>'}</table></div>
<p class="sub" style="margin-top:8px">Si la persona escribe al WhatsApp de Pulso, aparece en respond.io con su código. «No contactar» = pidió no recibir más información: no escribirle.</p>`;
}

// Listas en PDF que se enviaron por WhatsApp el 21-dic-2026 a las 17:00 (15 contactos cada una; pedido de la usuaria, 30-dic-2026): Lista 1 a
// Pamela y Lista 2 a Renato. Aparecen en su panel para que registren qué pasó con cada contacto (etapa y comentario).
// No cambian el dueño actual del contacto (desde el 29-dic son de Jessica o Felipe); los comentarios son los mismos
// del contacto, así que quien lo tiene hoy también los ve.
export const LISTAS_PDF = {
  'Pamela Herrera': ['PI-YC9VZA','PI-ARS89N','PI-DDYE6Y','PI-FQ5WNK','PI-5ND4SR','PI-BX9BJ9','PI-CTV36F','PI-FBYSB7','PI-F44M2U','PI-BW2C84','PI-6WJ7RF','PI-6XH7WD','PI-D7VX33','PI-7WR8PS','PI-AQK3SX'],
  'Renato Vargas': ['PI-2ZMGSE','PI-7F4FJG','PI-C8CFLL','PI-HUDQ59','PI-F4R3ZH','PI-DP993X','PI-28H84L','PI-E3K6PT','PI-3SYRYJ','PI-B6EPTK','PI-2V4T4V','PI-3UBXKN','PI-8U4C83','PI-4HDZ4R','PI-FA6MTF'],
};
const LISTA_PDF_NUM = { 'Pamela Herrera': 1, 'Renato Vargas': 2 };
// Pedido de la usuaria (30-dic-2026): Renato y Pamela no ven los contactos que ya tienen seguimiento de Jessica o Felipe.
export const OTROS_SEGUIMIENTO = ['Jessica Valenzuela', 'Felipe Jaña'];
export async function codigosListaPdf(env, nombre) {
  const cods = LISTAS_PDF[nombre] || [];
  if (!cods.length) return [];
  const r = (await env.DB.prepare('SELECT DISTINCT ref FROM notas_lead WHERE tipo = ? AND ref IN (SELECT value FROM json_each(?)) AND autor IN (SELECT value FROM json_each(?))')
    .bind('alta', JSON.stringify(cods), JSON.stringify(OTROS_SEGUIMIENTO)).all().catch(() => ({ results: [] }))).results || [];
  const fuera = new Set(r.map((x) => x.ref));
  return cods.filter((c) => !fuera.has(c));
}
const LISTA_PDF_FECHA = '2026-12-21T20:00:00.000Z';

export async function vistaListaPdf(env, yo, volver) {
  if (!LISTAS_PDF[yo.nombre]) return '';
  await tablasConsentimiento(env);
  const cods = await codigosListaPdf(env, yo.nombre);
  const per = (await env.DB.prepare('SELECT codigo, nombre, email, telefono, estado, contacto FROM cons_personas WHERE codigo IN (SELECT value FROM json_each(?))').bind(JSON.stringify(cods)).all()).results || [];
  const por = Object.fromEntries(per.map((x) => [x.codigo, x]));
  const motivos = {};
  for (const x of (await env.DB.prepare("SELECT codigo, detalle FROM cons_eventos WHERE tipo = 'aviso_asesor' AND codigo IN (SELECT value FROM json_each(?)) ORDER BY fecha").bind(JSON.stringify(cods)).all()).results || []) (motivos[x.codigo] ||= new Set()).add(String(x.detalle || '').split(' → ')[0].replace(/^Abrió /, ''));
  const notas = await notasDe(env, 'alta', cods);
  const todos = LISTAS_PDF[yo.nombre];
  const filas = cods.map((c) => ({ n: todos.indexOf(c) + 1, codigo: c, ...(por[c] || {}) })).filter((f) => f.email);
  for (const f of filas) { f.etapa = etapaDe(notas[f.codigo]); f.quieto = sinMovimiento(notas[f.codigo], LISTA_PDF_FECHA); }
  const con = filas.filter((f) => (notas[f.codigo] || []).some((x) => x.autor === yo.nombre)).length;
  const k = (v, t) => `<div class="kpi"><b>${v}</b><span>${t}</span></div>`;
  return `<h1>Alta intención · tu Lista ${LISTA_PDF_NUM[yo.nombre]} (PDF del 21-dic)</h1>
<p class="sub">Tus contactos de alta intención de la lista que se te envió en PDF por WhatsApp el 21-dic-2026 a las 17:00, sin los que ya están en seguimiento de otro ejecutivo. Registra en «Seguimiento» qué pasó con cada uno: etapa y un comentario (si lo llamaste, si contestó, qué respondió). Con esto se reemplaza el informe en PDF que se te pidió.</p>
<div class="kpis">${k(filas.length, 'Contactos')}${k(con, 'Con tu registro')}${k(filas.length - con, 'Sin registro tuyo')}</div>
${resumenEtapas(filas, 'tabla-pdf')}<div class="tabla" style="margin-top:6px"><table id="tabla-pdf"><tr><th>N°</th><th>Persona</th><th>Teléfono</th><th>Qué hizo (21-dic)</th><th>Estado</th><th>Seguimiento</th></tr>
${filas.map((f) => `<tr${attrFila(f.etapa, f.quieto)}><td>${f.n}</td><td><strong>${esc(f.nombre || '—')}</strong><br><small>${esc(f.email)} · ${esc(f.codigo)}</small></td>
<td>${f.telefono ? `<a href="https://wa.me/56${esc(f.telefono)}" target="_blank" rel="noopener">+56 ${esc(f.telefono)}</a>` : '<small>Sin teléfono: escribir por correo</small>'}${f.contacto ? `<br><a class="pill ok" href="https://app.respond.io/space/contact/${esc(f.contacto)}" target="_blank" rel="noopener">En respond.io</a>` : ''}</td>
<td><small>${[...(motivos[f.codigo] || [])].map(esc).join('<br>') || '—'}</small></td><td>${NO_CONTACTAR.includes(f.estado) ? '<span class="pill no">No contactar</span>' : pill(f.estado)}</td>${celdaNotas('alta', f.codigo, notas[f.codigo], volver, true, { quieto: f.quieto, autor: yo.nombre })}</tr>`).join('') || '<tr><td colspan="6" class="vacio">No tienes contactos pendientes de esta lista.</td></tr>'}</table></div>
<p class="sub" style="margin-top:8px">«No contactar» = pidió no recibir más información: no escribirle, pero sí registra la etapa (por ejemplo, Descartado).</p>`;
}

async function detalle(env, codigo) {
  const p = await env.DB.prepare('SELECT * FROM cons_personas WHERE codigo = ?').bind(codigo).first();
  if (!p) return '<h1>No encontrado</h1><p><a href="/asesores?v=consentimientos">Volver</a></p>';
  const evs = (await env.DB.prepare('SELECT * FROM cons_eventos WHERE codigo = ? ORDER BY fecha DESC, id DESC').bind(codigo).all()).results || [];
  return `<p><a href="/asesores?v=consentimientos">← Consentimientos</a></p><h1>${esc(p.nombre || p.email)}</h1>
<p class="sub">${esc(p.email)}${p.telefono ? ' · +56 ' + esc(p.telefono) : ''}${p.rut ? ' · RUT ' + esc(p.rut) : ''} · código ${esc(p.codigo)} · ${pill(p.estado)}${p.contacto ? ` · <a href="https://app.respond.io/space/contact/${esc(p.contacto)}" target="_blank" rel="noopener">abrir en respond.io</a>` : ''}</p>
<div class="barra"><a class="btn" href="/asesores/consentimientos/comprobante?c=${esc(p.codigo)}" target="_blank">Comprobante para imprimir o PDF</a></div>
<h2>Línea de tiempo</h2><div class="tabla"><table><tr><th>Fecha</th><th>Evento</th><th>Canal</th><th>Detalle</th><th>Evidencia</th></tr>
${evs.map((e) => `<tr><td>${fecha(e.fecha)}</td><td>${esc(TIPOS[e.tipo] || e.tipo)}</td><td>${esc(e.canal)}</td><td>${esc(e.detalle)}${e.autor ? `<br><small>Registrado por ${esc(e.autor)}</small>` : ''}</td><td><small>${esc(e.ip)}${e.ua ? '<br>' + esc(e.ua.slice(0, 90)) : ''}${e.version ? '<br>Texto ' + esc(e.version) : ''}</small></td></tr>`).join('')}</table></div>
<h2>Registrar a mano</h2><div class="card"><p class="sub">Para cuando la persona lo pide por correo, por teléfono o en persona. Queda con tu nombre y no se puede borrar.</p>
<form method="post" action="/asesores/consentimientos/registrar" class="form"><input type="hidden" name="codigo" value="${esc(p.codigo)}">
<div><label>Qué pasó</label><select name="tipo"><option value="revoco">Retiró su consentimiento</option><option value="rechazo">No aceptó</option><option value="confirmo">Confirmó que acepta</option><option value="nota">Nota</option></select></div>
<div><label>Por dónde</label><select name="canal"><option value="correo">Correo</option><option value="telefono">Teléfono</option><option value="whatsapp">WhatsApp</option><option value="presencial">En persona</option><option value="otro">Otro</option></select></div>
<div style="grid-column:1/-1"><label>Detalle</label><textarea name="detalle" rows="2" placeholder="Ej.: escribió a contacto@ el 20-ene pidiendo no recibir más correos"></textarea></div>
<div><button class="btn p">Registrar</button></div></form></div>`;
}


// Ventana emergente del portafolio (portafolio.pulsoinversor.cl/api/consentimiento). Nadie ve el portafolio sin
// consentimiento (pedido de la usuaria, 18-dic-2026).
//  GET ?t=<token> → { pedir, nombre } para quien llega desde el correo; sin token o con token desconocido → { pedir, anonimo }.
//  POST { t, acepto, publicidad } (persona de la base) o { nombre, email, telefono, acepto, publicidad } (cualquiera):
//  evento acepto_clic (sale de la secuencia si estaba en ella) y aviso al ejecutivo comercial de turno.
export async function consentimientoPortafolio(request, env, url, ctx) {
  const resp = (d, st = 200) => new Response(JSON.stringify(d), { status: st, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  let d = {};
  if (request.method === 'POST') { try { d = await request.json(); } catch (e) { return resp({ ok: false }, 400); } }
  await tablasConsentimiento(env);
  const t = String((request.method === 'POST' ? d.t : url.searchParams.get('t')) || '');
  let p = /^[A-Z0-9]{12}$/.test(t) ? await env.DB.prepare('SELECT codigo, nombre, estado FROM cons_personas WHERE token = ?').bind(t).first() : null;
  if (p && NO_CONTACTAR.includes(p.estado)) p = null; // se dio de baja: si quiere verlo, deja sus datos de nuevo
  if (request.method !== 'POST') {
    if (p && YA_ACEPTO.includes(p.estado)) return resp({ pedir: false });
    if (p) return resp({ pedir: true, nombre: p.nombre ? String(p.nombre).split(' ')[0] : '', baja: `${SITIO}/c/n/${t}` });
    return resp({ pedir: true, anonimo: true });
  }
  if (d.acepto !== true) return resp({ ok: false, error: 'Debes aceptar la autorización.' }, 400);
  const hu = huella(request);
  let detalle = 'Aceptó en la ventana del portafolio completo';
  if (!p) {
    if (String(d.website || '')) return resp({ ok: true }); // trampa para bots
    const email = String(d.email || '').trim().toLowerCase(), nombre = String(d.nombre || '').trim().slice(0, 120), tel = fono9(d.telefono);
    if (nombre.length < 2 || !correoOk(email) || !tel) return resp({ ok: false, error: 'Completa tu nombre, correo y teléfono.' }, 400);
    p = await env.DB.prepare('SELECT codigo, nombre, estado FROM cons_personas WHERE email = ?').bind(email).first();
    if (!p) {
      const fecha = ahora();
      p = { codigo: 'PI-' + azar(6), nombre, estado: 'sin_respuesta' };
      await env.DB.prepare("INSERT INTO cons_personas (codigo, token, email, nombre, telefono, rut, campana, creado, estado, actualizado) VALUES (?,?,?,?,?,'','portafolio-web',?, 'sin_respuesta', ?)").bind(p.codigo, azar(12), email, nombre, tel, fecha, fecha).run();
    }
    detalle += ` (dejó sus datos: ${nombre}, ${email}, +56 ${tel})`;
  }
  await evento(env, p.codigo, 'acepto_clic', { canal: 'portafolio', detalle: detalle + '. Texto: ' + TEXTO_PORTAFOLIO + ' · Acepta recibir publicidad: ' + (d.publicidad === true ? 'Sí' : 'No'), ip: hu.ip, ua: hu.ua });
  const pr = avisoAsesor(env, p.codigo, 'Aceptó y quiere ver el portafolio completo').catch((e) => console.error('consent portafolio aviso', e.message));
  if (ctx && ctx.waitUntil) ctx.waitUntil(pr);
  return resp({ ok: true });
}
