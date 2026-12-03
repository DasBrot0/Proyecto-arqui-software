-- Navegación por categorías cuando la búsqueda está en modo degradado (RF-CAT-06, ESC-CAT-01):
-- GET /v1/categorias/:id/productos lista los productos visibles de una categoría sin OpenSearch.
CREATE INDEX IF NOT EXISTS producto_categoria ON producto (categoria_id, actualizado_en DESC);
