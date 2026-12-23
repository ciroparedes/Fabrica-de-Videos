"""Local voice, music, ambience and foley buses. Only added sounds receive gain envelopes."""

import io
import json
import subprocess
import sys
import wave
from collections import deque
from pathlib import Path

import numpy as np

RATE = 48000
DEFAULT_DUCKING = {
    "thresholdDb": -38,
    "reductionDb": 6,
    "windowMs": 20,
    "attackMs": 25,
    "releaseMs": 220,
    "foleyDuckingRatio": 0.3,
}
PRODUCTION_AUDIO_LEVELS = {"foleyPeakDbFS": -16, "ambienceRmsDbFS": -26, "peakCeilingDbFS": -1}
ALLOWED_CALIBRATION_KEYS = set(PRODUCTION_AUDIO_LEVELS.keys()) | {"foleyTargetRmsDbFS"}
FOLEY_CREST_THRESHOLD_DB = 14.0
FOLEY_MAX_CREST_BOOST_DB = 8.0
# Power floor for quiet but measurable consonant endings in the stereo mix.
ENDING_POWER = 10 ** (-53 / 10)


def is_finite_number(value):
    return not isinstance(value, bool) and isinstance(value, (int, float)) and bool(np.isfinite(value))


def json_native(value):
    if isinstance(value, np.generic):
        return value.item()
    raise TypeError("Unsupported JSON report value: " + type(value).__name__)


def signal_levels(signal):
    if not np.all(np.isfinite(signal)):
        raise ValueError("Audio contains non-finite samples")
    peak = float(np.max(np.abs(signal))) if signal.size else 0.0
    rms = float(np.sqrt(np.mean(signal * signal))) if signal.size else 0.0
    return {
        "peakDbFS": 20 * np.log10(peak) if peak > 0 else None,
        "rmsDbFS": 20 * np.log10(rms) if rms > 0 else None,
        "silent": peak <= 1e-12,
    }


def active_rms_dbfs(signal, rate=RATE, frame_ms=20.0, floor_lin=1e-4):
    if not signal.size:
        return None
    step = max(1, round(rate * frame_ms / 1000.0))
    n = len(signal) // step
    if n <= 0:
        rms = float(np.sqrt(np.mean(signal * signal)))
        return round(20.0 * np.log10(rms), 2) if rms > floor_lin else None
    blocks = signal[: n * step].reshape(n, step, -1)
    frame_rms = np.sqrt(np.mean(blocks * blocks, axis=(1, 2)))
    active = frame_rms[frame_rms > floor_lin]
    if not active.size:
        return None
    val = float(np.sqrt(np.mean(active * active)))
    return round(20.0 * np.log10(val), 2) if val > 0 else None


def calibrate_clip(sound, cue, bus, calibration=None, level_mode="production"):
    """Normalize actual PCM, before fades, ducking or summing. Supports optional crest-aware RMS boost for foley."""
    if calibration is not None and not isinstance(calibration, dict):
        raise ValueError("Invalid audio calibration config")
    if calibration:
        extra = set(calibration.keys()) - ALLOWED_CALIBRATION_KEYS
        if extra:
            raise ValueError("Unsupported audio calibration key: " + ", ".join(sorted(extra)))
    levels = signal_levels(sound)
    config = {**PRODUCTION_AUDIO_LEVELS, **(calibration or {})}
    if level_mode != "production":
        raise ValueError("Unknown audio level mode")
    gain = cue.get("gain", 1)
    if isinstance(gain, bool) or gain != 1:
        raise ValueError("Production cues use measured dBFS targets, not gain multipliers")
    if levels["silent"]:
        raise ValueError("Cannot calibrate a silent audio ingredient")
    if bus == "dialogue":
        # Normalize the excerpt once, retaining its dynamics and allowing headroom for AAC.
        levels["activeRmsDbFS"] = active_rms_dbfs(sound)
        if levels["activeRmsDbFS"] is None:
            raise ValueError("El recorte de diálogo no contiene señal suficiente")
        metric = "activeRmsDbFS"
        target = low = high = -18
        config["peakCeilingDbFS"] = -3
    elif bus == "foley":
        key = "targetPeakDbFS"
        metric = "peakDbFS"
        target = cue.get(key, config["foleyPeakDbFS"])
        low, high = -18, -8
    elif bus in ("ambience", "music"):
        key = "targetRmsDbFS"
        metric = "rmsDbFS"
        target = cue.get(key, config["ambienceRmsDbFS"])
        low, high = -28, -20
    else:
        raise ValueError("Unknown audio bus")
    if not is_finite_number(target) or not low <= target <= high:
        raise ValueError("Production audio target outside calibrated policy")
    ceiling = config["peakCeilingDbFS"]
    if not is_finite_number(ceiling) or not -3 <= ceiling <= -0.1:
        raise ValueError("Invalid audio peak ceiling")
    target_foley_rms = config.get("foleyTargetRmsDbFS")
    if target_foley_rms is not None and (
        not is_finite_number(target_foley_rms) or not -32 <= target_foley_rms <= -16
    ):
        raise ValueError("Invalid foleyTargetRmsDbFS calibration")
    requested_db = target - levels[metric]
    crest_db = None
    crest_boost_db = 0.0
    if (
        bus == "foley"
        and target_foley_rms is not None
        and levels["peakDbFS"] is not None
        and levels["rmsDbFS"] is not None
    ):
        crest_db = float(levels["peakDbFS"] - levels["rmsDbFS"])
        if crest_db > FOLEY_CREST_THRESHOLD_DB:
            projected_rms = levels["rmsDbFS"] + requested_db
            needed_boost = float(target_foley_rms - projected_rms)
            crest_boost_db = float(min(max(0.0, needed_boost), FOLEY_MAX_CREST_BOOST_DB))
            requested_db += crest_boost_db
    applied_db = min(requested_db, ceiling - levels["peakDbFS"])
    normalized = sound * 10 ** (applied_db / 20)
    rep = {
        "id": cue.get("id"),
        "file": cue.get("file"),
        "mode": "production",
        "targetMetric": metric,
        "targetDbFS": target,
        "appliedGainDb": applied_db,
        "peakLimited": applied_db < requested_db - 1e-8,
        "source": levels,
        "normalized": signal_levels(normalized),
    }
    if crest_db is not None:
        rep["crestDb"] = round(crest_db, 2)
        rep["crestBoostDb"] = round(crest_boost_db, 2)
    return normalized, rep


