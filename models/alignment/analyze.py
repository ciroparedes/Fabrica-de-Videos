"""Offline speech evidence for stage 3. Never writes to the source or rewrites its copy."""
import argparse
from collections import Counter
import difflib
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sys
import unicodedata
import wave

ROOT = Path(__file__).resolve().parent
for key in ('HF_HUB_OFFLINE', 'TRANSFORMERS_OFFLINE', 'HF_DATASETS_OFFLINE', 'HF_HUB_DISABLE_TELEMETRY'):
    os.environ[key] = '1'
os.environ['NLTK_DATA'] = str(ROOT / 'nltk_data')
os.environ.setdefault('TOKENIZERS_PARALLELISM', 'false')

UNIDADES = (
    'cero uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis diecisiete '
    'dieciocho diecinueve veinte veintiuno veintidós veintitrés veinticuatro veinticinco veintiséis veintisiete '
    'veintiocho veintinueve'
).split()
DECENAS = {3: 'treinta', 4: 'cuarenta', 5: 'cincuenta', 6: 'sesenta', 7: 'setenta', 8: 'ochenta', 9: 'noventa'}
CENTENAS = {1: 'ciento', 2: 'doscientos', 3: 'trescientos', 4: 'cuatrocientos', 5: 'quinientos', 6: 'seiscientos',
            7: 'setecientos', 8: 'ochocientos', 9: 'novecientos'}
MONEDAS = {'$': ('dólar', 'dólares'), '€': ('euro', 'euros'), '£': ('libra', 'libras')}
CIFRA = re.compile(
    r'(?P<moneda>[$€£])?(?P<entero>\d{1,3}(?:[.,]\d{3})+(?!\d)|\d+)(?:(?P<sep>[.,])(?P<frac>\d+))?(?P<pct>%)?'
)


def _menor_de_mil(n):
    if n < 30:
        return UNIDADES[n]
    if n < 100:
        d, u = divmod(n, 10)
        return DECENAS[d] + (f' y {UNIDADES[u]}' if u else '')
    if n == 100:
        return 'cien'
    c, r = divmod(n, 100)
    return CENTENAS[c] + (f' {_menor_de_mil(r)}' if r else '')


def _apocope(t):
    if t.endswith('veintiuno'):
        return t[:-len('veintiuno')] + 'veintiún'
    return t[:-3] + 'un' if t.endswith('uno') else t


def entero_en_letra(n):
    if n < 1000:
        return _menor_de_mil(n)
    if n < 10**6:
        m, r = divmod(n, 1000)
        cabeza = 'mil' if m == 1 else f'{_apocope(_menor_de_mil(m))} mil'
        return cabeza + (f' {_menor_de_mil(r)}' if r else '')
    if n < 10**12:
        m, r = divmod(n, 10**6)
        cabeza = 'un millón' if m == 1 else f'{_apocope(entero_en_letra(m))} millones'
        return cabeza + (f' {entero_en_letra(r)}' if r else '')
    return ' '.join(UNIDADES[int(d)] for d in str(n))


def _reemplazar_cifra(m):
    digitos = re.sub(r'[.,]', '', m['entero'])
    dichas = [entero_en_letra(int(digitos))] if not (len(digitos) > 1 and digitos[0] == '0') else [UNIDADES[int(d)] for d in digitos]
    if m['frac']:
        frac = m['frac']
        dichas.append('punto' if m['sep'] == '.' else 'coma')
        dichas += [UNIDADES[int(d)] for d in frac] if frac[0] == '0' or len(frac) > 2 else [entero_en_letra(int(frac))]
    if m['pct']:
        dichas.append('por ciento')
    if m['moneda']:
        una, varias = MONEDAS[m['moneda']]
        if not m['frac']:
            dichas[0] = _apocope(dichas[0])
        dichas.append(una if digitos.lstrip('0') == '1' and not m['frac'] else varias)
    return ' '.join(dichas)


def en_letra(texto):
    """Expande cifras a su forma hablada en español sin alterar el resto del texto."""
    texto = CIFRA.sub(_reemplazar_cifra, str(texto))
    return re.sub(r'(?<!\w)%', 'por ciento', texto)


