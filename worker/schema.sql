-- Base D1 pulso-simulaciones: una fila por simulación enviada desde 1.pulsoinversor.cl
CREATE TABLE IF NOT EXISTS simulaciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  creado TEXT NOT NULL,
  nombre TEXT NOT NULL,
  email TEXT NOT NULL,
  telefono TEXT,
  tipo TEXT NOT NULL,
  monto INTEGER,
  grupo INTEGER,
  asesor TEXT,
  seguimiento_estado TEXT,          -- programado / error / sin_firma
  seguimiento_para TEXT,            -- fecha programada del correo de 48 h
  agenda_click TEXT,                -- primera vez que tocó "Agendar reunión"
  agenda_con TEXT,                  -- con quién eligió agendar (tramo de Iván y Felipe)
  agenda_form TEXT,                 -- solicitud por formulario propio (JSON), si no había agenda Brevo
  agendado TEXT,                    -- marcado por el equipo: reunión confirmada
  contactado_click TEXT,            -- tocó "Ya me contactaron"
  encuesta TEXT,                    -- fecha de respuesta
  encuesta_json TEXT,
  satisfaccion INTEGER,
  recomienda INTEGER,
  notas TEXT,
  publicidad INTEGER,              -- 1 si aceptó recibir publicidad (casilla opcional)
  edad INTEGER,
  whatsapp TEXT,                   -- mensaje de Lorenzo por WhatsApp (respond.io): enviado / omitido / error                    -- define el asesor: hasta 40 → Renato; 41+ → Pamela
  seguimiento_enviado TEXT,        -- envío real del correo de 48 h (lo hace el cron; se omite si ya agendó o lo contactaron)
  invirtio TEXT                    -- marcado por el equipo: concretó su inversión (Purchase en Meta)
);
CREATE INDEX IF NOT EXISTS idx_sim_creado ON simulaciones(creado);

-- Reuniones avisadas por Brevo Meetings (webhooks "Meeting booked" y "Meeting cancelled")
CREATE TABLE IF NOT EXISTS reuniones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recibido TEXT NOT NULL,
  evento TEXT NOT NULL,             -- reservada / cancelada
  email TEXT,
  nombre TEXT,
  inicio TEXT,
  fin TEXT,
  reunion TEXT,                     -- meeting_name
  cuenta TEXT,                      -- account_email (usuario Brevo del asesor)
  datos TEXT                        -- JSON completo recibido
);
CREATE INDEX IF NOT EXISTS idx_reu_email ON reuniones(email);

-- Recordatorios de reuniones (24 h, 1 h y 1 minuto antes). Los envía el cron del Worker cada minuto.
CREATE TABLE IF NOT EXISTS recordatorios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  creado TEXT NOT NULL,
  email TEXT NOT NULL,
  nombre TEXT,
  asesor TEXT,
  inicio TEXT NOT NULL,
  fin TEXT,
  url_video TEXT,
  url_cambio TEXT,
  lugar TEXT,
  cancelada TEXT,
  r24 TEXT,                         -- fecha de envío, 'omitido' o 'error: ...'
  r1h TEXT,
  r1m TEXT,
  p1h TEXT,                         -- agradecimiento + encuesta, 1 h después de terminada
  p48 TEXT,                         -- seguimiento (remarketing), 48 h después de terminada (solo si se realizó)
  aviso_asesor TEXT,                -- correo al asesor al terminar: "¿se realizó la reunión?"
  realizada TEXT,                   -- 'si' / 'no' según responde el asesor (fecha en realizada_en)
  realizada_en TEXT,
  noshow TEXT,                      -- correo "¿reagendamos?" si la persona no se presentó
  grabacion TEXT,                   -- enlace de la grabación que pegó el asesor (se envía a Iván y Felipe)
  telefono TEXT                     -- celular de quien agendó (WhatsApp del flujo de reuniones)
);
CREATE INDEX IF NOT EXISTS idx_rec_inicio ON recordatorios(inicio);

-- Conversaciones abiertas en respond.io (para armar la transcripción al cerrarse y dejarla en Brevo)
CREATE TABLE IF NOT EXISTS rio_conversaciones (contacto TEXT PRIMARY KEY, abierta TEXT, canal TEXT);

-- Informe semanal enviado (lunes 10:00 Chile). semana = lunes de la semana informada.
CREATE TABLE IF NOT EXISTS informes (semana TEXT PRIMARY KEY, enviado TEXT, detalle TEXT);

-- Noticias y blog (/noticias). Las tablas también se crean solas al primer uso (worker/noticias.js).
CREATE TABLE IF NOT EXISTS noticias (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE, titulo TEXT, categoria TEXT, fecha TEXT, bajada TEXT, cuerpo TEXT, video_texto TEXT, fuente_url TEXT, publicada INTEGER DEFAULT 0, creado TEXT, actualizado TEXT, autor TEXT);
-- Fotos y video de cada noticia. Los archivos están en Workers KV (NOTICIAS_KV) con la clave medio/<id>/<parte>; url = archivo estático del sitio.
CREATE TABLE IF NOT EXISTS noticias_medios (id INTEGER PRIMARY KEY AUTOINCREMENT, noticia_id INTEGER, tipo TEXT, orden INTEGER, mime TEXT, bytes INTEGER, parte INTEGER, partes INTEGER, subidas INTEGER DEFAULT 0, ancho INTEGER, alto INTEGER, url TEXT, creado TEXT, duracion REAL);

-- Eventos del CRM de Brevo ya informados a Meta (worker/conversiones.js). estado: enviado, antiguo, sin contacto, de agenda.
CREATE TABLE IF NOT EXISTS meta_crm (evento_id TEXT PRIMARY KEY, estado TEXT, fecha TEXT);

-- Referencias de WhatsApp de las landings de campaña (worker/refwa.js)
CREATE TABLE IF NOT EXISTS wa_ref (ref TEXT PRIMARY KEY, landing TEXT, fbc TEXT, fbp TEXT, utm TEXT, creado TEXT, contacto TEXT, vinculado TEXT);
