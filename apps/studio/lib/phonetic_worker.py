#!/usr/bin/env python3
"""Persistent & one-shot phonetic alignment / local ASR worker for Stages 1-3.

Uses Apple Silicon Metal (`mps` FP16 weights + FP32 input with `torch.autocast`)
for `wav2vec2` forced alignment paired with an exact NumPy float32 CTC trellis
(0.0ms start diff vs WhisperX, ~5x faster, ~150x faster omission re-alignment via
in-RAM emission reuse), with automatic CPU fallback and `VOZ_CIRO_PHONETIC_ENGINE=whisperx`
kill-switch. Keeps `faster-whisper` (`CTranslate2`) on CPU int8.
"""
from contextlib import nullcontext
import json
import math
import os
from pathlib import Path
import sys
import traceback
import wave

for _env_key in ('HF_HUB_OFFLINE', 'TRANSFORMERS_OFFLINE', 'HF_DATASETS_OFFLINE', 'HF_HUB_DISABLE_TELEMETRY'):
    os.environ.setdefault(_env_key, '1')
os.environ.setdefault('TOKENIZERS_PARALLELISM', 'false')
os.environ.setdefault('PYTHONDONTWRITEBYTECODE', '1')

_STATE = {
    'align_model': None,
    'align_meta': None,
    'align_model_dir': None,
    'align_device': None,
    'align_engine': None,
    'align_fp16': None,
    'asr_model': None,
    'asr_model_dir': None,
    'expand_fn': None,
    'collapse_fn': None,
    'flow_cache': {},
}
_FLOW_CACHE_MAX = 16


def _put_flow_cache(cache_key: str, copy_text: str, words: list, emission_np, meta, device_used: str, dur: float):
    if not cache_key or emission_np is None or meta is None:
        return
    cache = _STATE['flow_cache']
    key = (str(cache_key), str(copy_text))
    if key in cache:
        cache.pop(key, None)
    cache[key] = {
        'words': words,
        'emission_np': emission_np,
        'meta': meta,
        'device': device_used,
        'dur': float(dur),
    }
    while len(cache) > _FLOW_CACHE_MAX:
        cache.pop(next(iter(cache)), None)


def _get_flow_cache(cache_key: str, copy_text: str):
    if not cache_key:
        return None
    cache = _STATE['flow_cache']
    key = (str(cache_key), str(copy_text))
    entry = cache.get(key)
    if entry is not None:
        cache.pop(key, None)
        cache[key] = entry
    return entry


def _use_whisperx_engine() -> bool:
    return os.environ.get('VOZ_CIRO_PHONETIC_ENGINE', '').strip().lower() == 'whisperx'


def _ensure_token_helpers(model_dir: str):
    if _STATE['expand_fn'] is not None:
        return _STATE['expand_fn'], _STATE['collapse_fn']
    align_root = str(Path(model_dir).resolve().parent.parent)
    if align_root not in sys.path:
        sys.path.insert(0, align_root)
    os.environ.setdefault('NLTK_DATA', str(Path(align_root) / 'nltk_data'))
    try:
        from analyze import collapse_expanded_alignment, expand_tokens_for_alignment
        _STATE['expand_fn'] = expand_tokens_for_alignment
        _STATE['collapse_fn'] = collapse_expanded_alignment
    except Exception:
        def _fallback_expand(text):
            tokens = str(text or '').split()
            return ' '.join(tokens), [(tok, idx, idx + 1) for idx, tok in enumerate(tokens)]

        def _fallback_collapse(words, _spans):
            return list(words)

        _STATE['expand_fn'] = _fallback_expand
        _STATE['collapse_fn'] = _fallback_collapse
    return _STATE['expand_fn'], _STATE['collapse_fn']


def _resolve_align_device(requested: str = 'auto') -> str:
    import torch
    pref = str(requested or 'auto').strip().lower()
    if pref == 'auto':
        pref = os.environ.get('VOZ_CIRO_ALIGN_DEVICE', 'auto').strip().lower()
    if pref == 'cpu':
        return 'cpu'
    if torch.backends.mps.is_available():
        return 'mps'
    return 'cpu'


def _release_mps_cache():
    try:
        import torch
        if torch.backends.mps.is_available():
            torch.mps.empty_cache()
    except Exception:
        pass


def _find_blank_id(dictionary: dict) -> int:
    for ch, code in dictionary.items():
        if ch in ('[pad]', '<pad>'):
            return int(code)
    return 0


def _load_hf_wav2vec2(model_dir: str, device: str, use_fp16: bool):
    import torch
    from transformers import Wav2Vec2ForCTC, Wav2Vec2Processor

    processor = Wav2Vec2Processor.from_pretrained(model_dir, local_files_only=True)
    target_dtype = torch.float16 if (device == 'mps' and use_fp16) else torch.float32
    try:
        model = Wav2Vec2ForCTC.from_pretrained(
            model_dir,
            local_files_only=True,
            dtype=target_dtype,
        )
    except TypeError:
        model = Wav2Vec2ForCTC.from_pretrained(
            model_dir,
            local_files_only=True,
            torch_dtype=target_dtype,
        )
    if target_dtype == torch.float16:
        for mod in model.modules():
            if isinstance(mod, (torch.nn.LayerNorm, torch.nn.GroupNorm)):
                mod.float()
    model = model.to(device).eval()
    dictionary = {char.lower(): int(code) for char, code in processor.tokenizer.get_vocab().items()}
    metadata = {
        'language': 'es',
        'dictionary': dictionary,
        'blank_id': _find_blank_id(dictionary),
        'type': 'huggingface',
    }
    return model, metadata


def _get_aligner(model_dir: str, requested_device: str = 'auto'):
    import torch

    torch.set_num_threads(max(1, min(4, os.cpu_count() or 1)))
    device = _resolve_align_device(requested_device)
    engine = 'whisperx' if _use_whisperx_engine() else 'numpy_fp16'
    use_fp16 = device == 'mps' and os.environ.get('VOZ_CIRO_ALIGN_FP16', '1') != '0'

    if (
        _STATE['align_model'] is not None
        and _STATE['align_model_dir'] == model_dir
        and _STATE['align_device'] == device
        and _STATE['align_engine'] == engine
        and _STATE['align_fp16'] == use_fp16
    ):
        return _STATE['align_model'], _STATE['align_meta'], device

    _ensure_token_helpers(model_dir)
    if engine == 'whisperx':
        import whisperx.alignment as aligner
        try:
            model, metadata = aligner.load_align_model('es', device, model_name=model_dir, model_cache_only=True)
        except Exception:
            _release_mps_cache()
            device = 'cpu'
            use_fp16 = False
            model, metadata = aligner.load_align_model('es', 'cpu', model_name=model_dir, model_cache_only=True)
    else:
        try:
            model, metadata = _load_hf_wav2vec2(model_dir, device, use_fp16)
        except Exception:
            _release_mps_cache()
            device = 'cpu'
            use_fp16 = False
            model, metadata = _load_hf_wav2vec2(model_dir, 'cpu', False)

    _STATE['align_model'] = model
    _STATE['align_meta'] = metadata
    _STATE['align_model_dir'] = model_dir
    _STATE['align_device'] = device
    _STATE['align_engine'] = engine
    _STATE['align_fp16'] = use_fp16
    return model, metadata, device


