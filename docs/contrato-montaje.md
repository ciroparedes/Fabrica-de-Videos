# Contrato de montaje

Trabaja en la carpeta del episodio, con rutas relativas. Los archivos se interpretan sobre el reloj de la voz, incluso en ensayos parciales. Usa 9:16, 1080 × 1920 y 30 fps para la entrega. Conserva las decisiones del autor al recuperar un proyecto.

## Dibujo en Python

Para un corte creativo en Python basta con escribir `scenes/film.py` con una función `draw(canvas, ctx)`. Recibe un lienzo Skia en coordenadas de 1080 × 1920 y un contexto con acceso por atributo o clave. No hace falta iniciar el codificador, crear un bucle de fotogramas ni pedir subtítulos. Si se omite el archivo editorial el coordinador crea `{"version":2,"entry":"scenes/film.py"}`. Las pistas, eventos, secuencias y opciones adicionales conservan el formato v2.

| Campo | Significado |
|---|---|
| `ctx.frame`, `ctx.fps`, `ctx.t`, `ctx.timeMs` | Índice absoluto desde cero, frecuencia, segundos y milisegundos |
| `ctx.duration`, `ctx.durationMs` | Fotogramas del corte y tiempo de reproducción de esa cuadrícula |
| `ctx.width`, `ctx.height`, `ctx.pixelWidth`, `ctx.pixelHeight` | Tamaño lógico y píxeles reales del render |
| `ctx.words`, `ctx.pauses`, `ctx.captionGroups`, `ctx.caption` | Reloj efectivo, pausas, subtítulos y grupo activo o `None` |
| `ctx.events`, `ctx.sequences`, `ctx.style` | Eventos por identificador, secuencias e identidad del episodio |
| `ctx.assets`, `ctx.episode` | Rutas locales de tipo `pathlib.Path` |

Cada instante debe poder dibujarse de forma independiente. Puedes preparar simulaciones y recursos antes del render y conservar sus generadores en `creative/`. El proceso de escena recibe un entorno reducido, tiene límites de CPU y tiempo, y protege frente a escrituras, conexiones y subprocesos accidentales. Solo ejecuta código local de confianza. El director puede organizar sus archivos y construir técnicas propias.

La composición se realiza en este orden.

1. La escena dibujada con `draw` o el video precalculado.
2. Las actuaciones disponibles de Ciro, sin audio.
3. La función opcional `foreground(canvas, ctx)`. En esta capa `ctx.appearance` contiene la actuación con su posición calculada o `None`. `ctx.progress` representa el avance de la intervención. También se admite una capa externa `presenterOverlay` de `scenes/*.py` con `draw` o `foreground`.
4. Subtítulos automáticos de voz o tratamiento propio mediante `captions(canvas, ctx)`. Los diálogos reservados llevan su traducción prioritaria. En una película precalculada los subtítulos de narración ya deben estar incluidos.

Cuando el perfil fijado indica `"captionTreatment":"progressive"` o su variante histórica `"captionTreatment":"lupa"`, el compositor de Python agrupa frases cortas por puntuación y pausas. Compone el ancho completo antes de revelar cada palabra, arriba a partir de y ≈ 258. La tinta se adapta al fondo. Usa `CAPTION_EMPHASIS = {"w000004", "w000028"}` en `scenes/film.py` para elegir las palabras en bermellón, `set()` para omitir el color o deja que se destaquen cifras y cierres. Se respetan los grupos explícitos y la función `captions` propia. El paquete opcional [tinta-lupa v2](../library/techniques/tinta-lupa/2/README.md) permite ampliar el dibujo en vivo, articularlo, trazar su recorrido y medirlo. También permite seguir al sujeto con la cámara, transmitir un cambio entre piezas y retomar una operación desde el avance anterior. Los episodios con [v1](../library/techniques/tinta-lupa/1/README.md) conservan sus técnicas.

Los ensayos de fragmentos conservan el reloj absoluto. Para una imagen o una hoja de contacto usa `npm run fabrica -- render preview --project ID --frames 0,45,120`. Indica hasta 48 índices absolutos del montaje Python. La copia de trabajo a 540 × 960 queda en `work/reviews/` del episodio. Estas muestras no sustituyen una lectura audiovisual.

