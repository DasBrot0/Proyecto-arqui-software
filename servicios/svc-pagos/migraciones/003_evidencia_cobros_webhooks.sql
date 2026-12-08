ALTER TABLE cobros ADD COLUMN IF NOT EXISTS cargos_enviados INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cobros ADD COLUMN IF NOT EXISTS consultas_estado INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cobros ADD COLUMN IF NOT EXISTS sin_respuesta_en TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS cobros_pedido ON cobros (pedido_id, creado_en DESC);
CREATE INDEX IF NOT EXISTS cobros_recientes ON cobros (creado_en DESC);

CREATE TABLE IF NOT EXISTS webhooks_rechazados (
  id BIGSERIAL PRIMARY KEY,
  motivo TEXT NOT NULL CHECK (motivo IN ('firma_invalida', 'fuera_de_ventana')),
  origen TEXT,
  referencia_declarada TEXT,
  recibido_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhooks_rechazados_recientes ON webhooks_rechazados (recibido_en DESC);