class AnalysisFailure(Exception):
    def __init__(self, code, message, details=None):
        super().__init__(message)
        self.code, self.details = code, details or {}


def canonical(text):
    # Orthographic comparison only. Do not substitute synonyms, numbers or names.
    plain = unicodedata.normalize('NFC', ''.join(c for c in unicodedata.normalize('NFD', str(text)) if unicodedata.category(c) != 'Mn' or c == '\u0303'))
    return re.findall(r"[\w]+", plain.lower(), flags=re.UNICODE)


def detect_repeated_spans(expected_words, observed_words, min_words=8):
    if len(observed_words) < min_words:
        return []
    expected_counts = Counter(
        tuple(expected_words[i:i + min_words])
        for i in range(max(0, len(expected_words) - min_words + 1))
    )
    seen = Counter()
    extra_indices = set()
    for i in range(len(observed_words) - min_words + 1):
        gram = tuple(observed_words[i:i + min_words])
        seen[gram] += 1
        allowed = max(1, expected_counts[gram])
        if seen[gram] > allowed:
            extra_indices.update(range(i, i + min_words))
    spans = []
    for idx in sorted(extra_indices):
        if spans and idx <= spans[-1][1] + 1:
            spans[-1][1] = idx
        else:
            spans.append([idx, idx])
    return [
        {'startWordIndex': a, 'endWordIndex': b, 'text': ' '.join(observed_words[a:b + 1])}
        for a, b in spans
    ]


LOANWORD_ARTICLE_PAIRS = {('un', 'una'), ('una', 'un'), ('el', 'la'), ('la', 'el')}
TECH_LOANWORD_RE = re.compile(
    r'^(?:s[ptckmnlw]\w*|skill\w*|prompt\w*|bot\w*|chip\w*|framework\w*|plugin\w*|workflow\w*|token\w*|chat\w*|app\w*|web\w*|cloud\w*|api\w*|agent\w*|clip\w*|reel\w*|post\w*|link\w*|test\w*|bug\w*|code\w*|host\w*)$',
    re.IGNORECASE,
)


def is_loanword_article_assimilation(wanted, actual):
    if not wanted or len(wanted) != len(actual):
        return False
    opcodes = difflib.SequenceMatcher(a=wanted, b=actual, autojunk=False).get_opcodes()
    saw_assimilation = False
    for op, a, b, c, d in opcodes:
        if op == 'equal':
            continue
        if op != 'replace' or (b - a) != 1 or (d - c) != 1:
            return False
        if (wanted[a], actual[c]) not in LOANWORD_ARTICLE_PAIRS:
            return False
        if a + 1 >= len(wanted) or wanted[a + 1] != actual[c + 1]:
            return False
        if not TECH_LOANWORD_RE.match(wanted[a + 1]):
            return False
        saw_assimilation = True
    return saw_assimilation


def verify_transcript(expected, observed):
    wanted, actual = canonical(expected), canonical(observed)
    if wanted != actual:
        wanted_phonetic = canonical(en_letra(expected))
        actual_phonetic = canonical(en_letra(observed))
        if wanted_phonetic == actual_phonetic:
            return {'loanwordAssimilation': False}
        diff = [{'operation': op, 'expected': wanted[a:b], 'observed': actual[c:d]}
                for op, a, b, c, d in difflib.SequenceMatcher(a=wanted, b=actual, autojunk=False).get_opcodes() if op != 'equal']
        repeated_spans = detect_repeated_spans(wanted_phonetic, actual_phonetic)
        if not repeated_spans and is_loanword_article_assimilation(wanted_phonetic, actual_phonetic):
            return {'loanwordAssimilation': True, 'differences': diff}
        raise AnalysisFailure('TRANSCRIPT_MISMATCH', 'La transcripción independiente difiere del copy. Revisa la fuente; no se modificó la narración.',
                              {'expectedText': expected, 'observedText': observed, 'differences': diff, 'repeatedSpans': repeated_spans})
    return {'loanwordAssimilation': False}