En dirección compacta, escribe cada tanda de solicitudes de imágenes o de planos de apoyo en un archivo temporal y renómbralo a `work/image-requests.json` o `work/flow-requests.json`. Entrega una lista completa por tipo y turno. Avanza en las partes independientes mientras se procesan los recursos. Una solicitud idéntica conserva su resultado y su procedencia al reanudar. Si falta Ciro, conserva la función narrativa de la intervención mediante la composición que mejor sirva a la escena.

## Identidad y recursos

El paquete de estilo en data/style-pack/ queda sellado. La identidad audiovisual procede de su perfil. Las composiciones y los tiempos de ejemplos históricos se pueden reinterpretar. En estilo libre o referencia directa fija en data/style.json name, palette, typography, motion, sound, identity, variations y musicAllowed booleano. Conserva fuentes propias y licencias en assets/fonts/ con fonts[] de family, file, licenseFile y sha256.

- Mantén source/master.wav a 1× y ganancia 1. Usa las palabras de data/alignment.json si existe o data/voice-clock.json y su source.durationMs. Ajusta solo las pistas añadidas. Conserva el ataque expresivo, despeja la voz actuando sobre la cola, la banda que interfiere o el instante del efecto. Música original opcional cuando el estilo y el encargo lo permitan.

## Reservas del guion audiovisual

Durante la investigación, cada momento de `storyBeats` lleva un `id` alfanumérico corto que admite guiones. Si quieres conservar una fuente, añade al momento `source` con `file` en la forma `assets/nombre.mp4`, `url` HTTPS de procedencia y `startMs` y `endMs` del recorte. Guarda el archivo original como `nombre.mp4` en la carpeta de fuentes que indica el encargo. Usa nombres ASCII sin espacios. Se admiten MP4, WebM y fotos PNG, JPG o WebP sin tiempos. La fábrica mide y sella los archivos.

En `dialogue` reserva tiempo suficiente para reproducir el recorte con voz original a velocidad real. Añade al momento `subtitles` con elementos `startMs`, `endMs` relativos al inicio del recorte y `text` en español. El motor inserta su sonido y traducción automáticamente.

Si el guion trae `storyBeats`, consulta `data/brief.json`. Cada momento explica su propósito. Una reserva tiene duración positiva y un `id` que enlaza con `pauses` del reloj de voz. Usa el intervalo real `[startMs, endMs)` del reloj para el montaje. La duración del máster ya incluye esas reservas. Las composiciones reciben `pauses` y las palabras de Ciro por separado. Evita mantener un subtítulo anterior visible durante una pausa.

La fuente seleccionada en investigación está sellada en `assets/`. En un momento `dialogue`, sincroniza el video con el inicio de la reserva y con el recorte `source.startMs` a `source.endMs`. La mezcla incorpora automáticamente esa voz original a velocidad real y el compositor muestra los subtítulos en español de `subtitles`. Los tiempos de esos subtítulos son relativos al comienzo del recorte. No repitas el audio ni la traducción. En `silence`, la mezcla silencia todos los añadidos. Para los demás momentos diseña el sonido en las pistas habituales.

Las pruebas, recortes auxiliares y descargas provisionales pueden ir en `work/scratch/`. En proyectos con planificación audiovisual, esta carpeta, las cachés regenerables de imagen y mezcla y las fuentes descartadas se eliminan al completar el paquete. Conserva la puesta en escena editable, sus recursos y sus generadores en los directorios permanentes.

## Herramientas a elección

Consulta el índice de recursos disponibles en `work/techniques.md` o las guías de las técnicas que ya hayas fijado. Aprovecha lo que sirva de su cámara, movimiento, contactos, sonido y exportación. Si creas una utilidad independiente úsala directamente desde creative/reusable/ con su ficha para que sobreviva al proyecto.

Combina recursos propios y de archivo con procedencia y derechos comprobados, ilustración, generadores en creative/, simulaciones o un motor adaptado. Python está en .runtime/python/bin/python y las dependencias JS en packages/postproduccion/node_modules. Inspecciona las técnicas antes de usarlas. Compila en work/ y adapta una copia fuera de creative/techniques/. Para compartir una mejora opcional usada en el episodio, guarda su código autónomo en creative/reusable/<id>/ con README.md, instrucciones de uso y technique.json como `{"name":"Resorte","summary":"Calcula la reacción al contacto","styles":[],"files":["resorte.py"]}`. Excluye escenas de muestra, datos y activos del encargo.

