# Movimiento y sonido en Python

Elige solo las funciones que te sirvan. Son independientes de Skia y de la escena. Copia `movimiento.py` a `scenes/` para adaptarlo o importarlo. Usa `ctx.t` en segundos. Las posiciones se calculan directamente en cualquier fotograma, también durante ensayos parciales.

- `throw(t, start, end, origin, target, gravity)` devuelve x, y durante un vuelo entre dos puntos. Usa unidades del lienzo por segundo al cuadrado, con Y positiva hacia abajo. El instante de llegada es `end`.
- `response(t, contact, frequency, damping, speed)` devuelve el desplazamiento que provoca un impulso. Frecuencia en Hz, amortiguación por segundo y velocidad inicial con signo.
- `project(x, y, z, focal, center)` devuelve x, y y escala en perspectiva desde el centro elegido. Una profundidad positiva aleja el punto. Devuelve `None` detrás de cámara.
- `impact(name, contact, file)` da el evento y las pistas que se añaden a `events` y `tracks` de editorial v2. Usa una ruta de `assets/` o deja el impacto en silencio omitiendo `file`. Elige el mismo instante de contacto para la acción, su respuesta y el sonido.
- `resonate(file, modes, duration, gain)` sintetiza un golpe en WAV mono a 48 kHz. Cada modo es una tupla de frecuencia en Hz, caída exponencial por segundo y amplitud relativa. Genera el recurso una sola vez desde un generador en `creative/`, antes del render.
