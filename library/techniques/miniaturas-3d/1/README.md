# Miniaturas 3D · versión 1

`miniaturas.hpp` dibuja geometría tridimensional por CPU con reflejos, sombras, desgaste y profundidad de campo. Basta incluir la cabecera en un generador C++17 y compilarlo con Clang. El motor usa el tipo vectorial de Clang.

## Escena y render

1. Crea un `Renderer(ancho, alto)` y un `Model` por escena. Registra cada material una vez con `m.material({{.8f,.1f,.03f},.2f,.7f})`. Los campos son RGB lineal, metal, brillo, desgaste, emisión y reflejo especular. Los omitidos toman sus valores por defecto.
2. Al inicio de cada fotograma, `m.clear()` vacía la geometría y conserva la paleta. Construye piezas con `box`, `disk`, `rod`, `ring` y `ball`. Para siluetas propias usa `lathe` con un perfil de radio y altura o `patch` con una función que devuelva posición y normal.
3. Agrupa las piezas mediante `Ref`. Usa `sub` para situar un elemento respecto a su padre y `rotate` para definir un origen y un eje locales con giro en radianes. Z apunta hacia arriba. La cámara usa grados y con azimut cero observa desde −Y.
4. Ajusta `Camera` y `Light`. Consume los bytes RGB24 de `renderer.render(m, cam, luz, fotograma)` antes de la siguiente llamada, que reutiliza el búfer.

## Sonido de contacto

Con Python 3 y NumPy, usa `python3 sonido.py contactos.txt salida.wav --cuadros N` para sintetizar una pista estéreo a 48 kHz de N fotogramas a 30 fps. La salida predeterminada dura 120 fotogramas. Registra en cada línea el fotograma del contacto contado desde cero, el lado (−1 izquierda o 1 derecha) y la velocidad relativa positiva, separados por espacios. Cada ataque comienza en la muestra `fotograma × 1600`. El lado determina la nota y el panorama. La velocidad determina la intensidad relativa. Una lista vacía produce silencio.