El coordinador puede empezar a procesar las solicitudes mientras dibujas. Para cada lote escribe el JSON completo en un archivo temporal y renómbralo a la ruta indicada en una sola operación.

- Si el encargo habilita planos de apoyo de Flow, elige dónde aportan valor. Describe el plano según el estilo, con sus materiales, iluminación, cámara y movimiento. Deja en work/flow-requests.json una lista como `[{"id":"viaje","durationSec":5,"prompt":"..."}]` y continúa trabajando en la escena. Cada id es único, empieza con letra minúscula y admite hasta 48 letras minúsculas, números o guiones. Un momento por plano, 4 a 15 s enteros, sin menciones, personajes guardados, diálogo ni rótulos. El conector acepta texto. Recibirás video vertical mudo en assets/ para montar libremente. Conserva la voz y crea el sonido en el episodio. Si no llega o desentona usa una alternativa local. Mantén bajo tu control el texto exacto y los contactos físicos decisivos.
- Si necesitas imágenes nuevas, deja work/image-requests.json con una lista como `[{"file":"assets/torre.png","prompt":"…","references":[]}]` y continúa trabajando en la escena. Usa nombres nuevos. Reutilizar solo la voz permite imágenes nuevas.

### Plano opcional de Miniaturas 3D

En un montaje Python o Remotion puedes preparar un intervalo mudo y dibujar por encima. Necesitas Clang con C++17, FFmpeg con libx264rgb, ffprobe y la técnica `miniaturas-3d/1`. El índice de técnicas indica cuándo está disponible. La preparación fija la técnica si aún no está en el episodio. Conserva el generador y sus cabeceras en `creative/`. Ejecuta solo código local de confianza.

Ejemplo para `creative/plano.cpp` con reloj absoluto, incluso al entrar por la mitad.

```cpp
#include "miniaturas.hpp"
using namespace miniaturas;

void draw3d(Model& m, Camera& cam, Light& light, int frame, double t) {
    const float recorrido = shot3d::param("recorrido", 0.8);
    const int tinta = m.material({{.06f,.22f,.75f},.4f,.5f,.12f});
    Ref origen;
    m.box(origen.sub({recorrido * std::sin(float(t)),0,0}), tinta,
          {1.4f,1.4f,1.4f}, .08f);
}
```

Desde la raíz, con `E` igual a la ruta del episodio editable, prepara por ejemplo los cuadros 30 a 89.

```sh
python3 -B packages/production/shot3d.py --episode "$E" --source creative/plano.cpp \
  --start 30 --end 90 --param recorrido=0.8 --width 540
```

El nombre base del archivo identifica el plano, salvo que uses `--id`. Se pueden repetir los parámetros numéricos. El generador recibe `t = frame / 30.0` y dispone de `shot3d::first`, `end`, `width` y `height`. Deriva el estado de ese reloj o de trayectorias precalculadas. La cámara y las semillas se conservan en el código. Repite la orden sin `--width 540` para la entrega a 1080 × 1920. Vuelve a preparar el recurso si cambias sus dependencias.

En el cuerpo de `draw(canvas, ctx)` de Python, usando `import skia`, integra el cuadro cuando exista.

```python
imagen = ctx.shot3d("plano")
if imagen is not None:
    canvas.drawImageRect(imagen, skia.Rect.MakeWH(1080, 1920))
```

En la raíz de la composición TSX, fuera de otras secuencias, el componente aplica el intervalo y silencia el recurso.

```tsx
import Shot3D from '@studio/shot3d';
// Dentro del JSX de la escena
<Shot3D shot={props.shots3d.plano} />
```

La versión 1 produce RGB opaco sin pérdida en `assets/shot3d/`. Los subtítulos, las actuaciones y la mezcla siguen en el montaje. El cuadro 84 del ejemplo lee el 54 del recurso. La compilación y la codificación ocurren antes del dibujo y se reutilizan si siguen vigentes. Si la preparación falla, corrige el error y vuelve a ejecutar la orden. La entrega rechaza un recurso obsoleto, alterado o de baja resolución. Para retirar del montaje un plano descartado, elimina la llamada y la pareja de archivos de ese identificador en la carpeta editable.

## Encuadre de material existente

