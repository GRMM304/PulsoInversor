// Secuencia automática de la campaña de la base (correos 1 a 4 con insistencia 2B y 3B), según el mapa de
// oportunidades.pulsoinversor.cl. Envía desde la cuenta Brevo de campaña (BREVO_CAMPANA_KEY): en cada paso arma una
// lista con quienes les toca ese correo, crea la campaña desde la plantilla y la manda. Las aperturas llegan por el
// webhook de consentimientos (cons_eventos, con el id de campaña en «origen»).
//
// Rutas (cada paso, 3 «días» después del anterior):
//   A · abrió el 1:                   1 → 2 → 3 → 4 → cierre
//   B · no abrió el 1, abrió el 2B:   1 → 2B → 2 → 3 → 4 → cierre
//   C · abrió recién el 3B:           1 → 2B → 3B → 2 → 4 → cierre
//   D · no abrió ninguno:             1 → 2B → 3B → 4 (asunto B, último) → cierre (archivo)
// En cualquier punto sale si acepta, rechaza, se da de baja, marca spam, rebota, escribe por WhatsApp o abre un simulador.
// Cierre: «interactuó» si abrió o hizo clic en algo; si no, «archivo».
//
// Modo «prueba»: cada paso (los 3 días entre correos) dura 5 minutos (pedido de la usuaria, 21-dic-2026). Modo «real»: días de 24 horas.
// Para empezar: INSERT INTO cons_secuencia (codigo, modo, sig, prox, estado, creado, actualizado) VALUES (?, 'prueba'|'real', '01', <ISO>, 'activo', …).

const ahora = () => new Date().toISOString();

const BREVO = 'https://api.brevo.com/v3';
const CARPETA = 36; // «Pulso Inversor - Campañas» en la cuenta de campaña
const REMITENTE = { name: 'Pulso Inversor · Grupo MatchMaking', email: 'contacto@grupomm.cl' };
const PASO = 2; // días entre correos (3 hasta el 28-dic-2026; la usuaria pidió cada 2 días)
const DIA = { prueba: 5 * 60e3 / PASO, real: 24 * 3600e3 }; // en prueba, un correo cada 5 minutos
const POR_VUELTA = 500; // personas por ejecución (las listas se llenan de a 150); con olas grandes el cron las reparte minuto a minuto
// Los códigos (PI-XXXXXX) van escritos en la consulta y no como parámetros: D1 acepta solo 100 parámetros por consulta
// y limita las consultas por ejecución, así cada paso usa unas pocas consultas sin importar cuántas personas sean.
const enLista = (cs) => cs.map((c) => "'" + String(c).replace(/[^A-Z0-9-]/g, '') + "'").join(',');

// Plantillas en Brevo (ids de brevo_plantillas.json). 04B = correo 4 con el asunto B como principal.
const NOM = '{{ contact.NOMBRE | default : "" }}';
export const PIEZAS = {
  '01': { tpl: 182, nombre: 'Correo 1 · Tres herramientas', asunto: 'Tres formas de hacer crecer tu capital que el banco no te ofrece', pre: 'Tres herramientas simples para descubrir cuál se ajusta a ti. Sin compromiso.' },
  '02': { tpl: 183, nombre: 'Correo 2 · Renta de Capital', asunto: 'Lo que nadie te explica sobre una renta mensual', pre: 'Monto, plazo, interés y respaldo, explicados en simple.' },
  '03': { tpl: 184, nombre: 'Correo 3 · Producción y Arquitectura', asunto: 'No necesitas ahorros para empezar a crecer', pre: 'Tu crédito, el arriendo y la valorización pueden trabajar a tu favor.' },
  '04': { tpl: 185, nombre: 'Correo 4 · Cierre de Iván', asunto: `${NOM}, ¿te sigo escribiendo?`, pre: 'No quiero llenar tu bandeja. Responde con una palabra y te ayudo.' },
  '04B': { tpl: 185, nombre: 'Correo 4 · asunto B (último)', asunto: '¿Lo dejamos hasta aquí?', pre: 'No quiero llenar tu bandeja. Responde con una palabra y te ayudo.' },
  '05': { tpl: 186, nombre: 'Correo 2B · Dinero detenido', asunto: 'Tu dinero parado pierde valor cada mes', pre: 'El costo de oportunidad, explicado en simple, y una alternativa.' },
  '06': { tpl: 187, nombre: 'Correo 3B · Tu crédito construye patrimonio', asunto: 'Tu crédito también puede construir patrimonio', pre: 'Producción de Capital: aprovecha tu capacidad financiera.' },
};

