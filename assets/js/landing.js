/* Medición de las landings de campaña (Gonzalo, Oscar, Fadi).
   Meta (solo eventos estándar: Meta bloquea los personalizados en servicios financieros):
     - ViewContent: una vez, cuando la persona muestra interés (baja la mitad, se queda 15 s o ve el 25% del video).
     - Contact: clic en WhatsApp (lo envía main.js), con el lugar del botón en content_name.
   Google Analytics 4 (pulsoMedir): todo el detalle, con el parámetro "landing" para separar cada página.
     landing_interes, scroll_profundidad (25/50/75/100), tiempo_en_pagina (30/60/120 s),
     video_inicio, video_progreso (25/50/75), video_completo, barra_whatsapp_visible,
     clic_simulador, clic_verifica, clic_resenas_google, contacto_whatsapp (main.js, con "origen" = hero/barra/pasos). */
(function () {
  var marca = document.querySelector('[data-vc]');
  if (!marca) return;
  var landing = marca.getAttribute('data-vc');
  function medir(n, p) { if (window.pulsoMedir) pulsoMedir(n, Object.assign({ landing: landing }, p || {})); }
  function unaVez(clave, fn) { var k = 'lpm_' + location.pathname + '_' + clave; try { if (sessionStorage.getItem(k)) return; sessionStorage.setItem(k, '1'); } catch (e) {} fn(); }

  // Interés: ViewContent en Meta y landing_interes en GA4, una sola vez.
  var interes = false;
  function marcarInteres(motivo) {
    if (interes) return; interes = true;
    if (window.fbq) fbq('track', 'ViewContent', { content_name: landing, content_category: 'Landing' });
    medir('landing_interes', { motivo: motivo });
  }
  setTimeout(function () { marcarInteres('15 segundos'); }, 15000);

  // Profundidad de scroll.
  var hitos = [25, 50, 75, 100], vistos = {};
  function scroll() {
    var h = document.documentElement.scrollHeight - innerHeight;
    var pct = h > 0 ? Math.round(scrollY / h * 100) : 100;
    hitos.forEach(function (m) { if (pct >= m && !vistos[m]) { vistos[m] = 1; medir('scroll_profundidad', { porcentaje: m }); if (m >= 50) marcarInteres('scroll 50%'); } });
  }
  addEventListener('scroll', scroll, { passive: true });

  // Tiempo en la página (solo mientras está visible).
  var seg = 0, marcas = [30, 60, 120];
  setInterval(function () { if (document.visibilityState !== 'visible') return; seg += 5; marcas.forEach(function (m) { if (seg === m) medir('tiempo_en_pagina', { segundos: m }); }); }, 5000);

  // Video del testimonio.
  document.querySelectorAll('.lpg-video video').forEach(function (v) {
    var hechos = {};
    // En las landings de embudo el video parte solo y en silencio: solo se mide desde que la persona activa el sonido.
    v.addEventListener('play', function () { if (v.muted) return; if (!hechos.inicio) { hechos.inicio = 1; medir('video_inicio'); } });
    v.addEventListener('timeupdate', function () {
      if (!v.duration || v.muted) return;
      var pct = v.currentTime / v.duration * 100;
      [25, 50, 75].forEach(function (m) { if (pct >= m && !hechos[m]) { hechos[m] = 1; medir('video_progreso', { porcentaje: m }); if (m === 25) marcarInteres('video 25%'); } });
    });
    v.addEventListener('ended', function () { if (!hechos.fin) { hechos.fin = 1; medir('video_completo'); } });
  });

  // Barra fija de WhatsApp: cuándo aparece (la persona ya pasó la primera pantalla).
  var barra = document.querySelector('.lpg-barra');
  if (barra && 'MutationObserver' in window) {
    new MutationObserver(function () { if (barra.classList.contains('show')) unaVez('barra', function () { medir('barra_whatsapp_visible'); }); })
      .observe(barra, { attributes: true, attributeFilter: ['class'] });
  }

  // Clics a otras secciones.
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href]'); if (!a) return;
    var href = a.getAttribute('href') || '';
    if (/simuladores/.test(href)) medir('clic_simulador', { origen: a.getAttribute('data-origen') || 'texto' });
    else if (/verifica-a-pulso/.test(href)) medir('clic_verifica');
    else if (a.getAttribute('data-medir') === 'resenas_google') medir('clic_resenas_google', { origen: a.classList.contains('lpg-google') ? 'hero' : 'seccion' });
  });
})();

/* Referencia de WhatsApp (t1 = Oscar, t2 = Fadi y demás landings de campaña).
   Cada visita recibe un código corto que se agrega al mensaje: "(ref. Oscar-4F7K)". Al hacer clic se envía al
   servidor junto con el clic del anuncio de Meta (_fbc/_fbp). Cuando el mensaje llega a respond.io, el CRM une
   ese contacto con el anuncio y Meta puede atribuirle la reunión o la inversión (worker/refwa.js). */
(function () {
  var marca = document.querySelector('[data-vc]');
  if (!marca) return;
  // "Testimonio Oscar" → testimonio-oscar
  var landing = marca.getAttribute('data-vc').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  var PREFIJO = { 'testimonio-oscar': 'Oscar', 'testimonio-fadi': 'Fadi' };
  var ABC = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  function nuevoCodigo() {
    var c = '';
    var n = new Uint8Array(4); (window.crypto || window.msCrypto).getRandomValues(n);
    for (var i = 0; i < 4; i++) c += ABC[n[i] % ABC.length];
    return (PREFIJO[landing] || 'Pulso') + '-' + c;
  }
  var clave = 'pulso_ref_' + landing, ref;
  try { ref = sessionStorage.getItem(clave); if (!ref) { ref = nuevoCodigo(); sessionStorage.setItem(clave, ref); } } catch (e) { ref = nuevoCodigo(); }
  function galleta(n) { var m = document.cookie.match('(?:^|; )' + n + '=([^;]*)'); return m ? decodeURIComponent(m[1]) : ''; }
  function clicAnuncio() {
    var fbc = galleta('_fbc');
    var id = new URLSearchParams(location.search).get('fbclid');
    if (!fbc && id) fbc = 'fb.1.' + Date.now() + '.' + id;
    return fbc;
  }
  var enviado = false;
  function enviar() {
    if (enviado) return; enviado = true;
    var q = new URLSearchParams(location.search), utm = [];
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].forEach(function (k) { if (q.get(k)) utm.push(k.slice(4) + '=' + q.get(k)); });
    var datos = JSON.stringify({ ref: ref, landing: landing, fbc: clicAnuncio(), fbp: galleta('_fbp'), utm: utm.join('&') });
    try {
      if (!(navigator.sendBeacon && navigator.sendBeacon('https://www.pulsoinversor.cl/api/ref-wa', new Blob([datos], { type: 'text/plain' }))))
        fetch('https://www.pulsoinversor.cl/api/ref-wa', { method: 'POST', body: datos, keepalive: true, mode: 'no-cors' });
    } catch (e) {}
  }
  // Fase de captura: corre antes de que el navegador abra WhatsApp y antes de la medición de main.js.
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href*="wa.me"]');
    if (!a) return;
    try {
      var u = new URL(a.href), t = u.searchParams.get('text') || '';
      if (t.indexOf('(ref. ') < 0) { u.search = '?text=' + encodeURIComponent((t ? t + ' ' : '') + '(ref. ' + ref + ')'); a.href = u.toString(); }
    } catch (x) {}
    enviar();
  }, true);
})();
