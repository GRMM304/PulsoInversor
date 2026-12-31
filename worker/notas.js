// Seguimiento de leads en el portal (pedido de Felipe Jaña vía la usuaria, 30-dic-2026): cada ejecutivo comercial deja
// comentarios y marca la etapa de sus leads. Tabla notas_lead: tipo 'alta' (contacto de alta intención, ref = código PI-…)
// o 'sim' (simulación, ref = id); etapa = la que marcó en ese registro (vacía si solo comentó).
// La etapa actual es la del último registro con etapa; sin registros es «Por contactar».
// Un lead está «sin movimiento» si no está cerrado y no tiene registros en SIN_MOV_H horas desde que se asignó o desde el último.
// Solo lo ve el equipo en el portal. No se borra desde el portal. Cada persona puede editar el texto de su último
// comentario («Editar nota», pedido de la usuaria 31-dic-2026); queda marcado como editado.
import { esc } from './comun.js';

export const ETAPAS = ['Por contactar', 'Contactado', 'No contesta', 'Se envía correo', 'Reunión agendada', 'En evaluación', 'Invirtió', 'Descartado'];
const CERRADAS = ['Invirtió', 'Descartado'];
const TONO = { 'Por contactar': '', Contactado: 'ok', 'No contesta': 'wait', 'Se envía correo': 'wait', 'Reunión agendada': 'ok', 'En evaluación': 'ok', Invirtió: 'ok', Descartado: 'no' };
export const SIN_MOV_H = 48;

let lista = false;
export async function tablaNotas(env) {
  if (lista) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS notas_lead (id INTEGER PRIMARY KEY AUTOINCREMENT, tipo TEXT, ref TEXT, fecha TEXT, autor TEXT, texto TEXT)').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS notas_lead_ref ON notas_lead (tipo, ref)').run();
  await env.DB.prepare('ALTER TABLE notas_lead ADD COLUMN etapa TEXT').run().catch(() => {});
  await env.DB.prepare('ALTER TABLE notas_lead ADD COLUMN editado TEXT').run().catch(() => {});
  lista = true;
}

// { ref: [{fecha, autor, texto, etapa}, …] } para varias referencias de un tipo, en orden de fecha.
export async function notasDe(env, tipo, refs) {
  await tablaNotas(env);
  const out = {};
  if (!refs.length) return out;
  const r = await env.DB.prepare('SELECT id, ref, fecha, autor, texto, etapa, editado FROM notas_lead WHERE tipo = ? AND ref IN (SELECT value FROM json_each(?)) ORDER BY fecha, id')
    .bind(tipo, JSON.stringify(refs.map(String))).all();
  for (const n of r.results || []) (out[n.ref] ||= []).push(n);
  return out;
}

export const etapaDe = (ns) => ((ns || []).filter((n) => n.etapa).pop() || {}).etapa || 'Por contactar';
// desde = cuándo se asignó el lead (ISO). Sin movimiento: abierto y sin registros en SIN_MOV_H horas.
export function sinMovimiento(ns, desde, ahora = Date.now()) {
  if (CERRADAS.includes(etapaDe(ns))) return false;
  const ult = (ns || []).length ? ns[ns.length - 1].fecha : desde;
  return !!ult && ahora - Date.parse(ult) > SIN_MOV_H * 3600e3;
}
export const pillEtapa = (e) => `<span class="pill ${TONO[e] || ''}">${esc(e)}</span>`;

// Fila de indicadores por etapa + «sin movimiento», con filtro en la tabla (data-etapa / data-quieto en cada <tr>).
export function resumenEtapas(items, idTabla) {
  const cuenta = Object.fromEntries(ETAPAS.map((e) => [e, 0]));
  let quietos = 0;
  for (const x of items) { cuenta[x.etapa] = (cuenta[x.etapa] || 0) + 1; if (x.quieto) quietos++; }
  const chip = (txt, n, attr, tono = '') => `<button type="button" class="chip" data-filtro="${esc(attr)}" style="${tono}">${esc(txt)} <b>${n}</b></button>`;
  return `<div class="barra" id="${idTabla}-filtros" style="flex-wrap:wrap;gap:6px;margin:10px 0">${chip('Todos', items.length, '')}${chip('Sin movimiento +' + SIN_MOV_H + ' h', quietos, 'quieto', quietos ? 'border-color:#d98b00;color:#7a5b00' : '')}${ETAPAS.map((e) => chip(e, cuenta[e] || 0, 'etapa:' + e)).join('')}</div>
<script>(function(){var f=document.getElementById(${JSON.stringify(idTabla + '-filtros')});if(!f)return;f.addEventListener('click',function(ev){var b=ev.target.closest('[data-filtro]');if(!b)return;var v=b.getAttribute('data-filtro');f.querySelectorAll('[data-filtro]').forEach(function(x){x.classList.toggle('on',x===b);});document.querySelectorAll('#${idTabla} tr[data-etapa]').forEach(function(tr){var si=!v||(v==='quieto'?tr.getAttribute('data-quieto')==='1':'etapa:'+tr.getAttribute('data-etapa')===v);if(si)tr.removeAttribute('data-oculta');else tr.setAttribute('data-oculta','');tr.style.display=si?'':'none';});if(window.pags&&window.pinta)pags.forEach(function(p){p.pag=1;pinta(p);});});})();</script>`;
}
// Atributos para cada <tr> que usa el filtro.
export const attrFila = (etapa, quieto) => ` data-etapa="${esc(etapa)}" data-quieto="${quieto ? 1 : 0}"${quieto ? ' style="background:#FFF9E6"' : ''}`;

