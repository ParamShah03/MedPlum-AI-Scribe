"""Compare local models on the same fictional audio and reference transcript."""
import argparse
import gc
import json
import re
import time
from pathlib import Path


def tokens(text):
    # Preserve decimals and apostrophes; ignore punctuation and casing.
    return re.findall(r"\d+(?:\.\d+)?|[a-z]+(?:'[a-z]+)?", text.lower().replace('’', "'"))


def word_error_rate(reference, hypothesis):
    ref, hyp = tokens(reference), tokens(hypothesis)
    if not ref:
        raise ValueError('Reference transcript must contain words.')
    prev = list(range(len(hyp) + 1))
    for i, word in enumerate(ref, 1):
        row = [i]
        for j, other in enumerate(hyp, 1):
            row.append(min(row[-1] + 1, prev[j] + 1, prev[j - 1] + (word != other)))
        prev = row
    return prev[-1] / len(ref)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('audio', type=Path)
    parser.add_argument('reference', type=Path, help='Exact words spoken, without unsaid speaker labels')
    parser.add_argument('--models', nargs='+', default=['base.en', 'small.en'])
    args = parser.parse_args()
    reference = args.reference.read_text(encoding='utf-8')
    if not tokens(reference):
        parser.error('Reference transcript is empty.')
    if not args.audio.is_file():
        parser.error('Audio file not found.')
    from faster_whisper import WhisperModel
    results = []
    for name in args.models:
        print(f'Loading {name} (may download weights)', flush=True)
        start = time.perf_counter()
        model = WhisperModel(name, device='cpu', compute_type='int8')
        load_seconds = time.perf_counter() - start
        start = time.perf_counter()
        segments, info = model.transcribe(str(args.audio), language='en', vad_filter=True, beam_size=3)
        transcript = '\n'.join(s.text.strip() for s in segments if s.text.strip())
        elapsed = time.perf_counter() - start
        results.append({'model': name, 'load_seconds': round(load_seconds, 3),
                        'transcription_seconds': round(elapsed, 3), 'audio_seconds': round(info.duration, 3),
                        'word_error_rate_pct': round(100 * word_error_rate(reference, transcript), 2),
                        'transcript': transcript})
        del segments, model
        gc.collect()
    print(json.dumps(results, indent=2))
    print('Review medical terms, negations and numbers manually; WER is not clinical accuracy.')


if __name__ == '__main__':
    main()
