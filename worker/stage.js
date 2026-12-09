// Ambiente de pruebas: stage.pulsoinversor.cl. Además atiende t1 y t2 (landings reales de campaña, ver PORTADA_POR_DOMINIO). (Worker `pulsoinversor-stage`, rama `stage`).
// Sirve el mismo sitio estático que producción, pero sin tocar nada real:
// - No se indexa en Google (X-Robots-Tag) y muestra una etiqueta "STAGE".
// - Apaga Google Analytics y el píxel de Meta: las visitas de prueba no ensucian los informes ni los públicos.
// - No tiene base de datos ni secretos: /api responde "ok" sin guardar ni enviar correos, y /panel, /asesores
//   y /seguimiento no existen aquí.
// Publicar: XDG_CONFIG_HOME=~/.config/pulso-wrangler npx wrangler@4.40.0 deploy -c wrangler.stage.jsonc
// Landings de testimonios con dominio propio: la raíz de cada subdominio muestra su página.
const PORTADA_POR_DOMINIO = { 't1.pulsoinversor.cl': '/testimonio-oscar', 't2.pulsoinversor.cl': '/testimonio-fadi' };
const SIN_SERVIDOR = /^\/(panel|asesores|seguimiento)(\/|$)/;

const STUB = `<script>/* stage: sin Analytics ni píxel */window.fbq=function(){console.info('[stage] Meta',[].slice.call(arguments));};window.fbq.loaded=true;window._fbq=window.fbq;</script>`;
const ETIQUETA = `<div style="position:fixed;top:8px;left:8px;z-index:9999;background:#c0392b;color:#fff;font:700 11px/1 Inter,Arial,sans-serif;letter-spacing:.08em;padding:6px 9px;border-radius:6px;pointer-events:none">STAGE</div>`;

class Cabeza { element(e) { e.prepend(STUB, { html: true }); } }
class Cuerpo { element(e) { e.append(ETIQUETA, { html: true }); } }
class Quitar { element(e) { e.remove(); } }

// Los archivos estáticos de Workers no responden pedidos parciales (Range). Safari en iPhone los exige para
// reproducir video, así que los .mp4 se recortan aquí y se responden con 206.
async function conRango(request, res) {
  if (res.status !== 200 || !/\.mp4$/i.test(new URL(request.url).pathname)) return res;
  const h = new Headers(res.headers); h.set('Accept-Ranges', 'bytes');
  const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') || '');
  if (!m || (m[1] === '' && m[2] === '')) return new Response(res.body, { status: 200, headers: h });
  const buf = await res.arrayBuffer(), total = buf.byteLength;
  let ini, fin;
  if (m[1] === '') { ini = Math.max(0, total - Number(m[2])); fin = total - 1; }
  else { ini = Number(m[1]); fin = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1); }
  if (ini >= total || ini > fin) { h.set('Content-Range', `bytes */${total}`); return new Response(null, { status: 416, headers: h }); }
  h.set('Content-Range', `bytes ${ini}-${fin}/${total}`); h.set('Content-Length', String(fin - ini + 1));
  return new Response(buf.slice(ini, fin + 1), { status: 206, headers: h });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/') && !PORTADA_POR_DOMINIO[url.hostname]) {
      return Response.json({ ok: true, stage: true }, { headers: { 'X-Robots-Tag': 'noindex, nofollow' } });
    }
    if (SIN_SERVIDOR.test(url.pathname) && !PORTADA_POR_DOMINIO[url.hostname]) {
      return new Response('No disponible en stage', { status: 404, headers: { 'X-Robots-Tag': 'noindex, nofollow' } });
    }
    if (url.pathname === '/robots.txt' && !PORTADA_POR_DOMINIO[url.hostname]) {
      return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    const portada = PORTADA_POR_DOMINIO[url.hostname];
    if (portada) {
      // t1 y t2 son landings reales de campaña: sin etiqueta STAGE, con píxel y Analytics.
      // Solo sirven su página y los archivos (assets, favicon, manifest); el resto va al sitio real,
      // para que simuladores y formularios lleguen a producción.
      const esArchivo = /^\/(assets\/|favicon|manifest\.webmanifest|sw\.js)/.test(url.pathname);
      if (url.pathname === '/' || url.pathname === '/index.html') {
        url.pathname = portada;
        const res = await env.ASSETS.fetch(new Request(url, request));
        const r = new Response(res.body, res);
        r.headers.set('X-Robots-Tag', 'noindex, nofollow');
        r.headers.set('Cache-Control', 'no-cache');
        return r;
      }
      if (!esArchivo) return Response.redirect('https://www.pulsoinversor.cl' + url.pathname + url.search, 302);
      return conRango(request, await env.ASSETS.fetch(request));
    }
    const res = await conRango(request, await env.ASSETS.fetch(request));
    const r = new Response(res.body, res);
    r.headers.set('X-Robots-Tag', 'noindex, nofollow');
    r.headers.set('Cache-Control', 'no-store');
    if (!(r.headers.get('Content-Type') || '').includes('text/html')) return r;
    return new HTMLRewriter()
      .on('head', new Cabeza())
      .on('body', new Cuerpo())
      .on('script[src*="googletagmanager.com"]', new Quitar())
      .on('noscript', new Quitar())
      .transform(r);
  },
};