def expand_tokens_for_alignment(text):
    tokens = str(text).split()
    expanded_words, token_spans = [], []
    for token in tokens:
        phonetic = canonical(en_letra(token)) if re.search(r'[\d%]', token) else []
        if len(phonetic) >= 1 and re.search(r'[\d%]', token):
            start_idx = len(expanded_words)
            expanded_words.extend(phonetic)
            token_spans.append((token, start_idx, len(expanded_words)))
        else:
            start_idx = len(expanded_words)
            expanded_words.append(token)
            token_spans.append((token, start_idx, start_idx + 1))
    return ' '.join(expanded_words), token_spans


def collapse_expanded_alignment(word_segments, token_spans):
    total_expanded = token_spans[-1][2] if token_spans else 0
    if len(word_segments) != total_expanded:
        return list(word_segments)
    collapsed = []
    for token, start_idx, end_idx in token_spans:
        sub = word_segments[start_idx:end_idx]
        if end_idx - start_idx == 1 and not re.search(r'[\d%]', token):
            item = dict(sub[0])
            item['word'] = token
            collapsed.append(item)
            continue
        starts = [s.get('start') for s in sub]
        ends = [s.get('end') for s in sub]
        scores = [s.get('score') for s in sub]
        if not sub or any(v is None or not isinstance(v, (int, float)) or not math.isfinite(v) for v in starts + ends + scores):
            collapsed.append({'word': token, 'start': None, 'end': None, 'score': None})
        else:
            collapsed.append({
                'word': token,
                'start': float(starts[0]),
                'end': float(ends[-1]),
                'score': round(sum(float(x) for x in scores) / len(scores), 4),
            })
    return collapsed


def align_with_numeric_expansion(text, align_fn):
    expanded_text, token_spans = expand_tokens_for_alignment(text)
    raw = align_fn(expanded_text)
    segments = raw.get('word_segments') if isinstance(raw, dict) else raw
    return collapse_expanded_alignment(segments or [], token_spans)


def text_hash(text):
    return hashlib.sha256(str(text).encode('utf8')).hexdigest()


def validate_transcript_review(review, expected, observed, source_sha, duration_ms):
    if not isinstance(review, dict) or review.get('verdict') != 'expected_matches_source':
        return False
    if (review.get('sourceSha256') != source_sha or review.get('expectedSha256') != text_hash(expected)
            or review.get('observedSha256') != text_hash(observed)):
        raise AnalysisFailure('TRANSCRIPT_REVIEW_STALE', 'La revisión de transcripción no corresponde a esta fuente y estos textos.')
    if not str(review.get('reviewer', '')).strip() or not isinstance(review.get('evidence'), list) or not review['evidence']:
        raise AnalysisFailure('TRANSCRIPT_REVIEW_INCOMPLETE', 'La revisión necesita autor y evidencia de escucha de la fuente.')
    for item in review['evidence']:
        if not isinstance(item, dict) or not str(item.get('note', '')).strip():
            raise AnalysisFailure('TRANSCRIPT_REVIEW_INCOMPLETE', 'Cada observación debe explicar la discrepancia comprobada.')
        start, end = item.get('startMs'), item.get('endMs')
        if not isinstance(start, (int, float)) or not isinstance(end, (int, float)) or not (0 <= start < end <= duration_ms):
            raise AnalysisFailure('TRANSCRIPT_REVIEW_CLOCK', 'Una observación de revisión está fuera de la fuente.')
    return True