const fCorta = (iso) => new Date(iso).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

// Celda de seguimiento: etapa actual, historial (etapas y comentarios) y formulario para registrar (si puede).
// sinInvirtio: en simulaciones «Invirtió» se marca con su propio botón (registra en el CRM y Meta), no aquí.
export function celdaNotas(tipo, ref, lista_, volver, puede, { quieto = false, sinInvirtio = false, autor = '' } = {}) {
  const ns = lista_ || [];
  const actual = etapaDe(ns);
  const previos = ns.map((n) => `<div style="margin:0 0 6px;font-size:13px;line-height:1.35"><b>${esc(String(n.autor || '').split(' ')[0])}</b> <small style="color:var(--g)">${esc(fCorta(n.fecha))}</small>${n.etapa ? ' · ' + esc(n.etapa) : ''}${n.editado ? ' <small style="color:var(--g)">(editado)</small>' : ''}${n.texto ? '<br>' + esc(n.texto).replace(/\n/g, '<br>') : ''}</div>`).join('');
  // Último comentario con texto de quien mira: se puede editar.
  const mio = autor ? ns.filter((n) => n.autor === autor && n.texto).pop() : null;
  const opciones = ETAPAS.filter((e) => !(sinInvirtio && e === 'Invirtió')).map((e) => `<option${e === actual ? ' selected' : ''}>${esc(e)}</option>`).join('');
  const form = puede ? `<form method="post" action="/asesores/notas" style="display:grid;gap:6px;margin-top:4px">
<input type="hidden" name="tipo" value="${esc(tipo)}"><input type="hidden" name="ref" value="${esc(ref)}"><input type="hidden" name="volver" value="${esc(volver)}">
<select name="etapa" style="min-height:34px;font-size:13px;padding:4px 6px">${opciones}</select>
<div style="display:flex;gap:6px;align-items:flex-start"><textarea name="texto" rows="1" maxlength="1000" placeholder="Comentario (opcional)" style="min-width:150px;min-height:34px;font-size:13px;padding:6px 8px"></textarea><button class="btn peq" type="submit">Guardar</button>${mio ? `<button class="btn peq" type="button" data-editar="${esc(mio.id)}" data-texto="${esc(mio.texto)}" onclick="var f=this.form,t=f.texto,e=f.editar;if(e.value){e.value='';t.value='';f.etapa.disabled=false;this.textContent='Editar nota';f.querySelector('[type=submit]').textContent='Guardar';}else{e.value=this.dataset.editar;t.value=this.dataset.texto;t.rows=3;f.etapa.disabled=true;this.textContent='Cancelar';f.querySelector('[type=submit]').textContent='Guardar cambio';t.focus();}">Editar nota</button>` : ''}</div><input type="hidden" name="editar" value=""></form>` : '';
  return `<td style="min-width:240px"><div style="margin:0 0 6px">${pillEtapa(actual)}${quieto ? ` <span class="pill wait">Sin movimiento +${SIN_MOV_H} h</span>` : ''}</div>${previos}${form}</td>`;
}

// POST /asesores/notas. Guarda la etapa (si cambió) y el comentario (si hay). puedeComentar(tipo, ref) decide el acceso.
export async function guardarNota(request, env, yo, puedeComentar) {
  const f = await request.formData();
  const tipo = String(f.get('tipo') || ''), ref = String(f.get('ref') || '').slice(0, 40), texto = String(f.get('texto') || '').trim().slice(0, 1000);
  let etapa = String(f.get('etapa') || '');
  if (!ETAPAS.includes(etapa)) etapa = '';
  const volver = String(f.get('volver') || '');
  // Editar el texto de un comentario propio (no cambia la etapa ni la fecha).
  const editar = parseInt(f.get('editar'), 10);
  if (editar > 0) {
    if (['alta', 'sim'].includes(tipo) && ref && await puedeComentar(tipo, ref)) {
      await tablaNotas(env);
      await env.DB.prepare("UPDATE notas_lead SET texto = ?, editado = ? WHERE id = ? AND tipo = ? AND ref = ? AND autor = ? AND (? <> '' OR (etapa IS NOT NULL AND etapa <> ''))")
        .bind(texto, new Date().toISOString(), editar, tipo, ref, yo.nombre, texto).run();
    }
    return volver.startsWith('/asesores') ? volver : '/asesores';
  }
  if (['alta', 'sim'].includes(tipo) && ref && (texto || etapa) && await puedeComentar(tipo, ref)) {
    await tablaNotas(env);
    if (etapa) {
      const u = await env.DB.prepare("SELECT etapa FROM notas_lead WHERE tipo = ? AND ref = ? AND etapa IS NOT NULL AND etapa <> '' ORDER BY fecha DESC, id DESC LIMIT 1").bind(tipo, ref).first();
      if ((u ? u.etapa : 'Por contactar') === etapa) etapa = '';
    }
    if (texto || etapa) await env.DB.prepare('INSERT INTO notas_lead (tipo, ref, fecha, autor, texto, etapa) VALUES (?,?,?,?,?,?)').bind(tipo, ref, new Date().toISOString(), yo.nombre, texto, etapa || null).run();
  }
  return volver.startsWith('/asesores') ? volver : '/asesores';
}
