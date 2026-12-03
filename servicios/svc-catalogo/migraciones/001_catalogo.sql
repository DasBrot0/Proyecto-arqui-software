-- Base `catalogo` (ADR-CAT-04): productos con atributos JSONB, categorías, stock, cargas masivas,
-- reglas de moderación, outbox y eventos procesados.

CREATE TABLE IF NOT EXISTS categoria (
  id UUID PRIMARY KEY,
  nombre TEXT NOT NULL,
  padre_id UUID REFERENCES categoria (id),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS producto (
  id UUID PRIMARY KEY,
  vendedor_id UUID NOT NULL,
  categoria_id UUID REFERENCES categoria (id),
  titulo TEXT NOT NULL,
  descripcion TEXT NOT NULL DEFAULT '',
  precio NUMERIC(12, 2) NOT NULL CHECK (precio >= 0),
  -- El stock nunca queda negativo aunque lleguen pagos simultáneos (RF-CAT-11)
  stock INTEGER NOT NULL CHECK (stock >= 0),
  activo BOOLEAN NOT NULL DEFAULT true,
  oculto_por_suspension BOOLEAN NOT NULL DEFAULT false,
  estado_moderacion TEXT NOT NULL DEFAULT 'publicado'
    CHECK (estado_moderacion IN ('publicado', 'en_revision')),
  atributos JSONB NOT NULL DEFAULT '{}'::jsonb,
  unidades_vendidas INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS producto_vendedor ON producto (vendedor_id);

-- Movimientos de stock por pedido: permiten reponer exactamente lo descontado al cancelar
CREATE TABLE IF NOT EXISTS movimiento_stock (
  id BIGSERIAL PRIMARY KEY,
  pedido_id UUID NOT NULL,
  producto_id UUID NOT NULL REFERENCES producto (id),
  cantidad INTEGER NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('DESCUENTO', 'REPOSICION')),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS movimiento_stock_pedido ON movimiento_stock (pedido_id);

CREATE TABLE IF NOT EXISTS regla_moderacion (
  id BIGSERIAL PRIMARY KEY,
  tipo TEXT NOT NULL CHECK (tipo IN ('termino', 'expresion')),
  valor TEXT NOT NULL,
  activo BOOLEAN NOT NULL DEFAULT true
);

-- Cargas masivas: el worker toma las pendientes con FOR UPDATE SKIP LOCKED
CREATE TABLE IF NOT EXISTS carga (
  id UUID PRIMARY KEY,
  vendedor_id UUID NOT NULL,
  archivo TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'PENDIENTE'
    CHECK (estado IN ('PENDIENTE', 'PROCESANDO', 'COMPLETADA', 'CANCELADA', 'FALLIDA')),
  cancelar BOOLEAN NOT NULL DEFAULT false,
  filas_leidas INTEGER NOT NULL DEFAULT 0,
  filas_validas INTEGER NOT NULL DEFAULT 0,
  filas_rechazadas INTEGER NOT NULL DEFAULT 0,
  errores JSONB NOT NULL DEFAULT '[]'::jsonb,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Filas ya validadas y sanitizadas; se publican todas juntas al terminar la carga
CREATE TABLE IF NOT EXISTS carga_fila (
  carga_id UUID NOT NULL REFERENCES carga (id) ON DELETE CASCADE,
  producto_id UUID NOT NULL,
  datos JSONB NOT NULL,
  PRIMARY KEY (carga_id, producto_id)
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