def validate_alignment(expected, aligned, offset_ms, duration_ms, first_index=1):
    tokens = str(expected).split()
    if len(aligned) != len(tokens):
        raise AnalysisFailure('ALIGNMENT_INCOMPLETE', 'No todas las palabras tienen evidencia de alineación.', {'expectedWords': len(tokens), 'alignedWords': len(aligned)})
    words, evidence = [], []
    last_start = -1
    for index, (token, item) in enumerate(zip(tokens, aligned), first_index):
        if canonical(token) != canonical(item.get('word', '')):
            raise AnalysisFailure('ALIGNMENT_TEXT_CHANGED', 'El alineador no conservó los tokens del copy.', {'wordIndex': index, 'expected': token, 'observed': item.get('word')})
        start, end, score = item.get('start'), item.get('end'), item.get('score')
        if any(value is None or not isinstance(value, (int, float)) or not math.isfinite(value) for value in (start, end, score)):
            raise AnalysisFailure('ALIGNMENT_INCOMPLETE', 'Hay una palabra sin límites acústicos propios.', {'wordIndex': index, 'word': token})
        start, end, score = float(start), float(end), float(score)
        if score <= 0:
            raise AnalysisFailure('ALIGNMENT_NO_ACOUSTIC_SUPPORT', 'Una palabra carece de soporte acústico utilizable.', {'wordIndex': index, 'word': token})
        start_ms, end_ms = round(start * 1000 + offset_ms), round(end * 1000 + offset_ms)
        if not (0 <= start_ms < end_ms <= duration_ms) or start_ms < last_start:
            raise AnalysisFailure('ALIGNMENT_CLOCK_INVALID', 'Los límites de una palabra no caben en el reloj de la fuente.', {'wordIndex': index, 'word': token, 'startMs': start_ms, 'endMs': end_ms})
        # Raw CTC score is not calibrated confidence. Keep it internal; flag weak
        # acoustic support for review instead of inventing an output probability.
        word = {'id': f'w{index:06d}', 'text': token, 'startMs': start_ms, 'endMs': end_ms}
        if score < 0.5: word['uncertain'] = True
        words.append(word)
        evidence.append({'wordId': word['id'], 'ctcScore': score, 'method': 'wav2vec2_forced_alignment', 'reviewFlag': score < 0.5})
        last_start = start_ms
    return words, evidence


def emit_progress(message):
    print(message, file=sys.stderr, flush=True)


def activity_bounds(audio, start, end, sample_rate=16000):
    """Measure only the exterior activity envelope, never split words by energy."""
    first = max(0, round(start * sample_rate))
    final = min(len(audio), round(end * sample_rate))
    window = max(1, round(sample_rate * .01))
    energies = []
    for offset in range(first, final, window):
        samples = audio[offset:min(final, offset + window)]
        energies.append(math.sqrt(sum(float(x) * float(x) for x in samples) / len(samples)))
    peak = max(energies, default=0)
    if peak < 1 / 32768:
        raise AnalysisFailure('NO_SPEECH_IN_SEGMENT', 'No hay actividad acústica para alinear el texto de este segmento.')
    threshold = max(1 / 65536, min(.0003, peak * .003))
    active = [i for i, value in enumerate(energies) if value >= threshold]
    activity_start = (first + active[0] * window) / sample_rate
    activity_end = min(final, first + (active[-1] + 1) * window) / sample_rate
    return {'activityStart': activity_start, 'activityEnd': activity_end,
            'start': max(start, activity_start - .065), 'end': min(end, activity_end + .065),
            'rmsThreshold': threshold, 'frameMs': 10, 'protectionMs': 65}