def decode(path, binary, rate=RATE, *, excerpt=None):
    selection = []
    if excerpt:
        start, end = excerpt
        # Preserve the stream's offset relative to the picture. Only return PCM for this cut.
        selection = ["-map", "0:a:0", "-af",
                     f"aresample={rate}:first_pts=0,atrim=start_sample={start}:end_sample={end}"]
    raw = subprocess.run(
        [
            binary,
            "-v",
            "error",
            "-i",
            str(path),
            "-vn",
            *selection,
            "-ar",
            str(rate),
            "-ac",
            "2",
            "-c:a",
            "pcm_s24le",
            "-f",
            "wav",
            "pipe:1",
        ],
        check=True,
        capture_output=True,
    ).stdout
    with wave.open(io.BytesIO(raw), "rb") as f:
        data = np.frombuffer(f.readframes(f.getnframes()), np.uint8).reshape(-1, 3).astype(np.int32)
    values = data[:, 0] | (data[:, 1] << 8) | (data[:, 2] << 16)
    return np.where(values >= 8388608, values - 16777216, values).reshape(-1, 2).astype(np.float64) / 8388608


def loop_clip(clip, length, rate=RATE):
    if not len(clip):
        raise ValueError("Empty ambient clip")
    if len(clip) >= length:
        return clip[:length].copy()
    result = np.zeros((length, 2), np.float64)
    result[: len(clip)] = clip
    overlap = min(round(rate * 0.05), max(0, len(clip) // 4))
    step = max(1, len(clip) - overlap)
    for start in range(step, length, step):
        count = min(len(clip), length - start)
        block = clip[:count].copy()
        n = min(overlap, count)
        if n:
            ramp = np.linspace(0, 1, n)[:, None]
            result[start : start + n] = result[start : start + n] * (1 - ramp) + block[:n] * ramp
        result[start + n : start + count] = block[n:]
    return result


ALLOWED_DROP_KEYS = {"id", "startMs", "endMs", "depthDb", "fadeMs", "edgeMs", "scope"}
ALLOWED_DUCKING_KEYS = {
    "thresholdDb",
    "reductionDb",
    "attenuationDb",
    "windowMs",
    "attackMs",
    "releaseMs",
    "foleyDuckingRatio",
}


def drop_envelope(length, drops, rate=RATE, bus=None):
    if bus not in (None, "ambience", "music", "foley"):
        raise ValueError("Unknown audio bus")
    if drops is not None and not isinstance(drops, list):
        raise ValueError("Invalid dramaticDrops list")
    envelope = np.ones(length, np.float64)
    for d in drops or []:
        if not isinstance(d, dict):
            raise ValueError("Invalid dramatic drop entry")
        extra = set(d.keys()) - ALLOWED_DROP_KEYS
        if extra:
            raise ValueError("Unsupported drop key: " + ", ".join(sorted(extra)))
        scope = d.get("scope", "music-only")
        if scope not in ("music-only", "all-added"):
            raise ValueError("Invalid drop scope")
        start_ms = d.get("startMs")
        end_ms = d.get("endMs")
        if not is_finite_number(start_ms) or not is_finite_number(end_ms):
            raise ValueError("Drop outside source clock")
        a = round(start_ms * rate / 1000)
        b = round(end_ms * rate / 1000)
        has_fade = "fadeMs" in d
        has_edge = "edgeMs" in d
        if has_fade and (not is_finite_number(d["fadeMs"]) or d["fadeMs"] < 0):
            raise ValueError("Invalid drop fadeMs")
        if has_edge and (not is_finite_number(d["edgeMs"]) or d["edgeMs"] < 0):
            raise ValueError("Invalid drop edgeMs")
        if has_fade and has_edge and abs(d["fadeMs"] - d["edgeMs"]) > 1e-6:
            raise ValueError("Conflicting drop fadeMs and edgeMs")
        fade_ms = d["fadeMs"] if has_fade else (d["edgeMs"] if has_edge else 45)
        edge = round(fade_ms * rate / 1000)
        # The absolute voice clock rounds its last sample to the nearest millisecond.
        if b > length and b - length <= round(rate / 2000):
            b = length
        if a < 0 or b > length or b <= a:
            raise ValueError("Drop outside source clock")
        depth_db = d.get("depthDb")
        if depth_db is None:
            floor_gain = 0.0
        else:
            if not is_finite_number(depth_db) or not -60 <= depth_db <= 0:
                raise ValueError("Invalid drop depthDb")
            floor_gain = 0.0 if depth_db <= -60 else 10 ** (depth_db / 20)
        if scope == "music-only" and bus not in (None, "music"):
            continue
        window = np.full(b - a, floor_gain, np.float64)
        n = min(edge, (b - a) // 2)
        if n:
            window[:n] = floor_gain + (1.0 - floor_gain) * (1 + np.cos(np.linspace(0, np.pi, n))) / 2
            window[-n:] = floor_gain + (1.0 - floor_gain) * (1 - np.cos(np.linspace(0, np.pi, n))) / 2
        envelope[a:b] = np.minimum(envelope[a:b], window)
    return envelope


def resolve_ducking_config(config=None):
    if config is not None and not isinstance(config, dict):
        raise ValueError("Invalid ducking config")
    raw = dict(config or {})
    extra = set(raw.keys()) - ALLOWED_DUCKING_KEYS
    if extra:
        raise ValueError("Unsupported ducking key: " + ", ".join(sorted(extra)))
    if "reductionDb" in raw and raw["reductionDb"] is not None:
        if not is_finite_number(raw["reductionDb"]) or not 0 <= raw["reductionDb"] <= 24:
            raise ValueError("Invalid ducking reductionDb")
    if "attenuationDb" in raw and raw["attenuationDb"] is not None:
        att = raw.pop("attenuationDb")
        if not is_finite_number(att) or not -24 <= att <= 0:
            raise ValueError("Invalid ducking attenuationDb")
        if (
            "reductionDb" in raw
            and raw["reductionDb"] is not None
            and abs(abs(att) - raw["reductionDb"]) > 1e-6
        ):
            raise ValueError("Conflicting ducking attenuationDb and reductionDb")
        raw["reductionDb"] = abs(att)
    else:
        raw.pop("attenuationDb", None)
    resolved = {**DEFAULT_DUCKING, **raw}
    for name, low, high in [
        ("thresholdDb", -60, -10),
        ("reductionDb", 0, 24),
        ("windowMs", 5, 100),
        ("attackMs", 5, 100),
        ("releaseMs", 50, 1000),
        ("foleyDuckingRatio", 0.0, 1.0),
    ]:
        if not is_finite_number(resolved[name]) or not low <= resolved[name] <= high:
            raise ValueError("Invalid ducking " + name)
    return resolved


def ducking_envelope(voice, config=None, rate=RATE):
    """Offline voice RMS envelope. Applies only to added buses, with smooth gain transitions."""
    config = resolve_ducking_config(config)
    if not len(voice):
        return np.ones(0)
    power = np.mean(voice * voice, axis=1)
    window = max(1, round(config["windowMs"] * rate / 1000))
    prefix = np.concatenate(([0.0], np.cumsum(power)))
    indices = np.arange(len(power))
    a = np.maximum(0, indices - window // 2)
    b = np.minimum(len(power), a + window)
    rms = np.sqrt(np.maximum(0, (prefix[b] - prefix[a]) / (b - a)))
    threshold = 10 ** (config["thresholdDb"] / 20)
    activity = np.clip((rms - threshold) / (threshold * 2 - threshold), 0, 1)
    target = 1 - activity * (1 - 10 ** (-config["reductionDb"] / 20))
    result = np.empty(len(voice))
    gain = 1.0
    attack = np.exp(-1 / (rate * config["attackMs"] / 1000))
    release = np.exp(-1 / (rate * config["releaseMs"] / 1000))
    for i, desired in enumerate(target):
        coefficient = attack if desired < gain else release
        gain = desired + (gain - desired) * coefficient
        result[i] = gain
    return result


def foley_ducking_envelope(ambience_envelope, config=None):
    """Scale voice-driven ducking in dB for the foley bus using foleyDuckingRatio (default 0.30)."""
    resolved = resolve_ducking_config(config)
    env = np.asarray(ambience_envelope, dtype=np.float64)
    ratio = float(resolved["foleyDuckingRatio"])
    if not len(env) or ratio <= 0.0:
        return np.ones_like(env)
    if ratio >= 1.0:
        return env.copy()
    k_amb = 1.0 - 10 ** (-resolved["reductionDb"] / 20)
    if k_amb <= 1e-12:
        return np.ones_like(env)
    k_foley = 1.0 - 10 ** (-(resolved["reductionDb"] * ratio) / 20)
    return np.clip(1.0 - (1.0 - env) * (k_foley / k_amb), 0.0, 1.0)


def highpass_added_bus(signal, cutoff_hz=30.0, rate=RATE):
    """Sub-bass high-pass filter (default 30 Hz) applied ONLY to added buses, never to voice."""
    if not len(signal) or cutoff_hz <= 0:
        return signal
    n = len(signal)
    freqs = np.fft.rfftfreq(n, d=1.0 / rate)
    with np.errstate(divide="ignore"):
        response = np.where(freqs > 0, 1.0 / np.sqrt(1.0 + (cutoff_hz / np.maximum(freqs, 1e-9)) ** 8), 0.0)
    spec = np.fft.rfft(signal, axis=0) * response[:, None]
    return np.fft.irfft(spec, n=n, axis=0)


def spectra(signal, rate):
    """40 ms Hann frames every 10 ms. Bound FFT scratch space even on a full-length score."""
    hop = round(rate * 0.01)
    width = 4 * hop
    taper = np.hanning(width + 1)[:-1]
    extent = ((len(signal) + hop - 1) // hop) * hop
    for offset in range(-3 * hop, extent, 256 * hop):
        end = min(offset + 256 * hop, extent) + 3 * hop
        chunk = signal[max(0, offset) : end]
        chunk = np.pad(chunk, ((max(0, -offset), max(0, end - len(signal))), (0, 0)))
        frames = np.lib.stride_tricks.sliding_window_view(chunk, width, axis=0)[::hop]
        yield offset, np.fft.rfft(frames * taper)


def band_power(signal, rate):
    """Stereo power, keeping the sibilant bands separate from the body of the voice."""
    width = round(rate * 0.01) * 4
    bounds = np.searchsorted(
        np.fft.rfftfreq(width, 1 / rate), [80, 250, 500, 1000, 2000, 3500, 5000, 8000, 12000]
    )
    rows = []
    for _, bins in spectra(signal, rate):
        power = np.sum(np.abs(bins) ** 2, axis=1) / (width**2 * 0.375)
        # Padding the last bin also supports analysis at rates below 24 kHz.
        bands = np.add.reduceat(np.pad(power, ((0, 0), (0, 1))), bounds, axis=1)
        rows.append(bands[:, :-1])
    # The three edge frames outside the signal are only needed for overlap-add.
    return np.concatenate(rows)[1:-2]


def gain_curve(sound, curve, rate):
    """Interpolate in dB from playback start, holding the first and last levels."""
    if not isinstance(curve, list) or not curve:
        raise ValueError("gainCurve requiere puntos de ganancia")
    times, levels = [], []
    for point in curve:
        if not isinstance(point, dict) or set(point) != {"atMs", "db"}:
            raise ValueError("Cada punto de gainCurve requiere atMs y db")
        t, db = point["atMs"], point["db"]
        if (
            not is_finite_number(t)
            or not 0 <= t <= len(sound) * 1000 / rate
            or not is_finite_number(db)
            or not -60 <= db <= 6
        ):
            raise ValueError("Punto de gainCurve fuera de pista o ganancia fuera de -60 a 6 dB")
        sample = round(t * rate / 1000)
        if times and sample <= times[-1]:
            raise ValueError("Los tiempos de gainCurve deben ser crecientes")
        times.append(sample)
        levels.append(db)
    for a in range(0, len(sound), rate):
        b = min(a + rate, len(sound))
        sound[a:b] *= 10 ** (np.interp(np.arange(a, b), times, levels)[:, None] / 20)


def dynamic_eq(sound, voice, eq, rate):
    """Subtract only the selected band, with a speech-driven stereo-linked envelope."""
    if (
        not isinstance(eq, dict)
        or set(eq) != {"lowHz", "highHz", "reductionDb"}
        or not all(map(is_finite_number, eq.values()))
    ):
        raise ValueError("dynamicEq requiere lowHz, highHz y reductionDb")
    low, high, depth = eq["lowHz"], eq["highHz"], eq["reductionDb"]
    if not 20 <= low < high <= min(rate / 2, 20000) or not 0 <= depth <= 24:
        raise ValueError("Banda o reducción inválida en dynamicEq")
    hop = round(rate * 0.01)
    width = 4 * hop
    frequencies = np.fft.rfftfreq(width, 1 / rate)
    band = (frequencies >= low) & (frequencies <= high)
    if not np.any(band):
        raise ValueError("Banda de dynamicEq más estrecha que la resolución de 25 Hz")
    # Four overlapping periodic Hann windows have a constant squared sum of 1.5.
    taper = np.hanning(width + 1)[:-1] / 1.5
    output = sound.copy()
    for (offset, fx), (_, speech) in zip(spectra(sound, rate), spectra(voice, rate)):
        power = np.sum(np.abs(speech[:, :, band]) ** 2, axis=(1, 2)) / (width**2 * 0.375)
        activity = np.clip((10 * np.log10(power + 1e-12) + 60) / 20, 0, 1)
        fx[:, :, ~band] = 0
        removed = np.fft.irfft(fx) * taper * (1 - 10 ** (-depth * activity / 20))[:, None, None]
        for i, block in enumerate(removed):
            first = offset + i * hop
            a, b = max(0, first), min(len(sound), first + width)
            output[a:b] -= block[:, a - first : b - first].T
    return output


def competing_bands(speech, added, margin_db):
    """Flag speech energy sharing bands with an effect, not the loudness of the effect alone."""
    total = speech.sum(axis=1)
    threshold = 10 ** (-margin_db / 10)
    occupied = added >= speech * threshold
    active = (total >= ENDING_POWER) & (added.sum(axis=1) >= total * threshold)
    conflict = active & ((speech * occupied).sum(axis=1) >= 0.25 * total)
    return conflict, occupied


def listening_risks(speech, added, words, duration_ms, tracks):
    """Suggest short listening windows. A correlation in energy never proves a lost word."""
    conflict, occupied = competing_bands(speech, added, margin_db=3)
    active = speech.sum(axis=1) >= ENDING_POWER
    groups = []
    for idx, word in enumerate(words):
        if not isinstance(word, dict):
            continue
        word_id = word.get("id", f"w-{idx + 1}")
        start, end = word.get("startMs"), word.get("endMs")
        if not is_finite_number(start) or not is_finite_number(end) or not 0 <= start < end:
            continue
        a, b = int(start // 10), int(np.ceil(end / 10))
        frames = np.flatnonzero(conflict[a:b]) + a
        if len(frames) < 4:
            continue
        last = a + np.flatnonzero(active[a:b])[-1]
        for run in np.split(frames, np.flatnonzero(np.diff(frames) > 2) + 1):
            # A quiet ending can last only 40 ms. Ignore isolated transients elsewhere.
            if len(run) < (4 if last - run[-1] <= 9 else 8):
                continue
            first, final = max(0, int(run[0]) * 10 - 20), min(duration_ms, int(run[-1]) * 10 + 20)
            if not groups or first > groups[-1]["endMs"] + 250:
                groups.append({"startMs": first, "endMs": final, "wordIds": [], "frames": []})
            group = groups[-1]
            group["endMs"] = max(group["endMs"], final)
            if word_id not in group["wordIds"]:
                group["wordIds"].append(word_id)
            group["frames"].extend(run)
    for group in groups:
        frames = np.array(group.pop("frames"))
        scores = {}
        for name, (base, power) in tracks.items():
            ix = frames[(base <= frames) & (frames < base + len(power))]
            if len(ix):
                weights = speech[ix] * occupied[ix]
                scores[name] = float(np.sum(weights * power[ix - base]))
        peak = max(scores.values(), default=0)
        group["trackIds"] = sorted(name for name, score in scores.items() if score > peak * 0.05)
        group["id"] = f"mix-{group['startMs']}-{group['endMs']}"
        group["reason"] = "Coincidencia espectral durante la voz. Comprobar la frase y el efecto al escuchar."
    return groups


def measure_word_intelligibility(voice, rendered_added, words, rate=RATE, min_snr_db=6.0, conflict=None):
    """Measure every declared word and also protect voiced audio outside word boundaries."""
    masked = []
    missed = []
    min_observed = float("inf")
    covered = np.zeros(len(voice), dtype=bool)

    def audit(a, b, label, text, floor, *, gap=False):
        nonlocal min_observed
        v_rms = float(np.sqrt(np.mean(voice[a:b] * voice[a:b])))
        if v_rms <= floor:
            return False
        a_rms = float(np.sqrt(np.mean(rendered_added[a:b] * rendered_added[a:b])))
        snr_db = 99.0 if a_rms <= 1e-9 else float(20.0 * np.log10(v_rms / a_rms))
        min_observed = min(min_observed, snr_db)
        if snr_db < min_snr_db and conflict is not None and not gap and v_rms**2 >= ENDING_POWER:
            # Preserve spectrally separate accents. Keep conservative protection
            # for unmarked speech or words too faint to classify reliably.
            frames = conflict[int(a * 100 / rate) : int(np.ceil(b * 100 / rate))]
            if np.count_nonzero(frames) < min(4, len(frames)):
                return True
        if snr_db < min_snr_db:
            masked.append(
                {
                    "id": label,
                    "text": text,
                    "startMs": a * 1000 / rate,
                    "endMs": b * 1000 / rate,
                    "snrDb": round(snr_db, 2),
                }
            )
        return True

    for idx, word in enumerate(words):
        w = word if isinstance(word, dict) else {}
        label = w.get("id", f"w-{idx + 1}")
        start, end = w.get("startMs"), w.get("endMs")
        if not is_finite_number(start) or not is_finite_number(end):
            missed.append(label)
            continue
        a = round(start * rate / 1000)
        b = round(end * rate / 1000)
        # A duration rounded to integer milliseconds can extend up to half a ms past the PCM.
        if not 0 <= a < b <= len(voice) + round(rate / 2000) or a >= len(voice):
            missed.append(label)
            continue
        b = min(b, len(voice))
        if not audit(a, b, label, w.get("text", ""), 1e-4):
            missed.append(label)
            continue
        covered[a:b] = True

    # Evaluate exposed speech in short windows, leaving true pauses available for accents.
    word_min = min_observed
    min_observed = float("inf")
    gap_windows = 0
    edges = np.flatnonzero(np.diff(covered, prepend=True, append=True))
    step = max(1, round(rate * 0.1))
    for left, right in edges.reshape(-1, 2):
        for a in range(int(left), int(right), step):
            b = min(int(right), a + step)
            if b - a >= rate * 0.02 and audit(a, b, f"gap-{a}", "", 10 ** (-37 / 20), gap=True):
                gap_windows += 1
    return {
        "wordCount": len(words) - len(missed),
        "expectedWords": len(words),
        "unevaluatedWords": missed,
        "unmarkedVoicedWindows": gap_windows,
        "minWordSnrDb": round(word_min, 2) if np.isfinite(word_min) else None,
        "minUnmarkedSnrDb": round(min_observed, 2) if np.isfinite(min_observed) else None,
        "thresholdSnrDb": min_snr_db,
        "maskedWords": masked,
    }


def combine_buses(
    voice,
    ambience,
    foley,
    drops,
    rate=RATE,
    ducking=None,
    highpass_hz=None,
    words=None,
    protect_masked_words=False,
    music=None,
    track_bands=None,
):
    if any(s is not None and s.shape != voice.shape for s in (ambience, foley, music)):
        raise ValueError("Bus lengths differ")
    if highpass_hz is not None and (not is_finite_number(highpass_hz) or highpass_hz < 0):
        raise ValueError("Invalid highpass_hz")
    effective_hp = 30.0 if highpass_hz is None and rate >= 8000 else float(highpass_hz or 0.0)
    if effective_hp > 0:
        hp_ambience = highpass_added_bus(ambience, effective_hp, rate) if np.any(ambience) else ambience
        hp_foley = highpass_added_bus(foley, effective_hp, rate) if np.any(foley) else foley
    else:
        hp_ambience, hp_foley = ambience, foley
    resolved_ducking = resolve_ducking_config(ducking)
    ambience_envelope = ducking_envelope(voice, resolved_ducking, rate)
    foley_envelope = foley_ducking_envelope(ambience_envelope, resolved_ducking)
    ambience_drop = drop_envelope(len(voice), drops, rate, bus="ambience")
    foley_drop = drop_envelope(len(voice), drops, rate, bus="foley")
    added = (
        hp_ambience * ambience_envelope[:, None] * ambience_drop[:, None]
        + hp_foley * foley_envelope[:, None] * foley_drop[:, None]
    )
    music_drop = None
    if music is not None:
        music_drop = drop_envelope(len(voice), drops, rate, bus="music")
        hp_music = highpass_added_bus(music, effective_hp, rate) if effective_hp else music
        added += hp_music * (ambience_envelope * music_drop)[:, None]
        del hp_music
    # Per-track power is retained at 100 Hz only. Remove dropped stems from attribution.
    track_power = {}
    for name, (bus, base, power) in (track_bands or {}).items():
        drop = {"music": music_drop, "ambience": ambience_drop, "foley": foley_drop}[bus]
        duck = foley_envelope if bus == "foley" else ambience_envelope
        times = np.minimum((base + np.arange(len(power))) * round(rate * 0.01), len(voice) - 1)
        track_power[name] = (base, power * (drop[times] * duck[times])[:, None] ** 2)
    del hp_ambience, hp_foley, ambience_drop, foley_drop, music_drop
    # A short lookahead peak guard affects added samples only, never the voice stem (`voiceGain === 1.0`).
    ceiling = max(0.89125, float(np.max(np.abs(voice))) if voice.size else 0.89125)
    positive = added > 1e-12
    negative = added < -1e-12
    limits = np.ones_like(added)
    limits[positive] = (ceiling - voice[positive]) / added[positive]
    limits[negative] = (-ceiling - voice[negative]) / added[negative]
    limits = np.clip(np.min(limits, axis=1), 0, 1)
    del negative, positive
    look = max(1, round(0.005 * rate))
    queue = deque()
    ahead = np.ones(len(limits))
    for i in range(len(limits) - 1, -1, -1):
        while queue and queue[0] >= i + look:
            queue.popleft()
        while queue and limits[queue[-1]] >= limits[i]:
            queue.pop()
        queue.append(i)
        j = queue[0]
        ahead[i] = min(1.0, limits[j] + (1 - limits[j]) * (j - i) / look)
    gain = 1.0
    guard = np.ones(len(limits))
    release = np.exp(-1 / (rate * 0.050))
    for i, wanted in enumerate(ahead):
        gain = wanted if wanted < gain else wanted + (gain - wanted) * release
        gain = min(gain, limits[i])
        guard[i] = gain
    rendered_added = added * guard[:, None]
    del added, ahead, limits
    # Protect words with sustained overlap. Local risks are auditioned separately.
    auto_ducked_words = []
    if words is not None:
        speech = band_power(voice, rate)
        other = band_power(rendered_added, rate)
        conflict, _ = competing_bands(speech, other, margin_db=6)
    if protect_masked_words and words is not None:
        pre_intel = measure_word_intelligibility(voice, rendered_added, words, rate=rate, conflict=conflict)
        if pre_intel["maskedWords"]:
            word_guard = np.ones(len(voice), dtype=np.float64)
            target_snr_db = 6.8
            pad_samples = max(1, round(0.025 * rate))
            ramp_samples = max(1, round(0.020 * rate))
            for mw in pre_intel["maskedWords"]:
                a = max(0, round(mw["startMs"] * rate / 1000))
                b = min(len(voice), round(mw["endMs"] * rate / 1000))
                if b <= a:
                    continue
                v_rms = float(np.sqrt(np.mean(voice[a:b] * voice[a:b])))
                a_rms = float(np.sqrt(np.mean(rendered_added[a:b] * rendered_added[a:b])))
                if v_rms <= 1e-6 or a_rms <= 1e-9:
                    continue
                target_added = v_rms / (10.0 ** (target_snr_db / 20.0))
                needed_gain = min(1.0, max(0.05, target_added / a_rms))
                if needed_gain >= 0.999:
                    continue
                w0 = max(0, a - pad_samples)
                w1 = min(len(voice), b + pad_samples)
                word_guard[w0:w1] = np.minimum(word_guard[w0:w1], needed_gain)
                # Smooth cosine fade-in / fade-out outside [w0, w1) so SFX punch returns cleanly
                r0 = max(0, w0 - ramp_samples)
                if w0 > r0:
                    t = np.linspace(0.0, 1.0, w0 - r0, endpoint=False)
                    curve = 1.0 - (1.0 - needed_gain) * 0.5 * (1.0 - np.cos(np.pi * t))
                    word_guard[r0:w0] = np.minimum(word_guard[r0:w0], curve)
                r1 = min(len(voice), w1 + ramp_samples)
                if r1 > w1:
                    t = np.linspace(0.0, 1.0, r1 - w1, endpoint=False)
                    curve = needed_gain + (1.0 - needed_gain) * 0.5 * (1.0 - np.cos(np.pi * t))
                    word_guard[w1:r1] = np.minimum(word_guard[w1:r1], curve)
                auto_ducked_words.append(
                    {
                        "id": mw["id"],
                        "text": mw["text"],
                        "preSnrDb": mw["snrDb"],
                        "appliedAddedGain": round(needed_gain, 4),
                    }
                )
            if auto_ducked_words:
                rendered_added = rendered_added * word_guard[:, None]
                other = band_power(rendered_added, rate)
                conflict, _ = competing_bands(speech, other, margin_db=6)
    mixed = voice + rendered_added
    report = {
        "addedGain": float(guard.min()) if len(guard) else 1.0,
        "addedHighpassHz": effective_hp,
        "peakGuard": "dynamic-5ms-lookahead-50ms-release",
        "voiceGain": 1.0,
        "duckingMinGain": float(ambience_envelope.min()) if len(ambience_envelope) else 1.0,
        "foleyDuckingMinGain": float(foley_envelope.min()) if len(foley_envelope) else 1.0,
        "foleyDuckingRatio": float(resolved_ducking["foleyDuckingRatio"]),
        "foleyActiveRmsDbFS": active_rms_dbfs(foley, rate),
        "measured": {
            "voice": signal_levels(voice),
            "ambiencePreDucking": signal_levels(ambience),
            "musicPreDucking": signal_levels(music if music is not None else voice[:0]),
            "foleyPreDucking": signal_levels(foley),
            "addedPostDuckingAndGuard": signal_levels(rendered_added),
            "finalMix": signal_levels(mixed),
        },
    }
    if words is not None:
        final_intel = measure_word_intelligibility(voice, rendered_added, words, rate=rate, conflict=conflict)
        final_intel["risks"] = listening_risks(
            speech, other, words, round(len(voice) * 1000 / rate), track_power
        )
        if auto_ducked_words:
            final_intel["autoDuckedMaskedWords"] = auto_ducked_words
        report["intelligibility"] = final_intel
    return mixed, report


def track_segment(original, track, source_length, rate=RATE):
    """Keep declared source trims and anchors. Invalid lead-in is an error, never hidden cropping."""
    values = [track.get(k) for k in ("startMs", "sourceStartMs", "sourceEndMs", "fadeInMs", "fadeOutMs")]
    if not all(isinstance(v, (int, float)) and np.isfinite(v) and v >= 0 for v in values):
        raise ValueError("audio requires finite declared bounds")
    start, source_start, source_end, fade_in, fade_out = values
    end = track.get("endMs")
    if source_end <= source_start or ("endMs" in track and (not is_finite_number(end) or end <= start)):
        raise ValueError("Invalid audio interval")
    a = round(source_start * rate / 1000)
    b = round(source_end * rate / 1000)
    if a < 0 or b > len(original) or b <= a:
        raise ValueError("audio trim exceeds file duration")
    alignment = track.get("alignment", {"mode": "start"})
    mode = alignment.get("mode")
    if mode not in ("start", "attack", "peak", "point"):
        raise ValueError("Invalid alignment")
    point = (
        source_start
        if mode == "start"
        else alignment.get("pointMs")
        if mode == "point"
        else (
            track.get("measuredPeakMs")
            if track.get("measuredPeakMs") is not None
            else track.get("measuredAttackMs")
        )
        if mode == "peak"
        else track.get("measuredAttackMs")
    )
    if (
        not isinstance(point, (int, float))
        or not np.isfinite(point)
        or point < source_start
        or point >= source_end
    ):
        raise ValueError("audio alignment is outside selected fragment")
    if track.get("role") not in ("sfx", "music", "ambience", "reaction"):
        raise ValueError("Invalid audio role")
    if track.get("role") in ("music", "ambience") and mode != "start":
        raise ValueError("Continuous tracks require start alignment")
    if not isinstance(track.get("loop"), bool) or track["loop"] and mode != "start":
        raise ValueError("Loops require explicit start alignment")
    attenuation = track.get("attenuationDb", 0)
    if (
        not isinstance(attenuation, (int, float))
        or not np.isfinite(attenuation)
        or not -60 <= attenuation <= 0
    ):
        raise ValueError("attenuation must be between -60 and 0 dB")
    # Round absolute timeline and source anchor independently, preserving fractional clocks.
    playback_start = round(start * rate / 1000) - (round(point * rate / 1000) - a)
    playback_end = playback_start + (b - a) if end is None else round(end * rate / 1000)
    length = playback_end - playback_start
    if playback_start < 0 or playback_end > source_length or length <= 0:
        raise ValueError("audio alignment exceeds source clock; revise the authored trim or time")
    fragment = original[a:b].copy()
    if not track["loop"] and len(fragment) < length:
        raise ValueError("audio fragment too short without explicit looping")
    sound = loop_clip(fragment, length, rate) if track["loop"] else fragment[:length].copy()
    fi = round(fade_in * rate / 1000)
    fo = round(fade_out * rate / 1000)
    if fi + fo > length:
        raise ValueError("fades exceed playback interval")
    return (
        sound,
        playback_start,
        {
            "sourceStartMs": a * 1000 / rate,
            "sourceEndMs": b * 1000 / rate,
            "playbackStartMs": playback_start * 1000 / rate,
            "playbackEndMs": playback_end * 1000 / rate,
            "alignmentSourcePointMs": point,
            "loop": track["loop"],
            "fadeInSamples": fi,
            "fadeOutSamples": fo,
        },
    )


def fade_track(sound, fade_in, fade_out):
    if fade_in:
        sound[:fade_in] *= np.linspace(0, 1, fade_in)[:, None]
    if fade_out:
        sound[-fade_out:] *= np.linspace(1, 0, fade_out)[:, None]
    return sound


def verify_impact(track, sound, start, rate):
    """Find the onset in the placed PCM, independently of declared attack metadata."""
    expected = track["impactAtMs"]
    if not is_finite_number(expected) or track["role"] not in ("sfx", "reaction"):
        raise ValueError("Anclaje de impacto inválido")
    envelope = np.max(np.abs(sound), axis=1)
    peak = float(np.max(envelope))
    if peak < 0.001:
        raise ValueError(f"Impacto sin señal audible: {track['id']}")
    # A deliberately aligned peak may follow an audible approach. Otherwise find
    # the first excursion above -20 dB relative to the hit, floor -60 dBFS.
    peak_mode = track["alignment"]["mode"] == "peak"
    offset = int(np.argmax(envelope if peak_mode else envelope >= max(0.001, peak * 0.1)))
    observed = (start + offset) * 1000 / rate
    if abs(observed - expected) > 1000 / 30:
        raise ValueError(
            f"Impacto desfasado {track['id']}: contacto {expected} ms, señal {observed:.2f} ms. "
            "Ajusta el ataque o el recorte de la pista."
        )
    return dict(targetMs=expected, observedMs=observed, offsetMs=observed - expected)


def build_buses(voice, design, binary, rate=RATE, return_report=False, track_bands=None):
    ambience = np.zeros_like(voice)
    foley = np.zeros_like(voice)
    music = None
    cache = {}
    reports = []
    level_mode = design.get("levelMode", "production")
    calibration = design.get("calibration")

    def clip(file):
        if file not in cache:
            cache[file] = decode(file, binary, rate)
        return cache[file]

    tracks = design.get("tracks", [])
    identities = set()
    for track in tracks:
        if not track.get("id") or track["id"] in identities:
            raise ValueError("audio track identity must be unique")
        identities.add(track["id"])
        original = clip(track["file"])
        duration = len(original) * 1000 / rate
        defaults = dict(
            sourceStartMs=0,
            sourceEndMs=duration,
            fadeInMs=0,
            fadeOutMs=0,
            loop=False,
            alignment={"mode": "start"},
        )
        track = {**defaults, **track}
        selected, start, placement = track_segment(original, track, len(voice), rate)
        bus = track["role"] if track["role"] in ("music", "ambience") else "foley"
        if bus == "music" and music is None:
            music = np.zeros_like(voice)
        normalized, report = calibrate_clip(selected, track, bus, calibration, level_mode)
        normalized *= 10 ** (track.get("attenuationDb", 0) / 20)
        if "dynamicEq" in track:
            normalized = dynamic_eq(
                normalized, voice[start : start + len(normalized)], track["dynamicEq"], rate
            )
            report["dynamicEq"] = track["dynamicEq"]
        if "gainCurve" in track:
            gain_curve(normalized, track["gainCurve"], rate)
            report["gainCurve"] = track["gainCurve"]
        normalized = fade_track(normalized, placement["fadeInSamples"], placement["fadeOutSamples"])
        if "impactAtMs" in track:
            placement["impact"] = verify_impact(track, normalized, start, rate)
        if track_bands is not None:
            track_bands[track["id"]] = (bus, round(start * 100 / rate), band_power(normalized, rate))
        target = {"music": music, "ambience": ambience, "foley": foley}[bus]
        target[start : start + len(normalized)] += normalized
        reports.append(
            {
                **report,
                "role": track["role"],
                "resourceId": track.get("resourceId"),
                "sha256": track.get("sha256"),
                "placement": placement,
                "authoredAttenuationDb": track.get("attenuationDb", 0),
                "alignmentMethod": track.get("attackMethod", track["alignment"]["mode"]),
            }
        )
    return (ambience, foley, music, reports) if return_report else (ambience, foley, music)


def protect_dialogue(voice, design, binary):
    """Build a speech bus in memory. Never replace, retime or attenuate a sample of narration."""
    tracks = design.get("tracks", [])
    excerpts = [cue for cue in tracks if cue["role"] == "dialogue"]
    if not excerpts:
        return voice, design, []
    if len({cue["id"] for cue in tracks}) != len(tracks):
        raise ValueError("audio track identity must be unique")
    speech = voice.copy()
    reports = []
    previous = 0
    for cue in sorted(excerpts, key=lambda item: item["startMs"]):
        start, end, left, right = (cue[k] for k in ("startMs", "endMs", "sourceStartMs", "sourceEndMs"))
        if (any(type(v) is not int for v in (start, end, left, right))
                or not previous <= start < end or left < 0 or end - start != right - left
                or cue.get("loop") or cue.get("playbackRate", 1) != 1
                or any(word["startMs"] < end and start < word["endMs"] for word in design["words"])):
            raise ValueError("El diálogo requiere velocidad real y una pausa sin otras voces")
        previous = end
        a, b, source_a, source_b = (round(v * RATE / 1000) for v in (start, end, left, right))
        if b > len(voice) and b - len(voice) <= round(RATE / 2000):
            # Align with the true last sample without shortening the quoted audio.
            a -= b - len(voice)
            b = len(voice)
        if a < 0 or b > len(voice) or np.max(np.abs(voice[a:b])) > 1e-4:
            raise ValueError("El diálogo invade la locución original")
        clip = decode(cue["file"], binary, excerpt=(source_a, source_b))
        if len(clip) != b - a:
            raise ValueError("La pista de audio no cubre todo el diálogo")
        normalized, report = calibrate_clip(clip, cue, "dialogue")
        speech[a:b] += normalized
        reports.append(dict(**report, role="dialogue", resourceId=cue.get("resourceId"), sha256=cue.get("sha256"),
                            placement=dict(playbackStartMs=start, playbackEndMs=end,
                                           sourceStartMs=left, sourceEndMs=right, loop=False)))
    return speech, dict(design, tracks=[t for t in tracks if t["role"] != "dialogue"]), reports


def main():
    source, cues_file, output, binary = sys.argv[1:]
    voice = decode(source, binary)
    design = json.loads(Path(cues_file).read_text())
    if not isinstance(design, dict):
        raise ValueError("Sound design must be an object with ambience and foley cues")
    if not isinstance(design.get("words"), list) or not design["words"]:
        raise ValueError("Falta el reloj de palabras de la locución")
    narration = voice
    voice, design, dialogue = protect_dialogue(narration, design, binary)
    track_bands = {}
    ambience, foley, music, calibration = build_buses(
        voice, design, binary, return_report=True, track_bands=track_bands
    )
    mixed, levels = combine_buses(
        voice,
        ambience,
        foley,
        design.get("dramaticDrops", []),
        ducking=design.get("ducking"),
        words=design.get("words"),
        protect_masked_words=True,
        music=music,
        track_bands=track_bands,
    )
    if dialogue:
        levels["measured"]["protectedSpeech"] = levels["measured"]["voice"]
        levels["measured"]["voice"] = signal_levels(narration)
        calibration.extend(dialogue)
    missed = levels["intelligibility"]["unevaluatedWords"]
    if missed:
        raise ValueError(f"Reloj sin señal de voz evaluable en {missed[:10]}. Verifica la alineación.")
    # A valid onset can still be lost to a dramatic drop or a cancelling layer.
    for cue in calibration:
        impact = cue["placement"].get("impact")
        if impact:
            at = round(impact["observedMs"] * RATE / 1000)
            span = slice(max(0, at - RATE // 500), at + RATE // 100)
            if np.max(np.abs(mixed[span] - voice[span])) < 0.001:
                raise ValueError(f"Impacto silenciado en la mezcla: {cue['id']}")
    samples = np.rint(mixed * 8388607).astype(np.int32).reshape(-1)
    packed = np.stack([samples & 255, (samples >> 8) & 255, (samples >> 16) & 255], axis=1).astype(np.uint8)
    with wave.open(output, "wb") as f:
        f.setparams((2, 3, RATE, len(voice), "NONE", "not compressed"))
        f.writeframes(packed.tobytes())
    print(
        json.dumps(
            {
                "duration": len(voice) / RATE,
                **levels,
                "calibration": calibration,
                "dropsAffect": "added-buses-only",
            },
            default=json_native,
            allow_nan=False,
        )
    )


if __name__ == "__main__":
    main()
