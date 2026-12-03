-- Base `pagos` (instancia propia, ADR-PAG-03): libro mayor de doble entrada en céntimos, cobros con
-- clave de idempotencia única, retenciones por subpedido, compensaciones (Compensating Transaction),
-- comisiones con vigencia, liquidaciones, comprobantes, conciliaciones, eventos procesados y outbox.

CREATE TABLE IF NOT EXISTS cobros (
  id UUID PRIMARY KEY,
  pedido_id UUID NOT NULL,
  comprador_id UUID,
  idempotency_key TEXT NOT NULL UNIQUE,
  huella TEXT NOT NULL,
  monto_centimos BIGINT NOT NULL CHECK (monto_centimos > 0),
  moneda TEXT NOT NULL DEFAULT 'PEN',
  estado TEXT NOT NULL CHECK (estado IN ('pendiente', 'confirmado', 'rechazado', 'cancelado')),
  referencia_pasarela TEXT UNIQUE,
  url_pago TEXT,
  motivo_rechazo TEXT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmado_en TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS cobros_pendientes ON cobros (creado_en) WHERE estado = 'pendiente';
CREATE INDEX IF NOT EXISTS cobros_confirmados ON cobros (confirmado_en);

CREATE TABLE IF NOT EXISTS retenciones (
  id UUID PRIMARY KEY,
  cobro_id UUID NOT NULL REFERENCES cobros (id),
  pedido_id UUID NOT NULL,
  subpedido_id UUID NOT NULL UNIQUE,
  vendedor_id UUID NOT NULL,
  monto_centimos BIGINT NOT NULL CHECK (monto_centimos >= 0),
  monto_reembolsado_centimos BIGINT NOT NULL DEFAULT 0,
  tasa_comision NUMERIC(6, 4) NOT NULL,
  comision_centimos BIGINT NOT NULL DEFAULT 0,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  estado TEXT NOT NULL CHECK (estado IN ('PENDIENTE_PAGO', 'RETENIDA', 'EN_DISPUTA',
    'EN_COMPENSACION', 'LIBERADA', 'REEMBOLSADA', 'CANCELADA')),
  entregado_en TIMESTAMPTZ,
  reclamo_hasta TIMESTAMPTZ,
  disputa_id UUID,
  liberada_en TIMESTAMPTZ,
  liquidacion_id UUID,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (monto_reembolsado_centimos <= monto_centimos)
);
CREATE INDEX IF NOT EXISTS retenciones_pedido ON retenciones (pedido_id);
CREATE INDEX IF NOT EXISTS retenciones_liberables ON retenciones (reclamo_hasta) WHERE estado = 'RETENIDA';

-- Libro mayor: los asientos no se modifican; cada asiento suma cero
CREATE TABLE IF NOT EXISTS asientos (
  id UUID PRIMARY KEY,
  tipo TEXT NOT NULL,
  referencia TEXT NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS movimientos (
  id BIGSERIAL PRIMARY KEY,
  asiento_id UUID NOT NULL REFERENCES asientos (id),
  cuenta TEXT NOT NULL,
  monto_centimos BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS movimientos_cuenta ON movimientos (cuenta);

-- Verifica al confirmar la transacción que cada asiento suma cero
CREATE OR REPLACE FUNCTION verificar_asiento_cuadrado() RETURNS trigger AS $$
BEGIN
  IF (SELECT COALESCE(SUM(monto_centimos), 0) FROM movimientos WHERE asiento_id = NEW.asiento_id) <> 0 THEN
    RAISE EXCEPTION 'Asiento % descuadrado', NEW.asiento_id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS asiento_cuadrado ON movimientos;
CREATE CONSTRAINT TRIGGER asiento_cuadrado AFTER INSERT ON movimientos
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verificar_asiento_cuadrado();

-- Tasa de comisión por categoría con fecha de vigencia (ESC-PAG-12)
CREATE TABLE IF NOT EXISTS comisiones (
  id BIGSERIAL PRIMARY KEY,
  categoria TEXT NOT NULL,
  tasa NUMERIC(6, 4) NOT NULL CHECK (tasa >= 0 AND tasa < 1),
  vigente_desde TIMESTAMPTZ NOT NULL
);
INSERT INTO comisiones (categoria, tasa, vigente_desde)
SELECT 'general', 0.1000, '2026-01-01T00:00:00Z'
WHERE NOT EXISTS (SELECT 1 FROM comisiones WHERE categoria = 'general');

-- Cuenta de liquidación del vendedor; el número va cifrado por campo (ADR-TAC-PAG-07)
CREATE TABLE IF NOT EXISTS cuentas_bancarias (
  vendedor_id UUID PRIMARY KEY,
  banco TEXT NOT NULL,
  numero_cifrado TEXT NOT NULL,
  numero_indice_ciego TEXT NOT NULL,
  bloqueada_hasta TIMESTAMPTZ,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Compensating Transaction: un paso por subpedido, PENDIENTE -> EJECUTADA / FALLIDA (con reintentos)
CREATE TABLE IF NOT EXISTS compensaciones (
  id UUID PRIMARY KEY,
  retencion_id UUID NOT NULL REFERENCES retenciones (id),
  cobro_id UUID NOT NULL REFERENCES cobros (id),
  pedido_id UUID NOT NULL,
  subpedido_id UUID NOT NULL,
  vendedor_id UUID NOT NULL,
  motivo TEXT NOT NULL CHECK (motivo IN ('pedido_cancelado', 'disputa_a_favor_comprador', 'disputa_parcial')),
  monto_centimos BIGINT NOT NULL CHECK (monto_centimos > 0),
  total BOOLEAN NOT NULL,
  ajuste_liquidacion BOOLEAN NOT NULL DEFAULT false,
  idempotency_key TEXT NOT NULL UNIQUE,
  estado TEXT NOT NULL CHECK (estado IN ('PENDIENTE', 'EJECUTADA', 'FALLIDA')),
  intentos INTEGER NOT NULL DEFAULT 0,
  ultimo_error TEXT,
  reembolso_pasarela_id TEXT,
  correlation_id TEXT NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  ejecutada_en TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS compensaciones_pendientes ON compensaciones (creado_en) WHERE estado <> 'EJECUTADA';

CREATE TABLE IF NOT EXISTS liquidaciones (
  id UUID PRIMARY KEY,
  estado TEXT NOT NULL CHECK (estado IN ('ABIERTA', 'CERRADA')),
  total_centimos BIGINT NOT NULL DEFAULT 0,
  vendedores INTEGER NOT NULL DEFAULT 0,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Orden de transferencia por vendedor
CREATE TABLE IF NOT EXISTS liquidacion_detalle (
  liquidacion_id UUID NOT NULL REFERENCES liquidaciones (id),
  vendedor_id UUID NOT NULL,
  monto_centimos BIGINT NOT NULL CHECK (monto_centimos > 0),
  estado TEXT NOT NULL DEFAULT 'ORDEN_GENERADA',
  PRIMARY KEY (liquidacion_id, vendedor_id)
);

-- Comprobante electrónico de cada comisión (RES-04)
CREATE TABLE IF NOT EXISTS comprobantes (
  id UUID PRIMARY KEY,
  retencion_id UUID NOT NULL UNIQUE REFERENCES retenciones (id),
  vendedor_id UUID NOT NULL,
  monto_comision_centimos BIGINT NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('PENDIENTE', 'EMITIDO', 'FALLIDO')),
  intentos INTEGER NOT NULL DEFAULT 0,
  numero TEXT,
  ultimo_error TEXT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS conciliaciones (
  id UUID PRIMARY KEY,
  fecha DATE NOT NULL,
  cobros_revisados INTEGER NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS conciliacion_diferencias (
  id BIGSERIAL PRIMARY KEY,
  conciliacion_id UUID NOT NULL REFERENCES conciliaciones (id),
  tipo TEXT NOT NULL CHECK (tipo IN ('FALTA_EN_QHATU', 'FALTA_EN_PASARELA', 'MONTO_DISTINTO')),
  referencia TEXT NOT NULL,
  cobro_id UUID,
  monto_qhatu_centimos BIGINT,
  monto_pasarela_centimos BIGINT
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
