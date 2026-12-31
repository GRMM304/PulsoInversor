// Pulso Inversor · Portal de ejecutivos comerciales (/asesores)
// Cada ejecutivo comercial entra con su correo corporativo (enlace de acceso por correo, sin contraseña) y ve:
//   · Inicio: sus métricas (leads, reuniones, asistencia, inversiones, satisfacción) y lo que tiene pendiente.
//   · Reuniones: su enlace de agenda para copiar, próximas reuniones, las que debe confirmar y el historial.
//   · Leads: las simulaciones que le corresponden y el botón "Invirtió".
//   · Recursos: presentación, simuladores, páginas para compartir, mensajes listos y lo que vaya sumando el equipo.
// Los administradores (EQUIPO_PORTAL con rol 'admin') ven a todo el equipo, pueden agregar o quitar recursos, publican las noticias del sitio (worker/noticias.js)
// y revisan los comentarios de Facebook e Instagram con su respuesta automática (worker/comentarios.js).

import { rutaConsentimientoAdmin, vistaConsentimientos, vistaAltaIntencion, vistaListaPdf, LISTAS_PDF, codigosListaPdf } from './consentimiento.js';
import { vistaNoticiasAdmin, rutaNoticiasAdmin } from './noticias.js';
import { vistaComentarios, rutaComentariosAdmin } from './comentarios.js';
import { vistaBrokers, csvBrokers } from './brokers.js';
import { registrarUso, pdfVistaPrevia } from './semanal.js';
import { notasDe, celdaNotas, guardarNota, etapaDe, sinMovimiento, resumenEtapas, attrFila } from './notas.js';
import { listaFormularios, diagnostico as diagnosticoFormularios, activarLeadgen, importarHistorico, estadoTxt, PLANTILLA_ASESOR, marcarLlamado } from './formularios.js';
import { informeAsesor, resumenInicio, PERIODOS_INFORME, vistaMarketing, vistaChatsPortal, sincronizarMarketing, listaPresenciales, bloquePresenciales, guardarPresencial, estadoPresencial } from './marketing.js';
import { ASESORES, AGENDA_BREVO, RESENAS_GOOGLE, asesorDeReunion, esPrueba, SITIO, DEFAULT_SENDER, P, esc, clp, brevo, boton, plantilla } from './comun.js';

// Quiénes entran (perfiles definidos por la usuaria el 2026-12-11):
// - Administradora general (Erika, general: true): ve todo y puede "ver como" cualquier persona del portal.
// - Administradores: ven todos los datos y gestionan (confirmar reuniones, inversiones, recursos).
// - Marketing (rol 'admin' + perfil 'marketing'): ven todos los datos, presupuesto y estadísticas y publican noticias;
//   no modifican registros de venta ni recursos.
// - Asesores: solo sus propios leads, chats, reuniones y recursos.
const ADMINS = [
  { email: 'eorrego@grupomm.cl', nombre: 'Erika', general: true },
  { email: 'jortega@grupomm.cl', nombre: 'Jorge Ortega', general: true, titulo: 'Administrador general' }, // pedido de la usuaria 17-dic-2026: ve lo mismo que Erika
  { email: 'ibarboza@grupomm.cl', nombre: 'Iván Barboza' },
  { email: 'frojas@grupomm.cl', nombre: 'Felipe Rojas' },
  { email: 'carlos@startlabweb.com', nombre: 'Carlos' },
  { email: 'ebarria@grupomm.cl', nombre: 'Eric Barría', general: true, titulo: 'Administrador general' }, // pedido de la usuaria 23-dic-2026: ve lo mismo que Erika
  { email: 'gsanhueza@potenc-ia.cl', nombre: 'G. Sanhueza' }, // agregado a pedido de la usuaria 2026-12-14
];
// Personas de Grupo MM que venden Pulso Inversor sin tramo de edad asignado (todavía sin leads ni agenda propia).
const MARKETING = [
  { email: 'pcarrasco@grupomm.cl', nombre: 'Paloma Carrasco', perfil: 'marketing' },
];
const VENDEDORES = [
  { email: 'jvalenzuela@grupomm.cl', nombre: 'Jessica Valenzuela', cargo: 'Ejecutiva comercial', grupo: 3 }, // turno tarde, fines de semana y festivos
  { email: 'fjana@grupomm.cl', nombre: 'Felipe Jaña', cargo: 'Ejecutivo comercial' }, // agregado a pedido de la usuaria 29-dic-2026; recibe avisos de alta intención (sin tramo de edad)
];
export const EQUIPO_PORTAL = [
  // Renato y Pamela con acceso desde 2026-12-11 (correos confirmados por la usuaria).
  ...[0, 1].map((g) => ({ ...ASESORES[g].personas[0], grupo: g, rol: 'asesor', acceso: true })),
  ...VENDEDORES.map((v) => ({ ...v, rol: 'asesor', acceso: true })),
  ...ADMINS.map((a) => ({ ...a, rol: 'admin', acceso: true })),
  ...MARKETING.map((a) => ({ ...a, rol: 'admin', acceso: true })),
];
// Quién puede modificar registros de venta y recursos (administradores, no marketing).
const gestiona = (yo) => yo.rol === 'admin' && yo.perfil !== 'marketing';
const PERFIL_TXT = (p) => (p.general ? (p.titulo || 'Administradora general') : p.perfil === 'marketing' ? 'Marketing' : p.rol === 'admin' ? 'Administrador' : 'Asesor');
const persona = (email) => EQUIPO_PORTAL.find((p) => p.acceso && p.email === String(email || '').trim().toLowerCase()) || null;
const ASESORES_PORTAL = EQUIPO_PORTAL.filter((p) => p.rol === 'asesor');

const PRESENTACION = 'https://presentacion.pulsoinversor.cl/';
const BANDEJA_WHATSAPP = 'https://app.respond.io/';