let listas = false;
export async function tablasSecuencia(env) {
  if (listas) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS cons_secuencia (codigo TEXT PRIMARY KEY, modo TEXT, ruta TEXT, ultimo TEXT, sig TEXT, prox TEXT, estado TEXT, creado TEXT, actualizado TEXT)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS cons_secuencia_prox ON cons_secuencia (estado, prox)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS cons_envios (id INTEGER PRIMARY KEY AUTOINCREMENT, codigo TEXT, pieza TEXT, camp_id TEXT, fecha TEXT)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS cons_envios_codigo ON cons_envios (codigo)'),
  ]);
  listas = true;
}

async function brevo(env, metodo, ruta, cuerpo) {
  const r = await fetch(BREVO + ruta, { method: metodo, headers: { 'api-key': env.BREVO_CAMPANA_KEY, 'content-type': 'application/json', accept: 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`brevo ${metodo} ${ruta} ${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : {};
}

// Qué pasó con cada persona desde que entró a la secuencia: aperturas por campaña, clics y señales de salida.
async function historial(env, codigos) {
  // Solo cuentan aperturas y clics de las campañas de esta secuencia: la cuenta de Brevo también envía otras campañas.
  const h = Object.fromEntries(codigos.map((c) => [c, { abiertas: new Set(), clics: new Set(), clicSitio: false, interactuo: false, sale: '', piezas: {} }]));
  if (codigos.length) {
    const q = enLista(codigos);
    const evs = (await env.DB.prepare(`SELECT e.codigo, e.tipo, e.detalle, e.origen FROM cons_eventos e JOIN cons_secuencia s ON s.codigo = e.codigo WHERE e.codigo IN (${q}) AND e.fecha >= s.creado`).all()).results || [];
    for (const e of evs) {
      const x = h[e.codigo];
      const camp = String(e.origen || '').split('|')[3] || '';
      if (e.tipo === 'abierto') x.abiertas.add(camp);
      if (e.tipo === 'clic_correo') x.clics.add(camp);
      if (['clic_herramienta', 'acepto_clic', 'vio_baja'].includes(e.tipo)) x.clicSitio = true; // botones /c/ de nuestros correos
      if (['acepto_clic', 'acepto_whatsapp', 'whatsapp_sin_aceptar', 'confirmo', 'rechazo', 'revoco', 'desuscrito', 'spam', 'rebote_duro', 'bloqueado'].includes(e.tipo)) x.sale = e.tipo;
      if (e.tipo === 'clic_herramienta' && /^(Simulador|Página de simuladores)/.test(e.detalle || '')) x.sale = 'simulador';
    }
    const env_ = (await env.DB.prepare(`SELECT codigo, pieza, camp_id FROM cons_envios WHERE codigo IN (${q}) ORDER BY id`).all()).results || [];
    for (const v of env_) h[v.codigo].piezas[v.pieza] = String(v.camp_id);
  }
  for (const x of Object.values(h)) {
    const nuestras = Object.values(x.piezas);
    x.interactuo = x.clicSitio || nuestras.some((id) => x.abiertas.has(id) || x.clics.has(id));
  }
  return h;
}
const abrio = (x, pieza) => { const id = x.piezas[pieza]; return !!id && (x.abiertas.has(id) || x.clics.has(id)); };
const abrioAlguna = (x) => x.interactuo; // abrió o hizo clic en cualquiera de esta secuencia (con imágenes bloqueadas solo queda el clic)

// Siguiente correo según lo que ya recibió y lo que hizo. Devuelve [pieza, ruta] o ['fin', ruta].
export function decidir(fila, x) {
  switch (fila.ultimo) {
    case null: case '': return ['01', ''];
    case '01': return abrio(x, '01') || abrioAlguna(x) ? ['02', 'A'] : ['05', ''];
    case '05': return abrioAlguna(x) ? ['02', 'B'] : ['06', ''];
    case '06': return abrioAlguna(x) ? ['02', 'C'] : ['04B', 'D'];
    case '02': return fila.ruta === 'C' ? ['04', 'C'] : ['03', fila.ruta];
    case '03': return ['04', fila.ruta];
    default: return ['fin', fila.ruta]; // después del 4 o 4B
  }
}

async function enviarGrupo(env, pieza, modo, filas) {
  const P = PIEZAS[pieza], marca = ahora().slice(0, 16).replace('T', ' ');
  const nombre = `Pulso · secuencia${modo === 'prueba' ? ' PRUEBA' : ''} · ${pieza} · ${marca}`;
  const lista = await brevo(env, 'POST', '/contacts/lists', { name: nombre, folderId: CARPETA });
  for (let i = 0; i < filas.length; i += 150) await brevo(env, 'POST', `/contacts/lists/${lista.id}/contacts/add`, { emails: filas.slice(i, i + 150).map((f) => f.email) });
  const camp = await brevo(env, 'POST', '/emailCampaigns', {
    name: `${nombre} · ${P.nombre}`, subject: P.asunto, previewText: P.pre, sender: REMITENTE, replyTo: REMITENTE.email,
    templateId: P.tpl, recipients: { listIds: [lista.id] }, utmCampaign: 'activacion-dic-2026', inlineImageActivation: false,
  });
  await brevo(env, 'POST', `/emailCampaigns/${camp.id}/sendNow`);
  return String(camp.id);
}

// Pausa de la campaña real (pedido de la usuaria 28-dic-2026): la ola 2 sale solo hasta su correo 2 (4 y 6-ene-2027)
// porque el saldo de Brevo no alcanza hasta la renovación del 18-ene. Desde esta fecha no sale ningún correo real;
// las filas quedan 'activo' con su prox y se retoman al vaciar PAUSA_REAL_DESDE (o moverla). El modo prueba sigue.
const PAUSA_REAL_DESDE = '2027-01-07T03:00:00.000Z'; // 7-ene-2027 00:00 Chile

// Se llama cada minuto desde el cron.
export async function procesarSecuencia(env) {
  if (!env.DB || !env.BREVO_CAMPANA_KEY) return null;
  await tablasSecuencia(env);
  const t = ahora();
  // Se toman las que vencieron y se marcan «enviando» para que una ejecución paralela no las repita.
  const filas = (await env.DB.prepare(`UPDATE cons_secuencia SET estado = 'enviando', actualizado = ? WHERE codigo IN (SELECT codigo FROM cons_secuencia WHERE estado = 'activo' AND prox <= ?${PAUSA_REAL_DESDE && t >= PAUSA_REAL_DESDE ? " AND modo <> 'real'" : ''} ORDER BY prox LIMIT ${POR_VUELTA}) RETURNING codigo, modo, ruta, ultimo, prox`).bind(t, t).all()).results || [];
  if (!filas.length) return null;
  const correos = {};
  for (const p of (await env.DB.prepare(`SELECT codigo, email, estado FROM cons_personas WHERE codigo IN (${enLista(filas.map((f) => f.codigo))})`).all()).results || []) correos[p.codigo] = p;
  const h = await historial(env, filas.map((f) => f.codigo));
  const grupos = {}, cierres = [], resumen = { tomadas: filas.length, enviados: {}, salen: 0, cierres: 0, errores: 0 };
  for (const f of filas) {
    const x = h[f.codigo], p = correos[f.codigo];
    if (!p || !p.email || x.sale || ['rechazo', 'revoco', 'desuscrito', 'spam', 'rebotado'].includes(p.estado)) {
      cierres.push([f.codigo, 'salio', f.ruta || '', 'sale:' + (x.sale || p?.estado || 'sin_correo')]); resumen.salen++; continue;
    }
    const [pieza, ruta] = decidir(f, x);
    if (pieza === 'fin') { cierres.push([f.codigo, x.interactuo ? 'fin_interactuo' : 'fin_archivo', ruta || f.ruta || '', '']); resumen.cierres++; continue; }
    ((grupos[pieza + '|' + f.modo] ||= []).push({ ...f, email: p.email, ruta }));
  }
  for (const [clave, gr] of Object.entries(grupos)) {
    const [pieza, modo] = clave.split('|');
    let camp;
    try {
      camp = await enviarGrupo(env, pieza, modo, gr);
    } catch (e) {
      console.error('secuencia', pieza, e.message); resumen.errores += gr.length;
      // No salió: se devuelven a «activo» y se reintenta en 5 minutos.
      const reintento = new Date(Date.now() + 5 * 60e3).toISOString();
      await env.DB.prepare(`UPDATE cons_secuencia SET estado = 'activo', prox = ? WHERE codigo IN (${enLista(gr.map((f) => f.codigo))})`).bind(reintento).run();
      continue;
    }
    // Ya salió: si el registro fallara, quedan en «enviando» (no se reenvía nunca dos veces).
    const prox = new Date(Date.now() + PASO * DIA[modo]).toISOString();
    const porRuta = {};
    for (const f of gr) (porRuta[f.ruta || ''] ||= []).push(f.codigo);
    try {
      for (const [ruta, cs] of Object.entries(porRuta)) {
        const q = enLista(cs);
        await env.DB.batch([
          env.DB.prepare(`INSERT INTO cons_envios (codigo, pieza, camp_id, fecha) SELECT codigo, ?, ?, ? FROM cons_secuencia WHERE codigo IN (${q})`).bind(pieza, camp, t),
          env.DB.prepare(`UPDATE cons_secuencia SET estado = 'activo', ultimo = ?, ruta = ?, prox = ?, actualizado = ? WHERE codigo IN (${q})`).bind(pieza, ruta || null, prox, t),
          env.DB.prepare(`INSERT INTO cons_eventos (codigo, fecha, tipo, canal, detalle, autor) SELECT codigo, ?, 'nota', 'correo', ?, 'Secuencia automática' FROM cons_secuencia WHERE codigo IN (${q})`).bind(t, `Enviado ${PIEZAS[pieza].nombre}${ruta ? ' · ruta ' + ruta : ''} (campaña ${camp})`),
        ]);
      }
      resumen.enviados[pieza] = (resumen.enviados[pieza] || 0) + gr.length;
    } catch (e) { console.error('secuencia registro', pieza, camp, e.message); resumen.errores += gr.length; }
  }
  const porCierre = {};
  for (const [c, estado, ruta, motivo] of cierres) (porCierre[[estado, ruta, motivo].join('|')] ||= []).push(c);
  for (const [k, cs] of Object.entries(porCierre)) {
    const [estado, ruta, motivo] = k.split('|'), q = enLista(cs);
    const nota = estado === 'salio' ? `Sale de la secuencia (${motivo.replace('sale:', '')})` : estado === 'fin_interactuo' ? `Fin de la secuencia · interactuó${ruta ? ' · ruta ' + ruta : ''}` : `Fin de la secuencia · archivo${ruta ? ' · ruta ' + ruta : ''}`;
    await env.DB.batch([
      env.DB.prepare(`UPDATE cons_secuencia SET estado = ?, ruta = ?, actualizado = ? WHERE codigo IN (${q})`).bind(estado, ruta || null, t),
      env.DB.prepare(`INSERT INTO cons_eventos (codigo, fecha, tipo, canal, detalle, autor) SELECT codigo, ?, 'nota', 'correo', ?, 'Secuencia automática' FROM cons_secuencia WHERE codigo IN (${q})`).bind(t, nota),
    ]);
  }
  return resumen;
}
