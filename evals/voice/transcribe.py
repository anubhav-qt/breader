"""Hears each WAV given, as language:path, and prints {path: text} as JSON: the voice eval's speech-to-text.

"names:path" is Japanese names: heard as Japanese, and written in our letters (Ayanokoji), whichever
of its own Whisper picked for them.

Whisper large-v3-turbo on MLX (Apple silicon), greedy, told the language, no prompt, so it writes what it
hears without being led. Run by run.ts through uv; see docs/voice-eval.md.
"""

import json
import sys

import mlx_whisper
import pykakasi

MODEL = "mlx-community/whisper-large-v3-turbo"


def in_our_letters(japanese: str) -> str:
    words = pykakasi.kakasi().convert(japanese)
    return " ".join(word["hepburn"] for word in words)


def main() -> None:
    heard = {}
    for given in sys.argv[1:]:
        kind, path = given.split(":", 1)
        lang = "ja" if kind == "names" else kind
        result = mlx_whisper.transcribe(path, path_or_hf_repo=MODEL, language=lang, temperature=0.0, verbose=None)
        text = result["text"].strip()
        heard[path] = in_our_letters(text) if kind == "names" else text
    print(json.dumps(heard))


if __name__ == "__main__":
    main()
