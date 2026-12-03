-- Disputas coreografiadas (Choreography, 8.2): el subpedido entregado pasa a `en_disputa` con
-- DisputaAbierta; con DisputaResuelta a favor del vendedor vuelve a `entregado`, y si se reembolsa
-- (a favor del comprador o parcial) pasa a `reembolsado` con ReembolsoEmitido.
INSERT INTO transicion_estado (entidad, estado_origen, estado_destino, evento) VALUES
  ('subpedido', 'entregado', 'en_disputa', 'DisputaAbierta'),
  ('subpedido', 'en_disputa', 'entregado', 'DisputaResuelta'),
  ('subpedido', 'en_disputa', 'reembolsado', 'ReembolsoEmitido')
ON CONFLICT DO NOTHING;