Cuando esté activo el módulo `encuadre`, al adaptar una demostración piensa en alguien que la ve por primera vez en el móvil. ¿Puede relacionar la petición, la acción y el resultado? En una grabación de pantalla, por ejemplo, un recorte que agranda el cursor puede dejar fuera el panel donde aparece la respuesta. A su vez, conservar toda la pantalla puede volver ilegible el dato que importa.

Puedes mostrar la fuente completa a escala proporcional y componer alrededor de ella, ampliar un detalle, seguir la acción o mostrar dos regiones sincronizadas. Una transición puede ayudar a reconocer de dónde sale el detalle. Elige según el encargo, el plano y su función. Los retratos, ambientes y animaciones conservan su libertad de composición.

Si ya estás viendo un ensayo, observa si se entiende el cambio con el tiempo disponible y las capas presentes. Para distinguir un texto pequeño puede servir una vista de mayor resolución del material disponible. Para seguir una acción fugaz puedes mirar más fotogramas del intervalo. El criterio deja la decisión en manos del director y no exige ensayos adicionales.

## Ensayos

Si tu encargo incluye el ensayo de apertura, acción y cierre, el sistema lo prepara cuando el montaje y las actuaciones estén listos. Puedes señalar el instante decisivo del episodio en `work/focus.json` con `{"atMs":5300,"contact":true}`. Usa el reloj absoluto de la voz. `contact` es opcional e indica una interacción rápida. Sin selección, se priorizan eventos relevantes, momentos sincronizados de la historia y finalmente el centro. Las ventanas coincidentes comparten render y usan la mayor frecuencia.

La copia conserva imagen, sonido y reloj de la composición a 540 × 960 y 30 fps. En divulgación creativa v2 el ensayo incluye desde el primer fotograma hasta `bridge`, la demostración de `cause` a `effect`, el pasaje de resolución, la última frase y las entradas, salidas y sustituciones de Ciro. Los intervalos salen del reloj real y se fusionan cuando coinciden. Los ensayos anteriores conservan las ventanas de tres segundos al inicio y al final.

Observa el recorrido a 4 fps y cuatro segundos alrededor del cambio decisivo a 10 fps. Los contactos se examinan en detalle a 30 fps durante unos 400 ms. La petición indica tiempos relativos a cada copia. Completa la paginación. Al describir un momento señala dónde se aprecia, qué muestra, cómo se relaciona con la voz, qué decisión tomaste y qué sigue siendo confuso.

Tras ver y oír el conjunto puedes ajustar el montaje una vez o conservarlo. En el ensayo por secuencias se vuelven a preparar los pasajes de la edición vigente. Solo se reutilizan lecturas de pasajes idénticos. El único reintento completa diferencias y lecturas pendientes sin volver a editar. En `delivery.rehearsal`, `status` describe la cobertura técnica y `assessment` distingue las observaciones registradas, las ausentes y las dudas del director. La valoración no acredita que un espectador haya entendido el video.

Para un ensayo voluntario escribe en `work/experiment/request.json` la solicitud elegida y devuelve el resumen. Hay cinco intervenciones de dirección por ciclo, incluida la de cierre. Cuando hay ensayo focalizado, la última queda reservada para él. Consulta `work/techniques.md` si existe. Las técnicas son opcionales. Si necesitas adaptarlas, conserva el original sellado y trabaja con una copia propia en el episodio.

| Solicitud | Fuente | Salida |
| --- | --- | --- |
| `{"startMs":1000,"endMs":3200}` | work/experiment/editorial.json | Ensayo provisional |
| `{"cut":"animatic"}` | work/animatic/editorial.json | Animático completo |
| `{"cut":"episode","startMs":1000,"endMs":3200}` | data/editorial.json | Fragmento del montaje creativo a 540 × 960 |
| `{"cut":"episode"}` | data/editorial.json | EnsayoIntegrado en creativo, mezcla y actuaciones disponibles a resolución final |

Elige tus tiempos absolutos. La reproducción de cada copia empieza en cero. En Video Understanding recorre imagen y sonido juntos, completa la paginación y aumenta la frecuencia en intervalos breves para entender la acción. Si el montaje integrado funciona, preserva los archivos para reutilizarlo. Solo solicita otra lectura tras un cambio real de imagen o sonido. Al reanudar, consulta work/production.json y data/direction.md si existen. Guarda en este último solo la propuesta y decisiones útiles para continuar.

