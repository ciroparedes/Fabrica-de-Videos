---
name: postproduccion
description: Diagnosticar composición, sincronía y mezcla de un corte.
---

# Diagnóstico de un corte

Lee el [contrato de montaje](../../../docs/contrato-montaje.md) y consulta `npm run fabrica -- status --project ID`. Este diagnóstico se usa al investigar una incidencia. El video creativo terminado se entrega directamente sin crítica. Para analizarlo usa el candidato de trabajo del mismo SHA-256 en `work/reviews/creative-…`.

| Corte | Archivo del episodio | Tamaño |
| --- | --- | --- |
| `animatic` (opcional) | `work/animatic/editorial.json` | 540 × 960 |
| `experiment` (opcional) | `work/experiment/editorial.json` | 540 × 960 |
| `episode` (predeterminado) | `data/editorial.json` | 1080 × 1920 |

```sh
npm run fabrica -- render preview --project ID --cut animatic
npm run fabrica -- render preview --project ID --cut episode --range-ms 0:3000
```

El intervalo se expresa en milisegundos y debe quedar dentro del corte. Omite `--range-ms` para verlo entero. La salida indica la ruta `preview` de `candidate.mp4` en `work/reviews/`. Nunca leas ni extraigas fotogramas de `output/final.mp4`.

En una escena Python, `npm run fabrica -- render preview --project ID --frames 0,45,120` genera fotogramas y una hoja de contacto con el reloj real. Revisa el motor y los tiempos de dibujo, composición y codificación en `work/workflow-metrics.json` del proyecto. Si falta una toma contrasta su intervalo y `handoff` con la acción que permanece en pantalla.

En proyectos con ensayo consulta `work/rehearsal.json` y `work/workflow-metrics.json`. Las copias se conservan en `work/reviews` del episodio. Los ensayos v2 acreditan los pasajes de `after`. Si hubo una edición, `replaced` conserva la evidencia anterior. En v1 las lecturas corresponden a `before`. El estado `verified` acredita cobertura técnica. En v2 `assessment` distingue las observaciones registradas, las que faltan y las dudas del director. La comprensión del público requiere una evaluación aparte.

1. Revisa la copia con audio y contrasta los instantes críticos con `report.json`. Distingue las observaciones de las mediciones de pico, sonoridad e inteligibilidad. Para comprobar un dictamen usa el candidato completo de la misma huella SHA-256.
2. Comprueba palabras, impactos y silencios con `data/alignment.json` si existe o `data/voice-clock.json` en su defecto. Mantén intactos la voz a 1×, su ganancia 1, el reloj y `data/technical.json`. Ajusta solo las pistas añadidas y los recursos propios del episodio.
3. Consulta `director.json`, `visual.json`, `blind.json` y `review.json` si ya se generaron. Escucha los intervalos de `mix.intelligibility.risks` en la mezcla. Si la voz limpia está bien, deja el ataque expresivo y atenúa solo lo que interfiere. Únicamente el coordinador puede iniciar una revisión de voz por una discrepancia confirmada en la toma. Conserva los dictámenes y los archivos de control. Una corrección acotada puede reutilizar el detalle previo de imagen y audio idénticos fuera de la zona afectada.
   Revisa los contactos y saltos de `points` a 30 fps. Comprueba posición, escala, apoyo, oclusión, reacción y ataque audible antes, durante y después del cambio. Un destello deliberado puede ser correcto. Los tiempos de un fragmento son relativos al primer fotograma de la vista previa.
4. Una vista previa sirve para diagnóstico. Para corregir y entregar usa `npm run fabrica -- workflow resume --runner codex --project ID`. Solo el modo publicación incluye lecturas a ciegas y crítica independiente.
