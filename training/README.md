# Personal Chess Bot Training Pipeline

Two-stage neural chess bot pipeline:
1. **Stage 1 (Pre-train):** Train a 10-block, 128-channel Policy + Value ResNet on TWIC + Lichess games using a Google Colab **TPU v5e-1** (`JAX/Flax`, `bfloat16`).
2. **Stage 2 (Fine-tune):** Adapt the base checkpoint to a single target player's moves (from your SQLite DBs and/or raw `.pgn` files) + optionally build a weighted `opening_book.json`.
3. **Export & Play:** Convert the portable `.npz` checkpoint to `.onnx` (fp32 + fp16) and run locally via `play_bot.py` (CLI or UCI), ready for later web-app integration.

## Files
- `chess_encoding.py` — Shared canonical board/move encoding (`18 x 8 x 8` planes, White-to-move perspective).
- `export_training_shards.py` — Fast local multiprocess exporter (`base` and `player` subcommands).
- `train_tpu_jax.py` — JAX/Flax/Optax training script for Colab TPU v5e-1 (`pretrain` and `finetune`).
- `export_to_onnx.py` — PyTorch-based ONNX converter with exact NHWC→NCHW weight mapping and parity check.
- `play_bot.py` — Local CLI & UCI player backed by `onnxruntime`.
- `colab_tpu_train.ipynb` — Ready-to-upload Colab TPU notebook.

---

## Step 1: Export Stage 1 Base Shards (Local PC)

Pilot run (~300k games, `Elo >= 2000`, `time_control >= 180s` or OTB TWIC):
```powershell
python training/export_training_shards.py base --max-games 300000 --min-elo 2000 --out training/shards/base
```

Scale up to all games later:
```powershell
python training/export_training_shards.py base --max-games 0 --min-elo 2000 --out training/shards/base_full
```

## Step 2: Export Stage 2 Player Shards + Opening Book (Local PC)

Only positions where the **target player is to move** are exported:
```powershell
python training/export_training_shards.py player `
  --player "GothamChess" "Rozman,L" `
  --dbs data/twic_masters.db data/lichess_monthly.db `
  --pgns path/to/levy_chesscom.pgn `
  --out training/shards/player
```
> Tip: Use separate quoted arguments (or `;` inside quotes) for multiple aliases so PGN names like `"Rozman,L"` stay intact.

## Step 3: Upload to Google Drive & Train on Colab TPU v5e-1

Place these files in your Google Drive:
```text
MyDrive/chess_bot/
  scripts/
    train_tpu_jax.py
    export_to_onnx.py
  shards/
    base/      (train_*.npz, val_*.npz, manifest.json, move_vocab.json)
    player/    (train_*.npz, val_*.npz, manifest.json, move_vocab.json, opening_book.json)
```

Open `training/colab_tpu_train.ipynb` in Google Colab, switch runtime to **TPU v5e-1**, and run the cells.

## Step 4: Play Locally (CLI or UCI)

Download `model.onnx` (or `model.fp16.onnx`), `move_vocab.json`, and optional `opening_book.json` from `MyDrive/chess_bot/export/`.

```powershell
pip install onnxruntime

# Interactive terminal game
python training/play_bot.py --model export/model.onnx --play-as white --temperature 0.3

# Greedy strongest move (no opening book)
python training/play_bot.py --model export/model.onnx --temperature 0.0 --no-book

# UCI engine mode (for CuteChess / Arena / GUI)
python training/play_bot.py --model export/model.onnx --mode uci
```
