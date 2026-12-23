---
name: flow-presentador
description: Dirige las tomas del presentador y los planos de apoyo en Google Flow 9:16 usando Personaje_Ciro (enteros 4–15s a 1.0x, saltando Modo: visual) vía Chrome local CDP en oleadas de 4, con gate fonético híbrido wav2vec2 -> faster-whisper, OCR y Save-Best.
---

# Presentador en Google Flow — Etapa 3 (`flow` + `montage`)

En episodios nuevos el director elige sobre el reloj definitivo cuándo aparece Ciro y cómo se integra en la escena. Puede usar la toma completa, un busto o un círculo en posiciones y trayectorias libres. El coordinador guarda las palabras y los tiempos en data/presenter.json. Para @personaje_ciro usa el diálogo extraído de la voz y la interpretación del director. Los planos de apoyo se generan por separado en un editor sin personaje y se integran como recursos mudos. La producción visual avanza en paralelo. Con `--no-presenter` se omite este recorrido. Los proyectos anteriores conservan su modalidad.

Para producir o reanudar usa siempre `workflow run` o `workflow resume`. El coordinador gestiona la partición, generación y recuperación. No fuerces todas las escenas ni borres el historial del proyecto en Flow.

## 1. Comandos

```sh
npm run fabrica -- flow accounts                               # cuentas y preferencias locales
npm run fabrica -- flow account [--account ID]                 # último estado local
npm run fabrica -- flow account [--account ID] --verify        # comprueba acceso, Ciro y saldo en esa cuenta
npm run fabrica -- flow login [--account ID]                   # solo si falta sesión en ese perfil
npm run fabrica -- flow partition --project <id>               # uso interno del coordinador
npm run fabrica -- flow run --project <id> --montage --visual-fallback
npm run fabrica -- flow run --project <id> --dry-run           # inventario sin generación
npm run fabrica -- flow status --project <id>
npm run fabrica -- flow collect --project <id> [--scene <N>]
npm run fabrica -- montage run --project <id>
```

Para comprobar el acceso sin generar contenido, usa `flow account --verify`. Solo `liveVerified: true` acredita el acceso en esa consulta. `configurationVerified: true` confirma el perfil de generación. Si hay discrepancias, revisa `configurationIssue` y los valores observados. Una discrepancia de ajustes no invalida la sesión. «Configurado» muestra la última verificación guardada. Ante `FLOW_AUTH_REQUIRED` usa «Iniciar sesión» en Configuración → Google Flow. La cuenta se verifica de nuevo al terminar. Si falta únicamente el editor o el personaje, revisa el proyecto de Ciro. La producción con presentador comprueba el acceso en su propia sesión.

El campo `creditBalance` contiene el último saldo observado y su fecha (`remaining`, `checkedAt`). Es nulo hasta la primera lectura. Al terminar una tanda se actualiza en la sesión ya abierta. Usa el botón «Verificar sesión y saldo» o `--verify` para actualizarlo a petición. No estimes el saldo a partir del coste ni programes consultas periódicas.

Para pruebas aisladas, identifica la cuenta solicitada con `flow accounts` y fija `--flow-account ID` al iniciar el proyecto. La selección explícita permanece aislada al reanudar. Sin selección se usa la predeterminada y solo se admiten respaldos autorizados y preparados ante un fallo local previo a la primera reserva. Ante avisos de Google conserva la cuenta y respeta el bloqueo. Cada cuenta debe tener el mismo personaje guardado como `Personaje_Ciro`.

## 2. Protocolo operativo (`4 + N`)

En la comprobación de acceso, `characterCiroVerified` acredita la presencia en la biblioteca. `bindingVerified` confirma que el editor reconoce la entidad en la instrucción. Si hay un borrador, se conserva y se informa `FLOW_COMPOSER_OCCUPIED`. Un problema de selección no requiere renovar una sesión válida. `prepared` exige también los ajustes de generación correctos.

