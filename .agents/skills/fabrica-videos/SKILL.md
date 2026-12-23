---
name: fabrica-videos
description: Crear y reanudar episodios completos por el coordinador local de Codex.
---

# Producir un episodio

Ejecuta el encargo de principio a fin en una sola corrida. El coordinador comprueba el entorno al arrancar. Reserva `npm run fabrica -- workflow doctor --runner codex` para diagnóstico. Video Understanding puede subir copias de trabajo a OpenAI. Flow usa la sesión local para Ciro y los planos de apoyo que decida solicitar el director. Con --no-presenter se omiten ambos.

Para una orden explícita de subir un episodio a TikTok sigue «TikTok por pedido expreso en el chat» de AGENTS.md. Usa `npm run fabrica -- tiktok plan --project ID [--account @usuario]` y después `npm run fabrica -- tiktok publish --project ID --account @usuario --sha256 HUELLA` únicamente para la cuenta y la entrega resueltas, sin intentos previos. El modo `--delivery publication` por sí solo termina en la entrega local.

Al crear o reanudar un episodio en cualquiera de los dos modos, usa solo los tres archivos de `delivery.files` para la entrega al usuario. Si falta algún archivo, reanuda el mismo proyecto con `workflow resume`.

1. Enlaza `video` (`output/final.mp4`) sin abrirlo.
2. Enlaza `cover` (`output/portada-tiktok.png`).
3. Lee `description` (`output/descripcion.txt`) y muestra directamente el texto breve con hashtags, listo para copiar.

Mantén el guion, las fuentes y los informes en las carpetas internas del proyecto. Evita generar copias en `projects/exports`, adjuntarlas o enlazarlas en el chat, incluso durante los avances, salvo petición expresa. Omite resúmenes y tiempos de producción en la entrega habitual.

Si el usuario aporta fotos de identidad, pasa `--ciro-photo FOTO` por cada una al crear el episodio. Tienen prioridad sobre la pista de Ciro y las referencias locales de library/editorial/ciro-identity/.

Para cambiar solo la portada de un corte creativo completo usa `npm run fabrica -- workflow resume --runner codex --project ID --regenerate-cover`. Añade `--cover-title TEXTO` para un titular literal y `--cover-brief TEXTO` para las indicaciones del usuario. Se conservan el video, el audio y la descripción. La selección queda en `work/portadas/actual.json` del episodio y la carpeta indicada guarda la portada anterior, el concepto elegido, las instrucciones de generación y la revisión visual. Entrega la nueva imagen en el chat. Si el usuario solo pregunta por un defecto, analízalo sin regenerar.

## Iniciar o continuar

Usa un identificador estable por encargo y reutilízalo ante errores de arranque. Elige una sola forma de inicio.

```sh
npm run fabrica -- workflow run --runner codex --request-id encargo-01 --name "Título" --topic "Encargo" --minutes 0.5
npm run fabrica -- workflow run --runner codex --request-id encargo-02 --name "Mi relato" --script-file ./guion.txt --style dada
```

- El motor se elige al crear el proyecto. `--engine auto` permite elegir entre las entradas disponibles según la acción. El director puede integrar planos 3D en Python o Remotion. Ante una elección expresa usa `--engine python`, `--engine remotion` o `--engine video`. Al reanudar se conserva la selección. Los cortes Python creativos pueden partir solo de `scenes/film.py`. El sistema incorpora los subtítulos de voz salvo que el director los personalice.
- Conserva en `--topic` las palabras del usuario y las precisiones que haya dado en el hilo. Evita completar su petición con una historia, un gancho, ejemplos o recursos elegidos por el chat. En pruebas comparativas reutiliza solo lo que el usuario haya pedido mantener. El título de `--name` identifica el proyecto. Con `--input-file` puedes añadir material de partida al encargo.
- Ciro aparece por defecto en proyectos nuevos. Ante «sin Flow», «sin presentador» o una exclusión equivalente, pasa `--no-presenter` y conserva la narración. `--minutes` es una estimación.
- Usa `--script-file` para narrar literalmente un archivo UTF-8 `.txt` o `.md`. Solo lleva texto hablado. Se conserva el original en `00-guion/manual-script.txt`. En modo creativo pasa directamente a voz. En publicación corrige el respaldo de cualquier objeción factual sin reescribir el texto.
- Si te piden reutilizar también las actuaciones de Ciro, usa `--reuse-voice ID_EPISODIO --reuse-presenter`. Solo se importan las tomas locales vinculadas a esa voz. Se mantienen los intervalos sin actuación y se desactivan los pedidos a Flow. Para una nueva interpretación conserva únicamente `--reuse-voice`.
- Para conservar la locución de un episodio usa `--reuse-voice ID_EPISODIO`. Recupera texto, WAV y tiempos originales. Admite imágenes nuevas. El coordinador selecciona las intervenciones por palabras y divide solo las tomas que necesita Flow, sin alterar el WAV.
- Si el usuario no especifica estilo, omite `--style` para usar el de Configuración → Apariencia y estilo. Para una elección explícita usa `--style ID`, `--style free` o `--style-reference ARCHIVO`. Consulta `npm run fabrica -- styles list`. Para guardar la identidad de un episodio usa `styles save --id NOMBRE --episode ID`. No reemplaces estilos existentes salvo solicitud explícita.

