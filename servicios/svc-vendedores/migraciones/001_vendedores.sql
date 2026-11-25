-- Base `vendedores` (ADR-VEN-04): vendedores con documento cifrado por campo, subpedidos entregados,
-- reseñas, agregado de reputación, disputas con mensajes, outbox y eventos procesados.

CREATE TABLE IF NOT EXISTS vendedor (
  id UUID PRIMARY KEY,
  nombre TEXT NOT NULL,
  tipo_documento TEXT NOT NULL CHECK (tipo_documento IN ('DNI', 'RUC')),
  documento_cifrado TEXT NOT NULL, -- AES-256-GCM (ADR-TAC-VEN-11)
  documento_indice TEXT NOT NULL UNIQUE, -- índice ciego HMAC
  categoria TEXT NOT NULL DEFAULT 'general',
  estado TEXT NOT NULL
    CHECK (estado IN ('PENDIENTE', 'VERIFICADO', 'OBSERVADO', 'RECHAZADO', 'SUSPENDIDO')),
  motivo TEXT,
  intentos_verificacion INTEGER NOT NULL DEFAULT 0,
  proximo_intento_en TIMESTAMPTZ,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vendedor_pendientes ON vendedor (proximo_intento_en)
  WHERE estado = 'PENDIENTE';

-- Traducción de EntregaConfirmada: habilita la reseña y la disputa del subpedido
CREATE TABLE IF NOT EXISTS subpedido_entregado (
  subpedido_id UUID PRIMARY KEY,
  pedido_id UUID NOT NULL,
  vendedor_id UUID NOT NULL,
  comprador_id UUID,
  entregado_en TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS resena (
  id UUID PRIMARY KEY,
  subpedido_id UUID NOT NULL UNIQUE REFERENCES subpedido_entregado (subpedido_id),
  vendedor_id UUID NOT NULL,
  comprador_id UUID NOT NULL,
  calificacion SMALLINT NOT NULL CHECK (calificacion BETWEEN 1 AND 5),
  comentario TEXT NOT NULL DEFAULT '',
  creada_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS resena_vendedor ON resena (vendedor_id, creada_en DESC);

-- Agregado incremental (ADR-VEN-05)
CREATE TABLE IF NOT EXISTS reputacion (
  vendedor_id UUID PRIMARY KEY,
  cantidad INTEGER NOT NULL DEFAULT 0,
  suma INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS disputa (
  id UUID PRIMARY KEY,
  subpedido_id UUID NOT NULL REFERENCES subpedido_entregado (subpedido_id),
  pedido_id UUID NOT NULL,
  vendedor_id UUID NOT NULL,
  comprador_id UUID NOT NULL,
  motivo TEXT NOT NULL,
  evidencias JSONB NOT NULL DEFAULT '[]'::jsonb, -- referencias a S3
  estado TEXT NOT NULL CHECK (estado IN ('ABIERTA', 'RESUELTA')),
  resolucion TEXT CHECK (resolucion IN ('a_favor_comprador', 'a_favor_vendedor', 'parcial')),
  monto_reembolso NUMERIC(12, 2),
  abierta_en TIMESTAMPTZ NOT NULL,
  resuelta_en TIMESTAMPTZ,
  resuelta_por UUID
);
-- Una sola disputa abierta por subpedido
CREATE UNIQUE INDEX IF NOT EXISTS disputa_abierta_unica ON disputa (subpedido_id)
  WHERE estado = 'ABIERTA';

CREATE TABLE IF NOT EXISTS disputa_mensaje (
  id UUID PRIMARY KEY,
  disputa_id UUID NOT NULL REFERENCES disputa (id),
  autor_id UUID NOT NULL,
  texto TEXT NOT NULL,
  evidencia_ref TEXT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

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
