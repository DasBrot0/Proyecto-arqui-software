ALTER TABLE notificaciones.envio ADD COLUMN pedido_id UUID;
ALTER TABLE notificaciones.envio ADD COLUMN correlation_id TEXT;
CREATE INDEX envio_pedido ON notificaciones.envio(pedido_id);
CREATE INDEX envio_correlacion ON notificaciones.envio(correlation_id);
ALTER TABLE notificaciones.envio DROP CONSTRAINT IF EXISTS envio_canal_check;
CREATE TABLE notificaciones.canal (
  codigo TEXT PRIMARY KEY,
  campo_destino TEXT NOT NULL CHECK (campo_destino IN ('correo','telefono','compradorId')),
  activo BOOLEAN NOT NULL DEFAULT true
);
INSERT INTO notificaciones.canal(codigo,campo_destino,activo) VALUES
  ('correo','correo',true), ('whatsapp','telefono',true), ('push','compradorId',false);
CREATE TABLE notificaciones.preferencia_canal (
  usuario_id UUID NOT NULL,
  canal TEXT NOT NULL REFERENCES notificaciones.canal(codigo),
  activo BOOLEAN NOT NULL,
  PRIMARY KEY (usuario_id,canal)
);
