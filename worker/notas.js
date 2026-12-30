// Comentarios de los ejecutivos comerciales sobre sus leads (pedido de Felipe Jaña vía la usuaria, 30-dic-2026).
// Tabla notas_lead: tipo 'alta' (contacto de alta intención, ref = código PI-…) o 'sim' (simulación, ref = id).
// Cada comentario queda con su autor y fecha; solo lo ve el equipo en el portal. No se editan ni se borran desde el portal.
import { esc } from './comun.js';

let lista = false;
export async function tablaNotas(env) {
  if (lista) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS notas_lead (id INTEGER PRIMARY KEY AUTOINCREMENT, tipo TEXT, ref TEXT, fecha TEXT, autor TEXT, texto TEXT)').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS notas_lead_ref ON notas_lead (tipo, ref)').run();
  lista = true;
}

// { ref: [{fecha, autor, texto}, …] } para varias referencias de un tipo.
export async function notasDe(env, tipo, refs) {
  await tablaNotas(env);
  const out = {};
  if (!refs.length) return out;
  const r = await env.DB.prepare('SELECT ref, fecha, autor, texto FROM notas_lead WHERE tipo = ? AND ref IN (SELECT value FROM json_each(?)) ORDER BY fecha')
    .bind(tipo, JSON.stringify(refs.map(String))).all();
  for (const n of r.results || []) (out[n.ref] ||= []).push(n);
  return out;
}

const fCorta = (iso) => new Date(iso).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

// Celda con los comentarios y un campo para agregar uno (si puede comentar).
export function celdaNotas(tipo, ref, lista_, volver, puede) {
  const ns = lista_ || [];
  const previos = ns.map((n) => `<div style="margin:0 0 6px;font-size:13px;line-height:1.35"><b>${esc(n.autor.split(' ')[0])}</b> <small style="color:var(--g)">${esc(fCorta(n.fecha))}</small><br>${esc(n.texto).replace(/\n/g, '<br>')}</div>`).join('');
  const form = puede ? `<form method="post" action="/asesores/notas" style="display:flex;gap:6px;align-items:flex-start;margin-top:4px">
<input type="hidden" name="tipo" value="${esc(tipo)}"><input type="hidden" name="ref" value="${esc(ref)}"><input type="hidden" name="volver" value="${esc(volver)}">
<textarea name="texto" rows="1" required maxlength="1000" placeholder="Agregar comentario…" style="min-width:170px;min-height:36px;font-size:13px;padding:6px 8px"></textarea><button class="btn peq" type="submit">Guardar</button></form>` : '';
  return `<td style="min-width:220px">${previos}${form || (previos ? '' : '<small style="color:var(--g)">—</small>')}</td>`;
}

// POST /asesores/notas. puedeComentar(tipo, ref) decide si esta persona puede comentar ese lead.
export async function guardarNota(request, env, yo, puedeComentar) {
  const f = await request.formData();
  const tipo = String(f.get('tipo') || ''), ref = String(f.get('ref') || '').slice(0, 40), texto = String(f.get('texto') || '').trim().slice(0, 1000);
  const volver = String(f.get('volver') || '');
  if (['alta', 'sim'].includes(tipo) && ref && texto && await puedeComentar(tipo, ref)) {
    await tablaNotas(env);
    await env.DB.prepare('INSERT INTO notas_lead (tipo, ref, fecha, autor, texto) VALUES (?,?,?,?,?)').bind(tipo, ref, new Date().toISOString(), yo.nombre, texto).run();
  }
  return volver.startsWith('/asesores') ? volver : '/asesores';
}
