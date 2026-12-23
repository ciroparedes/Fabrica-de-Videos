# Dinámica y luz

Usa las funciones que te sirvan de `dinamica.cjs` desde un generador Node o tu composición. El reloj es absoluto, en milisegundos. Las distancias usan una unidad coherente y el eje Y crece hacia abajo.

- `flight({startMs,height,gravity,restitution,vx,friction})` devuelve `at(ms)` para obtener posición y velocidad vertical, y `contacts` con el instante y velocidad de cada choque contra el suelo. Elige la altura hasta el punto de contacto del cuerpo. La fricción horizontal se aplica al terminar los rebotes.
- `impact(id, atMs, file)` crea un `event` y sus `tracks` para el montaje v2. Omite file para marcar silencio. El archivo de sonido debe estar en assets/. `response(ms, atMs, hz, decay)` devuelve la oscilación amortiguada tras el evento. Para sintetizar el golpe puedes usar la técnica resonancia-modal.
- `lens({focal,focus,aperture,panX,panY})(x,y,z)` da coordenadas desde el centro, escala aparente y radio de desenfoque aproximado. Devuelve null detrás de cámara. Para rotaciones consulta camara-y-trayectoria.
- `light(normal,direction,roughness)` calcula luz difusa y un brillo estilizado. `burst(ms,atMs,{count,speed,lifetime,gravity})` ofrece partículas balísticas con opacidad. Para una estela muestrea la trayectoria en tiempos anteriores.

El cálculo es independiente del orden de los fotogramas. No requiere simulación previa ni obliga a dibujar una escena concreta.
