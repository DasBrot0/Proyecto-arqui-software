-- Esquema propio `notificaciones` dentro de la base `pedidos` (ADR-PED-01), con su propio usuario.
-- El registro de envíos hace al worker idempotente: un envío por (evento, canal).
-- El administrador prepara este esquema antes de arrancar el worker.

CREATE TABLE IF NOT EXISTS notificaciones.envio (
  id BIGSERIAL PRIMARY KEY,
  event_id UUID NOT NULL,
  tipo TEXT NOT NULL,
  canal TEXT NOT NULL CHECK (canal IN ('whatsapp', 'correo')),
  destinatario TEXT NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('ENVIADO', 'FALLIDO', 'DESCARTADO')),
  proveedor_mensaje_id TEXT,
  intentos INTEGER NOT NULL DEFAULT 1,
  error TEXT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (event_id, canal)
);
CREATE INDEX IF NOT EXISTS envio_fallidos ON notificaciones.envio (estado) WHERE estado = 'FALLIDO';
