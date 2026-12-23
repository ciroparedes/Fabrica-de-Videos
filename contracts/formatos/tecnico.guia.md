# Cómo preparar tecnico.formato.json

Este archivo conserva el discurso y el reloj. Se entrega junto con la fuente original y el JSON editorial. El motor comprueba identidad, estructura y referencias; no vuelve a transcribir, interpretar ni corregir lo que se dice.

## Campos principales

| Campo | Tipo / valores | Obligatorio |
| --- | --- | --- |
| `schemaVersion` | "studio-technical-1" | sí |
| `source` | object: sha256, kind, durationMs, video? | sí |
| `timing` | object: unit, origin | sí |
| `language` | string | sí |
| `words` | array (mín. 0 elementos): id, text, startMs, endMs, confidence?, uncertain? | sí |
| `segments` | array (mín. 0 elementos): id, firstWordId, lastWordId | sí |
| `visual` | object: hasPresenter, hasBurnedInCaptions, shots | sí |

- `schemaVersion`: siempre `studio-technical-1`.
- `source.sha256`: SHA-256 de los bytes del archivo original.
- `source.kind`: `audio` o `video`. `source.durationMs` es la duración completa en milisegundos.
- `timing`: exactamente `unit: "milliseconds"`, `origin: "start_of_media"`.
- `words` y `segments`: palabras con `id`, `text`, `startMs` y `endMs` cronológicos; segmentos cubren las palabras exactamente una vez y en orden.
- `visual`: observación espacial del presentador (`hasPresenter`, `shots`, regiones de rostro/cabeza/persona).

El contrato formal generado está en [studio-technical-1.schema.json](../studio-technical-1.schema.json).