def refine_exterior_boundary(aligned, bounds):
    # CTC may assign all trailing blank frames to the final character. Keep the
    # protective samples for inference, but do not call that silence a word.
    result = [dict(word) for word in aligned]
    if result and result[-1].get('end') is not None and result[-1]['end'] > bounds['activityEnd']:
        if result[-1].get('start') is None or result[-1]['start'] >= bounds['activityEnd']:
            raise AnalysisFailure('ALIGNMENT_NO_ACOUSTIC_SUPPORT', 'La última palabra quedó alineada después de la voz.')
        result[-1]['end'] = bounds['activityEnd']
    for i, word in enumerate(result):
        score = word.get('score')
        if isinstance(score, (int, float)) and score <= 0 and word.get('start') is not None and word.get('end') is not None:
            token = ''.join(canonical(word.get('word', '')))
            if token in ('a', 'e', 'i', 'o', 'u', 'y'):
                nxt = result[i + 1] if i + 1 < len(result) else None
                prev = result[i - 1] if i > 0 else None
                nxt_token = ''.join(canonical(nxt.get('word', ''))) if nxt else ''
                nxt_start = nxt.get('start') if nxt else None
                nxt_end = nxt.get('end') if nxt else None
                nxt_score = nxt.get('score') if nxt else None
                prev_end = prev.get('end') if prev else None
                prev_score = prev.get('score') if prev else None
                handled = False
                if (nxt and nxt_token and nxt_token[0] == token[0] and isinstance(nxt_start, (int, float))
                        and isinstance(nxt_end, (int, float)) and isinstance(nxt_score, (int, float))
                        and nxt_score > 0 and nxt_end - nxt_start >= 0.06):
                    split = round(nxt_start + min(0.04, (nxt_end - nxt_start) * 0.25), 3)
                    if float(word['start']) < split < nxt_end:
                        word['start'] = round(max(float(word['start']), nxt_start - 0.04), 3)
                        word['end'] = split
                        word['score'] = round(min(0.49, float(nxt_score) * 0.25), 3)
                        nxt['start'] = split
                        handled = True
                if not handled:
                    w_start, w_end = float(word['start']), float(word['end'])
                    prev_ok = prev_end is None or not isinstance(prev_end, (int, float)) or float(prev_end) <= w_start
                    nxt_ok = nxt_start is None or not isinstance(nxt_start, (int, float)) or w_end <= float(nxt_start)
                    neighbor_scores = [float(s) for s in (prev_score, nxt_score) if isinstance(s, (int, float)) and s > 0]
                    if (w_end - w_start >= 0.015 and neighbor_scores and prev_ok and nxt_ok
                            and bounds['activityStart'] - 0.065 <= w_start and w_end <= bounds['activityEnd']):
                        word['score'] = round(min(0.49, max(0.05, max(neighbor_scores) * 0.25)), 3)
                    elif (nxt and isinstance(nxt_start, (int, float)) and isinstance(nxt_end, (int, float))
                            and isinstance(nxt_score, (int, float)) and nxt_score > 0 and nxt_end - nxt_start >= 0.06):
                        split = round(nxt_start + min(0.04, (nxt_end - nxt_start) * 0.25), 3)
                        if w_start < split < nxt_end:
                            word['start'] = round(max(w_start, nxt_start - 0.04), 3)
                            word['end'] = split
                            word['score'] = round(min(0.49, float(nxt_score) * 0.25), 3)
                            nxt['start'] = split
    return result


def validate_prealigned_words(expected, prealigned_words, coarse, duration_ms):
    tokens = str(expected).split()
    if not tokens or not isinstance(prealigned_words, list) or len(prealigned_words) != len(tokens):
        return None
    words, evidence = [], []
    last_start = -1
    for index, (token, raw_item) in enumerate(zip(tokens, prealigned_words), 1):
        if not isinstance(raw_item, dict):
            return None
        raw_text = raw_item.get('text', raw_item.get('word', ''))
        if canonical(token) != canonical(raw_text):
            return None
        start_ms = raw_item.get('startMs')
        end_ms = raw_item.get('endMs')
        if not isinstance(start_ms, (int, float)) or not isinstance(end_ms, (int, float)):
            return None
        if not (math.isfinite(start_ms) and math.isfinite(end_ms)):
            return None
        s_ms, e_ms = round(float(start_ms)), round(float(end_ms))
        if not (0 <= s_ms < e_ms <= math.ceil(duration_ms)) or s_ms < last_start:
            return None
        e_ms = min(e_ms, max(1, math.floor(duration_ms)))
        if e_ms <= s_ms:
            return None
        wid = f'w{index:06d}'
        words.append({'id': wid, 'text': token, 'startMs': s_ms, 'endMs': e_ms})
        evidence.append({'wordId': wid, 'ctcScore': 1.0, 'method': 'trusted_stage1_prealigned_words', 'reviewFlag': False})
        last_start = s_ms
    segments = []
    used_ids = set()
    cursor = 0
    for seg_idx, item in enumerate(coarse or [{'id': 's1', 'text': expected}], 1):
        seg_tokens = str(item.get('text', '')).split()
        if not seg_tokens:
            continue
        if cursor + len(seg_tokens) > len(words):
            return None
        sid = str(item.get('id') or f's{seg_idx}')
        if sid in used_ids:
            return None
        used_ids.add(sid)
        first_w = words[cursor]
        last_w = words[cursor + len(seg_tokens) - 1]
        segments.append({'id': sid, 'firstWordId': first_w['id'], 'lastWordId': last_w['id']})
        cursor += len(seg_tokens)
    if cursor != len(words):
        return None
    return words, segments, evidence


