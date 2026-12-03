-- Base `logistica` (ADR-LOG-03): modelo común de estados, equivalencias por courier, tarifas y
-- cobertura por distrito, envíos con datos del destinatario cifrados, outbox y eventos procesados.

-- modo_integracion es la marca del Strangler Fig: ARCHIVO (importador diario) o API (webhooks)
CREATE TABLE IF NOT EXISTS courier (
  id TEXT PRIMARY KEY,
  nombre TEXT NOT NULL,
  modo_integracion TEXT NOT NULL CHECK (modo_integracion IN ('ARCHIVO', 'API')),
  activo BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS cobertura (
  courier_id TEXT NOT NULL REFERENCES courier (id),
  distrito TEXT NOT NULL,
  activo BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY (courier_id, distrito)
);

-- Montos en céntimos
CREATE TABLE IF NOT EXISTS tarifa (
  courier_id TEXT NOT NULL REFERENCES courier (id),
  distrito_origen TEXT NOT NULL,
  distrito_destino TEXT NOT NULL,
  tarifa_base INTEGER NOT NULL, -- hasta 1 kg
  tarifa_kg_adicional INTEGER NOT NULL,
  plazo_dias INTEGER NOT NULL,
  vigente_desde DATE NOT NULL DEFAULT CURRENT_DATE,
  PRIMARY KEY (courier_id, distrito_origen, distrito_destino, vigente_desde)
);

-- Tarifa de respaldo por distrito (cuando ningún courier cubre la ruta)
CREATE TABLE IF NOT EXISTS tarifa_respaldo (
  distrito TEXT PRIMARY KEY,
  costo INTEGER NOT NULL,
  plazo_dias INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS equivalencia_estado (
  courier_id TEXT NOT NULL REFERENCES courier (id),
  estado_externo TEXT NOT NULL,
  estado_comun TEXT NOT NULL,
  PRIMARY KEY (courier_id, estado_externo)
);

CREATE TABLE IF NOT EXISTS transicion_permitida (
  estado_origen TEXT NOT NULL,
  estado_destino TEXT NOT NULL,
  PRIMARY KEY (estado_origen, estado_destino)
);

CREATE TABLE IF NOT EXISTS envio (
  id UUID PRIMARY KEY,
  subpedido_id UUID NOT NULL UNIQUE,
  pedido_id UUID NOT NULL,
  vendedor_id UUID NOT NULL,
  comprador_id UUID,
  courier_id TEXT REFERENCES courier (id),
  guia TEXT,
  estado TEXT NOT NULL,
  distrito_destino TEXT NOT NULL,
  direccion_cifrada TEXT NOT NULL, -- cifrada por campo (ADR-TAC-LOG-06)
  unidades INTEGER NOT NULL,
  estado_actualizado_en TIMESTAMPTZ NOT NULL,
  entregado_en TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS envio_guia ON envio (courier_id, guia) WHERE guia IS NOT NULL;
CREATE INDEX IF NOT EXISTS envio_pedido ON envio (pedido_id);

CREATE TABLE IF NOT EXISTS estado_envio (
  id BIGSERIAL PRIMARY KEY,
  envio_id UUID NOT NULL REFERENCES envio (id),
  estado TEXT NOT NULL,
  estado_original TEXT,
  fecha_courier TIMESTAMPTZ NOT NULL,
  recibido_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS estado_envio_envio ON estado_envio (envio_id, id);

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

-- Datos iniciales (desarrollo): dos couriers con API y uno que aún entrega archivo
INSERT INTO courier (id, nombre, modo_integracion) VALUES
  ('courier-rapido', 'Rápido Express', 'API'),
  ('courier-andino', 'Andino Envíos', 'API'),
  ('courier-provincia', 'Provincia Cargo', 'ARCHIVO')
ON CONFLICT DO NOTHING;

INSERT INTO cobertura (courier_id, distrito)
SELECT c.id, d.distrito
  FROM courier c
 CROSS JOIN (VALUES ('miraflores'), ('san isidro'), ('santiago de surco'), ('lince'),
                    ('cercado de lima'), ('ate'), ('callao'), ('san juan de lurigancho')) AS d (distrito)
 WHERE NOT (c.id = 'courier-rapido' AND d.distrito IN ('callao', 'san juan de lurigancho'))
ON CONFLICT DO NOTHING;

INSERT INTO tarifa (courier_id, distrito_origen, distrito_destino, tarifa_base, tarifa_kg_adicional, plazo_dias)
SELECT o.courier_id, o.distrito, d.distrito,
       CASE o.courier_id WHEN 'courier-rapido' THEN 1000 WHEN 'courier-andino' THEN 1200 ELSE 900 END,
       CASE o.courier_id WHEN 'courier-rapido' THEN 200 WHEN 'courier-andino' THEN 150 ELSE 250 END,
       CASE o.courier_id WHEN 'courier-rapido' THEN 1 WHEN 'courier-andino' THEN 2 ELSE 3 END
  FROM cobertura o
  JOIN cobertura d ON d.courier_id = o.courier_id
ON CONFLICT DO NOTHING;

INSERT INTO tarifa_respaldo (distrito, costo, plazo_dias)
SELECT distrito, 1500, 3 FROM cobertura GROUP BY distrito
ON CONFLICT DO NOTHING;
INSERT INTO tarifa_respaldo (distrito, costo, plazo_dias) VALUES ('arequipa', 2500, 5)
ON CONFLICT DO NOTHING;

INSERT INTO equivalencia_estado (courier_id, estado_externo, estado_comun) VALUES
  ('courier-rapido', 'PICKED_UP', 'RECOGIDO'),
  ('courier-rapido', 'IN_TRANSIT', 'EN_TRANSITO'),
  ('courier-rapido', 'OUT_FOR_DELIVERY', 'EN_REPARTO'),
  ('courier-rapido', 'DELIVERED', 'ENTREGADO'),
  ('courier-rapido', 'FAILED_ATTEMPT', 'FALLIDO'),
  ('courier-rapido', 'RETURNED', 'DEVUELTO'),
  ('courier-andino', 'RECOLECTADO', 'RECOGIDO'),
  ('courier-andino', 'EN_RUTA', 'EN_TRANSITO'),
  ('courier-andino', 'EN_REPARTO', 'EN_REPARTO'),
  ('courier-andino', 'ENTREGADO', 'ENTREGADO'),
  ('courier-andino', 'NO_ENTREGADO', 'FALLIDO'),
  ('courier-andino', 'DEVUELTO', 'DEVUELTO'),
  ('courier-provincia', '10', 'RECOGIDO'),
  ('courier-provincia', '20', 'EN_TRANSITO'),
  ('courier-provincia', '30', 'EN_REPARTO'),
  ('courier-provincia', '40', 'ENTREGADO'),
  ('courier-provincia', '50', 'FALLIDO'),
  ('courier-provincia', '60', 'DEVUELTO')
ON CONFLICT DO NOTHING;

INSERT INTO transicion_permitida (estado_origen, estado_destino) VALUES
  ('CREADO', 'GUIA_GENERADA'), ('CREADO', 'ANULADO'),
  ('GUIA_GENERADA', 'RECOGIDO'), ('GUIA_GENERADA', 'EN_TRANSITO'), ('GUIA_GENERADA', 'ANULADO'),
  ('RECOGIDO', 'EN_TRANSITO'), ('RECOGIDO', 'EN_REPARTO'), ('RECOGIDO', 'FALLIDO'),
  ('EN_TRANSITO', 'EN_REPARTO'), ('EN_TRANSITO', 'ENTREGADO'), ('EN_TRANSITO', 'FALLIDO'),
  ('EN_REPARTO', 'ENTREGADO'), ('EN_REPARTO', 'FALLIDO'),
  ('FALLIDO', 'EN_REPARTO'), ('FALLIDO', 'DEVUELTO')
ON CONFLICT DO NOTHING;
