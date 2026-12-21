"""One local utterance in, one JSON result out. Never dispatch commands."""
import json
import math
from pathlib import Path
import sys


def transcribe():
    if len(sys.argv) != 2 or sys.argv[1] not in ("ko", "en"):
        raise ValueError("Unsupported language")
    raw = sys.stdin.buffer.read(640001)
    if not 0 < len(raw) <= 640000 or len(raw) % 2:
        raise ValueError("Invalid PCM")
    base = Path.cwd()
    model_path = base / "ggml-small-q5_1.bin"
    if not model_path.is_file():
        raise FileNotFoundError()
    sys.path.insert(0, str(base / "deps"))
    import numpy as np
    from pywhispercpp.model import Model

    samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    model = Model(str(model_path), n_threads=4, print_progress=False,
                  print_realtime=False, print_timestamps=False)
    segments = model.transcribe(samples, language=sys.argv[1], translate=False,
                                no_context=True, temperature=0.0, extract_probability=True)
    # Reject the entire utterance if a segment is uncertain. Dropping only a
    # fragment could invert the meaning of a request containing a negation.
    if not segments or any(not math.isfinite(s.probability) for s in segments):
        return {"text": "", "confidence": 0}
    return {"text": " ".join(s.text.strip() for s in segments),
            "confidence": min(s.probability for s in segments)}


if __name__ == "__main__":
    print(json.dumps(transcribe(), allow_nan=False))