def resolve_transcript_observation(request, expected, run_asr_fn, duration_ms):
    if bool(request.get('trustedExpectedText')):
        return {
            'observed': expected,
            'reviewed': False,
            'loanwordAssimilation': False,
            'asrSkipped': True,
            'asrSegments': [],
        }
    observed, asr_segments = run_asr_fn()
    reviewed = False
    loanword_assimilation = False
    try:
        vt_res = verify_transcript(expected, observed)
        loanword_assimilation = bool(isinstance(vt_res, dict) and vt_res.get('loanwordAssimilation'))
    except AnalysisFailure as mismatch:
        reviewed = validate_transcript_review(
            request.get('transcriptReview'),
            expected,
            observed,
            request.get('sourceSha256'),
            duration_ms,
        )
        if not reviewed:
            mismatch.details.update({
                'sourceSha256': request.get('sourceSha256'),
                'expectedSha256': text_hash(expected),
                'observedSha256': text_hash(observed),
                'asrSegments': asr_segments,
            })
            raise mismatch
    return {
        'observed': observed,
        'reviewed': reviewed,
        'loanwordAssimilation': loanword_assimilation,
        'asrSkipped': False,
        'asrSegments': asr_segments,
    }


def run(request):
    if request.get('language', 'es') != 'es':
        raise AnalysisFailure('LANGUAGE_UNSUPPORTED', 'Este entorno está preparado para alinear narración en español.')
    manifest_path = ROOT / 'models-manifest.json'
    if not manifest_path.exists():
        raise AnalysisFailure('ALIGNMENT_NOT_PREPARED', 'Ejecuta npm run stage3:setup antes del encargo.')
    manifest = json.loads(manifest_path.read_text())
    if not (ROOT / 'nltk_data/tokenizers/punkt_tab/spanish').is_dir():
        raise AnalysisFailure('ALIGNMENT_NOT_PREPARED', 'Faltan datos locales de segmentación; ejecuta la preparación fuera del encargo.')
    trusted_expected = bool(request.get('trustedExpectedText'))
    cache_path = Path(
        os.environ.get('VOZ_CIRO_MODEL_INTEGRITY_CACHE')
        or (ROOT.parent.parent / '.runtime' / 'alignment' / 'model-integrity-cache.json')
    )
    try:
        integrity_cache = json.loads(cache_path.read_text(encoding='utf8')) if cache_path.is_file() else {}
        if not isinstance(integrity_cache, dict):
            integrity_cache = {}
    except Exception:
        integrity_cache = {}
    cache_dirty = False
    required_roles = ('alignment',) if trusted_expected else ('asr', 'alignment')
    for role in required_roles:
        directory = ROOT / 'models' / role
        for name, record in manifest['models'][role]['files'].items():
            file = directory / name
            if not file.is_file():
                raise AnalysisFailure('MODEL_INTEGRITY', 'Falta un archivo del modelo local o cambió su tamaño.', {'model': role, 'file': name})
            st = file.stat()
            if st.st_size != record['bytes']:
                raise AnalysisFailure('MODEL_INTEGRITY', 'Falta un archivo del modelo local o cambió su tamaño.', {'model': role, 'file': name})
            cache_key = f'{role}:{name}'
            cached = integrity_cache.get(cache_key)
            if (
                isinstance(cached, dict)
                and cached.get('bytes') == st.st_size
                and cached.get('mtime_ns') == st.st_mtime_ns
                and cached.get('sha256') == record['sha256']
            ):
                continue
            digest = hashlib.sha256()
            with file.open('rb') as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(block)
            observed_sha = digest.hexdigest()
            if observed_sha != record['sha256']:
                raise AnalysisFailure('MODEL_INTEGRITY', 'Cambió el contenido de un modelo preparado.', {'model': role, 'file': name})
            integrity_cache[cache_key] = {'bytes': st.st_size, 'mtime_ns': st.st_mtime_ns, 'sha256': observed_sha}
            cache_dirty = True
    if cache_dirty:
        try:
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            tmp_cache = cache_path.with_suffix(f'.{os.getpid()}.tmp')
            tmp_cache.write_text(json.dumps(integrity_cache, indent=2), encoding='utf8')
            tmp_cache.replace(cache_path)
        except Exception:
            pass
    import numpy as np
    import torch
    import whisperx.alignment as aligner

    torch.set_num_threads(max(1, min(4, os.cpu_count() or 1)))
    with wave.open(request['audioFile'], 'rb') as stream:
        if (stream.getnchannels(), stream.getframerate(), stream.getsampwidth()) != (1, 16000, 2):
            raise AnalysisFailure('ANALYSIS_AUDIO_FORMAT', 'Se requiere la copia PCM16 mono de análisis a 16 kHz.')
        pcm = np.frombuffer(stream.readframes(stream.getnframes()), dtype='<i2').astype(np.float32) / 32768.0
    expected = request.get('expectedText', '').strip()
    duration_ms = float(request['durationMs'])
    offset_ms = float(request.get('audioOffsetMs', 0))
    if not pcm.size or float(np.max(np.abs(pcm))) < 1 / 32768:
        if expected: raise AnalysisFailure('NO_SPEECH', 'La fuente no contiene voz utilizable, pero existe un copy esperado.')
        return {'words': [], 'segments': [], 'language': 'und', 'diagnostics': {'speechDetected': False, 'method': 'local_acoustic_analysis'}}

    def _run_independent_asr():
        from faster_whisper import WhisperModel
        emit_progress('Etapa 3: comprobando el discurso con ASR local independiente...')
        asr = WhisperModel(str(ROOT / 'models/asr'), device='cpu', compute_type='int8', cpu_threads=4, local_files_only=True)
        speech_segments, _info = asr.transcribe(pcm, language='es', beam_size=5, vad_filter=True, condition_on_previous_text=False, word_timestamps=False)
        segs = [{'start': s.start, 'end': s.end, 'text': s.text.strip()} for s in speech_segments]
        obs = ' '.join(s['text'] for s in segs).strip()
        del asr
        return obs, segs

    tx_obs = resolve_transcript_observation(request, expected, _run_independent_asr, duration_ms)
    observed = tx_obs['observed']
    reviewed = tx_obs['reviewed']
    loanword_assimilation = tx_obs['loanwordAssimilation']
    asr_skipped = tx_obs['asrSkipped']
    if not expected:
        return {'words': [], 'segments': [], 'language': 'und', 'diagnostics': {'speechDetected': False, 'observedText': observed}}

    coarse = request.get('expectedSegments') or [{'id': 's1', 'text': expected, 'startMs': offset_ms, 'endMs': duration_ms}]
    if canonical(' '.join(s.get('text', '') for s in coarse)) != canonical(expected):
        raise AnalysisFailure('SEGMENT_COPY_MISMATCH', 'Las ventanas de análisis no cubren el copy exactamente una vez.')

    if trusted_expected and request.get('prealignedWords'):
        reused = validate_prealigned_words(expected, request.get('prealignedWords'), coarse, duration_ms)
        if reused is not None:
            words, segments, evidence = reused
            return {'words': words, 'segments': segments, 'language': 'es', 'diagnostics': {
                'expectedText': expected, 'observedText': observed, 'transcriptMatched': True, 'transcriptReviewApplied': False,
                'asrSkipped': True, 'loanwordAssimilationApplied': False,
                'method': 'trusted_stage1_prealigned_words',
                'interpolation': 'disabled', 'wordEvidence': evidence, 'weakBoundaryWordIds': [],
                'exteriorBoundaries': [], 'boundaryMethod': 'stage1_prealigned_verified',
                'models': {k: {'repository': v['repository'], 'revision': v['revision']} for k, v in manifest['models'].items()},
                'whisperx': manifest['whisperx'], 'audioOffsetMs': offset_ms,
            }}

    emit_progress('Etapa 3: alineando palabras con el audio, sin interpolar tiempos...')
    model, metadata = aligner.load_align_model('es', 'cpu', model_name=str(ROOT / 'models/alignment'), model_cache_only=True)
    words, segments, evidence, boundaries = [], [], [], []
    used_ids = set()
    for index, item in enumerate(coarse, 1):
        text = item.get('text', '').strip()
        if not text: continue
        start = max(0, (float(item.get('startMs', offset_ms)) - offset_ms) / 1000)
        end = min(pcm.size / 16000, (float(item.get('endMs', duration_ms)) - offset_ms) / 1000)
        if end <= start: raise AnalysisFailure('SEGMENT_CLOCK_INVALID', 'Una ventana de análisis está fuera del audio.')
        bounds = activity_bounds(pcm, start, end)
        # The ignored interpolation method keeps missing timings absent; the
        # validation below refuses them, rather than borrowing adjacent words.
        raw_aligned = align_with_numeric_expansion(
            text,
            lambda expanded_text: aligner.align(
                [{'start': bounds['start'], 'end': bounds['end'], 'text': expanded_text}],
                model, metadata, pcm, 'cpu',
                interpolate_method='ignore', return_char_alignments=True
            )
        )
        aligned = refine_exterior_boundary(raw_aligned, bounds)
        current, proof = validate_alignment(text, aligned, offset_ms, duration_ms, len(words) + 1)
        sid = str(item.get('id') or f's{index}')
        if sid in used_ids: raise AnalysisFailure('SEGMENT_ID_DUPLICATE', 'Hay IDs de segmento duplicados.')
        used_ids.add(sid)
        boundaries.append({'segmentId': sid, **bounds})
        segments.append({'id': sid, 'firstWordId': current[0]['id'], 'lastWordId': current[-1]['id']})
        words.extend(current)
        evidence.extend(proof)
    if any(words[i]['startMs'] < words[i - 1]['startMs'] for i in range(1, len(words))):
        raise AnalysisFailure('ALIGNMENT_ORDER', 'Las palabras alineadas no conservan orden cronológico.')
    return {'words': words, 'segments': segments, 'language': 'es', 'diagnostics': {
        'expectedText': expected, 'observedText': observed, 'transcriptMatched': not reviewed, 'transcriptReviewApplied': reviewed,
        'asrSkipped': asr_skipped,
        'loanwordAssimilationApplied': loanword_assimilation,
        'method': 'trusted_copy_whisperx_forced_alignment' if asr_skipped else 'independent_faster_whisper_asr_and_whisperx_forced_alignment',
        'interpolation': 'disabled', 'wordEvidence': evidence, 'weakBoundaryWordIds': [w['id'] for w in words if w.get('uncertain')],
        'exteriorBoundaries': boundaries, 'boundaryMethod': 'phonetic_ctc_with_measured_exterior_activity_envelope',
        'models': {k: {'repository': v['repository'], 'revision': v['revision']} for k, v in manifest['models'].items()},
        'whisperx': manifest['whisperx'], 'audioOffsetMs': offset_ms,
    }}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--request', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    try:
        result = run(json.loads(Path(args.request).read_text()))
        Path(args.output).write_text(json.dumps({'ok': True, **result}, ensure_ascii=False, indent=2) + '\n')
    except AnalysisFailure as error:
        Path(args.output).write_text(json.dumps({'ok': False, 'code': error.code, 'message': str(error), 'details': error.details}, ensure_ascii=False, indent=2) + '\n')
        print(f'{error.code}: {error}', file=sys.stderr)
        return 2
    except Exception as error:
        Path(args.output).write_text(json.dumps({'ok': False, 'code': 'ALIGNMENT_RUNTIME', 'message': str(error), 'details': {'type': type(error).__name__}}, ensure_ascii=False, indent=2) + '\n')
        print(f'ALIGNMENT_RUNTIME: {error}', file=sys.stderr)
        return 3
    return 0


if __name__ == '__main__': sys.exit(main())
