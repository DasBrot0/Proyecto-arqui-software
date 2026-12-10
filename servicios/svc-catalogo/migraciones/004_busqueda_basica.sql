-- Búsqueda básica de respaldo (ESC-CAT-01, degradación en cascada; ver docs/busqueda/README.md).
-- Cuando OpenSearch no responde y svc-busqueda no tiene una copia del resultado en caché, busca
-- aquí con GET /v1/interno/busqueda-basica: palabras que aparecen en el título o la descripción,
-- sin distinguir mayúsculas ni tildes. No tolera errores de tipeo (eso lo hace OpenSearch).
--
-- unaccent y pg_trgm son extensiones "trusted" desde PostgreSQL 13: las puede crear el dueño de la
-- base, también en Amazon RDS.
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- unaccent() es STABLE (depende del diccionario configurado) y un índice necesita una función
-- IMMUTABLE: se fija el diccionario de forma explícita y se marca la envoltura como IMMUTABLE.
CREATE OR REPLACE FUNCTION texto_busqueda(titulo TEXT, descripcion TEXT) RETURNS TEXT
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT lower(public.unaccent('public.unaccent'::regdictionary, titulo || ' ' || descripcion)) $$;

-- Índice de trigramas: hace que `LIKE '%palabra%'` no recorra toda la tabla. Parcial: solo los
-- productos visibles (la consulta repite las mismas condiciones para que el planificador lo use).
CREATE INDEX IF NOT EXISTS producto_texto_trgm
  ON producto USING gin (texto_busqueda(titulo, descripcion) gin_trgm_ops)
  WHERE activo AND NOT oculto_por_suspension AND estado_moderacion = 'publicado';
