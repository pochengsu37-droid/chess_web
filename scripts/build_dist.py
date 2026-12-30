#!/usr/bin/env python3
"""
Builds a clean, bundled, production-ready static website in dist/ (~9 MB, 3 initial requests).
Excludes all local DBs, Python scripts, training files, books, and tests.

Usage:
  python scripts/build_dist.py
"""
import hashlib
import json
import pathlib
import re
import shutil

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"

LAZY_DATA_FILES = [
    "js/openings-data.js",
    "js/puzzles-data.js",
    "js/guess-elo-data.js",
]


def minify_css(css_text: str) -> str:
    """Safely strip comments, leading/trailing whitespace, and blank lines without altering calc() spacing."""
    no_comments = re.sub(r"/\*.*?\*/", "", css_text, flags=re.S)
    lines = [line.strip() for line in no_comments.splitlines()]
    return "\n".join(line for line in lines if line)


def main():
    html_src = (ROOT / "index.html").read_text(encoding="utf-8")

    # 1. Extract upfront CSS & deferred JS files in exact document order
    css_refs = re.findall(r'<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"', html_src)
    js_refs = re.findall(r'<script[^>]*defer[^>]*src="([^"]+)"', html_src)

    css_files = [r.split("?")[0] for r in css_refs]
    js_files = [r.split("?")[0] for r in js_refs]

    # Verify all source files exist
    for rel in css_files + js_files + LAZY_DATA_FILES + ["manifest.json", "sw.js", "icons/icon.svg"]:
        if not (ROOT / rel).exists():
            raise FileNotFoundError(f"Missing required asset: {rel}")

    # 2. Clean and recreate dist/
    if DIST.exists():
        shutil.rmtree(DIST)
    (DIST / "css").mkdir(parents=True, exist_ok=True)
    (DIST / "js" / "vendor").mkdir(parents=True, exist_ok=True)
    (DIST / "icons").mkdir(parents=True, exist_ok=True)

    # 3. Concatenate CSS & JS bundles
    css_bundle = "\n\n".join(
        minify_css((ROOT / rel).read_text(encoding="utf-8"))
        for rel in css_files
    )
    js_bundle = ";\n".join(
        f"/* === {rel} === */\n" + (ROOT / rel).read_text(encoding="utf-8")
        for rel in js_files
    )

    build_hash = hashlib.sha256((css_bundle + js_bundle).encode("utf-8")).hexdigest()[:8]

    (DIST / "css" / "app.bundle.css").write_text(css_bundle, encoding="utf-8")
    (DIST / "js" / "app.bundle.js").write_text(js_bundle, encoding="utf-8")

    # 4. Copy static vendor, lazy data, manifest & icons
    for rel in LAZY_DATA_FILES:
        shutil.copy2(ROOT / rel, DIST / rel)
    for vf in (ROOT / "js" / "vendor").iterdir():
        if vf.is_file():
            shutil.copy2(vf, DIST / "js" / "vendor" / vf.name)
    for ic in (ROOT / "icons").iterdir():
        if ic.is_file():
            shutil.copy2(ic, DIST / "icons" / ic.name)
    shutil.copy2(ROOT / "manifest.json", DIST / "manifest.json")

    # Validate manifest.json
    json.loads((DIST / "manifest.json").read_text(encoding="utf-8"))

    # 5. Rewrite dist/index.html to load single CSS bundle & single JS bundle
    html_out = re.sub(
        r'<link[^>]*rel="stylesheet"[^>]*href="css/styles\.css[^"]*"\s*/?>\s*<link[^>]*rel="stylesheet"[^>]*href="css/ios-ui\.css[^"]*"\s*/?>',
        f'<link rel="stylesheet" href="css/app.bundle.css?v={build_hash}" />\n  <link rel="preload" as="script" href="js/app.bundle.js?v={build_hash}" fetchpriority="high" />',
        html_src,
    )
    script_block_re = r'(?:<script[^>]*defer[^>]*src="[^"]+"[^>]*></script>\s*)+'
    html_out, n_scripts = re.subn(
        script_block_re,
        f'<script defer src="js/app.bundle.js?v={build_hash}"></script>\n  ',
        html_out,
        count=1,
    )
    if n_scripts != 1:
        raise RuntimeError(f"Expected 1 deferred script block in index.html, found {n_scripts}")
    (DIST / "index.html").write_text(html_out, encoding="utf-8")

    # 6. Stamp dist/sw.js with matching build hash & bundle URLs
    sw_src = (ROOT / "sw.js").read_text(encoding="utf-8")
    sw_out = re.sub(r"const CACHE_NAME = '[^']+';", f"const CACHE_NAME = 'chess-studio-{build_hash}';", sw_src)
    shell_list = [
        "./",
        "./index.html",
        f"./css/app.bundle.css?v={build_hash}",
        f"./js/app.bundle.js?v={build_hash}",
        "./manifest.json",
        "./icons/icon.svg",
    ]
    sw_out = re.sub(
        r"const SHELL_URLS = \[[^\]]*\];",
        "const SHELL_URLS = " + json.dumps(shell_list, indent=2) + ";",
        sw_out,
        flags=re.S,
    )
    (DIST / "sw.js").write_text(sw_out, encoding="utf-8")

    # 7. Write Cloudflare / Netlify security & caching _headers
    headers_txt = """/sw.js
  Cache-Control: no-cache, no-store, must-revalidate

/index.html
  Cache-Control: no-cache

/js/vendor/*
  Cache-Control: public, max-age=31536000, immutable

/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
"""
    (DIST / "_headers").write_text(headers_txt, encoding="utf-8")

    total_bytes = sum(p.stat().st_size for p in DIST.rglob("*") if p.is_file())
    print(f"Built dist/ (hash={build_hash})")
    print(f"  CSS bundle: {len(css_files)} files -> css/app.bundle.css ({len(css_bundle)/1024:.1f} KB)")
    print(f"  JS bundle:  {len(js_files)} files -> js/app.bundle.js ({len(js_bundle)/1024:.1f} KB)")
    print(f"  Initial HTTP requests: {len(css_files) + len(js_files) + 1} -> 3")
    print(f"  Total dist/ size: {total_bytes/1024/1024:.2f} MB (excluding local DBs/books/scripts/tests)")


if __name__ == "__main__":
    main()
