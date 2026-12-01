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
    v.addEventListener('play', function () { if (!hechos.inicio) { hechos.inicio = 1; medir('video_inicio'); } });
    v.addEventListener('timeupdate', function () {
      if (!v.duration) return;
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
