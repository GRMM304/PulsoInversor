// Pulso Inversor · Worker
// Sirve el sitio estático y atiende POST /api/enviar-simulacion:
//   1) envía al inversionista su simulación en PDF (adjunto), con un correo de marca que le presenta a su ejecutivo comercial;
//   2) envía a todos los ejecutivos comerciales y a la dirección comercial un aviso con los datos y el mismo PDF;
//      el ejecutivo comercial asignado según el monto va como destinatario principal.
// Los correos salen por la API transaccional de Brevo.
//
// Configuración en Cloudflare (Workers > pulsoinversor > Settings > Variables and Secrets):
//   BREVO_API_KEY  (secreto, obligatorio)  clave de API de Brevo
//   SENDER_EMAIL   (opcional)  remitente verificado en Brevo. Por defecto: contacto@pulsoinversor.cl
//   EQUIPO_EMAIL   (opcional)  quienes reciben copia de TODAS las simulaciones, separados por coma.
//   FIRMA_SEGUIMIENTO (secreto)  firma de los enlaces del correo de seguimiento (ver seguimiento.js).
//
// Además programa el correo de seguimiento a las 48 horas y atiende /seguimiento/agendar y /seguimiento/encuesta.

import { informeSemanal } from './informe.js';
import { cartera } from './cartera.js';
import { DOCS, DOCS_GARANTIA } from './portafolio-docs.js';
import { procesarSecuencia } from './secuencia.js';

// PDF de Drive servido bajo portafolio.pulsoinversor.cl. Se guarda 1 hora en la caché de Cloudflare.
// Tasaciones subidas directo al sitio (KV, clave 'tas:<propiedad>'), para las que no se pueden traer desde Drive.
// Se suben con POST /api/tasacion?p=<propiedad> y el encabezado x-clave (su SHA-256 debe calzar con CLAVE_TAS_SHA).
// La clave vive fuera del repo: ~/Documents/PulsoInversor-privado/clave-tasaciones.txt.
const CLAVE_TAS_SHA = '4b61e9bed90e5ab779107438c781438a5d49560b8230bc1242d666e60120dc07';
async function tasacionKV(env, slug, cab) {
  const pdf = await env.NOTICIAS_KV.get('tas:' + slug, 'arrayBuffer');
  if (!pdf) return null;
  return new Response(pdf, { headers: { ...cab, 'content-type': 'application/pdf', 'content-disposition': `inline; filename="tasacion-${slug}.pdf"`, 'cache-control': 'public, max-age=3600' } });
}
async function subirTasacion(request, env, url) {
  const clave = request.headers.get('x-clave') || '';
  const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(clave)))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (request.method !== 'POST' || h !== CLAVE_TAS_SHA) return new Response('No autorizado', { status: 403 });
  const slug = url.searchParams.get('p') || '';
  if (!/^[a-z0-9-]{2,60}$/.test(slug)) return new Response('Propiedad inválida', { status: 400 });
  const datos = await request.arrayBuffer();
  if (datos.byteLength > 20 * 1024 * 1024 || new TextDecoder().decode(datos.slice(0, 5)) !== '%PDF-') return new Response('No es un PDF válido', { status: 400 });
  await env.NOTICIAS_KV.put('tas:' + slug, datos);
  return new Response('ok ' + slug + ' ' + datos.byteLength, { status: 200 });
}