Cada aparición sigue la voz real. El director elige una intención oral completa por toma. En `full-action`, `acting` dirige el gesto, la mirada y el encuadre en Flow. El montaje local usa `handoff` para conectar la actuación con la escena y `path` para su trayectoria. El director puede ajustar esa trayectoria mediante `presenterLayout` sin repetir la toma. El director ve y escucha las tomas completas disponibles con la voz maestra antes de terminar la composición. Si la lectura falla tras un reintento, adapta la gráfica sin depender de los gestos y comunica la incidencia. La visibilidad puede acortarse mediante `presenterCuts` sin tocar el diálogo. Recupera tomas por solicitud expresa con `workflow resume --project ID --retry-presenter`.

- **Transporte CDP local.** Chrome local vía Node CDP en el perfil propio de la cuenta. Conserva la sesión original en `.runtime/flow/profile` y las adicionales en `.runtime/flow/accounts/ID/profile`. Evita herramientas de navegador del chat para operar Flow.
- **Envíos.** Hasta cuatro tomas por tanda de forma predeterminada, con un mínimo de 10 s entre envíos de la cuenta. El reloj se conserva al reanudar. Usa **Video → Ingredientes → Omni 1.2 Flash → 9:16 → 720p → x1**. El diálogo y el fondo proceden de `buildFlowPromptScaffoldEn` en `packages/core/projects.cjs`.
- **Avisos.** Respeta el plazo de Flow o la pausa local registrada en `flow account`. Ante actividad inusual, un límite de frecuencia o una interrupción del servicio, detén la interacción y conserva la tanda para recuperarla después. La cuota y el saldo insuficiente permiten recoger tomas previas. Los avisos de generación no exigen iniciar sesión otra vez. Mantén el perfil existente y conserva los borradores. Si Google solicita una verificación humana, detén el envío y deja que el usuario la complete.
- **Gate fonético + OCR + *Save-Best*:** Tier 1 (`Wav2Vec2` MPS, `coverage >= 0.88`, `!tailTruncated`) comparte caché con `montage` y escala a Tier 2 (`faster-whisper`) solo en dudosos; OCR rechaza subtítulos quemados. Reintenta `1` vez (`+1 s` hasta `15 s` si `tailTruncated`) guardando la mejor toma.
- **Actuación.** Vision aprovecha las ventanas habladas para detectar un cierre persistente de los labios. Un resultado incierto no dispara otro intento. Cuando el director pide expresamente otra interpretación, comparte el segundo intento con las correcciones. Se prioriza la reparación de un fallo y se conserva la mejor toma según articulación y ajuste de tiempo.
- **Apoyos.** El coordinador atiende work/flow-requests.json en la misma sesión después de las tomas de Ciro. Genera cada plano por texto con estilo descrito por el director. Un envío por identificador. La recuperación conserva el historial separado y el recurso sin audio.
- **Recuperación.** Antes de enviar se comprueban la selección exacta de Ciro, el perfil y la duración de cada toma. Se registra el intento antes del clic. Un envío de resultado incierto se busca en las tarjetas existentes antes de considerar otro intento. Conserva los archivos y el diagnóstico local si cambió la interfaz.
- **Reenvío excepcional.** Solo si el usuario pide expresamente volver a generar una toma con envío incierto, ejecuta `FABRICA_FLOW_RETRY_UNCERTAIN_SCENE=N npm run fabrica -- workflow resume --project ID --retry-presenter` con el número de escena sin ceros iniciales. Limita la recuperación a esa escena. Tras cinco minutos y una recogida previa sin resultado, permite como máximo un segundo envío si un nuevo recorrido completo del proyecto original no encuentra la tarjeta ni generaciones pendientes. Conserva el historial y respeta las pausas y avisos de Flow.
- **Entrega.** Las tomas se reproducen silenciadas a tiempo con la voz maestra. En plano completo, `integrateBackground` permite ver la escena detrás de Ciro. Si falla el recorte, se conserva el plano completo opaco con su gráfica frontal. Solo el busto recurre al círculo. Si falta una toma, queda visible la imagen del director. Comunica las sustituciones indicadas por `delivery.presenter` sin detener la entrega.
