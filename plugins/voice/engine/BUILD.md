# TinyASR speech-to-text filter

The standalone filter and the linked [TinyASR library](https://github.com/dkaraush/tinyasr/tree/39021c5372df3d311c9968583c60331e03ab097b)
are distributed under GPL-3.0-or-later. See `tinyasr/LICENSE` in the source
archive. The library is unmodified. The archive includes the exact sources,
the packaging script and the version identifier. It contains no model weights.

To rebuild from the extracted archive with stable Rust, run the following
commands in its root. They require no network access or Cargo dependencies.

```sh
rustc --edition=2024 -Copt-level=3 -Ccodegen-units=1 --crate-name=tinyasr --crate-type=rlib --cfg 'feature="std"' tinyasr/src/lib.rs -o libtinyasr.rlib
rustc --edition=2024 -Copt-level=3 -Ccodegen-units=1 --extern tinyasr=libtinyasr.rlib --crate-name=inf_codes_tinyasr -Cstrip=symbols main.rs -o inf-codes-tinyasr
```

Pass uncompressed files from [Telegram's TinyASR models](https://huggingface.co/TelegramMessenger/TinyASR/tree/7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models).
The optional language code must belong to the pack. With no code, TinyLID
selects a language for the entire recording. Standard input accepts up to
122 seconds of mono 16 kHz little-endian float32 PCM in [-1, 1]. Standard
output contains only UTF-8 text. Exit status 2 means invalid input or no
speech. Status 3 means the model or language could not be loaded. Status 4
means the detected language is outside the requested pack.

```sh
./inf-codes-tinyasr en-ru-uk.tzf silero_vad.onnx tinylid.bin ru < sample.f32le
```