async function docDrive(id, ruta, cab, ctx) {
  const cache = caches.default, clave = new Request('https://portafolio.pulsoinversor.cl/__doc/' + id);
  let r = await cache.match(clave);
  if (!r) {
    const d = await fetch('https://drive.google.com/uc?export=download&id=' + id, { redirect: 'follow' });
    const ct = d.headers.get('content-type') || '';
    if (!d.ok || /text\/html/.test(ct)) {
      const tipo = ruta.startsWith('tasaciones/') ? 'La tasación' : 'La ficha';
      return new Response(`<!DOCTYPE html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Documento no disponible</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#143229;font-family:Inter,Arial,sans-serif;color:#fff;text-align:center;padding:24px">
<div><img src="https://portafolio.pulsoinversor.cl/img/logo-pulso-blanco.webp" alt="Pulso Inversor" style="height:56px;margin-bottom:28px"><h1 style="font-size:26px;margin:0 0 10px">${tipo} no está disponible en este momento</h1>
<p style="opacity:.8;margin:0 0 24px">Escríbenos por WhatsApp al +56 9 5879 2038 y te la enviamos.</p><a href="/" style="color:#c8d84e;font-weight:700">Volver a la presentación</a></div></body></html>`,
        { status: 503, headers: { ...cab, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
    const nombre = ruta.replace('/', '-') + '.pdf';
    r = new Response(d.body, { headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${nombre}"`, 'cache-control': 'public, max-age=3600' } });
    ctx.waitUntil(cache.put(clave, r.clone()));
  }
  const h = new Headers(r.headers); h.set('x-robots-tag', cab['x-robots-tag']);
  return new Response(r.body, { status: 200, headers: h });
}
import { sincronizarMarketing, actualizarFuentes } from './marketing.js';
import { reintentarFormularios, buscarNuevosFormularios } from './formularios.js';
import { rescatarLeads } from './rescate.js';
import { cronSemanal } from './semanal.js';
import { DOMINIO_BROKERS, DOMINIO_ANTIGUO, DOMINIO_ASESORES, postularBroker } from './brokers.js';
import { eventoMeta, datosWeb } from './meta.js';
import { whatsappSimulacion, telefonoChile } from './respondio.js';
import { recibirRespondio, avanzarNegocio, marcarSitio } from './crm.js';
import { guardarRefWa } from './refwa.js';
import { avisoWhatsapp, esPrueba, DEFAULT_SENDER, EQUIPO, MAX_PDF_BYTES, ORIGENES, TIPOS, ASESORES, asesoresPara, json, esc, clp, brevo, plantilla, boton, bloqueResumen, P, C, WHATSAPP } from './comun.js';
import { programarSeguimiento, rutaSeguimiento, HORAS_SEGUIMIENTO } from './seguimiento.js';
import { rutaPanel } from './panel.js';
import { rutaAsesores } from './asesores.js';
import { paginaNoticias, paginaNoticia, medioNoticia, sitemapConNoticias } from './noticias.js';
import { recibirReunion } from './reuniones.js';
import { procesarRecordatorios } from './recordatorios.js';
import { webhookComentarios } from './comentarios.js';
import { conversionesCrm } from './conversiones.js';
import { rutaConsentimiento, webhookBrevoConsentimiento, precarga, consentimientoPortafolio } from './consentimiento.js';


function correoInversionista({ tipo, nombre, lineas, personas, conWhatsapp }) {
  const primer = esc(nombre.split(/\s+/)[0]);
  const varios = personas.length > 1;
  const quien = personas.map((a) => a.nombre).join(' y ');
  const quienCorto = personas.map((a) => a.nombre.split(' ')[0]).join(' y ');
  const cargo = varios ? 'cofundadores de Pulso Inversor' : (personas[0].cargo.toLowerCase().startsWith('ejecutiva') ? 'tu ejecutiva comercial' : 'tu ejecutivo comercial');
  const wa = 'https://wa.me/' + WHATSAPP + '?text=' + encodeURIComponent(`Hola, soy ${nombre}. Hice mi simulación de ${tipo} y me gustaría revisarla con ${quienCorto}.`);
  return plantilla({
    preheader: `Tu simulación de ${tipo} va adjunta en PDF.`,
    eyebrow: `Tu simulación · ${tipo}`,
    titulo: `Gracias, ${primer}. Aquí está tu simulación`,
    cuerpo: P(`Te adjuntamos en PDF la simulación de <strong>${esc(tipo)}</strong> que hiciste en nuestro sitio, para que la revises con calma, la compartas con tu familia o se la muestres a tu abogado.`)
      + bloqueResumen(lineas)
      + P(`<strong>${esc(quien)}</strong>, ${cargo}, ${varios ? 'se contactarán contigo' : 'se contactará contigo'} en las próximas horas hábiles para resolver tus dudas y, si quieres, mostrarte una operación real con su propiedad, su tasación y el documento que quedaría a tu favor.`)
      + (conWhatsapp ? P('También te escribirá <strong>Lorenzo</strong>, de nuestro equipo, por WhatsApp para saber si tienes dudas.') : '')
      + `<p style="margin:0 0 14px;font-size:13px;color:${C.gris}">La simulación es referencial: las condiciones finales dependen de la evaluación y del contrato de cada operación.</p>`,
    botones: boton('Conversar por WhatsApp', wa),
    pie: 'Recibes este correo porque pediste tu simulación en nuestro sitio.',
  });
}

function correoEquipo({ tipo, nombre, email, telefono, monto, edad, lineas, personas, publicidad, consentimiento }) {
  const fecha = new Date().toLocaleString('es-CL', { timeZone: 'America/Santiago', dateStyle: 'long', timeStyle: 'short' });
  const asignado = personas.map((a) => a.nombre).join(' y ');
  return plantilla({
    preheader: `${nombre} simuló ${tipo}${monto ? ' por ' + clp(monto) : ''}. Asignado a ${asignado}.`,
    eyebrow: `Nueva simulación · ${tipo}`,
    titulo: `${esc(nombre)}${monto ? ' · ' + clp(monto) : ''}`,
    cuerpo: P(`Ejecutivo asignado: <strong>${esc(asignado)}</strong>. Al inversionista le dijimos que ${esc(personas.map((a) => a.nombre.split(' ')[0]).join(' y '))} le escribirá en las próximas horas hábiles.`)
      + bloqueResumen([`Nombre: ${nombre}`, `Correo: ${email}`, `Teléfono: ${telefono ? '+56 ' + telefono : '—'}`, `Edad: ${edad || '—'}`, `Simulador: ${tipo}`, `Monto simulado: ${monto ? clp(monto) : '—'}`, `Fecha: ${fecha}`, `Acepta recibir publicidad: ${publicidad ? 'Sí' : 'No'}${consentimiento ? ' (' + new Date(consentimiento).toLocaleString('es-CL', { timeZone: 'America/Santiago', dateStyle: 'short', timeStyle: 'short' }) + ')' : ''}`])
      + bloqueResumen(lineas)
      + avisoWhatsapp(telefono)
      + P('El PDF que recibió va adjunto. Si respondes este correo, le escribes directamente.'),
    botones: '',
    pie: 'Aviso interno de los simuladores de pulsoinversor.cl.',
  });
}

// Compartir: el inversionista envía su simulación (PDF) a otra persona. Responder ese correo le escribe a quien la compartió.
// El equipo recibe un aviso. Límite: 5 envíos por hora por IP.
function correoCompartido({ tipo, de, para, nota, lineas }) {
  const wa = 'https://wa.me/' + WHATSAPP + '?text=' + encodeURIComponent(`Hola, ${de.nombre} me compartió una simulación de ${tipo} y me gustaría saber más.`);
  return plantilla({
    preheader: `${de.nombre} te compartió una simulación de ${tipo}.`,
    eyebrow: `Simulación compartida · ${tipo}`,
    titulo: `${esc(de.nombre)} te compartió una simulación`,
    cuerpo: P(`Hola${para.nombre ? ' ' + esc(para.nombre.split(/\s+/)[0]) : ''}. <strong>${esc(de.nombre)}</strong> hizo una simulación de <strong>${esc(tipo)}</strong> en el sitio de Pulso Inversor y quiso compartirla contigo. Va adjunta en PDF.`)
      + (nota ? P(`<em>“${esc(nota)}”</em>`) : '')
      + bloqueResumen(lineas)
      + `<p style="margin:0 0 14px;font-size:13px;color:${C.gris}">La simulación es referencial: las condiciones finales dependen de la evaluación y del contrato de cada operación. Si respondes este correo, le escribes a ${esc(de.nombre)}.</p>`,
    botones: boton('Hablar con un ejecutivo comercial', wa),
    pie: `Recibes este correo porque ${esc(de.nombre)} (${esc(de.email)}) te compartió su simulación desde pulsoinversor.cl.`,
  });
}
async function compartirSimulacion(request, env, ctx) {
  const origin = request.headers.get('origin') || '';
  if (origin && !ORIGENES.includes(origin)) return json({ ok: false, error: 'origen_no_permitido' }, 403);
  if (!env.BREVO_API_KEY) return json({ ok: false, error: 'correo_no_configurado' }, 503);
  let d;
  try { d = await request.json(); } catch (e) { return json({ ok: false, error: 'json_invalido' }, 400); }
  if (d.website) return json({ ok: true }); // trampa para bots
  const tipo = TIPOS[d.tipo];
  const mail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const de = { nombre: String((d.remitente || {}).nombre || '').trim().replace(/\s+/g, ' ').slice(0, 120), email: String((d.remitente || {}).email || '').trim().slice(0, 160), telefono: String((d.remitente || {}).telefono || '').replace(/\D/g, '').slice(0, 15), edad: String((d.remitente || {}).edad ?? '').slice(0, 20) || null };
  const para = { nombre: String((d.destinatario || {}).nombre || '').trim().replace(/\s+/g, ' ').slice(0, 120), email: String((d.destinatario || {}).email || '').trim().slice(0, 160) };
  const nota = String(d.nota || '').trim().slice(0, 400);
  if (!tipo || de.nombre.length < 2 || !mail.test(de.email) || !mail.test(para.email) || para.email.toLowerCase() === de.email.toLowerCase()) return json({ ok: false, error: 'datos_invalidos' }, 400);
  const pdf = String(d.pdfBase64 || '').replace(/^data:application\/pdf;[^,]*,/, '');
  if (!pdf || !/^[A-Za-z0-9+/=]+$/.test(pdf) || pdf.length * 0.75 > MAX_PDF_BYTES) return json({ ok: false, error: 'pdf_invalido' }, 400);
  // Límite por IP
  const ip = request.headers.get('cf-connecting-ip') || 'x';
  const clave = new Request('https://cache.pulsoinversor.cl/compartir/' + encodeURIComponent(ip));
  const previo = await caches.default.match(clave);
  const usados = previo ? Number(await previo.text()) || 0 : 0;
  if (usados >= 5) return json({ ok: false, error: 'limite' }, 429);
  ctx.waitUntil(caches.default.put(clave, new Response(String(usados + 1), { headers: { 'cache-control': 'max-age=3600' } })));
  const archivo = String(d.archivo || 'simulacion-pulso-inversor.pdf').replace(/[^\w.\-]/g, '_').slice(0, 80);
  const lineas = Array.isArray(d.resumen) ? d.resumen.slice(0, 30).map((l) => String(l).slice(0, 200)) : [];
  const monto = Math.max(0, Math.min(Number(d.monto) || 0, 1e12));
  const sender = { name: 'Pulso Inversor', email: env.SENDER_EMAIL || DEFAULT_SENDER };
  const adjunto = [{ content: pdf, name: archivo }];
  await brevo(env, {
    sender, to: [{ email: para.email, name: para.nombre || undefined }],
    replyTo: { email: de.email, name: de.nombre },
    subject: `${de.nombre} te compartió una simulación de ${tipo} · Pulso Inversor`,
    htmlContent: correoCompartido({ tipo, de, para, nota, lineas }),
    attachment: adjunto,
    tags: ['simulacion-compartida', d.tipo],
  }, de.email);
  // Aviso al equipo (no bloquea la respuesta si falla)
  try {
    const personas = asesoresPara(de.edad);
    const equipo = (env.EQUIPO_EMAIL ? env.EQUIPO_EMAIL.split(',') : EQUIPO).map((s) => s.trim().toLowerCase()).filter(Boolean);
    const paraAsesores = personas.map((a) => a.email.toLowerCase());
    const copias = [...new Set(equipo)].filter((e) => !paraAsesores.includes(e));
    await brevo(env, {
      sender, to: personas.map((a) => ({ email: a.email, name: a.nombre })), cc: copias.length ? copias.map((e) => ({ email: e })) : undefined,
      replyTo: { email: para.email, name: para.nombre || para.email },
      subject: `Simulación compartida ${tipo} · ${de.nombre} → ${para.nombre || para.email}`,
      htmlContent: plantilla({
        preheader: `${de.nombre} compartió su simulación con ${para.nombre || para.email}.`,
        eyebrow: `Simulación compartida · ${tipo}`,
        titulo: `${esc(de.nombre)} compartió su simulación`,
        cuerpo: bloqueResumen([`Compartió: ${de.nombre} (${de.email}${de.telefono ? ', +56 ' + de.telefono : ''})`, `Con: ${para.nombre || '—'} (${para.email})`, `Simulador: ${tipo}`, `Monto simulado: ${monto ? clp(monto) : '—'}`].concat(nota ? [`Mensaje: ${nota}`] : []))
          + bloqueResumen(lineas) + P('El PDF que recibió va adjunto. Si respondes este correo, le escribes a quien la recibió.'),
        pie: 'Aviso interno de los simuladores de pulsoinversor.cl.',
      }),
      attachment: adjunto,
      tags: ['simulacion-compartida-equipo', d.tipo],
    }, de.email);
  } catch (e) { console.error('compartir aviso equipo', e); }
  return json({ ok: true });
}

async function enviarSimulacion(request, env) {
  const origin = request.headers.get('origin') || '';
  if (origin && !ORIGENES.includes(origin)) return json({ ok: false, error: 'origen_no_permitido' }, 403);
  if (!env.BREVO_API_KEY) return json({ ok: false, error: 'correo_no_configurado' }, 503);

  let d;
  try { d = await request.json(); } catch (e) { return json({ ok: false, error: 'json_invalido' }, 400); }
  if (d.website) return json({ ok: true }); // trampa para bots

  const tipo = TIPOS[d.tipo];
  const c = d.cliente || {};
  const nombre = String(c.nombre || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  const email = String(c.email || '').trim().slice(0, 160);
  const telefono = String(c.telefono || '').replace(/\D/g, '').slice(0, 15);
  const publicidad = c.publicidad === true;
  const consentimiento = String(c.consentimiento || '').slice(0, 40);
  const edad = String(c.edad ?? '').trim().slice(0, 20) || null;   // rango de edad; define el ejecutivo comercial (menos de 40 → Renato; 40 o más → Pamela)
  if (!tipo || nombre.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ ok: false, error: 'datos_invalidos' }, 400);

  const pdf = String(d.pdfBase64 || '').replace(/^data:application\/pdf;[^,]*,/, '');
  if (!pdf || !/^[A-Za-z0-9+/=]+$/.test(pdf) || pdf.length * 0.75 > MAX_PDF_BYTES) return json({ ok: false, error: 'pdf_invalido' }, 400);
  const archivo = String(d.archivo || 'simulacion-pulso-inversor.pdf').replace(/[^\w.\-]/g, '_').slice(0, 80);
  const lineas = Array.isArray(d.resumen) ? d.resumen.slice(0, 30).map((l) => String(l).slice(0, 200)) : [];
  // Datos solo para el equipo (p. ej. descuento de venta): no van en el correo del inversionista.
  const interno = Array.isArray(d.interno) ? d.interno.slice(0, 10).map((l) => String(l).slice(0, 200)) : [];
  const monto = Math.max(0, Math.min(Number(d.monto) || 0, 1e12));

  const personas = asesoresPara(edad);
  const sender = { name: 'Pulso Inversor', email: env.SENDER_EMAIL || DEFAULT_SENDER };
  const adjunto = [{ content: pdf, name: archivo }];
  const equipo = (env.EQUIPO_EMAIL ? env.EQUIPO_EMAIL.split(',') : EQUIPO).map((s) => s.trim().toLowerCase()).filter(Boolean);
  // Todos los ejecutivos comerciales reciben el PDF para prepararse; el asignado va en "Para" y el resto en copia.
  const todosAsesores = ASESORES.flatMap((g) => g.personas.map((a) => a.email.toLowerCase()));
  const paraAsesores = personas.map((a) => a.email.toLowerCase());
  const copias = [...new Set([...todosAsesores, ...equipo])].filter((e) => !paraAsesores.includes(e));

  // 0) Registro en la base (para el panel). Si falla, igual se envían los correos.
  const grupo = ASESORES.findIndex((g) => g.personas === personas);
  let id = null;
  if (env.DB) {
    try {
      const r = await env.DB.prepare('INSERT INTO simulaciones (creado, nombre, email, telefono, tipo, monto, grupo, asesor, publicidad, edad) VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id')
        .bind(new Date().toISOString(), nombre, email, telefono, tipo, Math.round(monto), grupo, personas.map((a) => a.nombre).join(' y '), publicidad ? 1 : 0, edad).first();
      id = r && r.id;
    } catch (e) { console.error('db insert', e); }
  }

  // 1) Correo al inversionista (responde directo a su ejecutivo comercial)
  await brevo(env, {
    sender, to: [{ email, name: nombre }],
    replyTo: { email: personas[0].email, name: personas[0].nombre },
    subject: `Tu simulación de ${tipo} · Pulso Inversor`,
    htmlContent: correoInversionista({ tipo, nombre, lineas, personas, conWhatsapp: !d.equipo && !!telefonoChile(telefono) && !!env.RESPONDIO_TOKEN }),
    attachment: adjunto,
    tags: ['simulacion', d.tipo],
  }, email);

  // 2) Aviso al ejecutivo comercial asignado, con copia a la dirección comercial
  await brevo(env, {
    sender,
    to: personas.map((a) => ({ email: a.email, name: a.nombre })),
    cc: copias.length ? copias.map((e) => ({ email: e })) : undefined,
    replyTo: { email, name: nombre },
    subject: `Nueva simulación ${tipo}${monto ? ' · ' + clp(monto) : ''} · ${nombre}`,
    htmlContent: correoEquipo({ tipo, nombre, email, telefono, monto, edad, lineas: lineas.concat(interno), personas, publicidad, consentimiento }),
    attachment: adjunto,
    tags: ['simulacion-equipo', d.tipo],
  }, email);

  // 3) Correo de seguimiento programado a las 48 horas (si falla, no afecta lo anterior)
  let seguimiento = 'no';
  try {
    seguimiento = await programarSeguimiento(env);
  } catch (e) { console.error('seguimiento', e); seguimiento = 'error: ' + String(e.message || e).slice(0, 150); }
  console.log('simulacion', d.tipo, id, 'seguimiento', seguimiento);
  if (env.DB && id) {
    const ok = !/^(error|sin_firma)/.test(seguimiento);
    await env.DB.prepare('UPDATE simulaciones SET seguimiento_estado = ?, seguimiento_para = ? WHERE id = ?')
      .bind(ok ? 'pendiente' : seguimiento, ok ? new Date(Date.now() + (esPrueba(email) ? 3 * 60e3 : HORAS_SEGUIMIENTO * 3600e3)).toISOString() : null, id).run().catch((e) => console.error('db seg', e));
  }

  // 4) WhatsApp (respond.io): Lorenzo le escribe al inversionista con la plantilla aprobada y lo deja en respond.io
  //    con rango de edad, estrategia y monto. No se envía desde los simuladores asistidos del equipo.
  if (!d.equipo) {
    const wa = await whatsappSimulacion(env, { nombre, email, telefono, edad, tipo, monto, asesor: personas.map((a) => a.nombre).join(' y ') });
    console.log('whatsapp simulacion', id, JSON.stringify(wa));
    if (env.DB && id) await env.DB.prepare('UPDATE simulaciones SET whatsapp = ? WHERE id = ?').bind(wa.ok ? 'enviado ' + new Date().toISOString() : (wa.omitido ? 'omitido: ' + wa.omitido : 'error: ' + (wa.error || '')).slice(0, 200), id).run().catch(() => {});
  }

  // 5) CRM (Brevo): negocio en el embudo de Pulso Inversor ("Nuevo lead"), salvo pruebas y simuladores del equipo.
  if (!d.equipo && !esPrueba(email)) {
    const neg = await avanzarNegocio(env, { email }, 'Nuevo lead', { nombre, estrategia: tipo, monto });
    if (neg && neg.ok === false) console.error('crm simulacion', neg.error);
  }

  // 5b) Brevo: lista "Sitio · Dejaron sus datos en los simuladores" (saca al contacto de las secuencias de campañas).
  if (!d.equipo && !esPrueba(email)) {
    const ms = await marcarSitio(env, { email, nombre, estrategia: tipo, monto });
    if (ms && ms.ok === false) console.error('brevo sitio simulacion', ms.error);
  }

  // 6) Meta (API de conversiones): el mismo SubmitApplication que envió el navegador, con el mismo ID para no duplicarlo.
  //    Llega aunque la persona tenga bloqueador de anuncios. No se envía en pruebas ni desde los simuladores del equipo.
  const metaId = String(d.metaEventId || '').slice(0, 80);
  if (metaId && !esPrueba(email)) {
    await eventoMeta(env, {
      nombreEvento: 'SubmitApplication', eventoId: metaId, web: datosWeb(request, d.pageUrl),
      persona: { email, telefono, nombre }, datos: monto ? { value: monto, currency: 'CLP', content_name: tipo } : { content_name: tipo },
    });
  }

  return json({ ok: true, asesor: personas.map((a) => a.nombre).join(' y ') });
}

// Lead del formulario de acceso a los simuladores, también desde el servidor (mismo ID que el del navegador).
async function metaLead(request, env) {
  const origin = request.headers.get('origin') || '';
  if (origin && !ORIGENES.includes(origin)) return json({ ok: false }, 403);
  let d; try { d = await request.json(); } catch (e) { return json({ ok: false }, 400); }
  const email = String(d.email || '').trim().slice(0, 160);
  const eventoId = String(d.eventId || '').slice(0, 80);
  if (d.website || !eventoId || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || esPrueba(email)) return json({ ok: true });
  const ms = await marcarSitio(env, { email, nombre: String(d.nombre || '').slice(0, 120) });
  if (ms && ms.ok === false) console.error('brevo sitio lead', ms.error);
  await eventoMeta(env, {
    nombreEvento: 'Lead', eventoId, web: datosWeb(request, d.pageUrl),
    persona: { email, telefono: String(d.telefono || '').replace(/\D/g, '').slice(0, 15), nombre: String(d.nombre || '').slice(0, 120) },
    datos: { content_name: 'Desbloqueó simuladores' },
  });
  return json({ ok: true });
}

// UF del día para los simuladores. Prueba varias fuentes (mindicador.cl a veces no responde) y guarda 1 hora en caché.
async function ufDelDia(request, ctx) {
  const cache = caches.default, clave = new Request('https://cache.pulsoinversor.cl/api/uf');
  const enCache = await cache.match(clave);
  if (enCache) return enCache;
  const fuentes = [
    ['findic.cl', 'https://findic.cl/api/uf', (d) => d && d.serie && d.serie[0] && [d.serie[0].valor, d.serie[0].fecha]],
    ['mindicador.cl', 'https://mindicador.cl/api/uf', (d) => d && d.serie && d.serie[0] && [d.serie[0].valor, d.serie[0].fecha]],
    ['boostr.cl', 'https://api.boostr.cl/economy/indicator/uf.json', (d) => d && d.data && [d.data.value, d.data.date]],
  ];
  for (const [fuente, u, leer] of fuentes) {
    try {
      const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0 (PulsoInversor)' }, signal: AbortSignal.timeout(4000) });
      if (!r.ok) continue;
      const par = leer(await r.json());
      const valor = par && Number(par[0]);
      if (valor > 20000 && valor < 100000) {
        const res = new Response(JSON.stringify({ ok: true, valor, fecha: String(par[1] || '').slice(0, 10), fuente }), {
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=3600', 'access-control-allow-origin': '*' } });
        ctx.waitUntil(cache.put(clave, res.clone()));
        return res;
      }
    } catch (e) { /* siguiente fuente */ }
  }
  return json({ ok: false }, 502);
}

const CIRCULAR = 'simuladorcircular.pulsoinversor.cl';
// Sin buscadores, pero sí las redes sociales y mensajería, para que el enlace compartido muestre su vista previa (imagen y título).
// La página igual lleva x-robots-tag noindex, así que no aparece en Google.
const ROBOTS_SOLO_REDES = ['LinkedInBot', 'facebookexternalhit', 'Facebot', 'Twitterbot', 'WhatsApp', 'Slackbot', 'TelegramBot']
  .map((b) => `User-agent: ${b}\nAllow: /\n`).join('\n') + '\nUser-agent: *\nDisallow: /\n';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Landing y simulador de Inversión Inmobiliaria Circular (etapa de prueba): solo en simuladorcircular.pulsoinversor.cl.
    // / = la landing; /assets, /api y el manifiesto siguen su curso; cualquier otra ruta va al sitio en www. No indexada.
    if (url.hostname === CIRCULAR) {
      if (url.pathname === '/robots.txt') return new Response(ROBOTS_SOLO_REDES, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      if (url.pathname === '/' || /^\/inversion-circular(\.html)?\/?$/.test(url.pathname)) {
        if (url.pathname !== '/') return Response.redirect('https://' + CIRCULAR + '/' + url.search, 301);
        let r = await env.ASSETS.fetch(new Request(new URL('/inversion-circular', url)));
        r = new HTMLRewriter()
          .on('link[rel="canonical"]', { element: (e) => e.setAttribute('href', 'https://' + CIRCULAR + '/') })
          .on('meta[property="og:url"]', { element: (e) => e.setAttribute('content', 'https://' + CIRCULAR + '/') })
          .transform(r);
        return new Response(r.body, { status: r.status, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex, nofollow', 'cache-control': 'no-cache' } });
      }
      if (!/^\/(assets\/|api\/|manifest\.webmanifest$|sw\.js$)/.test(url.pathname)) return Response.redirect('https://www.pulsoinversor.cl' + url.pathname + url.search, 301);
    }
    // Presentación comercial: solo en presentacion.pulsoinversor.cl (no enlazada ni indexada). En los otros dominios no existe.
    if (url.hostname === 'presentacion.pulsoinversor.cl') {
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      // / = la presentación; /simuladores = los tres simuladores sin pedir clave ni datos (la vista del equipo).
      // /assets y /api siguen su curso normal; cualquier otra ruta va al sitio en www.
      const pagina = url.pathname === '/' ? '/presentacion/' : /^\/simuladores\/?$/.test(url.pathname) ? '/simuladores-equipo' : null;
      if (pagina) {
        let r = await env.ASSETS.fetch(new Request(new URL(pagina, url)));
        // En los simuladores de la presentación no va el menú del sitio (ni barra inferior, pie ni chat): solo el logo, que vuelve a la presentación.
        if (pagina === '/simuladores-equipo') r = new HTMLRewriter()
          .on('head', { element: (e) => e.append('<style>.header nav,.header .nav-actions,.header .mobile-toggle,.tabbar,.footer{display:none!important}</style>', { html: true }) })
          .on('script[src*="lorenzo.js"]', { element: (e) => e.remove() })
          .transform(r);
        return new Response(r.body, { status: r.status, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex, nofollow', 'cache-control': 'no-cache' } });
      }
      if (!/^\/(assets\/|api\/|manifest\.webmanifest$)/.test(url.pathname)) return Response.redirect('https://www.pulsoinversor.cl' + url.pathname + url.search, 301);
    }
    // Portafolio mensual de proyectos: solo en portafolio.pulsoinversor.cl. Independiente del sitio: no enlazado, no indexado,
    // sin redirecciones a www. Archivos en /portafolio (index.html + img/). En los otros dominios no existe.
    // presentacion-portafolio.pulsoinversor.cl: la misma presentación, libre, sin la ventana de consentimiento
    // (se quita el bloque <!--CONSENTIMIENTO--> al servir). Mismas fotos, fichas y tasaciones.
    if (url.hostname === 'portafolio.pulsoinversor.cl' || url.hostname === 'presentacion-portafolio.pulsoinversor.cl') {
      const libre = url.hostname === 'presentacion-portafolio.pulsoinversor.cl';
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      const cab = { 'x-robots-tag': 'noindex, nofollow' };
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const r = await env.ASSETS.fetch(new Request(new URL('/portafolio/', url)));
        // El mes (descripción, vistas previas y portada) se pone al servir, según la hora de Chile.
        const mes = new Intl.DateTimeFormat('es-CL', { month: 'long', year: 'numeric', timeZone: 'America/Santiago' }).format(new Date()).replace(' de ', ' ');
        const mesTxt = mes.charAt(0).toUpperCase() + mes.slice(1);
        let html = (await r.text()).replace(/\{\{MES\}\}/g, mesTxt);
        if (libre) html = html.replace(/<!--CONSENTIMIENTO-->[\s\S]*?<!--\/CONSENTIMIENTO-->\n?/, '');
        return new Response(html, { status: r.status, headers: { ...cab, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
      }
      if (/^\/img\/([a-z0-9-]+\/)?[a-z0-9-]+\.(jpg|webp)$/.test(url.pathname)) {
        const r = await env.ASSETS.fetch(new Request(new URL('/portafolio' + url.pathname, url)));
        const h = new Headers(r.headers); h.set('x-robots-tag', cab['x-robots-tag']); h.set('cache-control', 'public, max-age=86400');
        return new Response(r.body, { status: r.status, headers: h });
      }
      // Fichas y tasaciones se ven dentro de la interfaz web (ficha.html): /fichas/<propiedad> y /tasaciones/<propiedad>.
      if (/^\/(fichas|tasaciones)\/[a-z0-9-]+$/.test(url.pathname)) {
        const r = await env.ASSETS.fetch(new Request(new URL('/portafolio/ficha', url)));
        return new Response(r.body, { status: r.status, headers: { ...cab, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
      }
      if (url.pathname === '/api/consentimiento' && !libre) return consentimientoPortafolio(request, env, url, ctx);
      // Tasaciones y fichas que viven en Drive: se traen desde Drive y se muestran bajo esta dirección (ver portafolio-docs.js).
      if (url.pathname === '/api/tasacion') return subirTasacion(request, env, url);
      const doc = url.pathname.match(/^\/((?:tasaciones|fichas)\/([a-z0-9-]+))\.pdf$/);
      if (doc && doc[1].startsWith('tasaciones/')) { const kv = await tasacionKV(env, doc[2], cab); if (kv) return kv; }
      if (doc && DOCS[doc[1]]) return docDrive(DOCS[doc[1]], doc[1], cab, ctx);
      // Fichas en PDF de las propiedades (se abren en el navegador).
      if (/^\/fichas\/[a-z0-9-]+\.pdf$/.test(url.pathname)) {
        const r = await env.ASSETS.fetch(new Request(new URL('/portafolio' + url.pathname, url)));
        const h = new Headers(r.headers); h.set('x-robots-tag', cab['x-robots-tag']); h.set('content-type', 'application/pdf'); h.set('cache-control', 'no-cache');
        return new Response(r.body, { status: r.status, headers: h });
      }
      return new Response('No encontrado', { status: 404, headers: { ...cab, 'content-type': 'text/plain; charset=utf-8' } });
    }
    // Kit de marca (Pulso Inversor y Pulso Propiedades): solo en kitdemarca.pulsoinversor.cl, abierto con el enlace, no indexado
    // ni enlazado desde el sitio. Archivos en /kitdemarca (index.html + logos, elementos, fondos, ilustraciones, imagenes-ia).
    if (url.hostname === 'kitdemarca.pulsoinversor.cl') {
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      const cab = { 'x-robots-tag': 'noindex, nofollow' };
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const r = await env.ASSETS.fetch(new Request(new URL('/kitdemarca/', url)));
        return new Response(r.body, { status: r.status, headers: { ...cab, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
      }
      if (/^\/(logos|elementos|fondos|ilustraciones|imagenes-ia)\/([a-z0-9-]+\/)?[a-z0-9-]+\.(png|svg|webp)$/.test(url.pathname)) {
        const r = await env.ASSETS.fetch(new Request(new URL('/kitdemarca' + url.pathname, url)));
        const h = new Headers(r.headers); h.set('x-robots-tag', cab['x-robots-tag']); h.set('cache-control', 'public, max-age=86400');
        return new Response(r.body, { status: r.status, headers: h });
      }
      return new Response('No encontrado', { status: 404, headers: { ...cab, 'content-type': 'text/plain; charset=utf-8' } });
    }
    // Presentación "Garantía Hipotecaria": solo en garantia.pulsoinversor.cl, sin clave (abierta con el enlace), no indexada
    // ni enlazada desde el sitio. Fuente fuera del repo (~/Documents/PulsoInversor-privado). En los otros dominios no existe.
    // Panel de marketing (Meta → respond.io → asesor → reunión): mkt.pulsoinversor.cl, abierto sin clave (pedido de la
    // usuaria 2026-12-11), no indexado. Solo lectura: sin formularios ni botón de actualizar.
    // Programa Brokers (brokers y asesores financieros): brokers.pulsoinversor.cl, landing brokers/index.html + POST /api/brokers.
    // socios.pulsoinversor.cl (primer nombre, 14-dic) redirige a brokers.
    if (url.hostname === DOMINIO_ANTIGUO) return Response.redirect('https://' + DOMINIO_BROKERS + '/' + url.search, 301);
    if (url.hostname === DOMINIO_BROKERS || url.hostname === DOMINIO_ASESORES) {
      const carpeta = url.hostname === DOMINIO_ASESORES ? '/programa-asesores/' : '/brokers/'; // asesores.: versión 23-dic-2026 con mensaje de protección de datos
      if (url.pathname === '/api/brokers') return postularBroker(request, env, ctx);
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      if (url.pathname.startsWith('/assets/')) return env.ASSETS.fetch(request);
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const r = await env.ASSETS.fetch(new Request(new URL(carpeta, url)));
        return new Response(r.body, { status: r.status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
      }
      return Response.redirect('https://' + url.hostname + '/', 302);
    }
    if (/^\/(brokers|socios|programa-asesores)(\/|$)/.test(url.pathname)) {
      const r = await env.ASSETS.fetch(new Request(new URL('/404', url)));
      return new Response(r.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' } });
    }
    // Pulso Flex (21-dic-2026): landing para la campaña de WhatsApp a clientes actuales. flex/index.html, sin formulario
    // (el botón abre WhatsApp). No indexada.
    if (url.hostname === 'flex.pulsoinversor.cl') {
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      if (url.pathname.startsWith('/assets/')) return env.ASSETS.fetch(request);
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const r = await env.ASSETS.fetch(new Request(new URL('/flex/', url)));
        return new Response(r.body, { status: r.status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-robots-tag': 'noindex' } });
      }
      return Response.redirect('https://flex.pulsoinversor.cl/' + url.search, 302);
    }
    if (/^\/flex(\/|$)/.test(url.pathname)) {
      const r = await env.ASSETS.fetch(new Request(new URL('/404', url)));
      return new Response(r.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' } });
    }
    if (url.hostname === 'mkt.pulsoinversor.cl') {
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      if (url.pathname === '/' && request.method === 'GET') {
        const { paginaMarketingPublica } = await import('./asesores.js');
        return paginaMarketingPublica(env, url);
      }
      return new Response('No encontrado', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'x-robots-tag': 'noindex' } });
    }
    if (url.hostname === 'garantia.pulsoinversor.cl') {
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      const cab = { 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' };
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const r = await env.ASSETS.fetch(new Request(new URL('/garantia/', url)));
        return new Response(r.body, { status: r.status, headers: { ...cab, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
      }
      // Tasaciones: se sirven desde este mismo dominio, nunca enlazando a Drive.
      const tas = url.pathname.match(/^\/(tasaciones\/([a-z0-9-]+))\.pdf$/);
      if (tas) { const kv = await tasacionKV(env, tas[2], cab); if (kv) return kv; }
      if (tas && DOCS_GARANTIA[tas[1]]) return docDrive(DOCS_GARANTIA[tas[1]], tas[1], cab, ctx);
      return new Response('No encontrado', { status: 404, headers: { ...cab, 'content-type': 'text/plain; charset=utf-8' } });
    }
    if (/^\/kitdemarca(\/|$)/.test(url.pathname)) {
      const r = await env.ASSETS.fetch(new Request(new URL('/404', url)));
      return new Response(r.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' } });
    }
    if (/^\/garantia(\/|$)/.test(url.pathname)) {
      const r = await env.ASSETS.fetch(new Request(new URL('/404', url)));
      return new Response(r.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' } });
    }
    if (/^\/portafolio(\/|$)/.test(url.pathname)) {
      const r = await env.ASSETS.fetch(new Request(new URL('/404', url)));
      return new Response(r.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' } });
    }
    if (/^\/presentacion(\/|$)/.test(url.pathname)) {
      const r = await env.ASSETS.fetch(new Request(new URL('/404', url)));
      return new Response(r.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' } });
    }
    // El sitio vive en www.pulsoinversor.cl. pulsoinversor.cl redirige siempre; 1.pulsoinversor.cl redirige las páginas
    // pero sigue atendiendo /api, /seguimiento y /panel (webhooks de Brevo y enlaces de correos ya enviados).
    const interno = /^\/(api|seguimiento|panel)(\/|$)/.test(url.pathname);
    // Inversión Circular (etapa de prueba): vive en simuladorcircular.pulsoinversor.cl; el enlace antiguo de 1. redirige allá
    // y en www no existe.
    const enStage = /^\/inversion-circular(\.html)?\/?$/.test(url.pathname);
    if (enStage && url.hostname === '1.pulsoinversor.cl') return Response.redirect('https://' + CIRCULAR + '/' + url.search, 301);
    if (enStage) {
      const r = await env.ASSETS.fetch(new Request(new URL('/404', url)));
      return new Response(r.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' } });
    }
    if (url.hostname === 'pulsoinversor.cl' || (url.hostname === '1.pulsoinversor.cl' && !interno && request.method === 'GET')) {
      return Response.redirect('https://www.pulsoinversor.cl' + url.pathname + url.search, 301);
    }
    // Una sola dirección por página (SEO): /nosotros.html → /nosotros y /index.html → / con 301.
    const html = url.pathname.match(/^\/(?:([a-z0-9-]+)\.html|index)$/);
    if (html && request.method === 'GET' && !/^\/simuladores-equipo/.test(url.pathname)) {
      const limpio = html[1] && html[1] !== 'index' ? '/' + html[1] : '/';
      return Response.redirect(url.origin + limpio + url.search, 301);
    }
    // Direcciones del sitio anterior (WordPress) que Google aún rastrea y daban 404 en Search Console (24-dic-2026): 301 a su equivalente.
    const ANTIGUAS = {
      'home': '/', 'test-2': '/', 'online-banking': '/', 'agenda-reunion': '/',
      'soluciones-financieras': '/inversiones', 'services': '/inversiones', 'services-inner': '/inversiones',
      'simulador-de-inversiones': '/simuladores', 'modelo-igr': '/inversiones', 'about-the-team': '/nosotros',
    };
    const antigua = request.method === 'GET' && ANTIGUAS[url.pathname.replace(/^\/+|\/+$/g, '').toLowerCase()];
    if (antigua) return Response.redirect('https://www.pulsoinversor.cl' + antigua, 301);
    if (url.pathname === '/api/uf') return ufDelDia(request, ctx);
    if (url.pathname === '/api/respondio-webhook') return recibirRespondio(request, env, url);
    if (url.pathname === '/api/brevo-consentimiento') return webhookBrevoConsentimiento(request, env, url);
    if (/^\/c\/[snhp]\//.test(url.pathname)) return rutaConsentimiento(request, env, url, ctx);
    if (url.pathname === '/api/precarga') return precarga(env, url);
    if (url.pathname === '/api/ref-wa') return guardarRefWa(request, env);
    // Comentarios de Facebook e Instagram: webhook de la app de Meta (worker/comentarios.js).
    if (url.pathname === '/api/meta-comentarios') return webhookComentarios(request, env, ctx);
    if (url.pathname === '/api/meta-lead') {
      if (request.method !== 'POST') return json({ ok: false, error: 'metodo_no_permitido' }, 405);
      try { return await metaLead(request, env); } catch (e) { console.error('meta-lead', e); return json({ ok: false }, 500); }
    }
    if (url.pathname === '/api/compartir-simulacion') {
      if (request.method !== 'POST') return json({ ok: false, error: 'metodo_no_permitido' }, 405);
      try { return await compartirSimulacion(request, env, ctx); }
      catch (e) { console.error('compartir', e); return json({ ok: false, error: 'envio_fallido' }, 502); }
    }
    if (url.pathname === '/api/enviar-simulacion') {
      if (request.method !== 'POST') return json({ ok: false, error: 'metodo_no_permitido' }, 405);
      try { return await enviarSimulacion(request, env); }
      catch (e) { console.error(e); return json({ ok: false, error: 'envio_fallido' }, 502); }
    }
    // Los simuladores asistidos solo se ven en /panel/simuladores, con la clave del equipo.
    if (/^\/simuladores-equipo(\.html)?\/?$/.test(url.pathname)) return new Response('No encontrado', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    if (url.pathname.startsWith('/api/brevo-reuniones/')) return recibirReunion(request, env, url);
    if (url.pathname === '/panel' || url.pathname.startsWith('/panel/')) return rutaPanel(request, env, url);
    if (url.pathname === '/asesores' || url.pathname.startsWith('/asesores/')) {
      try { return await rutaAsesores(request, env, url); }
      catch (e) { console.error('asesores', e); return new Response('No pudimos cargar el portal. Intenta de nuevo en un momento.', { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' } }); }
    }
    // Noticias y blog: la lista y cada noticia se arman con lo publicado desde el portal (worker/noticias.js).
    if (/^\/noticia-plantilla(\.html)?\/?$/.test(url.pathname)) {
      const r = await env.ASSETS.fetch(new Request(new URL('/404', url)));
      return new Response(r.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' } });
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      const mMedio = url.pathname.match(/^\/noticias\/medios\/(\d+)$/);
      const mNoticia = url.pathname.match(/^\/noticias\/([a-z0-9-]{1,120})\/?$/);
      try {
        if (url.pathname === '/sitemap.xml') return await sitemapConNoticias(env, url);
        if (url.pathname === '/noticias' || url.pathname === '/noticias/') return await paginaNoticias(request, env, url);
        if (mMedio) return await medioNoticia(request, env, url, ctx, parseInt(mMedio[1], 10));
        if (mNoticia) return await paginaNoticia(request, env, url, mNoticia[1]);
      } catch (e) {
        console.error('noticias', e);
        if (url.pathname !== '/sitemap.xml') return new Response('No pudimos cargar las noticias. Intenta de nuevo en un momento.', { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
    }
    if (url.pathname.startsWith('/seguimiento/')) {
      try { const r = await rutaSeguimiento(request, env, url); if (r) return r; }
      catch (e) { console.error(e); return new Response('No pudimos procesar tu solicitud. Escríbenos por WhatsApp al +56 9 5879 2038.', { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' } }); }
    }
    return env.ASSETS.fetch(request);
  },
  // Cron cada minuto: recordatorios de reuniones (24 h, 1 h y 1 minuto antes).
  async scheduled(event, env, ctx) {
    ctx.waitUntil(procesarRecordatorios(env).then((r) => { if (r.enviados) console.log('recordatorios', JSON.stringify(r)); }).catch((e) => console.error('recordatorios', e)));
    // Informe semanal: lunes 10:00 (Chile), una vez por semana.
    // CRM de Brevo → Meta (Invirtió y reuniones realizadas a mano), cada 30 minutos.
    ctx.waitUntil(conversionesCrm(env).then((r) => { if (r && (r.enviados || r.error)) console.log('conversiones crm', JSON.stringify(r)); }).catch((e) => console.error('conversiones crm', e)));
    ctx.waitUntil(informeSemanal(env).then((r) => { if (r) console.log('informe', JSON.stringify(r)); }).catch((e) => console.error('informe', e)));
    // Cartera de propiedades (Excel en Drive): recordatorio el primer día hábil del mes y aviso de propiedades nuevas cada hora.
    ctx.waitUntil(cartera(env).then((r) => { if (r) console.log('cartera', JSON.stringify(r)); }).catch((e) => console.error('cartera', e)));
    // Panel de marketing: respond.io cada 5 minutos y Meta (Windsor) una vez por hora (worker/marketing.js).
    ctx.waitUntil(sincronizarMarketing(env).then((r) => { if (r) console.log('marketing', JSON.stringify(r)); }).catch((e) => console.error('marketing', e)));
    ctx.waitUntil(actualizarFuentes(env).then((r) => { if (r) console.log('marketing fuentes', JSON.stringify(r)); }).catch((e) => console.error('marketing fuentes', e)));
    // Formularios de Meta: reintenta las respuestas que fallaron (cada 5 minutos).
    // Leads sin atender: si Renato o Pamela no responden en 15 minutos de horario, pasan a Jessica (worker/rescate.js).
    // Rescate de 15 min apagado el 30-dic-2026: lo reemplaza la rotación de 20 min del workflow de respond.io.
    if (false) ctx.waitUntil(rescatarLeads(env).then((r) => { if (r) console.log('rescate', JSON.stringify(r)); }).catch((e) => console.error('rescate', e)));
    // Informe semanal en PDF (worker/semanal.js): lunes 09:00 Chile, general + uno por ejecutivo comercial.
    ctx.waitUntil(cronSemanal(env).then((r) => { if (r && r.length) console.log('semanal', JSON.stringify(r)); }).catch((e) => console.error('semanal', e.message)));
    // Secuencia de correos de la campaña de la base (worker/secuencia.js): cada minuto envía los pasos que vencieron.
    ctx.waitUntil(procesarSecuencia(env).then((r) => { if (r) console.log('secuencia', JSON.stringify(r)); }).catch((e) => console.error('secuencia', e)));
    if (new Date().getUTCMinutes() % 5 === 3) ctx.waitUntil(buscarNuevosFormularios(env).catch((e) => { console.error('formularios nuevos', e.message); return null; }).then((n) => { if (n) console.log('formularios', JSON.stringify(n)); return reintentarFormularios(env); }).then((r) => { if (r) console.log('formularios', JSON.stringify(r)); }).catch((e) => console.error('formularios', e)));
  },
};


