# Tinta y movimiento de Lupa · v2

Copia `tinta.py` a `scenes/` e importa las funciones que te sirvan. Usa coordenadas locales del lienzo de Skia y `ctx.t` en segundos. Cada instante debe poder dibujarse por separado. Un ensayo puede empezar en mitad de un movimiento.

## Conservar la causa en el plano siguiente

- `relevo(t, tramos)` devuelve la fracción de avance sobre una misma operación. Cada tramo contiene `(inicio, fin, fracciónFinal)`. Entre tramos mantiene lo ya logrado. El avance va de 0 a 1 y es lineal durante cada tramo. Úsalo para animar un recorrido o una construcción. Reserva los valores numéricos en pantalla para medidas respaldadas.
- `propagacion(t, inicio, distancia, velocidad, duracion)` espera a que el frente recorra la distancia y hace pasar la respuesta local suavemente de 0 a 1 en la duración indicada. Usa unidades coherentes, por ejemplo píxeles y píxeles por segundo. Para una flexión que vuelve al punto de partida usa `sin(pi * respuesta)`. Para una deformación permanente conserva la respuesta.
- `with encuadre(canvas, punto, destino=(540, 960), escala=1)` mantiene el punto del mundo sobre la posición elegida en pantalla. Calcula el punto a partir de la misma función de posición que dibuja al sujeto. Dibuja dentro del bloque su entorno y las marcas que deja. Fuera del bloque recuperas el lienzo anterior.

En este ejemplo el peso alcanza una superficie flexible. La flexión nace en el contacto y viaja a los lados. La cámara sigue al peso y después se abre para ver la reacción. El sonido de contacto puede usar el mismo instante que `contacto`.

```python
from math import pi, sin
import skia
from tinta import cinta, encuadre, propagacion, relevo


def draw(canvas, ctx):
    t, contacto = ctx.t, 1.0
    canvas.clear(0xff0b0d12)
    apertura = relevo(t, [(contacto, 1.35, .55), (1.55, 2.2, 1)])
    def altura(x):
        cambio = propagacion(t, contacto, abs(x - 540), 520, .6)
        return 1100 + 80 * sin(pi * cambio)
    centro = (540, altura(540) - 48 - 440 * (1 - min(t, contacto) ** 2))
    with encuadre(canvas, centro, escala=1.6 - .6 * apertura):
        eje = [(x, altura(x)) for x in range(-60, 1141, 10)]
        canvas.drawPath(cinta(eje, 8), skia.Paint(Color=0xff4080ff, AntiAlias=True))
        canvas.drawCircle(*centro, 40, skia.Paint(Color=0xffd5fd2c, AntiAlias=True))
```

## Dibujar y medir en el mismo espacio

- `espina(origen, largos, angulo)` devuelve las posiciones de una cadena de segmentos rígidos. Cada ángulo absoluto depende del índice y puede depender del tiempo. Un impulso que tarda en llegar a la punta da flexibilidad.
- `cinta(puntos, radios)` construye un contorno de Skia a partir del eje de un cuerpo, un tubo o una rama. Toma un semiancho o una lista de semianchos. Usa bastantes puntos en cada curva. Remata la pieza con sus detalles propios.
- `trama(canvas, shape, color=0x880B0D12, paso=12, invertir=False)` oscurece una silueta con tinta en semitono. Rellena primero el contorno y aplica la misma transformación local a ambas capas.
- `rastro(posicion, t, inicio, duracion, muestras=60)` calcula la curva recorrida en los últimos segundos a partir de la misma función de posición del sujeto. Devuelve un Path. Úsalo con pintura de trazo. Para una curva medida, respeta las muestras reales.
- `foco(canvas, dibujar, centro, radio, aumento=2, objetivo=None, color=0xFFD5FD2C, grosor=5)` redibuja el espacio bajo la lente sin alterar lo demás. `dibujar(canvas)` pinta el fondo y el objeto en el mismo instante. Puedes mostrar un interior distinto. Sitúa la lente fuera de la acción indicando un objetivo independiente. No incluyas los subtítulos en esa función.
- `cota(canvas, a, b, avance=1, color=0xFFD5FD2C, grosor=4, tope=18)` revela una distancia en cualquier dirección cuando el avance pasa de cero a uno. Devuelve la marca móvil. Sitúa la unidad junto a ella.

```python
from math import sin
import skia
from tinta import espina, cinta, trama


def draw(canvas, ctx):
    canvas.clear(0xff11184e)
    def curva(i):
        return 0.48 * (i / 30) * sin(5 * ctx.t - 0.25 * i)
    eje = espina((120, 960), [28] * 30, curva)
    pieza = cinta(eje, [56 - 1.7 * i for i in range(31)])
    canvas.drawPath(pieza, skia.Paint(AntiAlias=True, Color=0xff4080ff))
    trama(canvas, pieza)
```
