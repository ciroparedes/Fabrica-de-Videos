# Tinta y movimiento de Lupa

Copia `tinta.py` a `scenes/` e importa las funciones que te sirvan. Usa coordenadas locales del lienzo de Skia y `ctx.t` en segundos. Cada instante debe poder dibujarse por separado. Un ensayo puede empezar en mitad de un movimiento.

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
