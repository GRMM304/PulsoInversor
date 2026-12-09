/* Landings de embudo (t1 Oscar, t2 Fadi): el video parte solo, en silencio y en bucle.
   Al tocarlo (aviso "activar el sonido") vuelve al inicio con sonido; al terminar queda solo el botón de WhatsApp. */
(function () {
  var f = document.querySelector('.lpg-vsl'); if (!f) return;
  var v = f.querySelector('video'), b = f.querySelector('.vsl-play'), fin = f.querySelector('.vsl-fin'), otra = f.querySelector('.vsl-otra');
  function play() { var q = v.play(); if (q && q.catch) q.catch(function () {}); }
  v.muted = true; play(); // si el navegador bloquea el autoplay, queda la portada con el botón de play

  b.addEventListener('click', function () {
    v.loop = false; v.muted = false; v.currentTime = 0; v.controls = true;
    f.classList.add('con-sonido'); b.hidden = true; play();
    if (window.pulsoMedir) pulsoMedir('video_sonido');
  });
  v.addEventListener('ended', function () {
    if (!f.classList.contains('con-sonido')) return;
    v.controls = false; fin.hidden = false;
  });
  otra.addEventListener('click', function () { fin.hidden = true; v.currentTime = 0; v.controls = true; play(); });
})();
