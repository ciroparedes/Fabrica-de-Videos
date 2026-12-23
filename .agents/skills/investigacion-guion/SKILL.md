---
name: investigacion-guion
description: Interpretar el encargo y desarrollar la locución y el enfoque audiovisual antes de grabar a Ciro. Preservar guiones definitivos.
---

# Investigación y guion

Para episodios completos sigue el flujo de [Fábrica de Videos](../fabrica-videos/SKILL.md). Conserva el encargo y las referencias explícitas. Con `--script-file` o `--reuse-voice`, respeta las palabras originales.

## Guion generado

El director recibe primero el encargo, la [guía narrativa](../../../packages/production/narrative.md) y la personalidad de Studio. El perfil orienta la expresión oral según la situación, incluso sin presentador. Después recibe la dirección artística, la [guía de autoría](../../plugins/fabrica-agents/agents/fabrica_creator_editorial.md) y las indicaciones de entrega. El chat no añade ejemplos ni plantillas.

En creativo, el director investiga y escribe la locución en un turno. En `brief.json`, `singlePromise` recoge lo que el público podrá explicar, hacer, decidir o sentir según el encargo original. Conserva la pregunta aunque la historia se apoye en un ejemplo. Cita literalmente el comienzo en `narrativeBasis.opening` y el pasaje que cumple la promesa o da pie a mostrarla en `narrativeBasis.payoff`. Para un concepto interesa dónde se reconoce lo que lo distingue. Para un proceso, dónde se aprecia qué cambió y por qué. El remate puede venir después.

En `evidence` incluye el pasaje, enlace y fragmento que respalda cada hecho relevante. En creativo con `narrativeVersion=2`, usa `narrativeMode=explanation` para divulgación y explicaciones, y `other` en los demás encargos. En una explicación concreta `openingVisual` desde la primera frase. En `storyBeats` marca con `bridge` el fin de la conexión inicial, con `cause` el inicio de la demostración y con `effect` su consecuencia. Describe lo que se ve y qué revela. Usa las anclas del guion, `durationMs=0` y `sound=voice`. Reserva pausas adicionales por separado.

El coordinador calcula la huella, valida los materiales y continúa a voz sin otra lectura. Si hace falta, permite una sola reparación de metadatos con el texto congelado. Ante un bloqueo, conserva el proyecto y reanuda con `workflow resume`.

## Solo en publicación

El coordinador guarda 00-guion/brief.json, research.md y script-draft.md mediante research save. Recupera los pasajes citados y los entrega a una revisión factual independiente sin herramientas. La primera lectura editorial recibe solo la locución. Después se contrasta con el encargo y las instrucciones narrativas y de voz conservadas en el proyecto. Examina la continuidad, el motivo de cada giro, los posibles puntos de pérdida de interés y el pasaje que cumple la expectativa de apertura. En guiones literales solo se revisa el respaldo factual.

Solo el autor puede corregir y tiene hasta dos oportunidades según los dictámenes. Cada cambio exige otra lectura independiente del guion y sus fuentes. El guion manual se conserva literalmente durante cualquier reparación del respaldo documental. Un hecho sin resolver bloquea la voz e identifica su pasaje. Los datos de la revisión quedan en 00-guion/audit-seal.json. Si falta aprobación, continúa el mismo proyecto con workflow resume.
