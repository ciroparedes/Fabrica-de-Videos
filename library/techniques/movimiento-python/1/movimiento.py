"""Frame-independent helpers for motion, depth and contact-linked sound. Time is in seconds."""
import math
import struct
import wave


def throw(t, start, end, origin, target, gravity):
    """Ballistic position on the interval, with Y increasing down the canvas."""
    if end <= start or gravity < 0:
        raise ValueError("Revisa duración y gravedad del vuelo")
    dt = min(end - start, max(0, t - start))
    u = dt / (end - start)
    x = origin[0] + (target[0] - origin[0]) * u
    y = origin[1] + (target[1] - origin[1]) * u - gravity * dt * (end - start - dt) / 2
    return x, y


def response(t, contact, frequency, damping, speed):
    """Damped response to an initial velocity impulse, in the same units as speed."""
    if frequency <= 0 or damping < 0:
        raise ValueError("Revisa frecuencia y amortiguación")
    dt = max(t - contact, 0)
    omega = math.tau * frequency
    return speed * math.exp(-damping * dt) * math.sin(omega * dt) / omega


def project(x, y, z, focal, center=(540, 960)):
    """Perspective about center. Positive z goes away from the viewer, z=0 is the canvas."""
    if focal <= 0:
        raise ValueError("La distancia focal debe ser positiva")
    if z <= -focal:
        return None
    scale = focal / (focal + z)
    return center[0] + x * scale, center[1] + y * scale, scale


def impact(name, contact, file=None):
    """Return an editorial v2 event and a list of synchronized tracks, empty for silence."""
    event = dict(id=name, kind="impact", atMs=round(contact * 1000), silent=file is None)
    tracks = [] if file is None else [
        dict(id=name + "-sound", role="sfx", file=file, startMs={"$event": name})
    ]
    return event, tracks


def resonate(file, modes, duration=.6, gain=.45):
    """Write one original mono PCM transient. Modes are (hertz, decay per second, amplitude)."""
    modes = tuple(modes)
    level = sum(abs(a) for _, _, a in modes)
    if (not level or not 0 < gain <= 1 or duration <= 0
            or any(not 0 < hz < 24000 or decay <= 0 for hz, decay, _ in modes)):
        raise ValueError("Revisa frecuencias, caída, amplitud o duración")
    samples = round(duration * 48000)
    data = bytearray(samples * 2)
    for i in range(samples):
        t = i / 48000
        value = sum(a * math.sin(math.tau * hz * t) * math.exp(-decay * t) for hz, decay, a in modes)
        tail = min(1, (samples - i - 1) / 240)
        struct.pack_into("<h", data, i * 2, round(32767 * gain * value * tail / level))
    with wave.open(str(file), "wb") as out:
        out.setparams((1, 2, 48000, samples, "NONE", "PCM"))
        out.writeframes(data)