def _emission_windows(sample_count, kernels, strides):
    """Bound attention memory. Keep an exact frame grid across overlapping audio windows."""
    stride, width = 1, 1
    for kernel, layer_stride in zip(kernels, strides):
        width += (kernel - 1) * stride
        stride *= layer_stride
    frames = 1 + (sample_count - width) // stride
    if frames <= 0:
        raise ValueError('Audio demasiado corto para el alineador')
    block = max(1, 10 * 16000 // stride)
    context = max(1, 16000 // stride)
    if frames <= block + 2 * context:
        yield 0, sample_count, 0, frames
        return
    for i in range(0, frames, block):
        j = min(frames, i + block)
        left, right = max(0, i - context), min(frames, j + context)
        yield left * stride, (right - 1) * stride + width, i - left, j - left


def _windowed_emissions(model, waveform, device):
    import numpy as np
    import torch

    config = model.config
    parts = []
    for start, end, lo, hi in _emission_windows(
        waveform.shape[-1], config.conv_kernel, config.conv_stride
    ):
        audio = waveform[..., start:end].to(device=device, dtype=torch.float32)
        logits = model(audio).logits
        if hi > logits.shape[1]:
            raise ValueError('El modelo no produjo todos los tiempos fonéticos esperados')
        parts.append(torch.log_softmax(logits[0, lo:hi].float(), dim=-1).cpu().numpy())
        del logits, audio
    # Run a single CTC alignment over all emissions. A word may straddle any window.
    return np.concatenate(parts, axis=0)


def _compute_emissions(model_dir: str, pcm_16k, requested_device: str = 'auto'):
    import numpy as np
    import torch

    model, metadata, device = _get_aligner(model_dir, requested_device)
    use_fp16 = bool(_STATE['align_fp16']) and device == 'mps'

    arr = np.ascontiguousarray(pcm_16k, dtype=np.float32)
    waveform = torch.from_numpy(arr).unsqueeze(0)
    if waveform.shape[-1] < 400:
        waveform = torch.nn.functional.pad(waveform, (0, 400 - waveform.shape[-1]))

    ctx = torch.autocast(device_type='mps', dtype=torch.float16) if use_fp16 else nullcontext()
    try:
        with torch.inference_mode(), ctx:
            emissions = _windowed_emissions(model, waveform, device)
        return emissions, metadata, device
    except Exception:
        if device != 'cpu':
            _release_mps_cache()
            _STATE['align_model'] = None
            model_cpu, meta_cpu, _ = _get_aligner(model_dir, 'cpu')
            with torch.inference_mode():
                emissions = _windowed_emissions(model_cpu, waveform, 'cpu')
            return emissions, meta_cpu, 'cpu'
        raise


def _run_whisperx_align(segments_input, model_dir: str, pcm_16k, requested_device: str = 'auto'):
    import torch
    import whisperx.alignment as aligner

    model, metadata, device = _get_aligner(model_dir, requested_device)
    use_fp16 = device == 'mps' and os.environ.get('VOZ_CIRO_ALIGN_FP16', '1') != '0'
    ctx = torch.autocast(device_type='mps', dtype=torch.float16) if use_fp16 else nullcontext()
    try:
        with torch.inference_mode(), ctx:
            return aligner.align(
                segments_input,
                model,
                metadata,
                pcm_16k,
                device,
                interpolate_method='nearest',
                return_char_alignments=True,
            ), device
    except Exception:
        if device != 'cpu':
            _release_mps_cache()
            _STATE['align_model'] = None
            model_cpu, meta_cpu, _ = _get_aligner(model_dir, 'cpu')
            with torch.inference_mode():
                return aligner.align(
                    segments_input,
                    model_cpu,
                    meta_cpu,
                    pcm_16k,
                    'cpu',
                    interpolate_method='nearest',
                    return_char_alignments=True,
                ), 'cpu'
        raise


def _fallback_uniform_words(text: str, duration: float, activity_start: float, activity_end: float):
    tokens = str(text or '').split()
    if not tokens:
        return []
    span_start = max(0.0, float(activity_start or 0.0))
    span_end = float(activity_end) if (activity_end and activity_end > span_start + 0.05) else max(span_start + 0.05, float(duration))
    step = max(0.04, (span_end - span_start) / float(len(tokens)))
    words = []
    for idx, tok in enumerate(tokens):
        s = round(span_start + idx * step, 3)
        e = round(max(s + 0.04, span_start + (idx + 1) * step), 3)
        words.append({'word': tok, 'start': s, 'end': e, 'score': 0.0})
    return words


def _align_from_emissions_numpy(
    emission_np,
    text: str,
    metadata: dict,
    duration: float,
    activity_start: float,
    activity_end: float,
):
    """Exact NumPy float32 replica of WhisperX CTC trellis + backtrack + char refinement."""
    import numpy as np

    if not text or not str(text).strip() or emission_np is None or emission_np.shape[0] == 0:
        return _fallback_uniform_words(text, duration, activity_start, activity_end)

    dictionary = metadata['dictionary']
    blank_id = int(metadata.get('blank_id', _find_blank_id(dictionary)))

    num_leading = len(text) - len(text.lstrip())
    num_trailing = len(text) - len(text.rstrip())
    clean_char = []
    clean_cdx = []
    for cdx, ch in enumerate(text):
        ch_ = ch.lower().replace(' ', '|')
        if cdx < num_leading or cdx > len(text) - num_trailing - 1:
            continue
        if ch_ in dictionary or ch_ not in (' ', '|'):
            clean_char.append(ch_)
            clean_cdx.append(cdx)

    if not clean_char:
        return _fallback_uniform_words(text, duration, activity_start, activity_end)

    em = emission_np
    has_wildcard = any(c not in dictionary for c in clean_char)
    if has_wildcard:
        non_blank_mask = np.ones(em.shape[1], dtype=bool)
        if 0 <= blank_id < em.shape[1]:
            non_blank_mask[blank_id] = False
        wildcard_col = em[:, non_blank_mask].max(axis=1, keepdims=True)
        em = np.concatenate([em, wildcard_col], axis=1)
        wildcard_id = em.shape[1] - 1
        tokens = np.array([dictionary.get(c, wildcard_id) for c in clean_char], dtype=np.int64)
    else:
        tokens = np.array([dictionary[c] for c in clean_char], dtype=np.int64)

    num_frame = int(em.shape[0])
    num_tokens = int(len(tokens))
    if num_tokens == 0 or num_frame < num_tokens:
        return _fallback_uniform_words(text, duration, activity_start, activity_end)

    trellis = np.empty((num_frame + 1, num_tokens + 1), dtype=np.float32)
    trellis[0, 0] = 0.0
    trellis[1:, 0] = np.cumsum(em[:, blank_id], axis=0)
    trellis[0, 1:] = -np.inf
    trellis[-num_tokens:, 0] = np.inf

    em_blank = em[:, blank_id]
    em_tokens = em[:, tokens]
    for t in range(num_frame):
        trellis[t + 1, 1:] = np.maximum(
            trellis[t, 1:] + em_blank[t],
            trellis[t, :-1] + em_tokens[t],
        )

    j = num_tokens
    t_start = int(np.argmax(trellis[:, j]))
    path = []
    for t in range(t_start, 0, -1):
        stayed = trellis[t - 1, j] + em_blank[t - 1]
        changed = trellis[t - 1, j - 1] + em_tokens[t - 1, j - 1]
        log_prob = em_tokens[t - 1, j - 1] if changed > stayed else em_blank[t - 1]
        path.append((j - 1, t - 1, math.exp(float(log_prob))))
        if changed > stayed:
            j -= 1
            if j == 0:
                break
    else:
        return _fallback_uniform_words(text, duration, activity_start, activity_end)

    path.reverse()

    # merge_repeats
    char_segs = []
    i1 = 0
    path_len = len(path)
    while i1 < path_len:
        ti = path[i1][0]
        i2 = i1 + 1
        score_sum = path[i1][2]
        while i2 < path_len and path[i2][0] == ti:
            score_sum += path[i2][2]
            i2 += 1
        char_segs.append((path[i1][1], path[i2 - 1][1] + 1, score_sum / float(i2 - i1)))
        i1 = i2

    ratio = float(duration) / float(num_frame)
    cdx_to_seg = {cdx: char_segs[idx] for idx, cdx in enumerate(clean_cdx)}

    # Group characters into space-separated words and refine punctuation boundaries
    raw_words = []
    cur_chars = []
    text_len = len(text)
    for cdx, ch in enumerate(text):
        seg = cdx_to_seg.get(cdx)
        if seg is not None:
            cur_chars.append((ch, round(seg[0] * ratio, 3), round(seg[1] * ratio, 3), round(seg[2], 3)))
        else:
            cur_chars.append((ch, None, None, None))
        if cdx == text_len - 1 or text[cdx + 1] == ' ':
            w_text = ''.join(c[0] for c in cur_chars).strip()
            if w_text:
                alnum = [c for c in cur_chars if c[0] != ' ' and c[0].isalnum() and c[1] is not None and c[2] is not None]
                non_space = [c for c in cur_chars if c[0] != ' ' and c[1] is not None and c[2] is not None]
                if alnum:
                    s = float(alnum[0][1])
                    e = max(s + 0.04, float(alnum[-1][2]))
                    sc = round(sum(float(c[3]) for c in alnum) / len(alnum), 3)
                    raw_words.append({
                        'word': w_text,
                        'start': round(s, 3),
                        'end': round(e, 3),
                        'score': sc,
                        '_lastCharStart': float(alnum[-1][1]),
                        '_lastCharEnd': float(alnum[-1][2]),
                        '_aligned': True,
                    })
                elif non_space:
                    s = float(non_space[0][1])
                    e = max(s + 0.04, float(non_space[-1][2]))
                    sc = round(sum(float(c[3]) for c in non_space) / len(non_space), 3)
                    raw_words.append({
                        'word': w_text,
                        'start': round(s, 3),
                        'end': round(e, 3),
                        'score': sc,
                        '_lastCharStart': float(non_space[-1][1]),
                        '_lastCharEnd': float(non_space[-1][2]),
                        '_aligned': True,
                    })
                else:
                    raw_words.append({'word': w_text, 'start': None, 'end': None, 'score': 0.0, '_aligned': False})
            cur_chars = []

    # Nearest-neighbor interpolation for any word with zero aligned characters (matches WhisperX interpolate_method='nearest')
    aligned_indices = [idx for idx, w in enumerate(raw_words) if w['_aligned']]
    for idx, w in enumerate(raw_words):
        if not w['_aligned']:
            if aligned_indices:
                nearest = min(aligned_indices, key=lambda ai: (abs(ai - idx), ai))
                w['start'] = raw_words[nearest]['start']
                w['end'] = max(w['start'] + 0.04, raw_words[nearest]['end'])
            else:
                w['start'] = 0.0
                w['end'] = 0.04
        if activity_start > 0.15 and w['end'] <= activity_start:
            w['score'] = min(float(w['score']), 0.2)

    if raw_words and activity_end and activity_end > 0:
        last = raw_words[-1]
        lcs = float(last.get('_lastCharStart', last['start']))
        lce = float(last.get('_lastCharEnd', last['end']))
        clamped_end = min(lce, max(lcs + 0.06, float(activity_end)))
        last['end'] = round(max(last['start'] + 0.04, clamped_end), 3)

    for w in raw_words:
        w.pop('_lastCharStart', None)
        w.pop('_lastCharEnd', None)
        w.pop('_aligned', None)
    return raw_words


def _load_f32_16k(raw_path: str, sample_rate: int):
    import numpy as np
    import torch
    import torchaudio

    pcm = np.fromfile(raw_path, dtype=np.float32)
    if pcm.size == 0:
        return pcm
    sr = int(sample_rate or 24000)
    if sr != 16000:
        tensor = torch.from_numpy(pcm).unsqueeze(0)
        resampled = torchaudio.functional.resample(tensor, sr, 16000)
        return resampled.squeeze(0).numpy().astype(np.float32)
    return pcm


def _load_wav_16k(wav_path: str):
    import numpy as np
    import torch
    import torchaudio

    with wave.open(wav_path, 'rb') as stream:
        channels = stream.getnchannels()
        sr = stream.getframerate()
        sampwidth = stream.getsampwidth()
        raw = stream.readframes(stream.getnframes())
    if sampwidth != 2:
        raise ValueError(f'Expected 16-bit PCM WAV, got width={sampwidth}')
    pcm = np.frombuffer(raw, dtype='<i2').astype(np.float32) / 32768.0
    if channels > 1:
        pcm = pcm.reshape(-1, channels).mean(axis=1).astype(np.float32)
    if pcm.size > 0 and sr != 16000:
        tensor = torch.from_numpy(pcm).unsqueeze(0)
        pcm = torchaudio.functional.resample(tensor, sr, 16000).squeeze(0).numpy().astype(np.float32)
    return pcm


def _load_audio_16k(req: dict, wav_key: str, raw_key: str, sr_key: str):
    if req.get(wav_key):
        return _load_wav_16k(req[wav_key])
    sr = int(req.get(sr_key) or req.get('sampleRate', 24000))
    return _load_f32_16k(req[raw_key], sr)


def _alnum_len(word: str) -> int:
    return sum(1 for ch in str(word or '') if ch.isalnum())


def _refine_segments(res, activity_start: float, activity_end: float):
    words = []
    for seg in res.get('segments', []):
        seg_words = seg.get('words', [])
        seg_chars = [c for c in (seg.get('chars') or []) if c.get('char') != ' ']
        cursor = 0
        for w in seg_words:
            w_text = str(w.get('word', ''))
            w_chars = seg_chars[cursor : cursor + len(w_text)]
            cursor += len(w_text)
            item = {'word': w_text}
            alnum = [
                c for c in w_chars
                if str(c.get('char', '')).isalnum()
                and isinstance(c.get('start'), (int, float))
                and isinstance(c.get('end'), (int, float))
            ]
            if alnum:
                s = float(alnum[0]['start'])
                e = max(s + 0.04, float(alnum[-1]['end']))
                scores = [float(c['score']) for c in alnum if isinstance(c.get('score'), (int, float))]
                sc = round(sum(scores) / len(scores), 3) if scores else float(w.get('score', 0.0) or 0.0)
                item['start'] = round(s, 3)
                item['end'] = round(e, 3)
                item['score'] = sc
                item['_lastCharStart'] = float(alnum[-1]['start'])
                item['_lastCharEnd'] = float(alnum[-1]['end'])
            else:
                s = float(w.get('start', 0.0) or 0.0)
                e = max(s + 0.04, float(w.get('end', s + 0.04) or (s + 0.04)))
                item['start'] = round(s, 3)
                item['end'] = round(e, 3)
                item['score'] = round(float(w.get('score', 0.0) or 0.0), 3)
            if activity_start > 0.15 and item['end'] <= activity_start:
                item['score'] = min(item['score'], 0.2)
            words.append(item)
    if words and activity_end and activity_end > 0:
        last = words[-1]
        lcs = float(last.get('_lastCharStart', last['start']))
        lce = float(last.get('_lastCharEnd', last['end']))
        clamped_end = min(lce, max(lcs + 0.06, float(activity_end)))
        last['end'] = round(max(last['start'] + 0.04, clamped_end), 3)
    for w in words:
        w.pop('_lastCharStart', None)
        w.pop('_lastCharEnd', None)
    return words


def _align_single_audio(
    pcm_16k,
    copy_text: str,
    model_dir: str,
    requested_device: str,
    activity_start: float,
    activity_end: float,
):
    expand_tokens, collapse_alignment = _ensure_token_helpers(model_dir)
    dur = max(0.1, len(pcm_16k) / 16000.0)
    expanded_copy, token_spans = expand_tokens(copy_text)
    if _use_whisperx_engine():
        res, device_used = _run_whisperx_align(
            [{'start': 0.0, 'end': dur, 'text': expanded_copy}],
            model_dir,
            pcm_16k,
            requested_device,
        )
        words = collapse_alignment(_refine_segments(res, activity_start, activity_end), token_spans)
        return words, None, None, device_used, dur

    emission_np, metadata, device_used = _compute_emissions(model_dir, pcm_16k, requested_device)
    refined = _align_from_emissions_numpy(emission_np, expanded_copy, metadata, dur, activity_start, activity_end)
    words = collapse_alignment(refined, token_spans)
    return words, emission_np, metadata, device_used, dur


def handle_warmup(req: dict) -> dict:
    model_dir = req['modelDir']
    requested_device = req.get('device', 'auto')
    _, _, device_used = _get_aligner(model_dir, requested_device)
    return {
        'ok': True,
        'device': device_used,
        'engine': 'whisperx' if _use_whisperx_engine() else 'wav2vec2_fp16_numpy',
    }


def handle_align_single(req: dict) -> dict:
    model_dir = req['modelDir']
    copy_text = str(req.get('copyText', '')).strip()
    requested_device = req.get('device', 'auto')
    if not copy_text:
        return {'ok': True, 'device': _resolve_align_device(requested_device), 'words': [], 'durationSec': 0.0}

    pcm = _load_audio_16k(req, 'wavFile', 'rawFile', 'sampleRate')
    dur = max(0.1, len(pcm) / 16000.0)
    activity_start = float(req.get('startSec', 0.0))
    activity_end = float(req.get('endSec', dur))
    words, _, _, device_used, actual_dur = _align_single_audio(
        pcm,
        copy_text,
        model_dir,
        requested_device,
        activity_start,
        activity_end,
    )
    return {
        'ok': True,
        'device': device_used,
        'words': words,
        'durationSec': round(actual_dur, 3),
    }


def handle_align_dual(req: dict) -> dict:
    model_dir = req['modelDir']
    copy_text = str(req.get('copyText', '')).strip()
    requested_device = req.get('device', 'auto')
    expand_tokens, collapse_alignment = _ensure_token_helpers(model_dir)

    flow_cache_key = str(req.get('flowCacheKey') or '').strip()
    cached_flow = None if _use_whisperx_engine() else _get_flow_cache(flow_cache_key, copy_text)
    flow_cache_used = False

    if cached_flow is not None:
        flow_pcm = None
        flow_dur = float(cached_flow['dur'])
        flow_start_sec = float(req.get('flowStartSec', 0.0))
        flow_end_sec = float(req.get('flowEndSec', flow_dur))
    else:
        flow_pcm = _load_audio_16k(req, 'flowWavFile', 'flowRawFile', 'flowSampleRate')
        flow_dur = max(0.1, len(flow_pcm) / 16000.0)
        flow_start_sec = float(req.get('flowStartSec', 0.0))
        flow_end_sec = float(req.get('flowEndSec', flow_dur))

    skip_ciro = bool(req.get('skipCiro')) and isinstance(req.get('cachedCiroWords'), list) and len(req['cachedCiroWords']) > 0
    device_used = requested_device

    if skip_ciro:
        ciro_words = [dict(w) for w in req['cachedCiroWords']]
    else:
        ciro_pcm = _load_audio_16k(req, 'ciroWavFile', 'ciroRawFile', 'ciroSampleRate')
        ciro_dur = max(0.1, len(ciro_pcm) / 16000.0)
        ciro_words, _, _, device_used, _ = _align_single_audio(
            ciro_pcm,
            copy_text,
            model_dir,
            requested_device,
            float(req.get('ciroStartSec', 0.0)),
            float(req.get('ciroEndSec', ciro_dur)),
        )

    if cached_flow is not None:
        flow_emission_np = cached_flow['emission_np']
        flow_meta = cached_flow['meta']
        device_used = cached_flow['device']
        expanded_copy, token_spans = expand_tokens(copy_text)
        refined_flow = _align_from_emissions_numpy(
            flow_emission_np,
            expanded_copy,
            flow_meta,
            flow_dur,
            flow_start_sec,
            flow_end_sec,
        )
        flow_words = collapse_alignment(refined_flow, token_spans)
        flow_cache_used = True
    else:
        flow_words, flow_emission_np, flow_meta, device_used, flow_dur = _align_single_audio(
            flow_pcm,
            copy_text,
            model_dir,
            device_used,
            flow_start_sec,
            flow_end_sec,
        )

    def run_partial_flow_align(omitted_set):
        kept_indices = [idx for idx in range(len(ciro_words)) if idx not in omitted_set]
        if len(kept_indices) < 2:
            return None
        partial_text = ' '.join(ciro_words[idx]['word'] for idx in kept_indices)
        partial_expanded, partial_spans = expand_tokens(partial_text)
        if flow_emission_np is not None and flow_meta is not None:
            # Reuse cached Flow CTC emission matrix in RAM (~5ms vs ~900ms model re-inference)
            refined_p = collapse_alignment(
                _align_from_emissions_numpy(
                    flow_emission_np,
                    partial_expanded,
                    flow_meta,
                    flow_dur,
                    flow_start_sec,
                    flow_end_sec,
                ),
                partial_spans,
            )
        else:
            res_p, _ = _run_whisperx_align(
                [{'start': 0.0, 'end': flow_dur, 'text': partial_expanded}],
                model_dir,
                flow_pcm,
                device_used,
            )
            refined_p = collapse_alignment(
                _refine_segments(res_p, flow_start_sec, flow_end_sec),
                partial_spans,
            )
        if len(refined_p) != len(kept_indices):
            return None
        return {orig_idx: refined_p[k_pos] for k_pos, orig_idx in enumerate(kept_indices)}

    if len(ciro_words) == len(flow_words) and len(ciro_words) >= 4:
        w_count = len(ciro_words)
        low_content = {
            idx for idx in range(1, w_count - 1)
            if _alnum_len(ciro_words[idx]['word']) >= 3
            and ciro_words[idx]['score'] >= 0.55
            and flow_words[idx]['score'] < 0.30
        }
        if 0 < len(low_content) <= int(w_count * 0.35):
            cand_set = set(low_content)
            changed = True
            while changed:
                changed = False
                for idx in range(1, w_count - 1):
                    if idx in cand_set:
                        continue
                    sc_i = flow_words[idx]['score']
                    if (idx - 1) in cand_set and (idx + 1) in cand_set and sc_i < 0.70:
                        cand_set.add(idx)
                        changed = True
                    elif ((idx - 1) in cand_set or (idx + 1) in cand_set) and sc_i < 0.35:
                        cand_set.add(idx)
                        changed = True
            sorted_cands = sorted(cand_set)
            all_runs = []
            for idx in sorted_cands:
                if not all_runs or idx > all_runs[-1][1] + 1:
                    all_runs.append([idx, idx])
                else:
                    all_runs[-1][1] = idx
            runs = [r for r in all_runs if r[1] > r[0]]
            if runs:
                omitted_a, omitted_b = set(), set()
                for s_idx, e_idx in runs:
                    for k_idx in range(s_idx + 1, e_idx + 1):
                        omitted_a.add(k_idx)
                    for k_idx in range(s_idx, e_idx):
                        omitted_b.add(k_idx)
                map_a = run_partial_flow_align(omitted_a)
                map_b = run_partial_flow_align(omitted_b)
                final_omitted = set()
                for s_idx, e_idx in runs:
                    sc_s = map_a[s_idx]['score'] if (map_a and s_idx in map_a) else 0.0
                    sc_e = map_b[e_idx]['score'] if (map_b and e_idx in map_b) else 0.0
                    if sc_s >= 0.55 and sc_s >= sc_e:
                        for k_idx in range(s_idx + 1, e_idx + 1):
                            final_omitted.add(k_idx)
                    elif sc_e >= 0.55:
                        for k_idx in range(s_idx, e_idx):
                            final_omitted.add(k_idx)
                    else:
                        for k_idx in range(s_idx, e_idx + 1):
                            final_omitted.add(k_idx)
                final_map = (
                    map_a if (final_omitted == omitted_a and map_a)
                    else map_b if (final_omitted == omitted_b and map_b)
                    else run_partial_flow_align(final_omitted)
                )
                if final_map:
                    new_flow_words = [None] * w_count
                    for idx in range(w_count):
                        if idx in final_map:
                            new_flow_words[idx] = {
                                'word': ciro_words[idx]['word'],
                                'start': final_map[idx]['start'],
                                'end': final_map[idx]['end'],
                                'score': final_map[idx]['score'],
                            }
                    for s_idx, e_idx in runs:
                        om_run = [k_idx for k_idx in range(s_idx, e_idx + 1) if k_idx in final_omitted]
                        if not om_run:
                            continue
                        prev_kept = om_run[0] - 1
                        while prev_kept >= 0 and new_flow_words[prev_kept] is None:
                            prev_kept -= 1
                        next_kept = om_run[-1] + 1
                        while next_kept < w_count and new_flow_words[next_kept] is None:
                            next_kept += 1
                        t0 = new_flow_words[prev_kept]['end'] if prev_kept >= 0 else 0.0
                        t1 = new_flow_words[next_kept]['start'] if next_kept < w_count else flow_dur
                        if t1 <= t0:
                            t1 = t0 + 0.04 * len(om_run)
                        step = (t1 - t0) / float(len(om_run))
                        for pos_i, k_idx in enumerate(om_run):
                            ws = round(t0 + pos_i * step, 3)
                            we = round(max(ws + 0.02, t0 + (pos_i + 1) * step), 3)
                            new_flow_words[k_idx] = {
                                'word': ciro_words[k_idx]['word'],
                                'start': ws,
                                'end': we,
                                'score': 0.0,
                            }
                    if all(w is not None for w in new_flow_words):
                        flow_words = new_flow_words

    observed_tokens = [
        w['word'] for idx, w in enumerate(flow_words)
        if float(w.get('score', 0.0)) >= 0.35 or _alnum_len(w.get('word', '')) < 3
    ]
    omitted_words = [
        {
            'index': idx,
            'word': ciro_words[idx]['word'],
            'ciroStart': ciro_words[idx]['start'],
            'ciroEnd': ciro_words[idx]['end'],
            'flowScore': flow_words[idx]['score'],
        }
        for idx in range(min(len(ciro_words), len(flow_words)))
        if _alnum_len(ciro_words[idx]['word']) >= 3
        and float(ciro_words[idx]['score']) >= 0.45
        and float(flow_words[idx]['score']) < 0.35
    ]
    observed_transcript = ' '.join(observed_tokens).strip()
    return {
        'ok': True,
        'device': device_used,
        'ciroWords': ciro_words,
        'flowWords': flow_words,
        'observedFlowTranscript': observed_transcript,
        'omittedWords': omitted_words,
        'ciroCacheUsed': skip_ciro,
        'flowCacheUsed': flow_cache_used,
    }


_KNOWN_TECH_BRANDS = {
    'chatgpt', 'gemini', 'openai', 'tiktok', 'whatsapp', 'youtube',
    'iphone', 'google', 'claude', 'android', 'python', 'github', 'remotion',
}


def _load_asr_compare_helpers(model_dir: str):
    align_root = str(Path(model_dir).resolve().parent.parent)
    if align_root not in sys.path:
        sys.path.insert(0, align_root)
    try:
        from analyze import canonical, detect_repeated_spans, en_letra, is_loanword_article_assimilation
        return en_letra, canonical, detect_repeated_spans, is_loanword_article_assimilation
    except Exception:
        import re
        import unicodedata
        from collections import Counter

        def _en_letra(texto):
            return str(texto or '')

        def _canonical(text):
            plain = unicodedata.normalize(
                'NFC',
                ''.join(c for c in unicodedata.normalize('NFD', str(text)) if unicodedata.category(c) != 'Mn' or c == '\u0303'),
            )
            return re.findall(r'[\w]+', plain.lower(), flags=re.UNICODE)

        def _detect_repeated(expected_words, observed_words, min_words=3):
            if len(observed_words) < min_words:
                return []
            exp_counts = Counter(
                tuple(expected_words[i:i + min_words])
                for i in range(max(0, len(expected_words) - min_words + 1))
            )
            seen = Counter()
            extra = set()
            for i in range(len(observed_words) - min_words + 1):
                gram = tuple(observed_words[i:i + min_words])
                seen[gram] += 1
                if seen[gram] > max(1, exp_counts[gram]):
                    extra.update(range(i, i + min_words))
            spans = []
            for idx in sorted(extra):
                if spans and idx <= spans[-1][1] + 1:
                    spans[-1][1] = idx
                else:
                    spans.append([idx, idx])
            return [{'startWordIndex': a, 'endWordIndex': b, 'text': ' '.join(observed_words[a:b + 1])} for a, b in spans]

        return _en_letra, _canonical, _detect_repeated, (lambda _w, _a: False)


def _is_chatgpt_phonetic(token: str) -> bool:
    import difflib
    if not token or not (5 <= len(token) <= 13):
        return False
    if token.startswith(('chat', 'chad', 'che')):
        return True
    return difflib.SequenceMatcher(None, 'chatgpt', token).ratio() >= 0.50


def _is_brand_phonetic_segment(exp_seg: list, obs_seg: list) -> bool:
    import difflib
    if not exp_seg or not obs_seg:
        return False
    # 1 expected tech brand split into 1 or 2 Whisper tokens (e.g. chatgpt -> "chat gpt", "chad jepid", "chatypt")
    if len(exp_seg) == 1 and len(obs_seg) in (1, 2):
        ew = exp_seg[0]
        joined = ''.join(obs_seg)
        if ew == 'chatgpt':
            return _is_chatgpt_phonetic(joined)
        if ew in _KNOWN_TECH_BRANDS:
            return difflib.SequenceMatcher(None, ew, joined).ratio() >= 0.60
    # Equal-length replace where every mismatched word is a known tech brand variant
    if len(exp_seg) == len(obs_seg):
        for ew, ow in zip(exp_seg, obs_seg):
            if ew == ow:
                continue
            if ew == 'chatgpt' and _is_chatgpt_phonetic(ow):
                continue
            if ew in _KNOWN_TECH_BRANDS and difflib.SequenceMatcher(None, ew, ow).ratio() >= 0.60:
                continue
            return False
        return True
    # Acronym expansion match ("ia" <-> ["i", "a"])
    if (exp_seg == ['ia'] and obs_seg == ['i', 'a']) or (exp_seg == ['i', 'a'] and obs_seg == ['ia']):
        return True
    return False


def _ensure_asr_model(asr_dir: str):
    from faster_whisper import WhisperModel
    if _STATE['asr_model'] is None or _STATE['asr_model_dir'] != asr_dir:
        _STATE['asr_model'] = WhisperModel(
            asr_dir,
            device='cpu',
            compute_type='int8',
            cpu_threads=max(1, min(4, os.cpu_count() or 1)),
            local_files_only=True,
        )
        _STATE['asr_model_dir'] = asr_dir
    return _STATE['asr_model']


def _audit_with_whisper_tier2(pcm, copy_text: str, model_dir: str, asr_dir: str, language: str = 'es') -> dict:
    import difflib

    asr_model = _ensure_asr_model(asr_dir)
    segments, _ = asr_model.transcribe(
        pcm,
        language=language,
        beam_size=1,
        vad_filter=True,
        condition_on_previous_text=False,
        word_timestamps=False,
    )
    whisper_transcript = ' '.join(s.text.strip() for s in segments if s.text and s.text.strip()).strip()
    en_letra, canonical, detect_repeated_spans, is_loanword_article_assimilation = _load_asr_compare_helpers(model_dir)
    exp_tokens = canonical(en_letra(copy_text))
    obs_tokens = canonical(en_letra(whisper_transcript))

    if not obs_tokens:
        return {
            'dialogueStatus': 'no_speech',
            'coverageRatio': 0.0,
            'omittedWords': exp_tokens,
            'omittedCount': len(exp_tokens),
            'contentWordCount': len(exp_tokens),
            'tailTruncated': True,
            'repeatedSpans': [],
            'whisperTranscript': whisper_transcript,
        }

    opcodes = difflib.SequenceMatcher(a=exp_tokens, b=obs_tokens, autojunk=False).get_opcodes()
    missing_indices = set()
    max_consecutive_delete = 0
    for op, a, b, c, d in opcodes:
        if op == 'equal' or op == 'insert':
            continue
        exp_seg = exp_tokens[a:b]
        obs_seg = obs_tokens[c:d]
        if op == 'replace':
            if is_loanword_article_assimilation(exp_seg, obs_seg):
                continue
            if _is_brand_phonetic_segment(exp_seg, obs_seg):
                continue
            # Lip-sync continuity rule: Flow audio is discarded and replaced by cloned Ciro voice.
            # When Flow speaks an equal-length 1-2 word phonetic substitution/mispronunciation (mouth still moves),
            # do not mark it as an omission that breaks lip-sync.
            if len(exp_seg) <= 2 and len(obs_seg) == len(exp_seg):
                continue
        elif op == 'delete':
            max_consecutive_delete = max(max_consecutive_delete, b - a)
        for idx in range(a, b):
            missing_indices.add(idx)

    # Trailing truncation: >= 2 consecutive missing words at the end of expected tokens
    tail_missing = 0
    for idx in range(len(exp_tokens) - 1, -1, -1):
        if idx in missing_indices:
            tail_missing += 1
        else:
            break
    tail_truncated = tail_missing >= 2

    omitted_words = [exp_tokens[i] for i in sorted(missing_indices)]
    repeated_spans = detect_repeated_spans(exp_tokens, obs_tokens, min_words=3)
    # Also catch immediate adjacent duplicate long words (len >= 5, e.g. "artificial artificial") not duplicated in expected script
    expected_adj_dups = {
        exp_tokens[i]
        for i in range(len(exp_tokens) - 1)
        if exp_tokens[i] == exp_tokens[i + 1]
    }
    covered_rep_indices = {
        idx
        for span in repeated_spans
        for idx in range(int(span.get('startWordIndex', 0)), int(span.get('endWordIndex', -1)) + 1)
    }
    for i in range(len(obs_tokens) - 1):
        w = obs_tokens[i]
        if len(w) >= 5 and obs_tokens[i + 1] == w and w not in expected_adj_dups:
            if i not in covered_rep_indices and (i + 1) not in covered_rep_indices:
                repeated_spans.append({
                    'startWordIndex': i,
                    'endWordIndex': i + 1,
                    'text': f'{w} {w}',
                })
                covered_rep_indices.add(i)
                covered_rep_indices.add(i + 1)
    coverage = round((len(exp_tokens) - len(omitted_words)) / float(max(1, len(exp_tokens))), 3)
    word_count_ratio = round(len(obs_tokens) / float(max(1, len(exp_tokens))), 3)

    # Lip-sync focused verdict: only fail on structural gaps (>= 3 omitted words, < 88% word count,
    # >= 2 consecutive deleted words, tail cutoff, or multi-word stutter). Minor 1-2 word slips pass cleanly.
    structural_omission = bool(
        tail_truncated
        or len(omitted_words) >= 3
        or coverage < 0.88
        or word_count_ratio < 0.88
        or max_consecutive_delete >= 2
    )
    if structural_omission:
        status = 'omissions_detected'
    elif repeated_spans:
        status = 'stutter_detected'
    else:
        status = 'verified'

    return {
        'dialogueStatus': status,
        'coverageRatio': coverage,
        'wordCountRatio': word_count_ratio,
        'omittedWords': omitted_words if structural_omission else [],
        'omittedCount': len(omitted_words) if structural_omission else 0,
        'contentWordCount': len(exp_tokens),
        'tailTruncated': tail_truncated,
        'repeatedSpans': repeated_spans,
        'whisperTranscript': whisper_transcript,
    }


def _speech_frames(pcm, words):
    """10 Hz probes from Flow's own 16 kHz speech. CTC may stretch the final word into silence."""
    import numpy as np
    count = len(pcm) // 1600
    if not count:
        return []
    rms = np.sqrt(np.mean(pcm[:count * 1600].reshape(count, 1600) ** 2, axis=1))
    floor = max(0.003, float(np.percentile(rms, 90)) * 0.075)
    probes = []
    for index, word in enumerate(words):
        if word['score'] < 0.55:
            continue
        for frame in range(max(0, int(word['start'] * 10)), min(count, int(word['end'] * 10) + 1)):
            t = 100 * frame + 50
            if word['start'] * 1000 <= t < word['end'] * 1000 and rms[frame] >= floor:
                probes.append({'atMs': t, 'wordIndex': index})
    return probes


def handle_audit_flow_clip(req: dict) -> dict:
    import numpy as np

    model_dir = req['modelDir']
    asr_dir = req.get('asrModelDir')
    copy_text = str(req.get('copyText', '')).strip()
    if not copy_text:
        return {'ok': True, 'dialogueStatus': 'not_checked', 'omittedWords': [], 'repeatedSpans': [], 'observedTranscript': ''}

    pcm = _load_audio_16k(req, 'wavFile', 'rawFile', 'sampleRate')
    if pcm.size == 0 or float(np.max(np.abs(pcm))) < 0.004:
        return {'ok': True, 'dialogueStatus': 'no_speech', 'gateTier': 'wav2vec2', 'coverageRatio': 0.0, 'omittedWords': [], 'repeatedSpans': [], 'observedTranscript': ''}

    dur = max(0.1, len(pcm) / 16000.0)
    words, emission_np, meta, device_used, actual_dur = _align_single_audio(
        pcm,
        copy_text,
        model_dir,
        req.get('device', 'auto'),
        0.0,
        dur,
    )
    flow_cache_key = str(req.get('flowCacheKey') or '').strip()
    if flow_cache_key:
        _put_flow_cache(flow_cache_key, copy_text, words, emission_np, meta, device_used, actual_dur)

    all_scored = [w for w in words if _alnum_len(w.get('word', '')) >= 1]
    all_scores = [float(w.get('score', 0.0)) for w in all_scored]
    content_words = [w for w in words if _alnum_len(w.get('word', '')) >= 3]
    content_scores = [float(w.get('score', 0.0)) for w in content_words]
    min_word_score = round(min(content_scores), 3) if content_scores else (round(min(all_scores), 3) if all_scores else 0.0)
    if len(all_scores) >= 3:
        min_window3_score = round(min(sum(all_scores[i:i + 3]) / 3.0 for i in range(len(all_scores) - 2)), 3)
    elif all_scores:
        min_window3_score = round(sum(all_scores) / float(len(all_scores)), 3)
    else:
        min_window3_score = 0.0

    omitted = [w['word'] for w in content_words if float(w.get('score', 0.0)) < 0.32]
    tail_low = 0
    for w in reversed(content_words):
        if float(w.get('score', 0.0)) < 0.35:
            tail_low += 1
        else:
            break
    tail_truncated = tail_low >= 2
    kept_tokens = [w['word'] for w in words if float(w.get('score', 0.0)) >= 0.32 or _alnum_len(w.get('word', '')) < 3]
    coverage = round(
        (len(content_words) - len(omitted)) / float(max(1, len(content_words))),
        3,
    )

    # Lip-sync continuity fast gate (~0.4s): escalate to Whisper on real structural risk
    # (>= 3 missing content words, < 93% coverage, any single content word severely dropped < 0.30,
    # tail cutoff, or 3-word span score < 0.45).
    tier1_win3_thresh = float(req.get('tier1MinWindow3Threshold', 0.45))
    tier1_min_omitted = int(req.get('tier1MinOmittedCount', 3))
    tier1_min_coverage = float(req.get('tier1MinCoverageThreshold', 0.93))
    tier1_min_word_thresh = float(req.get('tier1MinWordThreshold', 0.30))
    tier1_suspect = bool(
        tail_truncated
        or len(omitted) >= tier1_min_omitted
        or coverage < tier1_min_coverage
        or min_window3_score < tier1_win3_thresh
        or (len(content_words) > 0 and min_word_score < tier1_min_word_thresh)
    )

    # Tier 2 escalation: run faster-whisper ONLY when Tier 1 flags a structural lip-sync risk
    if tier1_suspect and asr_dir and Path(asr_dir).exists():
        t2 = _audit_with_whisper_tier2(
            pcm,
            copy_text,
            model_dir,
            asr_dir,
            language=str(req.get('language', 'es')),
        )
        return {
            'ok': True,
            'device': device_used,
            'gateTier': 'hybrid_whisper',
            'speechFrames': _speech_frames(pcm, words),
            'minWordScore': min_word_score,
            'minWindow3Score': min_window3_score,
            'dialogueStatus': t2['dialogueStatus'],
            'coverageRatio': t2['coverageRatio'],
            'wordCountRatio': t2.get('wordCountRatio'),
            'omittedWords': t2['omittedWords'],
            'omittedCount': t2['omittedCount'],
            'contentWordCount': t2['contentWordCount'],
            'tailTruncated': t2['tailTruncated'],
            'repeatedSpans': t2['repeatedSpans'],
            'whisperTranscript': t2['whisperTranscript'],
            'observedTranscript': t2['whisperTranscript'] or ' '.join(kept_tokens).strip(),
        }

    # Tier 1 clean pass (or fallback when local ASR model dir is absent)
    tier1_failed = bool(
        tail_truncated
        or len(omitted) >= tier1_min_omitted
        or coverage < tier1_min_coverage
        or min_window3_score < 0.40
        or (len(content_words) > 0 and min_word_score < tier1_min_word_thresh and len(omitted) > 0)
    )
    status = 'omissions_detected' if tier1_failed else 'verified'
    return {
        'ok': True,
        'device': device_used,
        'gateTier': 'wav2vec2',
        'speechFrames': _speech_frames(pcm, words),
        'minWordScore': min_word_score,
        'minWindow3Score': min_window3_score,
        'dialogueStatus': status,
        'coverageRatio': coverage,
        'omittedWords': omitted,
        'omittedCount': len(omitted),
        'contentWordCount': len(content_words),
        'tailTruncated': tail_truncated,
        'repeatedSpans': [],
        'observedTranscript': ' '.join(kept_tokens).strip(),
    }


def handle_transcribe_local(req: dict) -> dict:
    import numpy as np
    from faster_whisper import WhisperModel

    asr_dir = req['asrModelDir']
    pcm = _load_wav_16k(req['wavFile'])
    if pcm.size == 0 or float(np.max(np.abs(pcm))) < 0.001:
        return {'ok': True, 'transcript': ''}

    if _STATE['asr_model'] is None or _STATE['asr_model_dir'] != asr_dir:
        _STATE['asr_model'] = WhisperModel(
            asr_dir,
            device='cpu',
            compute_type='int8',
            cpu_threads=max(1, min(4, os.cpu_count() or 1)),
            local_files_only=True,
        )
        _STATE['asr_model_dir'] = asr_dir

    segments, _ = _STATE['asr_model'].transcribe(
        pcm,
        language=req.get('language', 'es'),
        beam_size=5,
        vad_filter=True,
        condition_on_previous_text=False,
        word_timestamps=False,
    )
    transcript = ' '.join(s.text.strip() for s in segments if s.text and s.text.strip()).strip()
    return {'ok': True, 'transcript': transcript}


def dispatch(req: dict) -> dict:
    action = req.get('action', 'align_dual')
    if action == 'ping':
        return {'ok': True, 'device': _resolve_align_device(req.get('device', 'auto'))}
    if action == 'warmup':
        return handle_warmup(req)
    if action == 'align_single':
        return handle_align_single(req)
    if action == 'align_dual':
        return handle_align_dual(req)
    if action == 'audit_flow_clip':
        return handle_audit_flow_clip(req)
    if action == 'transcribe_local':
        return handle_transcribe_local(req)
    raise ValueError(f'Unknown action: {action}')


def main():
    if len(sys.argv) >= 3 and sys.argv[1] == '--oneshot':
        req_file = Path(sys.argv[2])
        out_file = Path(sys.argv[3]) if len(sys.argv) >= 4 else None
        req = json.loads(req_file.read_text(encoding='utf8'))
        result = dispatch(req)
        target = out_file or (Path(req['outputFile']) if req.get('outputFile') else None)
        if target:
            target.write_text(json.dumps(result, ensure_ascii=False), encoding='utf8')
        else:
            sys.stdout.write(json.dumps(result, ensure_ascii=False) + '\n')
            sys.stdout.flush()
        return

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            payload = json.loads(line)
            req_id = payload.get('id')
            if payload.get('action') == 'shutdown':
                _release_mps_cache()
                sys.stdout.write(json.dumps({'id': req_id, 'ok': True}) + '\n')
                sys.stdout.flush()
                break
            response = dispatch(payload)
            response['id'] = req_id
        except Exception as exc:
            response = {
                'id': req_id,
                'ok': False,
                'error': str(exc),
                'traceback': traceback.format_exc()[-1200:],
            }
        sys.stdout.write(json.dumps(response, ensure_ascii=False) + '\n')
        sys.stdout.flush()


if __name__ == '__main__':
    main()