## Subtítulos

Subtitula la narración completa con las palabras del reloj. Puedes declarar en editorial.json `"captionGroups":[{"firstWordId":"w000001","lastWordId":"w000003"}]` con cuantos grupos necesites para cubrir desde la primera hasta la última palabra, sin huecos ni duplicados. Los extremos son inclusivos. El render valida la cobertura declarada y proporciona `props.captionGroups` con text, words, startMs, endMs y los dos identificadores. Dibuja libremente cada grupo o palabra.

Para un video precalculado usa `captionGroups(words, groups)` de packages/postproduccion/src/caption-groups.cjs o `media.caption_groups(words, groups)` de Python. La validación comprueba texto y sincronización declarados. La legibilidad y la visibilidad reales se observan en el ensayo.

## Actuación

El director elige cuándo y cómo interviene Ciro. En el plan, `acting` describe el gesto para Flow y `handoff` explica su relación con lo que sucede en pantalla. Coordina la acción con el reloj de la voz y comprueba el encuadre real antes de alinear una gráfica con la mano. La fábrica no rastrea los dedos. Para cambiar de punto de vista sin perder la continuidad, consulta [Cámara y trayectoria](../library/techniques/camara-y-trayectoria/1/README.md).

En producciones con presentador, sigue data/presenter.json. La Fábrica incorpora las tomas mudas disponibles. Compón también para el caso de que una falte. Puedes reducir visibilidad dentro de cada toma con `"presenterCuts":{"ciro-1":{"startMs":1200,"endMs":2600}}`. La voz permanece completa. Para ajustar la trayectoria en editorial.json usa por ejemplo

```json
{"presenterLayout":{"ciro-1":[{"atMs":1200,"x":410,"y":450,"scale":0.8},{"atMs":2550,"x":860,"y":690,"scale":1.2}]}}
```

Cada path usa tiempo absoluto entero, centro en píxeles y escala positiva sobre el tamaño natural de la toma completa, el busto de 420 × 690 o el círculo de 184. La posición se interpola linealmente y permanece en los extremos. Un solo punto fija la posición. Usa integrateBackground en una toma completa si quieres descubrir la acción de fondo. Si el recorte falla, la toma original sigue disponible. Los proyectos anteriores conservan su geometría hasta recibir una trayectoria explícita.

En la selección de nuevas tomas de Ciro, `bustAnchor` solo afecta al modo `bust`. Con `bottom` cada centro se sitúa en `y = max(y, 1920 − 345 × scale)`, también al montar una trayectoria en `presenterLayout`. Esto permite entrar o salir por abajo y evita que el borde del torso quede suspendido. Con `scene` el director conserva la trayectoria libre y describe en `handoff` qué elemento de la escena sostiene el encuadre. Si falta esa descripción, se usa el borde inferior. Los planes anteriores sin el campo mantienen su geometría. Si falta la toma, conserva la acción y retira las marcas o sonidos que dependían del gesto. Ensaya entrada y salida sin ocultar lo que cambia.

Con el motor TSX, para una capa frontal libre, `"presenterOverlay":"scenes/firma.tsx"` con entry o video. Exporta por defecto un componente transparente de lienzo completo. Recibe appearance con path, placement (left, top, width, height), matte, tiempos y handoff si existe, frame y timeMs absolutos, progress, words, events y style. Mantén los subtítulos visibles en esa capa usando words o captionGroups. En planes nuevos sin capa personalizada existen subtítulos de respaldo en tomas completas. presenterCaptions controla los grupos de appearance.captions. presenterOverlay true permite el acabado predefinido y false una toma limpia. Para el acabado disponible importa Acabado de @studio/presenter-art.

## Entrega del director

Para añadir eventos, pistas u otras decisiones de montaje, guarda `data/editorial.json`. Este ejemplo sincroniza el sonido con un contacto.

```json
{
  "version": 2,
  "entry": "scenes/film.py",
  "events": [{"id":"choque","atMs":550,"kind":"impact"}],
  "tracks": [{"id":"madera","file":"assets/madera.wav","role":"sfx","startMs":{"$event":"choque"},"attenuationDb":-4}]
}
```

