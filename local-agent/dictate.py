"""Transcribe a short in-memory microphone recording with the Mac's offline model."""
import io
import json
from pathlib import Path
import re
import sys

import numpy as np
import sherpa_onnx
import soundfile as sf


def recognize(data, encoding, models):
    try:
        if encoding == "PCM" and not data.startswith(b"RIFF"):
            audio = sf.SoundFile(io.BytesIO(data), format="RAW", channels=1,
                                 samplerate=16000, subtype="PCM_16", endian="LITTLE")
        else:
            audio = sf.SoundFile(io.BytesIO(data))
        with audio:
            if not 1 <= audio.channels <= 2 or not 8000 <= audio.samplerate <= 48000:
                raise ValueError("无法识别这段录音的格式，请重新录制。")
            if not 0.24 <= len(audio) / audio.samplerate <= 46:
                raise ValueError("请按住说话至少半秒，每段最长 45 秒。")
            rate = audio.samplerate
            samples = audio.read(dtype="float32", always_2d=True).mean(axis=1)
    except sf.LibsndfileError as exc:
        raise ValueError("未读到完整的录音，请再按住说一次。") from exc
    if not np.isfinite(samples).all() or np.max(np.abs(samples)) < 0.001:
        raise ValueError("这段录音没有听到声音，请再试一次。")
    engine = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(models / "model.int8.onnx"), tokens=str(models / "tokens.txt"),
        num_threads=3, language="zh", use_itn=True,
    )
    stream = engine.create_stream()
    stream.accept_waveform(rate, samples)
    engine.decode_stream(stream)
    text = re.sub(r"<\|[^<>|]+\|>", "", stream.result.text).strip()
    if not text:
        raise ValueError("没有听清，请再按住说一次。")
    return text


if __name__ == "__main__":
    models = Path.home() / "Library/Application Support/小松管钱/speech"
    try:
        result = {"text": recognize(sys.stdin.buffer.read(), sys.argv[1], models)}
    except ValueError as error:
        result = {"error": str(error)}
    print(json.dumps(result, ensure_ascii=False))