/* ---------- Sesión ---------- */
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function hmac(env, txt) {
  const k = await crypto.subtle.importKey('raw', enc.encode('asesores|' + env.FIRMA_SEGUIMIENTO), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', k, enc.encode(txt)));
}
async function sellar(env, tipo, email, msVigencia) {
  const c = [tipo, email, Date.now() + msVigencia].join('~');
  return c + '~' + await hmac(env, c);
}
async function abrir(env, token, tipo) {
  const p = String(token || '').split('~');
  if (p.length !== 4 || p[0] !== tipo || !env.FIRMA_SEGUIMIENTO) return null;
  if (Date.now() > Number(p[2])) return null;
  if (p[3] !== await hmac(env, p.slice(0, 3).join('~'))) return null;
  return persona(p[1]);
}
export async function sesionAsesor(request, env) {
  const c = (request.headers.get('cookie') || '').match(/(?:^|;\s*)asesor_ses=([^;]+)/);
  return c ? abrir(env, decodeURIComponent(c[1]), 'ses') : null;
}

/* ---------- Utilidades ---------- */
const TZ = 'America/Santiago';
const fFecha = (iso) => (iso ? new Date(iso).toLocaleDateString('es-CL', { timeZone: TZ, day: '2-digit', month: '2-digit', year: '2-digit' }) : '');
const fHora = (iso) => (iso ? new Date(iso).toLocaleTimeString('es-CL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }) : '');
const fLarga = (iso) => (iso ? new Date(iso).toLocaleString('es-CL', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '');
const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');
const html = (cuerpo, status = 200, extra = {}) => new Response(cuerpo, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', ...extra } });
const ir = (location, extra = {}) => new Response(null, { status: 303, headers: { location, ...extra } });
const asesorDe = (r) => { const x = asesorDeReunion(r.asesor); return x ? x.asesor.nombre : ''; };
const genero = (p) => (p && /^(asesora|ejecutiva)/i.test(p.cargo || '') ? 'a' : 'o');

/* ---------- Estilos y marco ---------- */
const CSS = `:root{--v:#0E2C28;--v2:#1E5746;--l:#C7D95D;--t:#1F2523;--g:#4E5A56;--f:#F3F5F2;--b:#E3E8E1}
*{box-sizing:border-box}body{margin:0;background:var(--f);font-family:Inter,Helvetica,Arial,sans-serif;color:var(--t);font-size:15px;line-height:1.5}
a{color:var(--v2)}header{background:var(--v);color:#fff}header .in{max-width:1200px;margin:auto;padding:14px 16px;display:flex;align-items:center;gap:14px;flex-wrap:wrap}
header .marca{font-weight:800;font-size:17px;letter-spacing:-.01em}header .marca span{color:var(--l)}header .yo{margin-left:auto;font-size:13px;opacity:.85}header .yo a{color:#fff}
nav{background:#fff;border-bottom:1px solid var(--b)}nav .in{max-width:1200px;margin:auto;padding:0 10px;display:flex;gap:2px;overflow-x:auto}
nav a{padding:13px 14px;text-decoration:none;color:var(--g);font-weight:700;white-space:nowrap;border-bottom:3px solid transparent}nav a.on{color:var(--v);border-color:var(--l)}
main{max-width:1200px;margin:auto;padding:20px 16px 60px}h1{font-size:24px;margin:0 0 4px;color:var(--v);letter-spacing:-.02em}h2{font-size:18px;margin:28px 0 10px;color:var(--v)}
.sub{color:var(--g);margin:0 0 16px}.barra{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 16px}
.chip{display:inline-block;padding:7px 13px;border-radius:999px;border:1px solid var(--b);background:#fff;color:var(--v);font-weight:700;font-size:13px;text-decoration:none}.chip.on{background:var(--v);color:#fff;border-color:var(--v)}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:12px}.kpi{background:#fff;border:1px solid var(--b);border-radius:16px;padding:14px 16px}
.kpi b{display:block;font-size:26px;color:var(--v);letter-spacing:-.02em;line-height:1.2}.kpi span{font-size:13px;color:var(--g)}.kpi small{display:block;font-size:12px;color:var(--v2);font-weight:700;margin-top:2px}
.card{background:#fff;border:1px solid var(--b);border-radius:16px;padding:16px 18px}.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px}
.tabla{overflow-x:auto;background:#fff;border:1px solid var(--b);border-radius:16px}table{border-collapse:collapse;width:100%;font-size:14px}
th{text-align:left;background:#F7F9F6;color:var(--g);font-size:12px;text-transform:uppercase;letter-spacing:.04em;padding:10px 12px;white-space:nowrap}td{padding:10px 12px;border-top:1px solid var(--b);vertical-align:top}td:first-child{white-space:nowrap}
.pill{display:inline-block;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:700;background:#EEF1EC;color:var(--v2);white-space:nowrap}.pill.ok{background:var(--l);color:var(--v)}.pill.wait{background:#FFF4CC;color:#7a5b00}.pill.no{background:#FBE3E1;color:#9b2c22}
.btn{display:inline-block;border-radius:999px;padding:9px 16px;font:inherit;font-weight:800;font-size:13px;cursor:pointer;border:1px solid var(--v2);background:#fff;color:var(--v);text-decoration:none;white-space:nowrap}
.btn.p{background:var(--l);border-color:var(--l)}.btn:hover{filter:brightness(.96)}.btn.peq{padding:6px 11px;font-size:12px}
.aviso{background:#FFF8DB;border:1px solid #F1DE8A;border-radius:14px;padding:12px 14px;font-size:14px;margin:0 0 14px}
.enlace{display:flex;gap:8px;flex-wrap:wrap;align-items:center;background:var(--f);border:1px dashed #cdd6c9;border-radius:12px;padding:10px 12px;margin:10px 0}.enlace code{font-size:13px;word-break:break-all;flex:1;min-width:200px}
.rec{display:flex;flex-direction:column;gap:8px}.rec h3{margin:0;font-size:16px;color:var(--v)}.rec p{margin:0;color:var(--g);font-size:14px}.rec .acc{display:flex;gap:8px;flex-wrap:wrap;margin-top:auto}
.rec pre{white-space:pre-wrap;font:inherit;font-size:14px;background:var(--f);border-radius:10px;padding:10px 12px;margin:0}
.cat{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--v2);font-weight:800}
.bars{display:flex;align-items:flex-end;gap:10px;height:150px;padding:10px 4px 0}.bars>div{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;font-size:11px;color:var(--g)}
.bars i{display:block;width:42%;max-width:20px;background:var(--l);border-radius:6px 6px 0 0;min-height:2px}.bars i.r{background:var(--v2)}.bars .par{display:flex;gap:3px;align-items:flex-end;width:100%;justify-content:center;height:110px}
.ley{font-size:12px;color:var(--g)}.ley i{display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--l);margin:0 4px 0 10px}.ley i.r{background:var(--v2)}
input,select,textarea{font:inherit;padding:10px 12px;border:1px solid #d6ddd2;border-radius:12px;background:#fff;width:100%}label{font-size:13px;font-weight:700;color:var(--g);display:block;margin:0 0 4px}
.form{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}.vacio{color:var(--g);font-size:14px;padding:6px 0}
.login{max-width:430px;margin:70px auto;background:#fff;border:1px solid var(--b);border-radius:20px;padding:28px}
@media(max-width:600px){h1{font-size:21px}.kpi b{font-size:22px}}`;

const SCRIPT = `<script>document.addEventListener('click',function(e){var b=e.target.closest('[data-copiar]');if(!b)return;e.preventDefault();var t=b.getAttribute('data-copiar'),o=b.textContent;
function ok(){b.textContent='¡Copiado!';setTimeout(function(){b.textContent=o},1600)}
if(navigator.clipboard)navigator.clipboard.writeText(t).then(ok,function(){prompt('Copia el texto:',t)});else prompt('Copia el texto:',t)});
// Paginado de 10 en 10 en toda tabla con más de 10 filas (pedido de la usuaria, 22-dic-2026); el buscador filtra y vuelve a la página 1.
var POR=10,pags=[];
[].slice.call(document.querySelectorAll('main table')).forEach(function(t){var filas=[].slice.call(t.rows).filter(function(r){return !r.querySelector('th')&&!r.querySelector('td.vacio')&&r.closest('table')===t});if(filas.length<=POR)return;
var nav=document.createElement('div');nav.className='barra';nav.style.cssText='justify-content:center;margin-top:12px';(t.closest('.tabla')||t).insertAdjacentElement('afterend',nav);
var p={t:t,filas:filas,nav:nav,pag:1};pags.push(p);nav.addEventListener('click',function(e){var a=e.target.closest('[data-p]');if(!a)return;e.preventDefault();p.pag=Number(a.getAttribute('data-p'));pinta(p);var y=t.getBoundingClientRect().top+scrollY-90;if(y<scrollY)scrollTo({top:y,behavior:'smooth'})});pinta(p)});
function pinta(p){var ok=p.filas.filter(function(f){return !f.hasAttribute('data-oculta')}),n=Math.max(1,Math.ceil(ok.length/POR));if(p.pag>n)p.pag=n;if(p.pag<1)p.pag=1;
p.filas.forEach(function(f){f.style.display='none'});ok.slice((p.pag-1)*POR,p.pag*POR).forEach(function(f){f.style.display=''});
var h='',pg=p.pag,b=function(t,x,on,dis){return '<a href="#" class="chip'+(on?' on':'')+'" data-p="'+x+'"'+(dis?' style="opacity:.4;pointer-events:none"':'')+'>'+t+'</a>'};
if(n>1){h+=b('← Anterior',pg-1,false,pg===1);var ini=Math.max(1,Math.min(pg-4,n-9)),fin=Math.min(n,ini+9);if(ini>1)h+=b('1',1)+(ini>2?'<span>…</span>':'');for(var i=ini;i<=fin;i++)h+=b(i,i,i===pg);if(fin<n)h+=(fin<n-1?'<span>…</span>':'')+b(n,n);h+=b('Siguiente →',pg+1,false,pg===n)}
p.nav.innerHTML=h+'<small style="color:var(--g);margin-left:8px">'+(ok.length?((pg-1)*POR+1)+'–'+Math.min(pg*POR,ok.length)+' de '+ok.length:'Sin resultados')+'</small>'}
var q=document.getElementById('buscar');if(q)q.addEventListener('input',function(){var v=q.value.toLowerCase();document.querySelectorAll('[data-fila]').forEach(function(f){var si=f.textContent.toLowerCase().indexOf(v)>-1;if(si)f.removeAttribute('data-oculta');else f.setAttribute('data-oculta','');f.style.display=si?'':'none'});pags.forEach(function(p){p.pag=1;pinta(p)})});</script>`;

function barraComo(yo) {
  const real = yo._real || yo;
  if (!real.general) return '';
  const ops = EQUIPO_PORTAL.filter((x) => x.acceso).map((x) => `<option value="${esc(x.email)}"${x.email === yo.email ? ' selected' : ''}>${esc(x.nombre)} · ${PERFIL_TXT(x)}</option>`).join('');
  return `<div style="background:${yo._real ? '#FFF3C4' : '#EEF2EC'};border-bottom:1px solid var(--b)"><div style="max-width:1200px;margin:auto;display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:8px 16px;font-size:14px">
<form method="get" action="/asesores/como" style="display:flex;gap:8px;align-items:center;margin:0"><label for="como" style="margin:0">Ver como</label><select id="como" name="e" style="width:auto;padding:6px 10px" onchange="this.form.submit()">${ops}</select><noscript><button class="btn peq">Ver</button></noscript></form>
${yo._real ? `<span>Estás viendo el portal como <strong>${esc(yo.nombre)}</strong> (${PERFIL_TXT(yo)}). Solo lectura.</span><a class="btn peq" href="/asesores/como">Volver a mi vista</a>` : ''}</div></div>`;
}

function marco(yo, vista, cuerpo, q = '') {
  const tabs = [['inicio', 'Inicio'], ['chats', yo.rol === 'admin' ? 'Chats' : 'Mis chats'], ['reuniones', 'Reuniones'], ['leads', 'Leads'], ['formularios', 'Formularios'], ...(yo.rol === 'admin' ? [['marketing', 'Marketing'], ['encuestas', 'Encuestas']] : []), ['recursos', 'Recursos de venta'], ...(yo.rol === 'admin' ? [['noticias', 'Noticias'], ['comentarios', 'Comentarios'], ['brokers', 'Brokers']] : []), (yo.general ? ['consentimientos', 'Consentimientos'] : ['consentimientos', 'Alta intención'])];
  return html(`<!DOCTYPE html><html lang="es-CL"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Portal de ejecutivos comerciales · Pulso Inversor</title><link rel="icon" href="/assets/img/favicon-32.png"><style>${CSS}</style></head><body>
<header><div class="in"><div class="marca">Pulso Inversor · <span>Portal de ejecutivos comerciales</span></div><div class="yo">${esc(yo.nombre)} · <a href="/asesores/salir">Salir</a></div></div></header>
${barraComo(yo)}<nav><div class="in">${tabs.map(([k, t]) => `<a href="/asesores?v=${k}${q}" class="${k === vista ? 'on' : ''}">${t}</a>`).join('')}</div></nav>
<main>${cuerpo}</main>${SCRIPT}</body></html>`);
}

// Panel de marketing abierto en mkt.pulsoinversor.cl (sin clave, pedido de la usuaria 2026-12-11; no indexado).
export async function paginaMarketingPublica(env, url) {
  const cuerpo = await vistaMarketing(env, url, { publico: true });
  return html(`<!DOCTYPE html><html lang="es-CL"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Marketing · Pulso Inversor</title><link rel="icon" href="https://www.pulsoinversor.cl/assets/img/favicon-32.png"><style>${CSS}</style></head><body>
<header><div class="in"><div class="marca">Pulso Inversor · <span>Panel de marketing</span></div></div></header>
<main>${cuerpo}</main>${SCRIPT}</body></html>`);
}

function pantallaLogin(mensaje = '', error = false) {
  return html(`<!DOCTYPE html><html lang="es-CL"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Portal de ejecutivos comerciales · Pulso Inversor</title><link rel="icon" href="/assets/img/favicon-32.png"><style>${CSS}</style></head><body>
<div class="login"><p class="cat">Pulso Inversor</p><h1>Portal de ejecutivos comerciales</h1>
${mensaje ? `<p style="${error ? 'color:#9b2c22;font-weight:700' : 'color:var(--v2);font-weight:700'}">${esc(mensaje)}</p>` : '<p class="sub">Escribe tu correo de Pulso Inversor y te enviamos un enlace para entrar. No necesitas contraseña.</p>'}
<form method="post" action="/asesores/entrar"><label for="e">Correo</label><input id="e" type="email" name="email" required autocomplete="email" placeholder="nombre@grupomm.cl">
<button class="btn p" style="width:100%;margin-top:12px;padding:13px" type="submit">Enviarme el enlace</button></form></div></body></html>`, error ? 400 : 200);
}

/* ---------- Datos ---------- */
async function cargar(env) {
  const desde = new Date(Date.now() - 400 * 864e5).toISOString();
  const [s, r] = await Promise.all([
    env.DB.prepare('SELECT id, creado, nombre, email, telefono, tipo, monto, grupo, edad, whatsapp, seguimiento_estado, encuesta, encuesta_json, satisfaccion, recomienda, invirtio FROM simulaciones WHERE creado >= ? ORDER BY creado DESC').bind(desde).all(),
    env.DB.prepare('SELECT id, email, nombre, asesor, inicio, fin, url_video, lugar, cancelada, realizada, grabacion FROM recordatorios WHERE inicio >= ? ORDER BY inicio DESC').bind(desde).all(),
  ]);
  const sims = (s.results || []).filter((x) => !esPrueba(x.email));
  const reus = (r.results || []).filter((x) => !esPrueba(x.email)).map((x) => ({ ...x, asesorNombre: asesorDe(x) }));
  return { sims, reus };
}
// Filtra por asesor (null = todo el equipo).
const deAsesor = (datos, a) => (a ? {
  sims: datos.sims.filter((s) => Number(s.grupo) === a.grupo),
  reus: datos.reus.filter((r) => r.asesorNombre === a.nombre),
} : datos);

function metricas({ sims, reus }, dias) {
  const desde = Date.now() - dias * 864e5, ahora = Date.now();
  const enP = (iso) => iso && Date.parse(iso) >= desde;
  const leads = sims.filter((s) => enP(s.creado));
  const activas = reus.filter((r) => !r.cancelada);
  const agendadas = activas.filter((r) => enP(r.inicio) || (Date.parse(r.inicio) > ahora && Date.parse(r.inicio) - ahora < 60 * 864e5));
  const pasadas = activas.filter((r) => enP(r.inicio) && Date.parse(r.fin || r.inicio) < ahora);
  const realizadas = pasadas.filter((r) => r.realizada === 'si');
  const noshow = pasadas.filter((r) => r.realizada === 'no');
  const porConfirmar = activas.filter((r) => !r.realizada && Date.parse(r.fin || r.inicio) < ahora && ahora - Date.parse(r.inicio) < 14 * 864e5);
  const proximas = activas.filter((r) => Date.parse(r.inicio) >= ahora - 30 * 60e3).sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio));
  const correosReu = new Set(activas.map((r) => String(r.email).toLowerCase()));
  const leadsConReu = leads.filter((s) => correosReu.has(String(s.email).toLowerCase()));
  const inv = sims.filter((s) => enP(s.invirtio));
  const enc = sims.filter((s) => enP(s.encuesta) && s.satisfaccion);
  const prom = enc.length ? (enc.reduce((a, s) => a + Number(s.satisfaccion), 0) / enc.length).toFixed(1).replace('.', ',') : '—';
  const nps = enc.length ? Math.round(((enc.filter((s) => s.recomienda >= 9).length - enc.filter((s) => s.recomienda <= 6).length) / enc.length) * 100) : null;
  return {
    leads, montoLeads: leads.reduce((a, s) => a + (Number(s.monto) || 0), 0), agendadas, realizadas, noshow, porConfirmar, proximas,
    leadsConReu, inv, montoInv: inv.reduce((a, s) => a + (Number(s.monto) || 0), 0), enc, prom, nps,
  };
}

function semanas({ sims, reus }) {
  const out = [];
  for (let w = 7; w >= 0; w--) {
    const fin = Date.now() - w * 7 * 864e5, ini = fin - 7 * 864e5;
    const en = (iso) => iso && Date.parse(iso) >= ini && Date.parse(iso) < fin;
    out.push({ etiqueta: new Date(ini).toLocaleDateString('es-CL', { timeZone: TZ, day: 'numeric', month: 'short' }), leads: sims.filter((s) => en(s.creado)).length, reus: reus.filter((r) => !r.cancelada && r.realizada === 'si' && en(r.inicio)).length });
  }
  return out;
}

/* ---------- Vistas ---------- */
function kpi(valor, texto, extra = '') { return `<div class="kpi"><b>${valor}</b><span>${texto}</span>${extra ? `<small>${extra}</small>` : ''}</div>`; }

function selectorPeriodo(vista, dias, q) {
  return [7, 30, 90, 365].map((d) => `<a class="chip ${d === dias ? 'on' : ''}" href="/asesores?v=${vista}&dias=${d}${q}">${d === 365 ? '12 meses' : 'Últimos ' + d + ' días'}</a>`).join('');
}
function selectorAsesor(yo, vista, dias, ver) {
  if (yo.rol !== 'admin') return '';
  const op = [['', 'Todo el equipo'], ...ASESORES_PORTAL.map((a) => [a.email, a.nombre])];
  return `<span style="margin-left:auto"></span>` + op.map(([e, n]) => `<a class="chip ${(ver ? ver.email : '') === e ? 'on' : ''}" href="/asesores?v=${vista}&dias=${dias}${e ? '&ver=' + encodeURIComponent(e) : ''}">${esc(n)}</a>`).join('');
}

function filaReunion(r, conAsesor, conAcciones) {
  const ahora = Date.now(), pasada = Date.parse(r.fin || r.inicio) < ahora;
  const estado = r.cancelada ? '<span class="pill no">Cancelada</span>' : r.realizada === 'si' ? '<span class="pill ok">Realizada</span>' : r.realizada === 'no' ? '<span class="pill no">No se presentó</span>' : pasada ? '<span class="pill wait">Por confirmar</span>' : '<span class="pill">Agendada</span>';
  const acc = [];
  if (conAcciones && !r.cancelada && !r.realizada && pasada) acc.push(`<a class="btn p peq" href="/asesores/reunion?rid=${r.id}&r=si">Sí, se realizó</a> <a class="btn peq" href="/asesores/reunion?rid=${r.id}&r=no">No se presentó</a>`);
  if (conAcciones && r.realizada === 'si' && !r.grabacion) acc.push(`<a class="btn peq" href="/asesores/reunion?rid=${r.id}&r=si">Enviar grabación</a>`);
  if (r.grabacion) acc.push(`<a class="btn peq" href="${esc(r.grabacion)}" target="_blank" rel="noopener">Ver grabación</a>`);
  if (!pasada && r.url_video && !r.cancelada) acc.push(`<a class="btn p peq" href="${esc(r.url_video)}" target="_blank" rel="noopener">Entrar</a>`);
  return `<tr data-fila><td><strong>${esc(fLarga(r.inicio))}</strong></td><td>${esc(r.nombre || '—')}<br><small style="color:var(--g)">${esc(r.email)}</small></td>${conAsesor ? `<td>${esc(r.asesorNombre || r.asesor || '—')}</td>` : ''}<td>${esc(r.url_video ? 'Videollamada' : (r.lugar || '—'))}</td><td>${estado}</td><td>${acc.join(' ') || ''}</td></tr>`;
}
function tablaReuniones(lista, conAsesor, conAcciones, vacio) {
  if (!lista.length) return `<p class="vacio">${vacio}</p>`;
  return `<div class="tabla"><table><thead><tr><th>Fecha</th><th>Persona</th>${conAsesor ? '<th>Ejecutivo</th>' : ''}<th>Modalidad</th><th>Estado</th><th></th></tr></thead><tbody>${lista.map((r) => filaReunion(r, conAsesor, conAcciones)).join('')}</tbody></table></div>`;
}

function vistaInicio(yo, ver, datos, dias, q, rs) {
  const d = deAsesor(datos, ver), m = metricas(d, dias), sem = semanas(d);
  // Leads = chats de respond.io + simulaciones de la web; reuniones = agendadas en respond.io/Brevo/presenciales.
  if (rs) rs.semanas.forEach((x, i) => { if (sem[i]) { sem[i].leads += x.chats; sem[i].reus += x.reus; } });
  const max = Math.max(1, ...sem.map((s) => Math.max(s.leads, s.reus)));
  let cuerpo = `<h1>Hola, ${esc(yo.nombre.split(' ')[0])}</h1><p class="sub">${ver ? `Métricas de ${esc(ver.nombre)}` : 'Métricas de todo el equipo'} · solo cuentan personas reales (sin pruebas).</p>
<div class="barra">${selectorPeriodo('inicio', dias, q)}${selectorAsesor(yo, 'inicio', dias, ver)}</div>${bloqueInforme(yo, ver)}`;
  if (ver && ['Renato Vargas', 'Pamela Herrera'].includes(ver.nombre)) cuerpo += `<div class="aviso"><strong>Tus contactos de alta intención (la lista en PDF que recibiste por WhatsApp el 21-dic) ya están en el portal.</strong> En <a href="/asesores?v=leads${q}">Leads</a> y en <a href="/asesores?v=consentimientos">Alta intención</a> están tus contactos de esa lista: marca la etapa de cada uno y deja un comentario con lo que pasó.</div>`;
  if (ver && ver.grupo == null) cuerpo += `<div class="aviso"><strong>Tus leads asignados son contactos de alta intención.</strong> Los ves en <a href="/asesores?v=leads${q}">Leads</a> (y en <a href="/asesores?v=consentimientos">Alta intención</a>), con su teléfono, correo y lo que hicieron. Contáctalos desde el WhatsApp de Pulso Inversor. En <a href="/asesores?v=recursos">Recursos de venta</a> tienes la presentación, los simuladores y mensajes listos para WhatsApp.</div>`;
  if (m.porConfirmar.length) cuerpo += `<div class="aviso"><strong>${ver ? 'Tienes' : 'El equipo tiene'} ${m.porConfirmar.length} reunión${m.porConfirmar.length > 1 ? 'es' : ''} por confirmar.</strong> Sin tu confirmación, la persona no recibe el agradecimiento ni el seguimiento. <a href="/asesores?v=reuniones${q}">Confirmar ahora →</a></div>`;
  if (rs) cuerpo += `<h2 style="margin-top:6px">WhatsApp (respond.io)</h2><div class="kpis">
${kpi(rs.chats, 'Chats atendidos', rs.derivados + ' derivados por Lorenzo')}
${kpi(rs.mediana, 'Primera respuesta (mediana)', rs.rapidos + ' respondidos en ≤ 15 min')}
${kpi(rs.sinResp + rs.esperando, 'Pendientes', rs.sinResp + ' derivados sin respuesta · ' + rs.esperando + ' esperando ahora')}
${kpi(rs.agendo, 'Agendaron reunión', rs.realizo + ' con reunión realizada o propuesta')}
${kpi(rs.presenciales, 'Reuniones presenciales', 'registradas en el portal')}
${kpi(rs.invirtio, 'Invirtieron', 'etapa «Inversión activa»')}
${kpi(rs.formPorLlamar, 'Formularios Meta por llamar', rs.formTotal + ' asignados en total')}
</div><h2>Web (simulador y agenda Brevo)</h2>`;
  cuerpo += `<div class="kpis">
${kpi(m.leads.length, 'Leads (simulaciones)', m.montoLeads ? clp(m.montoLeads) + ' simulados' : '')}
${kpi(m.agendadas.length, 'Reuniones agendadas', pct(m.leadsConReu.length, m.leads.length) + ' de los leads agendó')}
${kpi(m.realizadas.length, 'Reuniones realizadas', 'Asistencia ' + pct(m.realizadas.length, m.realizadas.length + m.noshow.length))}
${kpi(m.noshow.length, 'No se presentaron')}
${kpi(m.inv.length, 'Invirtieron', m.montoInv ? clp(m.montoInv) + ' simulados' : '')}
${yo.rol !== 'admin' ? '' : kpi(m.prom === '—' ? '—' : m.prom + '/5', 'Satisfacción (encuesta)', m.enc.length ? m.enc.length + ' respuesta' + (m.enc.length > 1 ? 's' : '') + (m.nps != null ? ' · NPS ' + m.nps : '') : 'Sin respuestas aún')}
</div>
<div class="grid2" style="margin-top:14px">
<div class="card"><strong>Últimas 8 semanas</strong><div class="ley"><i></i>Leads${rs ? ' (chats + simulaciones)' : ''}<i class="r"></i>Reuniones${rs ? ' (agendadas en respond.io + realizadas)' : ' realizadas'}</div>
<div class="bars">${sem.map((s) => `<div><div class="par"><i style="height:${Math.round((s.leads / max) * 100)}%" title="${s.leads} leads"></i><i class="r" style="height:${Math.round((s.reus / max) * 100)}%" title="${s.reus} reuniones"></i></div>${esc(s.etiqueta)}</div>`).join('')}</div></div>
<div class="card"><strong>Próximas reuniones</strong>${rs && rs.proxPres.length ? '<ul style="padding-left:18px;margin:10px 0 0">' + rs.proxPres.slice(0, 6).map((p) => `<li><strong>${esc(fLarga(p.inicio))}</strong> · ${esc(p.nombre)} · presencial${ver ? '' : ` · <small>${esc(p.asesor)}</small>`}</li>`).join('') + '</ul>' : ''}${m.proximas.length ? '<ul style="padding-left:18px;margin:10px 0 0">' + m.proximas.slice(0, 6).map((r) => `<li><strong>${esc(fLarga(r.inicio))}</strong> · ${esc(r.nombre || r.email)}${ver ? '' : ` · <small>${esc(r.asesorNombre)}</small>`}</li>`).join('') + '</ul>' : (rs && rs.proxPres.length ? '' : `<p class="vacio">No hay reuniones agendadas.</p>`)}
<p style="margin:12px 0 0"><a href="/asesores?v=reuniones${q}">Ver todas →</a></p></div></div>`;
  // Comparación del equipo (solo administradores, vista "Todo el equipo").
  if (yo.rol === 'admin' && !ver) {
    const filas = ASESORES_PORTAL.map((a) => { const x = metricas(deAsesor(datos, a), dias); return `<tr><td><strong>${esc(a.nombre)}</strong></td><td>${x.leads.length}</td><td>${x.agendadas.length}</td><td>${x.realizadas.length}</td><td>${pct(x.realizadas.length, x.realizadas.length + x.noshow.length)}</td><td>${x.porConfirmar.length}</td><td>${x.inv.length}</td><td>${x.prom}</td></tr>`; }).join('');
    cuerpo += `<h2>Comparación por ejecutivo</h2><div class="tabla"><table><thead><tr><th>Ejecutivo</th><th>Leads</th><th>Agendadas</th><th>Realizadas</th><th>Asistencia</th><th>Por confirmar</th><th>Invirtieron</th><th>Satisfacción</th></tr></thead><tbody>${filas}</tbody></table></div>`;
  }
  const yoAsesor = ver || (yo.rol === 'asesor' ? yo : null);
  if (yoAsesor) cuerpo += bloqueAgenda(yoAsesor);
  return cuerpo;
}

/* ---------- Informe diario, semanal o mensual (botón del ejecutivo comercial) ----------
   Se arma solo con lo registrado en respond.io y en el portal. El ejecutivo comercial lo envía a los administradores (con copia a sí mismo);
   un administrador se lo envía a sí mismo (del equipo completo o del ejecutivo comercial elegido). */
const DESTINO_INFORME = ADMINS.filter((a) => a.email.endsWith('@grupomm.cl'));
function bloqueInforme(yo, ver) {
  const qv = yo.rol === 'admin' && ver ? '&ver=' + encodeURIComponent(ver.email) : '';
  const quien = ver ? (yo.rol === 'admin' ? 'de ' + esc(ver.nombre) : 'de tus leads') : 'de todo el equipo';
  const a = yo.rol === 'asesor' ? 'Se envía a los administradores, con copia a ti.' : 'Te llega a tu correo; puedes reenviarlo.';
  return `<div class="card" style="margin:14px 0"><strong>Enviar informe ${quien}</strong><p style="margin:4px 0 10px;color:var(--g);font-size:14px">Se arma solo con lo que registras en respond.io (etapas y respuestas) y en este portal (reuniones, presenciales, inversiones). Primero ves la vista previa. ${a}</p>
<div class="acc" style="display:flex;gap:8px;flex-wrap:wrap">${Object.entries(PERIODOS_INFORME).map(([k, v]) => `<a class="btn${k === 'dia' ? ' p' : ''} peq" href="/asesores/informe?periodo=${k}${qv}">${v.txt}</a>`).join('')}</div></div>`;
}
async function rutaInforme(request, env, url, yo) {
  const periodo = PERIODOS_INFORME[url.searchParams.get('periodo')] ? url.searchParams.get('periodo') : 'dia';
  const ver = yo.rol === 'asesor' ? yo : ASESORES_PORTAL.find((a) => a.email === url.searchParams.get('ver')) || null;
  const q = yo.rol === 'admin' && ver ? '&ver=' + encodeURIComponent(ver.email) : '';
  const inf = await informeAsesor(env, ver ? ver.nombre : null, periodo);
  const para = yo.rol === 'asesor' ? DESTINO_INFORME.map((a) => ({ email: a.email, name: a.nombre })) : [{ email: yo.email, name: yo.nombre }];
  let aviso = '';
  if (request.method === 'POST') {
    const f = await request.formData().catch(() => null);
    const nota = String((f && f.get('nota')) || '').trim().slice(0, 1500);
    try {
      await brevo(env, {
        sender: { name: 'Pulso Inversor', email: env.SENDER_EMAIL || DEFAULT_SENDER }, to: para,
        ...(yo.rol === 'asesor' ? { cc: [{ email: yo.email, name: yo.nombre }] } : {}), replyTo: { email: yo.email, name: yo.nombre },
        subject: inf.asunto,
        htmlContent: plantilla({
          preheader: `${inf.titulo} (${inf.rango}). Enviado por ${yo.nombre}.`,
          eyebrow: 'Portal de ejecutivos comerciales · ' + inf.rango, titulo: esc(inf.titulo),
          cuerpo: (nota ? P(`<strong>Comentario de ${esc(yo.nombre)}:</strong><br>${esc(nota).replace(/\n/g, '<br>')}`) : '') + inf.cuerpo,
          botones: boton('Abrir el portal', `${SITIO}/asesores`),
          pie: `Enviado por ${esc(yo.nombre)} desde el portal de ejecutivos comerciales. Datos de respond.io y del portal; sin datos de pruebas.`,
        }),
        tags: ['informe-asesor'],
      }, yo.email);
      aviso = `<div class="aviso" style="border-color:#9BD3A8;background:#EEF8F0"><strong>Informe enviado</strong> a ${esc(para.map((x) => x.name).join(', '))}${yo.rol === 'asesor' ? ', con copia a ti' : ''}.</div>`;
    } catch (e) {
      console.error('informe asesor', e.message);
      aviso = `<div class="aviso" style="border-color:#F1B8B0;background:#FDF0EE"><strong>No se pudo enviar el informe.</strong> Inténtalo de nuevo en unos minutos.</div>`;
    }
  }
  const cuerpo = `<h1>${esc(inf.titulo)}</h1><p class="sub">${esc(inf.rango)} · vista previa del correo</p>${aviso}
<div class="barra">${Object.entries(PERIODOS_INFORME).map(([k, v]) => `<a class="chip ${k === periodo ? 'on' : ''}" href="/asesores/informe?periodo=${k}${q}">${v.txt}</a>`).join('')}</div>
<div class="card"><form method="post" action="/asesores/informe?periodo=${periodo}${q}"><label for="nota">Comentario (opcional)</label><textarea id="nota" name="nota" rows="3" maxlength="1500" placeholder="Lo que quieras agregar: contexto, bloqueos, próximos pasos…"></textarea>
<p style="margin:8px 0;color:var(--g);font-size:14px">Se envía a: <strong>${esc(para.map((x) => x.name).join(', '))}</strong>${yo.rol === 'asesor' ? ' (copia a ti)' : ''}.</p><button class="btn p" type="submit">Enviar ${esc(PERIODOS_INFORME[periodo].txt.toLowerCase())}</button></form></div>
<div class="card" style="margin-top:14px;overflow-x:auto">${inf.cuerpo}</div>`;
  return marco(yo, 'inicio', cuerpo, q);
}

/* ---------- Formularios de Meta (consolidado; worker/formularios.js) ---------- */
async function vistaFormularios(env, yo, ver, url, dias, q) {
  const lista = await listaFormularios(env, { asesor: ver ? ver.nombre : null, dias });
  const n = (f) => lista.filter(f).length;
  // Marca «Llamado»: el ejecutivo comercial dueño de la respuesta o un administrador (no en «ver como», que es solo lectura).
  const puede = (f) => !yo._real && (yo.rol === 'admin' || f.asesor === yo.nombre);
  const tono = (e) => (e === 'asignado' ? 'ok' : e === 'asignado_sin_mensaje' || e === 'recibido' ? 'wait' : e === 'error' || e === 'sin_telefono' ? 'no' : '');
  let h = `<h1>Formularios de Meta</h1><p class="sub">${ver ? (yo.rol === 'admin' ? 'Respuestas asignadas a ' + esc(ver.nombre) : 'Las respuestas de formularios asignadas a ti') : 'Todas las respuestas de los formularios de Meta'}. Cada respuesta se asigna sola al ejecutivo comercial (por edad, o a Jessica en su turno), le llega un WhatsApp a la persona y un correo al ejecutivo comercial.</p>
<div class="barra">${selectorPeriodo('formularios', dias, q)}${selectorAsesor(yo, 'formularios', dias, ver)}</div>`;
  if (yo.rol === 'admin') h += await bloqueConexionFormularios(env, url);
  h += `<div class="kpis">
${kpi(lista.length, 'Respuestas', n((f) => f.historico) ? n((f) => f.historico) + ' importadas' : '')}
${kpi(n((f) => f.estado === 'asignado'), 'Asignadas con WhatsApp')}
${kpi(n((f) => f.estado === 'asignado_sin_mensaje'), 'Falta escribirles')}
${kpi(n((f) => f.rio && f.rio.asesor_resp), 'Con respuesta del ejecutivo comercial', pct(n((f) => f.rio && f.rio.asesor_resp), lista.length))}
${kpi(n((f) => f.estado === 'ya_en_conversacion'), 'Ya estaban en conversación')}
${kpi(n((f) => f.estado === 'sin_telefono' || f.estado === 'error'), 'Sin celular o con error')}
${kpi(n((f) => f.llamado), 'Ya llamados', 'faltan ' + n((f) => !f.llamado))}
</div>`;
  if (yo.rol === 'admin' && !ver && lista.length) {
    const por = {};
    for (const f of lista) por[f.asesor || 'Sin asignar'] = (por[f.asesor || 'Sin asignar'] || 0) + 1;
    h += `<h2>Por ejecutivo</h2><div class="tabla"><table><thead><tr><th>Ejecutivo</th><th>Respuestas</th></tr></thead><tbody>${Object.entries(por).sort((a, b) => b[1] - a[1]).map(([a, x]) => `<tr><td><strong>${esc(a)}</strong></td><td>${x}</td></tr>`).join('')}</tbody></table></div>`;
  }
  h += `<h2>Respuestas</h2><div class="barra"><input id="buscar" type="search" placeholder="Buscar…" style="max-width:320px"><a class="btn peq" href="/asesores/formularios.csv?dias=${dias}${q}">Descargar CSV</a></div>`;
  h += lista.length ? `<div class="tabla"><table><thead><tr><th>Fecha</th><th>Persona</th><th>Edad</th><th>Monto</th><th>Formulario · anuncio</th><th>Ejecutivo</th><th>Estado</th><th>Etapa respond.io</th><th>Llamado</th></tr></thead><tbody>${lista.map((f) => {
    const resp = JSON.parse(f.respuestas || '[]');
    return `<tr data-fila><td>${esc(fFecha(f.creado || f.recibido))} ${esc(fHora(f.creado || f.recibido))}</td><td><strong>${esc(f.nombre || '—')}</strong><br><small style="color:var(--g)">${f.telefono ? '+56 ' + esc(f.telefono) : ''}${f.email ? ' · ' + esc(f.email) : ''}</small>${resp.length ? `<details><summary style="font-size:12px;color:var(--v2);cursor:pointer">Respuestas</summary><small>${resp.map(([k, v]) => `<b>${esc(k.replace(/_/g, ' '))}:</b> ${esc(v)}`).join('<br>')}</small></details>` : ''}</td><td>${esc(f.edad || '—')}</td><td>${esc(f.monto || '—')}</td><td><small>${esc(f.form_nombre || '—')}<br><span style="color:var(--g)">${esc(f.ad_nombre || '')}</span></small></td><td>${esc(f.asesor || '—')}</td><td><span class="pill ${tono(f.estado)}" title="${esc(f.detalle || '')}">${esc(estadoTxt(f.estado))}</span></td><td>${esc((f.rio && f.rio.etapa) || '—')}</td><td style="white-space:nowrap"><label style="display:flex;gap:6px;align-items:center;margin:0;font-weight:600"><input type="checkbox" data-llamado="${esc(f.leadgen_id)}"${f.llamado ? ' checked' : ''}${puede(f) ? '' : ' disabled'} style="width:20px;height:20px">Sí</label><small style="color:var(--g)" data-llamado-txt>${f.llamado ? esc(fFecha(f.llamado) + ' ' + fHora(f.llamado)) + (f.llamado_por ? ' · ' + esc(f.llamado_por.split(' ')[0]) : '') : ''}</small></td></tr>`;
  }).join('')}</tbody></table></div>` : `<p class="vacio">Todavía no hay respuestas de formularios en este período.</p>`;
  h += `<script>document.addEventListener('change',function(e){var c=e.target.closest('[data-llamado]');if(!c)return;var fd=new FormData();fd.append('id',c.getAttribute('data-llamado'));fd.append('si',c.checked?'1':'');var t=c.closest('td').querySelector('[data-llamado-txt]');c.disabled=true;
fetch('/asesores/formularios/llamado',{method:'POST',body:fd}).then(function(r){return r.json();}).then(function(j){if(!j.ok)throw 0;t.textContent=j.txt||'';}).catch(function(){c.checked=!c.checked;alert('No se pudo guardar. Intenta de nuevo.');}).finally(function(){c.disabled=false;});});</script>`;
  return h;
}

async function bloqueConexionFormularios(env, url) {
  const msg = url.searchParams.get('msg');
  let h = msg ? `<div class="aviso">${esc(msg)}</div>` : '';
  if (!url.searchParams.get('diag')) return h + `<p style="margin:0 0 12px"><a class="btn peq" href="/asesores?v=formularios&diag=1">Revisar conexión con Meta</a></p>`;
  const d = await diagnosticoFormularios(env).catch((e) => ({ error: e.message }));
  const ok = (b) => (b ? '<span class="pill ok">OK</span>' : '<span class="pill no">Falta</span>');
  const permisos = Array.isArray(d.permisos) ? d.permisos : [];
  const sus = Array.isArray(d.suscripcion) ? d.suscripcion : [];
  const conLeadgen = sus.some((a) => (a.campos || []).includes('leadgen'));
  const forms = Array.isArray(d.formularios) ? d.formularios : null;
  const accion = (a, t) => `<form method="post" action="/asesores/formularios/accion" style="display:inline"><input type="hidden" name="accion" value="${a}"><button class="btn peq${a === 'activar' ? ' p' : ''}" type="submit">${t}</button></form>`;
  h += `<div class="card" style="margin:0 0 14px"><strong>Conexión con Meta (app de desarrollo)</strong>${d.error || (d.faltan && d.faltan.length) ? `<p class="vacio">${esc(d.error || 'Faltan secretos: ' + d.faltan.join(', '))}</p>` : `
<div class="tabla"><table><tbody>
<tr><td>Permiso <code>leads_retrieval</code> en el token de la página</td><td>${ok(permisos.includes('leads_retrieval'))}</td><td><small>${esc(Array.isArray(d.permisos) ? d.permisos.join(', ') : d.permisos || '')}</small></td></tr>
<tr><td>Página suscrita a la app con el campo <code>leadgen</code></td><td>${ok(conLeadgen)}</td><td><small>${esc(sus.map((a) => a.app + ': ' + (a.campos || []).join(', ')).join(' · ') || String(d.suscripcion || ''))}</small> ${conLeadgen ? '' : accion('activar', 'Activar en la página')}</td></tr>
<tr><td>Formularios que la app puede leer</td><td>${ok(forms && forms.length)}</td><td><small>${forms ? forms.map((f) => esc(f.name) + (f.leads_count != null ? ' (' + f.leads_count + ')' : '') + (f.status && f.status !== 'ACTIVE' ? ' · ' + esc(f.status) : '')).join(' · ') : esc(String(d.formularios || ''))}</small></td></tr>
<tr><td>Plantilla de WhatsApp <code>${PLANTILLA_ASESOR}</code> aprobada</td><td>${ok(d.plantilla)}</td><td><small>${d.plantilla ? '' : 'Mientras no esté aprobada, se asigna y se avisa al ejecutivo comercial, pero no se le escribe a la persona.'}</small></td></tr>
<tr><td>Último aviso recibido de Meta</td><td>${ok(d.ultimo && d.ultimo.u)}</td><td><small>${d.ultimo && d.ultimo.u ? esc(fFecha(d.ultimo.u) + ' ' + fHora(d.ultimo.u)) + ' · ' + d.ultimo.n + ' en total' : 'Aún no llega ninguno'}</small></td></tr>
</tbody></table></div><p style="margin:10px 0 0">${forms && forms.length ? accion('importar', 'Importar respuestas de los últimos 30 días (sin mensajes)') : ''}</p>`}</div>`;
  return h;
}

async function csvFormularios(env, yo, url) {
  const dias = [7, 30, 90, 365].includes(Number(url.searchParams.get('dias'))) ? Number(url.searchParams.get('dias')) : 30;
  const ver = yo.rol === 'asesor' ? yo : ASESORES_PORTAL.find((a) => a.email === url.searchParams.get('ver')) || null;
  const lista = await listaFormularios(env, { asesor: ver ? ver.nombre : null, dias });
  const c = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const filas = [['Fecha', 'Nombre', 'Teléfono', 'Correo', 'Edad', 'Monto', 'Formulario', 'Anuncio', 'Campaña', 'Ejecutivo', 'Estado', 'Etapa respond.io', 'Llamado', 'Llamado por', 'Respuestas'].map(c).join(';')]
    .concat(lista.map((f) => [f.creado || f.recibido, f.nombre, f.telefono ? '+56' + f.telefono : '', f.email, f.edad, f.monto, f.form_nombre, f.ad_nombre, f.campana, f.asesor, estadoTxt(f.estado), f.rio && f.rio.etapa, f.llamado || '', f.llamado_por || '', JSON.parse(f.respuestas || '[]').map(([k, v]) => k + ': ' + v).join(' | ')].map(c).join(';')));
  return new Response('﻿' + filas.join('\r\n'), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="formularios-meta-${dias}d.csv"`, 'cache-control': 'no-store' } });
}

function bloqueAgenda(a) {
  const ag = (AGENDA_BREVO[a.grupo] || [])[0];
  if (!ag) return '';
  return `<h2>Enlace de agenda · ${esc(a.nombre)}</h2><div class="card">
<p style="margin:0 0 6px">Compártelo <strong>solo con personas que Lorenzo ya precalificó</strong> en el WhatsApp de Pulso Inversor. En el sitio no hay enlaces directos a tu agenda.</p>
<div class="enlace"><code>${esc(ag.url)}</code><button class="btn p peq" data-copiar="${esc(ag.url)}">Copiar enlace</button><a class="btn peq" href="${esc(ag.url)}" target="_blank" rel="noopener">Abrir</a></div>
<p style="margin:0;font-size:13px;color:var(--g)">Después de reservar, la persona llega a la página "Reunión agendada" y recibe la confirmación por correo y WhatsApp.</p></div>`;
}

function vistaReuniones(yo, ver, datos, dias, q) {
  const d = deAsesor(datos, ver), m = metricas(d, dias), equipo = !ver;
  const puede = (r) => gestiona(yo) || r.asesorNombre === yo.nombre;
  const hist = d.reus.filter((r) => Date.parse(r.fin || r.inicio) < Date.now() && Date.parse(r.inicio) >= Date.now() - dias * 864e5 && (r.realizada || r.cancelada));
  return `<h1>Reuniones</h1><p class="sub">${ver ? esc(ver.nombre) : 'Todo el equipo'}</p>
<div class="barra">${selectorPeriodo('reuniones', dias, q)}${selectorAsesor(yo, 'reuniones', dias, ver)}</div>
${ver ? bloqueAgenda(ver) : ''}
<h2>Por confirmar${m.porConfirmar.length ? ` (${m.porConfirmar.length})` : ''}</h2>
<p class="sub" style="margin-top:-4px">Confirma si la reunión se realizó: con "Sí" la persona recibe el agradecimiento, la encuesta y el seguimiento, y puedes enviar la grabación a Iván y Felipe. Con "No se presentó" recibe la invitación a reagendar.</p>
${tablaReuniones(m.porConfirmar.filter(puede).concat(m.porConfirmar.filter((r) => !puede(r))), equipo, true, 'No tienes reuniones por confirmar. ¡Bien!')}
<h2>Próximas</h2>${tablaReuniones(m.proximas, equipo, true, 'No hay reuniones agendadas.')}
<h2>Historial</h2>${tablaReuniones(hist, equipo, true, 'Sin reuniones en este período.')}`;
}

function vistaLeads(yo, ver, datos, dias, q) {
  const d = deAsesor(datos, ver), m = metricas(d, dias), equipo = !ver;
  const reuPorCorreo = {};
  for (const r of datos.reus) { const k = String(r.email).toLowerCase(); if (!r.cancelada && (!reuPorCorreo[k] || Date.parse(r.inicio) > Date.parse(reuPorCorreo[k].inicio))) reuPorCorreo[k] = r; }
  const seg = [];
  const filas = m.leads.map((s) => {
    const r = reuPorCorreo[String(s.email).toLowerCase()];
    const reu = !r ? '<span class="pill">Sin reunión</span>' : r.realizada === 'si' ? '<span class="pill ok">Realizada</span>' : r.realizada === 'no' ? '<span class="pill no">No se presentó</span>' : Date.parse(r.inicio) > Date.now() ? `<span class="pill wait">${esc(fFecha(r.inicio))} ${esc(fHora(r.inicio))}</span>` : '<span class="pill wait">Por confirmar</span>';
    const wa = s.whatsapp === 'enviado' ? '<span class="pill ok">Lorenzo escribió</span>' : s.whatsapp ? `<span class="pill">${esc(String(s.whatsapp).split(':')[0])}</span>` : '<span class="pill">—</span>';
    const enc = s.satisfaccion ? `<span class="pill ok">${s.satisfaccion}/5 · ${s.recomienda}/10</span>` : '';
    const inv = s.invirtio ? `<span class="pill ok">Invirtió ${esc(fFecha(s.invirtio))}</span>` : `<form method="post" action="/asesores/invirtio" onsubmit="return confirm('¿Confirmas que ${esc(String(s.nombre).replace(/'/g, ''))} invirtió? Se registra en el CRM y en Meta.')"><input type="hidden" name="id" value="${s.id}"><input type="hidden" name="volver" value="${esc('/asesores?v=leads&dias=' + dias + q)}"><button class="btn peq" type="submit">Invirtió</button></form>`;
    const asesorTxt = ASESORES[s.grupo] ? ASESORES[s.grupo].personas.map((p) => p.nombre.split(' ')[0]).join(' y ') : '—';
    const ns = (datos.notas || {})[s.id], etapa = s.invirtio ? 'Invirtió' : etapaDe(ns), quieto = !s.invirtio && sinMovimiento(ns, s.creado);
    seg.push({ etapa, quieto });
    return `<tr data-fila${attrFila(etapa, quieto)}><td>${esc(fFecha(s.creado))}</td><td><strong>${esc(s.nombre)}</strong><br><small style="color:var(--g)">${esc(s.email)}${s.telefono ? ' · +56 ' + esc(s.telefono) : ''}</small></td>${equipo ? `<td>${esc(asesorTxt)}</td>` : ''}<td>${esc(s.edad || '—')}</td><td>${esc(s.tipo)}</td><td>${s.monto ? clp(s.monto) : '—'}</td><td>${wa}</td><td>${reu}</td>${yo.rol === 'admin' ? `<td>${enc}</td>` : ''}<td>${inv}</td>${celdaNotas('sim', s.id, ns, '/asesores?v=leads&dias=' + dias + q, yo.rol === 'admin' || Number(s.grupo) === yo.grupo, { quieto, sinInvirtio: true, autor: yo.nombre })}</tr>`;
  }).join('');
  return `<h1>Leads</h1><p class="sub">Simulaciones ${ver ? 'asignadas a ' + esc(ver.nombre) : 'de todo el equipo'}${ver && ver.grupo == null ? '. No tienes tramo de edad asignado, así que aquí no llegan simulaciones; tus leads asignados son los contactos de alta intención, más abajo' : ' (asignación por edad: hasta 40 años Renato, 41 y más Pamela)'}.</p>
<div class="aviso"><strong>Contacta solo desde el WhatsApp de Pulso Inversor (+56 9 5879 2038)</strong>, nunca desde tu WhatsApp personal. Así la conversación queda registrada y Lorenzo puede precalificar. <a href="${BANDEJA_WHATSAPP}" target="_blank" rel="noopener">Abrir la bandeja de WhatsApp →</a></div>
<div class="barra">${selectorPeriodo('leads', dias, q)}${selectorAsesor(yo, 'leads', dias, ver)}</div>
<input id="buscar" type="search" placeholder="Buscar por nombre, correo, estrategia…" style="max-width:420px;margin:0 0 12px">
${m.leads.length ? `${resumenEtapas(seg, 'tabla-leads')}<div class="tabla"><table id="tabla-leads"><thead><tr><th>Fecha</th><th>Persona</th>${equipo ? '<th>Ejecutivo</th>' : ''}<th>Edad</th><th>Estrategia</th><th>Monto</th><th>WhatsApp</th><th>Reunión</th>${yo.rol === 'admin' ? '<th>Encuesta</th>' : ''}<th>Inversión</th><th>Seguimiento</th></tr></thead><tbody>${filas}</tbody></table></div>` : '<p class="vacio">Sin leads en este período.</p>'}`;
}

/* ---------- Encuestas (solo administradores) ---------- */
function reparto(titulo, lista, opciones) {
  const total = lista.length || 1;
  return `<div class="card"><strong>${esc(titulo)}</strong><div style="margin-top:10px">${opciones.map((o) => {
    const n = lista.filter((x) => String(x) === String(o)).length;
    return `<div style="display:flex;align-items:center;gap:8px;margin:5px 0;font-size:13px"><span style="width:150px;flex:none">${esc(o)}</span><span style="flex:1;background:var(--f);border-radius:6px;height:14px;overflow:hidden"><i style="display:block;height:100%;width:${Math.round((n / total) * 100)}%;background:var(--l)"></i></span><span style="width:52px;text-align:right">${n} · ${Math.round((n / total) * 100)}%</span></div>`;
  }).join('')}</div></div>`;
}

function vistaEncuestas(yo, ver, datos, dias, q) {
  const d = deAsesor(datos, ver), desde = Date.now() - dias * 864e5;
  const res = d.sims.filter((s) => s.encuesta && Date.parse(s.encuesta) >= desde).map((s) => {
    let j = {}; try { j = JSON.parse(s.encuesta_json || '{}'); } catch (e) { /* sin detalle */ }
    return { ...s, j, sat: Number(j.satisfaccion ?? s.satisfaccion), rec: Number(j.recomienda ?? s.recomienda) };
  }).sort((a, b) => Date.parse(b.encuesta) - Date.parse(a.encuesta));
  const n = res.length;
  const prom = n ? (res.reduce((a, x) => a + x.sat, 0) / n).toFixed(1).replace('.', ',') : '—';
  const prom10 = n ? (res.reduce((a, x) => a + x.rec, 0) / n).toFixed(1).replace('.', ',') : '—';
  const pro = res.filter((x) => x.rec >= 9).length, neu = res.filter((x) => x.rec >= 7 && x.rec <= 8).length, det = res.filter((x) => x.rec <= 6).length;
  const nps = n ? Math.round(((pro - det) / n) * 100) : null;
  const todas = res.filter((x) => x.j.dudas === 'Sí, todas').length, avanzar = res.filter((x) => x.j.etapa === 'Quiero avanzar con una inversión').length;
  const tipo = (r) => (r >= 9 ? '<span class="pill ok">Promotor</span>' : r >= 7 ? '<span class="pill">Neutro</span>' : '<span class="pill no">Detractor</span>');
  const filas = res.map((x) => `<tr data-fila><td>${esc(fFecha(x.encuesta))}</td><td><strong>${esc(x.nombre)}</strong><br><small style="color:var(--g)">${esc(x.email)}</small></td>${ver ? '' : `<td>${esc(ASESORES[x.grupo] ? ASESORES[x.grupo].personas.map((a) => a.nombre.split(' ')[0]).join(' y ') : '—')}</td>`}<td>${esc(x.j.quien || '—')}<br><small style="color:var(--g)">${esc(x.j.medio || '')}</small></td><td><strong>${x.sat || '—'}/5</strong></td><td>${esc(x.j.dudas || '—')}</td><td><strong>${Number.isFinite(x.rec) ? x.rec : '—'}/10</strong><br>${Number.isFinite(x.rec) ? tipo(x.rec) : ''}</td><td>${esc(x.j.etapa || '—')}</td><td style="min-width:220px">${esc(x.j.comentario || '')}</td></tr>`).join('');
  return `<h1>Encuestas</h1><p class="sub">Respuestas de la encuesta de experiencia (llega en el correo de agradecimiento después de la reunión). Solo la ven los administradores.</p>
<div class="barra">${selectorPeriodo('encuestas', dias, q)}${selectorAsesor(yo, 'encuestas', dias, ver)}</div>
<div class="kpis">
${kpi(n, 'Respuestas')}
${kpi(prom === '—' ? '—' : prom + '/5', 'Satisfacción con la atención')}
${kpi(nps == null ? '—' : nps, 'NPS', n ? `${pro} promotores · ${neu} neutros · ${det} detractores` : '')}
${kpi(prom10 === '—' ? '—' : prom10 + '/10', 'Recomendaría Pulso Inversor')}
${kpi(pct(todas, n), 'Resolvió todas sus dudas')}
${kpi(avanzar, 'Quieren avanzar con una inversión')}
</div>
${n ? `<div class="grid2" style="margin-top:14px">
${reparto('Satisfacción (1 a 5)', res.map((x) => x.sat), [5, 4, 3, 2, 1])}
${reparto('¿Le resolvieron sus dudas?', res.map((x) => x.j.dudas), ['Sí, todas', 'En parte', 'No'])}
${reparto('¿En qué está hoy?', res.map((x) => x.j.etapa), ['Quiero avanzar con una inversión', 'Lo estoy evaluando', 'Por ahora no'])}
${reparto('¿Cómo lo contactaron?', res.map((x) => x.j.medio), ['WhatsApp', 'Llamada', 'Correo', 'Reunión en la oficina', 'Videollamada'])}
</div>
<h2>Respuestas</h2><input id="buscar" type="search" placeholder="Buscar por nombre, comentario…" style="max-width:420px;margin:0 0 12px">
<div class="tabla"><table><thead><tr><th>Fecha</th><th>Persona</th>${ver ? '' : '<th>Ejecutivo</th>'}<th>Quién lo contactó</th><th>Satisfacción</th><th>Dudas resueltas</th><th>Recomienda</th><th>En qué está</th><th>Comentario</th></tr></thead><tbody>${filas}</tbody></table></div>` : '<p class="vacio" style="margin-top:14px">Sin respuestas en este período.</p>'}`;
}

/* ---------- Recursos de venta ---------- */
const CATEGORIAS = ['Presentaciones', 'Simuladores', 'Páginas para compartir', 'Mensajes para WhatsApp', 'Mensajes para referidos (primer contacto)', 'Script de WhatsApp (reactivación)', 'Script de correo (reactivación)', 'Script de llamada (cierre y venta)', 'Documentos', 'Capacitación', 'Herramientas internas'];

// Scripts de reactivación y venta (PotencIA, diciembre 2026; PDF en Documentos/Pulso Inversor/Script Pulso Inversor).
// [Ejecutivo] y el enlace del material se completan solos con el nombre del ejecutivo comercial y la presentación.
function scripts(yoA) {
  const ej = yoA ? yoA.nombre : '[Ejecutivo]';
  const mat = PRESENTACION;
  const W = 'Script de WhatsApp (reactivación)', M = 'Script de correo (reactivación)', L = 'Script de llamada (cierre y venta)';
  const nota = 'No prometer ni sugerir rentabilidades.';
  return [
    { categoria: W, titulo: 'Reglas generales', descripcion: 'Enviar entre 9:00 y 20:00 hrs. Una sola pregunta por mensaje. Pasadas 24 horas sin respuesta del contacto, usar plantillas aprobadas en Meta. ' + nota },
    { categoria: W, titulo: 'Mensaje 1 · Día 0', texto: `Hola [Nombre], soy ${ej} de Pulso Inversor. Hace unos días conversamos sobre invertir y no alcanzamos a agendar. ¿Sigues interesado/a?\n\nTe dejo el material de la empresa por si quieres revisarlo: ${mat} Si quieres avanzar, me avisas y coordinamos una reunión corta.` },
    { categoria: W, titulo: 'Mensaje 2 · Día 2 a 3 sin respuesta', texto: `Hola [Nombre], ¿pudiste revisar el material? Si quieres, en 15 minutos te cuento cómo funciona y resuelvo tus dudas. ¿Te acomoda [día] a las [hora] o prefieres otro horario?` },
    { categoria: W, titulo: 'Mensaje 3 · Día 7, cierre suave', texto: `[Nombre], no quiero molestarte. Dejo tu consulta abierta y el material a tu disposición. Cuando quieras retomar, escríbeme por aquí. ¡Que estés muy bien!` },
    { categoria: W, titulo: 'Respuesta rápida · Pregunta por el monto', texto: 'Se puede partir desde $5 millones. ¿Te cuento cómo funciona en una reunión breve?' },
    { categoria: W, titulo: 'Respuesta rápida · Busca un crédito', texto: 'Pulso Inversor no entrega créditos; es una alternativa para quienes tienen capital para invertir (desde $5 millones). Si ese es tu caso, con gusto te cuento más.' },
    { categoria: W, titulo: 'Respuesta rápida · Pide más información', texto: `Claro. Te dejo el material ${mat} y, si quieres, un ejecutivo te explica en 15 minutos. ¿Qué día te acomoda?` },
    { categoria: W, titulo: 'Respuesta rápida · Dice que lo está pensando', texto: 'Perfecto. ¿Qué información te ayudaría a decidir? Así te la preparo.' },
    { categoria: W, titulo: 'Respuesta rápida · No le interesa', texto: 'Gracias por avisarme, [Nombre]. Queda el material por si más adelante te sirve. ¡Un abrazo!' },
    { categoria: W, titulo: 'Plantillas en Meta', descripcion: 'Los mensajes 1 a 3 deben aprobarse como plantillas (categoría Utilidad o Marketing) con variables {{1}} nombre y {{2}} ejecutivo, antes de usarlos fuera de la ventana de 24 horas.' },
    { categoria: M, titulo: 'Cuándo usarlo', descripcion: 'Leads que conversaron por WhatsApp, quedaron congelados en Recopilación de datos o Consulta nueva y no agendaron reunión. Enviar en horario hábil (martes a jueves, 9:00 a 11:00 hrs rinde mejor). Si no hay respuesta en 3 a 4 días, pasar a WhatsApp o llamada. No enviar más de un correo de reactivación por lead. No prometer ni sugerir rentabilidades en el correo ni en el material adjunto.' },
    { categoria: M, titulo: 'Versión principal', asunto: '[Nombre], ¿sigues interesado en invertir con Pulso Inversor?', texto: `Hola [Nombre],\n\nTe escribo de Pulso Inversor. Conversamos hace unos días por WhatsApp sobre tu interés en invertir y quedó pendiente coordinar una reunión con un ejecutivo.\n\nQuería saber si todavía te interesa evaluar esta opción. Si es así, te dejo adjunto el material de la empresa para que lo revises con calma: cómo trabajamos, cómo se estructuran las inversiones y desde qué monto se puede partir (desde $5 millones).\n\nCuando quieras avanzar, responde este correo, escríbenos por WhatsApp o agenda directamente aquí: [Link agenda]. Si hoy no es el momento, no hay problema: el material queda contigo para cuando lo necesites.\n\nUn abrazo,\n${ej}\nPulso Inversor · pulsoinversor.cl · [Teléfono]`, descripcion: 'Adjuntar: Presentación Pulso Inversor (PDF).' },
    { categoria: M, titulo: 'Versión para leads del gancho Hipoteca', asunto: '[Nombre], una aclaración sobre Pulso Inversor', texto: `Hola [Nombre],\n\nTe escribo de Pulso Inversor. Conversamos por WhatsApp y quería aclararte algo para que no pierdas tiempo: Pulso Inversor no otorga créditos hipotecarios ni préstamos. Somos una alternativa para personas que cuentan con capital para invertir, desde $5 millones.\n\nSi ese es tu caso y quieres conocer cómo funciona, te adjunto el material de la empresa y puedes agendar una conversación breve aquí: [Link agenda].\n\nSaludos,\n${ej}\nPulso Inversor · pulsoinversor.cl` },
    { categoria: L, titulo: 'Objetivo', descripcion: 'Retomar el contacto, confirmar interés y capital disponible (desde $5 millones) y dejar una reunión con un ejecutivo comercial agendada durante la llamada. Duración objetivo: 5 a 8 minutos.' },
    { categoria: L, titulo: '1. Apertura (15 segundos)', texto: `Hola [Nombre], habla ${ej} de Pulso Inversor. Conversamos por WhatsApp hace unos días sobre invertir. ¿Tienes 5 minutos?` },
    { categoria: L, titulo: '2. Contexto', texto: 'Me quedó pendiente coordinar contigo y quería ver si sigues con interés en invertir.' },
    { categoria: L, titulo: '3. Calificación', texto: '• ¿Qué te motivó a consultar?\n• ¿Cuentas con capital disponible, desde $5 millones?\n• ¿Qué plazo o horizonte tienes en mente?\n• ¿Has invertido antes? ¿En qué?\n• ¿Participa alguien más en la decisión?', descripcion: 'Si busca un crédito o no tiene capital: aclarar con respeto que Pulso no entrega créditos, agradecer y cerrar.' },
    { categoria: L, titulo: '4. Propuesta de valor', texto: 'Por lo que me cuentas, [repetir su motivación]. Lo que hacemos en Pulso Inversor es [explicación breve y fiel al material de la empresa]. Lo ideal es que un ejecutivo comercial revise tu caso y te explique las alternativas con números, sin compromiso.', descripcion: 'No prometer ni sugerir rentabilidades. No dar cifras que no estén en el material oficial.' },
    { categoria: L, titulo: '5. Objeción · Me da miedo invertir', texto: 'Es muy normal. Por eso la reunión es para que veas cómo funciona, quién está detrás y resuelvas dudas, sin presión.' },
    { categoria: L, titulo: '5. Objeción · No tengo tiempo', texto: 'Son 15 minutos por videollamada o teléfono. ¿Qué día te acomoda más?' },
    { categoria: L, titulo: '5. Objeción · Lo estoy pensando', texto: 'Perfecto. ¿Qué información te falta para decidir? Así la preparamos para la reunión.' },
    { categoria: L, titulo: '5. Objeción · Ya invierto en otro lado', texto: 'Genial, es una buena base. Muchos inversionistas buscan diversificar; en la reunión puedes comparar.' },
    { categoria: L, titulo: '5. Objeción · Envíame la información', texto: 'Claro, te la mando ahora. ¿Agendamos 15 minutos para el [día] y la vemos juntos?' },
    { categoria: L, titulo: '6. Cierre', texto: 'Te propongo [día] a las [hora] con un ejecutivo comercial para ver tu caso. ¿Te funciona o prefieres [alternativa]? Te confirmo por WhatsApp ahora mismo.' },
    { categoria: L, titulo: '7. Si no contesta · mensaje de voz', texto: `Hola [Nombre], te llama ${ej} de Pulso Inversor por tu consulta para invertir. Te escribo por WhatsApp para coordinar.`, descripcion: 'Enviar el WhatsApp 10 minutos después.' },
    { categoria: L, titulo: '8. Registro posterior', descripcion: 'Anotar el resultado en respond.io y mover la etapa: Reunión agendada, Derivado a asesor, No interesado o No califica. Programar el siguiente contacto si queda pendiente.' },
  ];
}

function recursosBase(a) {
  const yoA = a && a.rol === 'asesor' ? a : null;
  const firma = yoA ? `${yoA.nombre}, asesor${genero(yoA) === 'a' ? 'a' : ''} de inversiones de Pulso Inversor` : '[tu nombre], asesor(a) de inversiones de Pulso Inversor';
  const agenda = yoA && AGENDA_BREVO[yoA.grupo] && AGENDA_BREVO[yoA.grupo][0] ? AGENDA_BREVO[yoA.grupo][0].url : '[tu enlace de agenda]';
  const pag = (titulo, ruta, desc) => ({ categoria: 'Páginas para compartir', titulo, url: SITIO + ruta, descripcion: desc });
  return [
    { categoria: 'Presentaciones', titulo: 'Presentación interactiva de Pulso Inversor', url: PRESENTACION, descripcion: 'Para mostrar en la reunión o enviar después para que la revise con calma.' },
    { categoria: 'Simuladores', titulo: 'Simuladores asistidos', url: SITIO + '/panel/simuladores', descripcion: 'Producción de Capital y Arquitectura de Capital. Se usan junto a la persona, en la reunión. Desde este portal entras sin clave.', soloAbrir: true },
    { categoria: 'Simuladores', titulo: 'Simuladores del sitio', url: SITIO + '/simuladores', descripcion: 'Renta de Capital e Inversión Inmobiliaria Circular. La persona los usa por su cuenta y recibe el PDF por correo.' },
    pag('Cómo funciona', '/como-funciona', 'El modelo explicado paso a paso.'),
    pag('Inversiones', '/inversiones', 'Las estrategias con plazos, tasas y montos mínimos.'),
    pag('Garantías y documentos', '/garantias-y-documentos', 'Qué respalda cada operación y qué documentos firma la persona.'),
    pag('Verifica a Pulso Inversor', '/verifica-a-pulso', 'Datos de la empresa para que la persona los compruebe por su cuenta. Ideal ante dudas de confianza.'),
    pag('Preguntas frecuentes', '/preguntas-frecuentes', 'Respuestas a las dudas más comunes.'),
    pag('Mi primera inversión', '/mi-primera-inversion', 'Para quien nunca ha invertido.'),
    pag('Ya tengo experiencia', '/ya-tengo-experiencia', 'Para quien ya invierte y busca operaciones más grandes.'),
    pag('Nosotros', '/nosotros', 'El equipo y la historia de Pulso Inversor.'),
    { categoria: 'Páginas para compartir', titulo: 'Reseñas en Google', url: RESENAS_GOOGLE, descripcion: 'Pídele una reseña a cada persona que quedó conforme con la reunión.' },
    { categoria: 'Mensajes para WhatsApp', titulo: 'Primer contacto después de Lorenzo', texto: `Hola [nombre], soy ${firma}. Lorenzo me contó que te interesa [estrategia]. ¿Te acomoda que conversemos 30 minutos, por videollamada o en nuestra oficina en Las Condes? Puedes elegir el día y la hora aquí: ${agenda}`, descripcion: 'Úsalo cuando Lorenzo te derive a una persona precalificada.' },
    { categoria: 'Mensajes para WhatsApp', titulo: 'Después de la reunión', texto: `Hola [nombre], gracias por tu tiempo hoy. Te dejo la presentación para que la revises con calma: ${PRESENTACION} Y aquí puedes verificar nuestros datos: ${SITIO}/verifica-a-pulso Quedo atent${yoA ? genero(yoA) : 'o/a'} a tus dudas.`, descripcion: 'Para enviar el mismo día de la reunión.' },
    { categoria: 'Mensajes para WhatsApp', titulo: 'Pedir una reseña', texto: `Hola [nombre], ¿nos ayudarías con una reseña en Google? Toma un minuto y ayuda a otras personas a conocernos: ${RESENAS_GOOGLE} ¡Muchas gracias!`, descripcion: 'Cuando la persona quedó conforme con la atención.' },
    // Referidos (pedido de la usuaria, 22-dic-2026): primer contacto con alguien que no dejó sus datos; su contacto nos
    // lo dio otra persona. Primero quién lo recomendó y quiénes somos; sin montos, tasas ni garantías; sin presión ni agenda.
    { categoria: 'Mensajes para referidos (primer contacto)', titulo: 'Cómo usarlos', descripcion: 'Para una persona que nunca nos ha contactado: su número nos lo dio alguien que la recomendó. Lo ideal es que quien la recomienda le avise antes que le vamos a escribir. Siempre desde el WhatsApp de Pulso Inversor (respond.io), nunca desde el personal; como es el primer mensaje, debe ir con una plantilla aprobada. No contar nada de quien la recomendó ni de su inversión. No hablar de montos, tasas ni garantías al inicio. Una sola pregunta por mensaje, entre 9:00 y 20:00. Si no responde después del cierre, no insistir. Registrar el contacto y quién lo refirió en respond.io.' },
    { categoria: 'Mensajes para referidos (primer contacto)', titulo: '1. Primer mensaje', texto: `Hola [nombre], soy ${firma}. Te escribo porque creo que te podría interesar conocernos. Somos una empresa chilena, parte de Grupo MatchMaking, que ayuda a las personas a hacer crecer su dinero con operaciones respaldadas por propiedades. ¿Te puedo contar brevemente de qué se trata?` },
    { categoria: 'Mensajes para referidos (primer contacto)', titulo: '2. Si pregunta quiénes somos o desconfía', texto: `Es muy razonable que lo preguntes. Aquí puedes revisar por tu cuenta quiénes somos, nuestros datos y dónde estamos: ${SITIO}/verifica-a-pulso\n\nY aquí está el equipo: ${SITIO}/nosotros` },
    { categoria: 'Mensajes para referidos (primer contacto)', titulo: '3. Si pregunta de dónde sacamos su número', texto: 'Una persona que nos conoce nos compartió tu contacto porque pensó que te podía interesar. No quiero incomodarte: si prefieres que no te escriba, dímelo y no te contacto más.', descripcion: 'Si quien lo recomendó está de acuerdo, puedes decir su nombre en vez de «una persona que nos conoce». Nunca contar nada de su inversión.' },
    { categoria: 'Mensajes para referidos (primer contacto)', titulo: '4. Si responde con interés · explicar sin pedir nada', texto: `Te dejo una explicación corta de cómo funciona, para que la revises con calma y sin compromiso: ${SITIO}/como-funciona\n\nSi te surge cualquier duda, me escribes por aquí.` },
    { categoria: 'Mensajes para referidos (primer contacto)', titulo: '4b. Si nunca ha invertido', texto: `Si es tu primera vez, esta guía lo explica paso a paso, en simple: ${SITIO}/mi-primera-inversion\n\nCuando la veas, cuéntame qué te pareció.` },
    { categoria: 'Mensajes para referidos (primer contacto)', titulo: '5. Si pregunta cuánto rinde o cuánto necesita', texto: 'Depende de la estrategia y del plazo, y todo queda escrito en el contrato antes de firmar. Lo mejor es que te lo explique con un ejemplo según tu caso. ¿Te acomoda una llamada de 15 minutos?' },
    { categoria: 'Mensajes para referidos (primer contacto)', titulo: '6. Seguimiento · día 3 sin respuesta', texto: 'Hola [nombre], solo quería saber si alcanzaste a ver mi mensaje. No te pido decidir nada: si te interesa, conversamos 15 minutos por teléfono y resuelves tus dudas. ¿Te parece?' },
    { categoria: 'Mensajes para referidos (primer contacto)', titulo: '7. Opiniones de otras personas', texto: `Si te sirve, aquí puedes leer lo que dicen personas que ya trabajan con nosotros: ${RESENAS_GOOGLE}` },
    { categoria: 'Mensajes para referidos (primer contacto)', titulo: '8. Cierre suave · día 7 sin respuesta', texto: '[nombre], no quiero llenarte de mensajes. Dejo esta conversación abierta: cuando quieras saber más, me escribes por aquí. ¡Que estés muy bien!' },
    { categoria: 'Mensajes para referidos (primer contacto)', titulo: 'Si dice que no le interesa', texto: 'Gracias por responder, [nombre]. No te escribo más. Si más adelante te interesa, aquí estamos.' },
    { categoria: 'Mensajes para referidos (primer contacto)', titulo: 'Agradecer a quien recomendó', texto: 'Hola [nombre de quien recomendó], muchas gracias por recomendarnos con [nombre del referido]. Ya me puse en contacto. ¡Te agradezco la confianza!' },
    { categoria: 'Herramientas internas', titulo: 'Bandeja de WhatsApp de Pulso Inversor', url: BANDEJA_WHATSAPP, descripcion: 'Aquí conversas con las personas desde el número de Pulso Inversor. Nunca desde tu WhatsApp personal.', soloAbrir: true },
    { categoria: 'Herramientas internas', titulo: 'Embudo de negocios en Brevo', url: 'https://app.brevo.com/crm/deals', descripcion: 'El negocio de cada lead avanza solo: nuevo lead, en conversación, reunión agendada, realizada, invirtió.', soloAbrir: true },
    { categoria: 'Herramientas internas', titulo: 'Mis reuniones en Brevo', url: 'https://app.brevo.com/meetings', descripcion: 'Tu calendario, disponibilidad y tipos de reunión.', soloAbrir: true },
    ...scripts(yoA),
  ];
}

async function recursosExtra(env) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS recursos (id INTEGER PRIMARY KEY AUTOINCREMENT, creado TEXT, categoria TEXT, titulo TEXT, url TEXT, texto TEXT, descripcion TEXT, autor TEXT)').run().catch(() => {});
  const { results } = await env.DB.prepare('SELECT * FROM recursos ORDER BY creado DESC').all().catch(() => ({ results: [] }));
  return results || [];
}

function tarjetaRecurso(r, admin) {
  const botones = [];
  if (r.url) botones.push(`<a class="btn p peq" href="${esc(r.url)}" target="_blank" rel="noopener">Abrir</a>`);
  if (r.url && !r.soloAbrir) botones.push(`<button class="btn peq" data-copiar="${esc(r.url)}">Copiar enlace</button>`);
  if (r.asunto) botones.push(`<button class="btn peq" data-copiar="${esc(r.asunto)}">Copiar asunto</button>`);
  if (r.texto) botones.push(`<button class="btn p peq" data-copiar="${esc(r.texto)}">${r.asunto ? 'Copiar correo' : 'Copiar mensaje'}</button>`);
  if (admin && r.id) botones.push(`<form method="post" action="/asesores/recursos/borrar" style="display:inline" onsubmit="return confirm('¿Quitar este recurso?')"><input type="hidden" name="id" value="${r.id}"><button class="btn peq" type="submit">Quitar</button></form>`);
  return `<div class="card rec" data-fila><h3>${esc(r.titulo)}</h3>${r.descripcion ? `<p>${esc(r.descripcion)}</p>` : ''}${r.asunto ? `<p><strong>Asunto:</strong> ${esc(r.asunto)}</p>` : ''}${r.texto ? `<pre>${esc(r.texto)}</pre>` : ''}<div class="acc">${botones.join(' ')}</div>${r.autor ? `<p style="font-size:12px">Agregado por ${esc(r.autor)} · ${esc(fFecha(r.creado))}</p>` : ''}</div>`;
}

async function vistaRecursos(env, yo, ver) {
  const todos = [...recursosBase(ver || yo), ...(await recursosExtra(env))];
  const admin = gestiona(yo);
  const cats = CATEGORIAS.filter((c) => todos.some((r) => r.categoria === c)).concat([...new Set(todos.map((r) => r.categoria))].filter((c) => !CATEGORIAS.includes(c)));
  let cuerpo = `<h1>Recursos de venta</h1><p class="sub">Todo lo que necesitas para acompañar a cada persona. Los mensajes ya traen tu nombre y tu enlace de agenda: solo completa lo que está entre [corchetes].</p>
<input id="buscar" type="search" placeholder="Buscar recurso…" style="max-width:420px;margin:0 0 6px">`;
  for (const c of cats) cuerpo += `<h2>${esc(c)}</h2><div class="grid2">${todos.filter((r) => r.categoria === c).map((r) => tarjetaRecurso(r, admin)).join('')}</div>`;
  if (admin) cuerpo += `<h2>Agregar un recurso</h2><div class="card"><form method="post" action="/asesores/recursos"><div class="form">
<div><label>Categoría</label><select name="categoria">${CATEGORIAS.map((c) => `<option>${esc(c)}</option>`).join('')}</select></div>
<div><label>Título</label><input name="titulo" required maxlength="120"></div>
<div><label>Enlace (Drive, PDF, video, página…)</label><input name="url" type="url" placeholder="https://…" maxlength="600"></div></div>
<div style="margin-top:12px"><label>Mensaje para copiar (opcional, en vez de enlace)</label><textarea name="texto" rows="3" maxlength="2000"></textarea></div>
<div style="margin-top:12px"><label>Para qué sirve</label><input name="descripcion" maxlength="300"></div>
<button class="btn p" type="submit" style="margin-top:14px">Agregar recurso</button></form>
<p style="margin:10px 0 0;font-size:13px;color:var(--g)">Solo los administradores ven este formulario. Los ejecutivos comerciales ven el recurso apenas lo agregas.</p></div>`;
  return cuerpo;
}

/* ---------- Acciones ---------- */
async function enviarAcceso(request, env) {
  const f = await request.formData();
  const email = String(f.get('email') || '').trim().toLowerCase();
  const p = persona(email);
  if (p && env.FIRMA_SEGUIMIENTO) {
    const t = await sellar(env, 'acc', p.email, 20 * 60e3);
    const enlace = `${SITIO}/asesores/acceso?t=${encodeURIComponent(t)}`;
    await brevo(env, {
      sender: { name: 'Pulso Inversor', email: env.SENDER_EMAIL || DEFAULT_SENDER }, to: [{ email: p.email, name: p.nombre }],
      // La hora en el asunto evita que Gmail agrupe los enlaces en un hilo y oculte el cuerpo repetido ("•••").
      subject: `Tu enlace para entrar al portal de ejecutivos comerciales · ${new Date().toLocaleTimeString('es-CL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false })}`,
      htmlContent: plantilla({
        preheader: 'Entra al portal de ejecutivos comerciales de Pulso Inversor. El enlace vale 20 minutos.',
        eyebrow: 'Portal de ejecutivos comerciales', titulo: `Hola ${esc(p.nombre.split(' ')[0])}, aquí está tu acceso`,
        cuerpo: P('Toca el botón para entrar al portal de ejecutivos comerciales. El enlace vale <strong>20 minutos</strong> y tu sesión queda abierta 30 días en este dispositivo.')
          + P('Si no pediste este enlace, ignora este correo.'),
        botones: boton('Entrar al portal', enlace),
        pie: 'Acceso interno del equipo de Pulso Inversor.',
      }),
      tags: ['portal-asesores'],
    }, p.email).catch((e) => console.error('acceso asesores', e.message));
  } else await new Promise((r) => setTimeout(r, 600));
  return pantallaLogin('Si tu correo está registrado, te enviamos un enlace para entrar. Revisa tu bandeja de entrada (y la de spam).');
}

async function acceso(env, url) {
  const p = await abrir(env, url.searchParams.get('t'), 'acc');
  if (!p) return pantallaLogin('El enlace venció o no es válido. Pide uno nuevo.', true);
  const ses = await sellar(env, 'ses', p.email, 30 * 864e5);
  return ir('/asesores', { 'set-cookie': `asesor_ses=${encodeURIComponent(ses)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 86400}` });
}

async function confirmarDesdePortal(env, yo, url) {
  const rid = parseInt(url.searchParams.get('rid'), 10), r = url.searchParams.get('r') === 'no' ? 'no' : 'si';
  const rec = await env.DB.prepare('SELECT * FROM recordatorios WHERE id = ?').bind(rid).first();
  if (!rec || (!gestiona(yo) && asesorDe(rec) !== yo.nombre)) return ir('/asesores?v=reuniones');
  const { firmar } = await import('./seguimiento.js');
  return ir(`/seguimiento/reunion?r=${r}&t=${encodeURIComponent(await firmar(env, { rid, f: Date.now() }))}`);
}

async function invirtio(request, env, yo) {
  const f = await request.formData();
  const id = parseInt(f.get('id'), 10);
  const s = await env.DB.prepare('SELECT id, grupo FROM simulaciones WHERE id = ?').bind(id).first();
  if (s && (gestiona(yo) || Number(s.grupo) === yo.grupo)) {
    const { registrarInversion } = await import('./panel.js');
    await registrarInversion(env, id);
  }
  const volver = String(f.get('volver') || '');
  return ir(volver.startsWith('/asesores') ? volver : '/asesores?v=leads');
}

async function agregarRecurso(request, env, yo) {
  const f = await request.formData();
  const v = (k, n) => String(f.get(k) || '').trim().slice(0, n);
  const url = v('url', 600), texto = v('texto', 2000), titulo = v('titulo', 120);
  const categoria = CATEGORIAS.includes(v('categoria', 60)) ? v('categoria', 60) : 'Documentos';
  if (titulo && (texto || /^https?:\/\/\S+$/i.test(url))) {
    await recursosExtra(env);
    await env.DB.prepare('INSERT INTO recursos (creado, categoria, titulo, url, texto, descripcion, autor) VALUES (?,?,?,?,?,?,?)')
      .bind(new Date().toISOString(), categoria, titulo, /^https?:\/\//i.test(url) ? url : '', texto, v('descripcion', 300), yo.nombre).run();
  }
  return ir('/asesores?v=recursos');
}

/* ---------- Rutas ---------- */
export async function rutaAsesores(request, env, url) {
  const p = url.pathname, m = request.method;
  if (p === '/asesores/entrar' && m === 'POST') return enviarAcceso(request, env);
  if (p === '/asesores/acceso') return acceso(env, url);
  if (p === '/asesores/salir') return ir('/asesores', { 'set-cookie': 'asesor_ses=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' });
  const real = await sesionAsesor(request, env);
  if (!real) return pantallaLogin();
  // "Ver como": la administradora general mira el portal exactamente como lo ve otra persona (solo lectura).
  if (p === '/asesores/como' && real.general) {
    const e = String(url.searchParams.get('e') || '').trim().toLowerCase();
    const otro = e && e !== real.email ? persona(e) : null;
    return ir('/asesores', { 'set-cookie': otro ? `asesor_como=${encodeURIComponent(otro.email)}; Path=/asesores; Max-Age=43200; HttpOnly; Secure; SameSite=Lax` : 'asesor_como=; Path=/asesores; Max-Age=0; HttpOnly; Secure; SameSite=Lax' });
  }
  const como = real.general && (request.headers.get('cookie') || '').match(/(?:^|;\s*)asesor_como=([^;]+)/);
  const otro = como ? persona(decodeURIComponent(como[1])) : null;
  const yo = otro && otro.email !== real.email ? { ...otro, _real: real } : real;
  await registrarUso(env, real);
  if (p === '/asesores/semanal.pdf' && real.general) return pdfVistaPrevia(env, url);
  if (yo._real && (m !== 'GET' || p === '/asesores/reunion')) return marco(yo, 'inicio', '<h1>Solo lectura</h1><p class="sub">Estás viendo el portal como ' + esc(yo.nombre) + '. Para hacer cambios, vuelve a tu vista.</p>');
  if (p === '/asesores/reunion') return confirmarDesdePortal(env, yo, url);
  if (p === '/asesores/invirtio' && m === 'POST') return invirtio(request, env, yo);
  if (p === '/asesores/notas' && m === 'POST') return ir(await guardarNota(request, env, yo, async (tipo, ref) => {
    if (yo.rol === 'admin') return true;
    if (tipo === 'sim') { const s = await env.DB.prepare('SELECT grupo FROM simulaciones WHERE id = ?').bind(parseInt(ref, 10)).first(); return !!s && Number(s.grupo) === yo.grupo; }
    // Lista entregada en PDF el 21-dic (Renato y Pamela): pueden registrar etapa y comentario de esos 15 contactos.
    if (LISTAS_PDF[yo.nombre] && (await codigosListaPdf(env, yo.nombre)).includes(ref)) return true;
    // Alta intención: el contacto es de quien recibió el último aviso o la última reasignación.
    const u = await env.DB.prepare("SELECT detalle FROM cons_eventos WHERE codigo = ? AND tipo IN ('aviso_asesor','asignado') ORDER BY fecha DESC, id DESC LIMIT 1").bind(ref).first();
    return !!u && String(u.detalle || '').includes(yo.nombre);
  }));
  if (p === '/asesores/recursos' && m === 'POST' && gestiona(yo)) return agregarRecurso(request, env, yo);
  if (p === '/asesores/recursos/borrar' && m === 'POST' && gestiona(yo)) {
    const f = await request.formData();
    await env.DB.prepare('DELETE FROM recursos WHERE id = ?').bind(parseInt(f.get('id'), 10)).run().catch(() => {});
    return ir('/asesores?v=recursos');
  }
  if (p === '/asesores/marketing/actualizar' && m === 'POST' && yo.rol === 'admin') {
    await sincronizarMarketing(env, { forzar: true, maxContactos: 40 }).catch((e) => console.error('marketing actualizar', e.message));
    const f = await request.formData().catch(() => null);
    const volver = String((f && f.get('volver')) || '');
    return ir(volver.startsWith('/asesores') ? volver : '/asesores?v=marketing');
  }
  if (p === '/asesores/informe') return rutaInforme(request, env, url, yo);
  if (p === '/asesores/brokers.csv' && yo.rol === 'admin') return csvBrokers(env);
  if (p === '/asesores/formularios.csv') return csvFormularios(env, yo, url);
  if (p === '/asesores/formularios/llamado' && m === 'POST') {
    if (yo._real) return new Response(JSON.stringify({ ok: false }), { status: 403, headers: { 'content-type': 'application/json' } });
    const f = await request.formData(), id = String(f.get('id') || '').slice(0, 60), si = !!f.get('si');
    const fila = await env.DB.prepare('SELECT asesor FROM formularios WHERE leadgen_id = ?').bind(id).first();
    if (!fila || (yo.rol !== 'admin' && fila.asesor !== yo.nombre)) return new Response(JSON.stringify({ ok: false }), { status: 403, headers: { 'content-type': 'application/json' } });
    await marcarLlamado(env, id, si, yo.nombre);
    const ahora = new Date().toISOString();
    return new Response(JSON.stringify({ ok: true, txt: si ? fFecha(ahora) + ' ' + fHora(ahora) + ' · ' + yo.nombre.split(' ')[0] : '' }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }
  if (p === '/asesores/formularios/accion' && m === 'POST' && yo.rol === 'admin') {
    const f = await request.formData();
    let msg;
    try {
      if (f.get('accion') === 'activar') { await activarLeadgen(env); msg = 'Listo: la página quedó suscrita a la app con el campo leadgen.'; }
      else { const r = await importarHistorico(env, 30); msg = `Importadas ${r.importados} respuestas de ${r.formularios} formularios (últimos 30 días, sin mensajes).`; }
    } catch (e) { msg = 'No se pudo: ' + e.message.slice(0, 220); }
    return ir('/asesores?v=formularios&diag=1&msg=' + encodeURIComponent(msg));
  }
  if (p === '/asesores/presencial' && m === 'POST') { await guardarPresencial(request, env, yo, ASESORES_PORTAL.map((a) => a.nombre)); return ir('/asesores?v=reuniones'); }
  if (p === '/asesores/presencial/estado' && m === 'POST') { await estadoPresencial(request, env, yo); return ir('/asesores?v=reuniones'); }
  if (p.startsWith('/asesores/noticias/') && yo.rol === 'admin') { const r = await rutaNoticiasAdmin(request, env, url, yo); if (r) return r; }
  if (p.startsWith('/asesores/comentarios/') && yo.rol === 'admin') { const r = await rutaComentariosAdmin(request, env, url); if (r) return r; }
  // Consentimientos de la base de la campaña de activación: solo la administradora general (no en "ver como").
  if (p.startsWith('/asesores/consentimientos/') && yo.general) { const r = await rutaConsentimientoAdmin(request, env, url, yo); if (r) return r; }
  const vistas = ['inicio', 'chats', 'reuniones', 'leads', 'formularios', 'recursos', ...(yo.rol === 'admin' ? ['marketing', 'encuestas', 'noticias', 'comentarios', 'brokers'] : []), 'consentimientos'];
  const vista = vistas.includes(url.searchParams.get('v')) ? url.searchParams.get('v') : 'inicio';
  const dias = [7, 30, 90, 365].includes(Number(url.searchParams.get('dias'))) ? Number(url.searchParams.get('dias')) : 30;
  // Un ejecutivo comercial solo se ve a sí mismo; un administrador elige (vacío = todo el equipo).
  const ver = yo.rol === 'asesor' ? yo : ASESORES_PORTAL.find((a) => a.email === url.searchParams.get('ver')) || null;
  const q = yo.rol === 'admin' && ver ? '&ver=' + encodeURIComponent(ver.email) : '';
  if (vista === 'recursos') return marco(yo, vista, await vistaRecursos(env, yo, ver), q);
  if (vista === 'noticias') return marco(yo, vista, await vistaNoticiasAdmin(env, yo, url), q);
  if (vista === 'comentarios') return marco(yo, vista, await vistaComentarios(env, url), q);
  if (vista === 'marketing') return marco(yo, vista, await vistaMarketing(env, url), '');
  if (vista === 'brokers') return marco(yo, vista, await vistaBrokers(env, url), '');
  if (vista === 'consentimientos') return marco(yo, vista, yo.general ? await vistaConsentimientos(env, url) : (LISTAS_PDF[yo.nombre] ? await vistaAltaIntencion(env, yo) + '<div style="margin-top:26px"></div>' + await vistaListaPdf(env, yo, '/asesores?v=consentimientos') : await vistaAltaIntencion(env, yo)), '');
  if (vista === 'formularios') return marco(yo, vista, await vistaFormularios(env, yo, ver, url, dias, q), q);
  if (vista === 'chats') {
    const dias = [7, 30, 90].includes(Number(url.searchParams.get('dias'))) ? Number(url.searchParams.get('dias')) : 30;
    const cab = `<h1>${ver ? 'Chats de WhatsApp' + (yo.rol === 'admin' ? ' · ' + esc(ver.nombre) : '') : 'Chats de WhatsApp · todo el equipo'}</h1><p class="sub">${ver && yo.rol !== 'admin' ? 'Solo los chats que atiendes tú en respond.io.' : 'Chats que atienden los ejecutivos comerciales en respond.io.'} Se actualiza cada 5 minutos. Para responder, entra a la <a href="${BANDEJA_WHATSAPP}" target="_blank" rel="noopener">bandeja de respond.io</a>.</p>
<div class="barra">${[7, 30, 90].map((d) => `<a class="chip ${d === dias ? 'on' : ''}" href="/asesores?v=chats&dias=${d}${q}">Últimos ${d} días</a>`).join('')}${selectorAsesor(yo, 'chats', dias, ver)}</div>${bloqueInforme(yo, ver)}`;
    return marco(yo, vista, cab + await vistaChatsPortal(env, ver ? ver.nombre : null, dias), q);
  }
  const datos = await cargar(env);
  if (vista === 'leads') datos.notas = await notasDe(env, 'sim', datos.sims.map((s) => s.id)).catch(() => ({}));
  const pres = vista === 'reuniones' ? bloquePresenciales(await listaPresenciales(env, ver ? ver.nombre : null), { conAsesor: yo.rol === 'admin', asesores: ASESORES_PORTAL.map((a) => a.nombre), yo }) : '';
  const cuerpo = vista === 'reuniones' ? vistaReuniones(yo, ver, datos, dias, q) + pres : vista === 'leads' ? (ver && LISTAS_PDF[ver.nombre] ? await vistaAltaIntencion(env, ver, '/asesores?v=leads' + q) + '<div style="margin-top:26px"></div>' + await vistaListaPdf(env, ver, '/asesores?v=leads' + q) + '<div style="margin-top:26px"></div>' : '') + vistaLeads(yo, ver, datos, dias, q) + (ver && ver.grupo == null ? '<div style="margin-top:26px"></div>' + await vistaAltaIntencion(env, ver, '/asesores?v=leads' + q) : '') : vista === 'encuestas' ? vistaEncuestas(yo, ver, datos, dias, q) : vistaInicio(yo, ver, datos, dias, q, vista === 'inicio' || !['reuniones','leads','encuestas'].includes(vista) ? await resumenInicio(env, ver ? ver.nombre : null, dias).catch(() => null) : null);
  return marco(yo, vista, cuerpo, q + (dias !== 30 ? '&dias=' + dias : ''));
}