- Con el adaptador opcional, un entry TSX exporta un componente React de Remotion 1080 × 1920 a 30 fps, determinista en cualquier fotograma. Recibe frame, timeMs, duration en fotogramas, words, sequences, events por id y style. Usa staticFile sin prefijo assets/. También puedes sustituir entry por video con ruta assets/pelicula.mp4 9:16 precalculado a 30 fps y duración exacta, al menos 1080 × 1920 en entrega y 540 × 960 en ensayo. La mezcla se hace aparte. Si existe data/presenter.json, el coordinador superpone a Ciro en silencio sobre tu película. Conserva el plan y sus recursos, sin incluirlos de nuevo en el montaje. Solo en proyectos anteriores sin ese plan puedes insertar assets/ciro.mp4 silenciado cuando esté autorizado.
- sequences es opcional. Si la usas, cubre el corte en tramos contiguos con startMs y endMs enteros. Puedes registrar estados relevantes en states como `{"puerta":{"before":"cerrada","after":"abierta"}}`. En publicación identifica las afirmaciones con evidence en los tramos correspondientes, coverEvidence y publicationEvidence. Estos identificadores quedan fuera de las propiedades de Remotion.
- En creativo el sistema prepara portada y descripción cuando se haya decidido el montaje. Puedes dejar una propuesta si forma parte del encargo. En publicación entrega en `editorial.json` una descripción breve con hashtags específicos en `copy`. En `coverPrompt` transmite la intención y lo que debe reconocerse. El director elige la imagen y las palabras juntas para la portada 3:4 con Ciro, incluso en episodios sin presentador. El montaje sirve de inspiración y admite interpretaciones visuales libres. Respeta las indicaciones expresas del usuario y deja libre el titular salvo que lo haya fijado.
- Vincula los hechos de la portada con identificadores del brief en `coverEvidence` y elige las imágenes pertinentes de `assets/` en `coverReferences` (hasta cuatro, en orden de prioridad). En un lanzamiento aporta el icono oficial aislado cuando exista, con transparencia si está disponible. Distingue la identidad del producto de la empresa que lo presenta. El sistema añade el rostro y, si hay un ensayo completo vigente, puede aportar fotogramas para orientar la escena.
- El director compone la portada por separado. Deja `cover` sin asignar en una producción nueva y conserva la portada y el texto durante cambios puramente técnicos.
- events y tracks son opcionales. Usa identificadores únicos, tiempos en ms y critical=true para detalles esenciales. Un impact lleva sfx o reaction anclado con $event o silent=true. Si conoces la geometría puedes incluir `"contact":{"frame":16,"a":[10,21],"b":[10,21],"tolerance":1}` en coordenadas compartidas, y hold con pares a/b para cuadros consecutivos.
- Pistas locales a 48 kHz en assets/, roles sfx, reaction, ambience y music. startMs y endMs admiten ms, `{"$event":"choque","offsetMs":0}` o `{"wordId":"w000001","edge":"end","offsetMs":0}`. Son opcionales endMs, loop, fadeInMs, fadeOutMs y attenuationDb de −60 a 0. Puedes usar gainCurve con puntos de atMs relativos y db de −60 a +6, dynamicEq con lowHz, highHz y reductionDb o dramaticDrops con scope music-only o all-added.

Protege archivos recibidos, sellos, pruebas, scripts compartidos, library, source y output. Nunca abras output/final.mp4. No invoques al flujo, los críticos ni Flow.

## Reutilización de actuaciones locales

`workflow run --reuse-voice ID_EPISODIO --reuse-presenter` empieza un corte nuevo con actuaciones del episodio de origen. El coordinador valida las huellas de la locución y del reloj por palabra, la duración, el plan y los archivos de video y transparencia. Al importar descarta la observación audiovisual anterior y mantiene la identificación de las actuaciones sustituidas. El director puede ajustar la puesta en escena mediante los mismos campos de montaje. El coordinador conserva la huella del plan importado en `localPresenter` dentro de la solicitud. Una vez copiados los archivos, la reanudación utiliza la copia propia aunque se retire la fuente.

Esta opción se indica al iniciar el proyecto y es incompatible con `--no-presenter` y `--flow-account`. No genera ni recobra tomas de Flow automáticamente. Un recurso ausente o modificado que figuraba como disponible interrumpe la importación. La función de `--reuse-voice` por separado sigue siendo conservar únicamente la voz, el texto y sus tiempos.
