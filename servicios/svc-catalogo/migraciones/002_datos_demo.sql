-- Datos de demostración (solo entornos de desarrollo y staging): los mismos productos de la demo
-- de observabilidad (0.2.3) para que el flujo de compra funcione al levantar docker compose.
INSERT INTO categoria (id, nombre, padre_id) VALUES
  ('55555555-5555-4555-8555-555555555555', 'Artesanía', NULL),
  ('55555555-5555-4555-8555-555555555556', 'Textiles', '55555555-5555-4555-8555-555555555555'),
  ('55555555-5555-4555-8555-555555555557', 'Alimentos', NULL)
ON CONFLICT (id) DO NOTHING;

INSERT INTO producto (id, vendedor_id, categoria_id, titulo, descripcion, precio, stock, activo, version)
VALUES
  ('11111111-1111-4111-8111-111111111111', '44444444-4444-4444-8444-444444444444',
   '55555555-5555-4555-8555-555555555556', 'Chompa de alpaca', '<p>Tejida a mano en Puno</p>',
   59.90, 12, true, 3),
  ('22222222-2222-4222-8222-222222222222', '44444444-4444-4444-8444-444444444444',
   '55555555-5555-4555-8555-555555555555', 'Cerámica de Chulucanas', '<p>Pieza única</p>',
   120.00, 0, true, 7),
  ('33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444',
   '55555555-5555-4555-8555-555555555557', 'Café de Villa Rica', '<p>Tostado medio, 250 g</p>',
   15.50, 40, false, 1)
ON CONFLICT (id) DO NOTHING;

INSERT INTO regla_moderacion (tipo, valor) VALUES ('termino', 'replica'), ('termino', 'imitacion');
