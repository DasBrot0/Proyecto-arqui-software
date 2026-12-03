-- Base `pedidos` (ADR-PED-04): pedidos y subpedidos con máquina de estados en tabla, historial,
-- eventos procesados y outbox. Montos en céntimos enteros.

CREATE TABLE IF NOT EXISTS pedido (
  id UUID PRIMARY KEY,
  comprador_id UUID NOT NULL,
  estado TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  distrito TEXT NOT NULL,
  direccion TEXT NOT NULL,
  correo TEXT,
  telefono TEXT,
  subtotal_centimos BIGINT NOT NULL CHECK (subtotal_centimos >= 0),
  envio_centimos BIGINT NOT NULL CHECK (envio_centimos >= 0),
  total_centimos BIGINT NOT NULL CHECK (total_centimos >= 0),
  cobro_id UUID,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Un doble clic o un reintento del navegador devuelve el mismo pedido
  UNIQUE (comprador_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS pedido_comprador ON pedido (comprador_id, creado_en DESC);

CREATE TABLE IF NOT EXISTS subpedido (
  id UUID PRIMARY KEY,
  pedido_id UUID NOT NULL REFERENCES pedido (id),
  vendedor_id UUID NOT NULL,
  estado TEXT NOT NULL,
  subtotal_centimos BIGINT NOT NULL CHECK (subtotal_centimos >= 0),
  envio_centimos BIGINT NOT NULL CHECK (envio_centimos >= 0),
  plazo_dias INTEGER NOT NULL,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS subpedido_pedido ON subpedido (pedido_id);
CREATE INDEX IF NOT EXISTS subpedido_vendedor ON subpedido (vendedor_id);

CREATE TABLE IF NOT EXISTS item (
  id BIGSERIAL PRIMARY KEY,
  subpedido_id UUID NOT NULL REFERENCES subpedido (id),
  producto_id UUID NOT NULL,
  cantidad INTEGER NOT NULL CHECK (cantidad > 0),
  precio_unitario_centimos BIGINT NOT NULL CHECK (precio_unitario_centimos >= 0)
);

CREATE TABLE IF NOT EXISTS historial_estado (
  id BIGSERIAL PRIMARY KEY,
  entidad TEXT NOT NULL CHECK (entidad IN ('pedido', 'subpedido')),
  entidad_id UUID NOT NULL,
  estado_origen TEXT,
  estado_destino TEXT NOT NULL,
  motivo TEXT NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS historial_entidad ON historial_estado (entidad_id);

-- Máquina de estados en tabla (ESC-PED-10): una transición nueva es una fila, no código
CREATE TABLE IF NOT EXISTS transicion_estado (
  entidad TEXT NOT NULL CHECK (entidad IN ('pedido', 'subpedido')),
  estado_origen TEXT NOT NULL,
  estado_destino TEXT NOT NULL,
  evento TEXT NOT NULL,
  PRIMARY KEY (entidad, estado_origen, estado_destino, evento)
);

INSERT INTO transicion_estado (entidad, estado_origen, estado_destino, evento) VALUES
  ('pedido', 'pendiente_pago', 'pagado', 'PagoConfirmado'),
  ('pedido', 'pendiente_pago', 'cancelado', 'PagoRechazado'),
  ('pedido', 'pendiente_pago', 'cancelado', 'Cancelacion'),
  ('pedido', 'pagado', 'cancelado', 'Cancelacion'),
  ('pedido', 'pagado', 'entregado', 'EntregaConfirmada'),
  ('pedido', 'cancelado', 'reembolsado', 'ReembolsoEmitido'),
  ('pedido', 'entregado', 'reembolsado', 'ReembolsoEmitido'),
  ('subpedido', 'pendiente_pago', 'en_preparacion', 'PagoConfirmado'),
  ('subpedido', 'pendiente_pago', 'cancelado', 'PagoRechazado'),
  ('subpedido', 'pendiente_pago', 'cancelado', 'Cancelacion'),
  ('subpedido', 'en_preparacion', 'cancelado', 'Cancelacion'),
  ('subpedido', 'en_preparacion', 'enviado', 'ListoDespacho'),
  ('subpedido', 'en_preparacion', 'entregado', 'EntregaConfirmada'),
  ('subpedido', 'enviado', 'entregado', 'EntregaConfirmada'),
  ('subpedido', 'cancelado', 'reembolsado', 'ReembolsoEmitido'),
  ('subpedido', 'entregado', 'reembolsado', 'ReembolsoEmitido')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS outbox (
  id BIGSERIAL PRIMARY KEY,
  event_id UUID NOT NULL UNIQUE,
  tipo TEXT NOT NULL,
  version INTEGER NOT NULL,
  contenido JSONB NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  publicado_en TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS outbox_pendientes ON outbox (id) WHERE publicado_en IS NULL;

CREATE TABLE IF NOT EXISTS evento_procesado (
  event_id UUID PRIMARY KEY,
  tipo TEXT NOT NULL,
  procesado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
