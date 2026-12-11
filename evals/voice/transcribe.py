"""Hears each WAV given and prints {path: text} as JSON: the voice eval's speech-to-text.

Whisper large-v3-turbo on MLX (Apple silicon), greedy, English, no prompt, so it writes what it
hears without being led. Run by run.ts through uv; see docs/voice-eval.md.
"""

import json
import sys

import mlx_whisper

MODEL = "mlx-community/whisper-large-v3-turbo"


def main() -> None:
    heard = {}
    for path in sys.argv[1:]:
        result = mlx_whisper.transcribe(path, path_or_hf_repo=MODEL, language="en", temperature=0.0, verbose=None)
        heard[path] = result["text"].strip()
    print(json.dumps(heard))


if __name__ == "__main__":
    main()