En cuanto se cree el proyecto, usa su identificador para consultar el estado y reanudar. El encargo y el texto se recuperan del proyecto. Reserva otro proyecto para un encargo distinto.

```sh
npm run fabrica -- status --project ID
npm run fabrica -- workflow resume --runner codex --project ID
```

- Para adaptar el copy o el relato de un video indica también `--narrative-reference ARCHIVO` salvo petición de solo extraer texto. Entrega el texto literal con `--script-file` si es literal. Combina la referencia narrativa con cualquier estilo. El director decide qué tramos estudiar. Para limitar el material usa `--reference-range 0:25` en segundos, o `full` si se pide estudiar todo el video. En el encargo conserva las decisiones del usuario y evita fijar utilería, motores o una puesta en escena heredada por comodidad.

## Dirección autónoma

Para comprobar acceso sin crear medios usa `flow account --verify`. Solo si se solicita una prueba técnica con video utiliza `workflow run --test-presenter --request-id ID`. Usa voz, tres intervenciones de Flow y una señal de sincronía local. Una prueba con tema, estilo o historia se produce con el encargo creativo habitual.

Para una cuenta concreta, consulta `flow accounts`, usa `--account ID` en la comprobación y `--flow-account ID` en `workflow run`. Mantenla aislada de la predeterminada y los respaldos. Si la prueba debe excluir la cuenta personal, identifica la de prueba antes de enviar. El coordinador conserva la selección al reanudar.

Cuando se pida recuperar exclusivamente las tomas faltantes de un video creativo, usa `workflow resume --project ID --retry-presenter`. Reutiliza la dirección, el guion, la voz y las tomas presentes. Comprueba `delivery.presenter.missing` para distinguir una recuperación efectiva de la conservación del montaje anterior.

Si la sesión creativa se interrumpió con el montaje y los recursos ya escritos, `workflow resume --project ID --reuse-media` permite terminar desde ese montaje sin solicitar imágenes ni clips externos. Esta opción es incompatible con `--reuse-voice` en la misma orden. Las consultas del director a sus propios ensayos audiovisuales usan archivos normales creados en `work/` del episodio, nunca el archivo de entrega.

Por defecto, `creative` recorre guion, voz, dirección, animación y mezcla hasta el MP4 terminado. Cuando se parte de una idea, el director investiga y escribe en un turno con la [guía narrativa](../../../packages/production/narrative.md) y la personalidad guardada en Studio. Mantén la intención del encargo al pasar del ejemplo al montaje. El coordinador valida los archivos y pasa a voz sin una revisión independiente del guion. Al reanudar, conserva el texto y el perfil del proyecto.

El director puede ensayar pronto los pasajes inciertos. En guiones creativos con `narrativeVersion=2` y `narrativeMode=explanation`, el ensayo del mismo director incluye la primera conexión, la demostración, la respuesta, el cierre y las apariciones o sustituciones de Ciro. Los otros encargos conservan el ensayo focalizado si tienen `rehearsal` activo. El único reintento completa las lecturas pendientes. Si `delivery.rehearsal.status` es `unverified`, entrega el MP4 con el aviso y los intervalos de `missing`. Distingue de la cobertura técnica las dudas de `assessment.unclear`. Subtitula la narración completa sobre el lienzo libre. No inicies auditores ni solicites decisiones entre etapas o al final.

Durante la producción, el director ve y oye con Video Understanding las intervenciones elegidas y disponibles, sincronizadas con la grabación. Decide cuándo, dónde y cómo aparece Ciro si está habilitado. El coordinador reintenta una vez la lectura pendiente. Si falla, la composición evita depender de gestos precisos. Conserva las tomas sin volver a solicitarlas a Flow.

Comunica las incidencias por separado. Señala las sustituciones de `delivery.presenter.missing` con sus intervalos de `delivery.presenter.appearances`. Si `delivery.presenter.performance.unread` contiene identificadores, indica en qué tomas faltó confirmar la lectura audiovisual. La evaluación personal ocurre fuera del flujo.

Si el usuario pide analizar un problema, investígalo antes de decidir si requiere cambiar el sistema. Solo si pide editar un video creativo ya terminado usa `workflow revise --runner codex --project ID --feedback "Cambio solicitado"`. Conserva la voz, el guion y los recursos.

Usa `--delivery publication` exclusivamente por petición expresa, con `workflow run` o `workflow resume --runner codex --project ID`. Este modo añade contraste de fuentes, escucha independiente del WAV, lecturas a ciegas, crítica. Reutiliza la voz y el montaje existentes. La entrega sigue siendo local.

Ante un bloqueo comunica el entorno, el proyecto, la etapa y la causa. Para diagnóstico sigue [postproducción](../postproduccion/SKILL.md). Nunca abras `output/final.mp4`. Conserva los sellos y la biblioteca original, evita editar el coordinador durante la corrida y no relances fases con comandos parciales. No ejecutes `purge` sin petición.
