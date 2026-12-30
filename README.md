# Chess Training Studio

An offline-capable chess training, analysis, and game review web app powered by **Stockfish 17.1 NNUE (WebAssembly)** and **Maia 2 (ONNX Web)** — with dedicated **Desktop**, **iPad Studio**, and **iPhone Mobile** interfaces (including a live iPhone frame previewer for laptop testing) and full **English / 繁體中文** support.

## Features

- **Analysis Board:** Local Stockfish 17.1 NNUE evaluation bar, MultiPV lines, best-move arrows, Lichess Opening Explorer, and FEN/PGN import/export.
- **Play vs Bots:**
  - **Stockfish Levels 1–8** (calibrated ~800 to ~3000 Elo).
  - **Maia 2** human-like neural network opponent (1100–2100 Elo, downloaded on demand in-browser).
  - **Friend / Custom Bot Creator** to clone players from Lichess, Chess.com, or PGN into a personal opening book + style-biased engine.
- **Tactical Puzzles:** Endless, 3-minute Rush, and Survival modes with hints, solutions, retries, and adaptive rating.
- **Game Review:** Accuracy (CAPS2), evaluation graph, move classifications, coach commentary, and interactive mistake retries.
- **Study & Course Modes:** Multi-chapter studies with variation trees, glyphs, comments, saved board arrows, and PGN / Lichess Study import.
- **Player Insights:** Analyze recent Lichess, Chess.com, or PGN games to surface recurring openings, strengths, and mistakes.
- **Guess the Elo:** Endless and 5-Round Challenge modes with autoplay, hints, and inline Elo guessing sliders on mobile.
- **Blindfold Practice:** 5 sub-modes (Game, Tactics, Vision, Recall, Endgames) with peek, repeat, and voice input.
- **Dedicated iPhone & iPad UI:** Auto-detected (or manually selectable via Settings or `?ui=iphone|ipad|desktop|auto`), featuring a collapsible iPhone Portrait **Quick Dock** with a 1-line smart status strip, context-aware quick buttons, and bottom tab bar.
- **Offline PWA:** Installable via `manifest.json` with a Service Worker (`sw.js`) for caching Stockfish WASM and data bundles.

## Running Locally

Start the gzip-enabled local server:

```bash
python scripts/dev_server.py --port 8000
```

- **Main App:** http://localhost:8000/
- **iPhone Frame Preview (laptop):** http://localhost:8000/iphone-preview.html
- **Raw iPhone UI Override:** http://localhost:8000/index.html?ui=iphone *(does not overwrite your saved desktop preference)*

## Building for Production

Bundle CSS and JS into `dist/` (3 initial HTTP requests, excluding local scripts, books, databases, and tests):

```bash
python scripts/build_dist.py
```

## Deploying to GitHub Pages

This repository includes [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml), which automatically runs `python scripts/build_dist.py` and deploys `dist/` to GitHub Pages on every push to `main`.
