"""Sintetiza resonancias metálicas a partir de contactos registrados a 30 fps."""

import argparse
import wave
from pathlib import Path

import numpy as np

HZ = 48_000
MUESTRAS_POR_CUADRO = HZ // 30
CUADROS = 120
VUELTA = 2 * np.pi

# Frecuencia relativa, amplitud y tiempo de caída de cada modo del metal.
MODOS = (
    (0.50, 0.09, 0.19),
    (1.00, 0.74, 0.46),
    (1.006, 0.27, 0.42),
    (2.02, 0.21, 0.24),
    (2.57, 0.23, 0.35),
    (3.88, 0.14, 0.16),
    (5.42, 0.075, 0.10),
)


def golpe(t, ruido):
    ataque = np.sin(t * VUELTA * 1410) + 0.55 * np.sin(t * VUELTA * 792)
    ataque += 0.31 * ruido.normal(size=len(t))
    cuerpo = 0.34 * np.exp(-t * 119) * np.sin(t * VUELTA * 426)
    return np.exp(-t * 240) * ataque + cuerpo


def colocar(audio, inicio, sonido, panorama):
    canales = np.sqrt([1 - panorama, 1 + panorama])
    audio[inicio:inicio + len(sonido)] += sonido[:, None] * canales


def sintetizar(contactos, cuadros=CUADROS):
    if cuadros <= 0:
        raise ValueError("La duración en fotogramas debe ser positiva")
    audio = np.zeros((cuadros * MUESTRAS_POR_CUADRO, 2))
    ruido = np.random.default_rng(13257)
    for cuadro, lado, velocidad in contactos:
        if not (0 <= cuadro < cuadros and int(cuadro) == cuadro
                and lado in (-1, 1) and np.isfinite(velocidad) and velocidad > 0):
            raise ValueError(f"Se espera un cuadro de 0 a {cuadros - 1}, lado −1 o 1 y velocidad positiva")
        inicio = int(cuadro) * MUESTRAS_POR_CUADRO
        t = np.arange(min(len(audio) - inicio, 6 * HZ)) / HZ
        nota = 737 if lado == -1 else 925
        tono = np.zeros_like(t)
        for relacion, amplitud, caida in MODOS:
            tono += amplitud * np.exp(-t / caida) * np.sin(t * VUELTA * nota * relacion)
        sonido = tono * (1 - np.exp(-t * 2100)) + 0.27 * golpe(t, ruido)
        colocar(audio, inicio, sonido * velocidad**0.42, lado * 0.36)

    # Reflexiones cruzadas de la sala y salida suave antes del último corte.
    for retardo, nivel in [(1720, 0.066), (2374, 0.04), (3630, 0.047), (5271, 0.022)]:
        audio[retardo:] += audio[:-retardo, ::-1] * nivel
    cola = min(4600, len(audio))
    audio[-cola:] *= np.linspace(1, 0, cola)[:, None]
    pico = np.abs(audio).max()
    if pico:
        audio *= 0.72 / pico
    return (audio * 32767).astype("<i2")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("contactos", type=Path, help="Columnas de fotograma, lado y velocidad")
    cli.add_argument("salida", type=Path, help="Nuevo WAV estéreo")
    cli.add_argument("--cuadros", type=int, default=CUADROS, help="Duración en fotogramas a 30 fps")
    args = cli.parse_args()
    try:
        filas = args.contactos.read_text().splitlines()
        eventos = np.loadtxt(filas, ndmin=2) if any(f.strip() for f in filas) else np.empty((0, 3))
        if eventos.shape[1] != 3:
            raise ValueError("Faltan las tres columnas de contactos")
        audio = sintetizar(eventos, args.cuadros)
        with args.salida.open("xb") as archivo, wave.open(archivo, "wb") as wav:
            wav.setnchannels(2)
            wav.setsampwidth(2)
            wav.setframerate(HZ)
            wav.writeframes(audio.tobytes())
    except (OSError, ValueError) as error:
        cli.error(str(error))


if __name__ == "__main__":
    main()
