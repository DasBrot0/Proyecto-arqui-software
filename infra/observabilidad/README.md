# Observabilidad local (demo)

Equivalente local de las métricas, alarmas y avisos de Amazon CloudWatch que usa el diseño en producción (vista 6.4). Sirve para probar el escenario de disponibilidad de `svc-catalogo`: detectar una caída o una tasa de errores alta y avisar al equipo sin que nadie tenga que revisar los logs a mano.

| Componente | URL | Rol |
|---|---|---|
| svc-catalogo | http://localhost:3000/metricas | Expone métricas en formato Prometheus (`prom-client`) |
| Prometheus | http://localhost:9090 | Lee las métricas cada 5 s y evalúa `prometheus/alertas.yml` |
| Alertmanager | http://localhost:9093 | Agrupa las alertas y las envía al receptor |
| notificador | `docker compose logs -f notificador` | Webhook de demo que imprime cada alerta (en producción: Slack, correo o SNS) |
| Grafana | http://localhost:3001 (admin / admin) | Dashboard `Qhatu / svc-catalogo` |

## Uso

```bash
# Desde la raíz del repositorio
docker compose --profile observabilidad up -d --build

# Generar tráfico (otra terminal)
npm run trafico -w @qhatu/svc-catalogo

# Simular que la base falla en el 30% de las consultas -> alerta TasaErroresAlta
PORCENTAJE_FALLAS=30 docker compose --profile observabilidad up -d svc-catalogo

# Simular una caída -> alerta ServicioCaido
docker compose stop svc-catalogo

# Volver a la normalidad (las alertas se resuelven y el notificador recibe "resolved")
PORCENTAJE_FALLAS=0 docker compose --profile observabilidad up -d svc-catalogo
```

En PowerShell, la variable se define antes: `$env:PORCENTAJE_FALLAS=30; docker compose --profile observabilidad up -d svc-catalogo`.

## Reglas de alerta

| Alerta | Condición | Espera |
|---|---|---|
| `ServicioCaido` | `up == 0` (Prometheus no puede leer `/metricas`) | 15 s |
| `TasaErroresAlta` | Más del 5% de respuestas 5xx en los últimos 30 s | 30 s |

Con un scraping cada 5 s, la caída se notifica en menos de 30 s y la tasa de errores en menos de 1 min, lo que cumple la medida del escenario de disponibilidad.
