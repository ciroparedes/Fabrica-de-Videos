"""Dibujo vectorial por tiempo absoluto en coordenadas locales de Skia."""

import math
from functools import lru_cache

import skia


def _line(color, width):
    return skia.Paint(AntiAlias=True, Color=color, Style=skia.Paint.kStroke_Style,
                      StrokeWidth=width, StrokeCap=skia.Paint.kRound_Cap, StrokeJoin=skia.Paint.kRound_Join)


@lru_cache(maxsize=16)
def _dots(nx, ny):
    # Diagonal de puntos en unidades de trama. Evita reconstruir cada círculo por cuadro.
    field = skia.Path()
    for y in range(1, ny + 2):
        radius = .45 * min(1, y / ny) ** 1.3
        for x in range(nx + 2):
            field.addCircle(x - .5 * (y % 2), y, radius)
    return field


def trama(canvas, shape, color=0x880B0D12, paso=12, invertir=False):
    """Oscurece el borde inferior del contorno. Transforma el lienzo junto con la pieza."""
    if paso <= 0:
        raise ValueError("El paso de trama debe ser positivo")
    box = shape.computeTightBounds()
    if box.isEmpty():
        return
    nx = min(150, max(1, math.ceil(box.width() / paso)))
    ny = min(220, max(1, math.ceil(box.height() / paso)))
    canvas.save()
    try:
        canvas.clipPath(shape, True)
        canvas.translate(box.left(), box.bottom() if invertir else box.top())
        # Solo las siluetas grandes llegan al límite de densidad.
        canvas.scale(max(paso, box.width() / nx), (-1 if invertir else 1) * max(paso, box.height() / ny))
        canvas.drawPath(_dots(nx, ny), skia.Paint(AntiAlias=True, Color=color))
    finally:
        canvas.restore()


def espina(origen, largos, angulo):
    """Articulaciones con longitud constante. angulo(i) es la dirección absoluta en radianes."""
    puntos = [origen]
    for i, largo in enumerate(largos):
        x, y = puntos[-1]
        a = angulo(i)
        puntos.append((x + largo * math.cos(a), y + largo * math.sin(a)))
    return puntos


def cinta(puntos, radios):
    """Traza la envolvente de una espina densa. Un semiancho por punto o uno constante."""
    if isinstance(radios, (int, float)):
        radios = [radios] * len(puntos)
    if len(puntos) < 2 or len(puntos) != len(radios) or min(radios) < 0:
        raise ValueError("Usa al menos dos puntos y un radio positivo o cero para cada uno")
    izquierda, derecha = [], []
    for i, ((x, y), radio) in enumerate(zip(puntos, radios)):
        ax, ay = puntos[max(0, i - 1)]
        bx, by = puntos[min(len(puntos) - 1, i + 1)]
        dx, dy = bx - ax, by - ay
        escala = radio / (math.hypot(dx, dy) or 1)
        izquierda.append((x - dy * escala, y + dx * escala))
        derecha.append((x + dy * escala, y - dx * escala))
    return skia.Path().addPoly(izquierda + derecha[::-1], True)


def rastro(posicion, t, inicio, duracion, muestras=60):
    """Recorre la misma trayectoria que el sujeto. El extremo coincide con posicion(t)."""
    if duracion <= 0 or muestras < 1:
        raise ValueError("Rastro sin duración o muestras")
    desde = max(inicio, t - duracion)
    path = skia.Path()
    if desde < t:
        n = max(1, math.ceil(muestras * (t - desde) / duracion))
        path.addPoly([posicion(desde + (t - desde) * i / n) for i in range(n)] + [posicion(t)], False)
    return path


def foco(canvas, dibujar, centro, radio, aumento=2, objetivo=None, color=0xFFD5FD2C, grosor=5):
    """Redibuja dentro de la lente al mismo tiempo. dibujar(canvas) incluye el fondo local."""
    if radio <= 0 or aumento <= 0:
        return
    x, y = centro
    a, b = objetivo if objetivo is not None else centro
    canvas.save()
    try:
        canvas.clipPath(skia.Path().addCircle(x, y, radio), True)
        canvas.translate(x, y)
        canvas.scale(aumento, aumento)
        canvas.translate(-a, -b)
        dibujar(canvas)
    finally:
        canvas.restore()
    if grosor > 0:
        canvas.drawCircle(x, y, radio, _line(color, grosor))


def cota(canvas, a, b, avance=1, color=0xFFD5FD2C, grosor=4, tope=18):
    """Dibuja una medida progresiva. Devuelve la posición actual de la marca móvil."""
    x, y = a
    dx, dy = b[0] - x, b[1] - y
    u = min(1, max(0, avance))
    fin = x + u * dx, y + u * dy
    d = math.hypot(dx, dy)
    if d and u:
        paint = _line(color, grosor)
        canvas.drawLine(a, fin, paint)
        nx, ny = -dy * tope / d, dx * tope / d
        for px, py in (a, fin):
            canvas.drawLine(px - nx, py - ny, px + nx, py + ny, paint)
    return fin
