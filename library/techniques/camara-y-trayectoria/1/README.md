# Cámara y trayectoria · v1

Proyección 3D y continuidad temporal para Canvas, SVG o Remotion. Sin dependencias. El director elige el encuadre y dibuja la acción.

```js
// Desde creative/graphics/*.cjs
const {projector, shotAt} = require('../techniques/camara-y-trayectoria/1/camara.cjs');
const shots = [
  {at: 0, yaw: 0},
  {at: 60, yaw: 0.8, rate: 0.5},
  {at: 96, yaw: 1.1, replayFrom: 0, cue: 'Repetición'}
];
const {sourceFrame, shot, replay, cut} = shotAt(frame, shots);
const project = projector({target: [0, 0, 0], distance: 35, pitch: 0.45, yaw: shot.yaw});
const position = trajectory(sourceFrame / 30); // Tu simulación en segundos.
const object = project(position);
const shadow = project([position[0], 0, position[2]]);
```

**Geometría.** Conserva los vértices del mundo. Construye una proyección por cuadro y úsala para el suelo, las sombras, los objetos y sus puntos de contacto. Con los ángulos a cero, X crece a la derecha, Y hacia arriba y Z hacia el espectador. Los ángulos se expresan en radianes. Una elevación `pitch` positiva mira hacia abajo. Para estudiar un desplazamiento, una cámara estable suele facilitar la lectura.

`project([x,y,z])` devuelve posición en píxeles, profundidad `depth` y píxeles por unidad `scale`. Ordena superficies separadas de lejos a cerca por profundidad decreciente. Los puntos anteriores al plano cercano (`near`, por defecto 0,01) devuelven `null`. Recorta las aristas que lo atraviesen antes de proyectar. Usa `orthographic: true` para mantener las paralelas en diagramas. El centro por defecto es [540,960] y la focal 1200 píxeles.

**Montaje.** `shotAt` recibe el cuadro absoluto y planos ordenados por `at`. Antes del primer plano devuelve `null`. El reloj de acción empieza en cero, admite fracciones y sigue al cambiar de cámara. La velocidad `rate` de cada plano vale 1 por defecto. Cero congela la acción mientras la cámara puede moverse con `localFrame`. Calcula cada contacto con el reloj de acción y ancla el sonido al cuadro de pantalla donde ocurre.

Una repetición empieza con `replayFrom` en cuadros de la acción. `replay` identifica ese plano y `cut` su primer cuadro. Haz reconocible el cambio con un corte, una huella de la trayectoria, un sonido o un rótulo como `shot.cue`. La herramienta deja el diseño de estas señales al director.
