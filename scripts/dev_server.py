#!/usr/bin/env python3
"""
Gzip-enabled multi-threaded local HTTP server for fast mobile / Safari / Dev Tunnels testing.
Usage:
  python scripts/dev_server.py
  python scripts/dev_server.py --dir dist --port 8000
"""
import argparse
import gzip
import mimetypes
import os
import posixpath
import socket
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote

mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("application/manifest+json", ".webmanifest")

COMPRESSIBLE_EXTS = {".html", ".css", ".js", ".mjs", ".json", ".svg", ".wasm", ".txt"}


def is_port_in_use(port: int) -> str | None:
    """Probe loopback IPv4 and IPv6 to catch silent dual-stack shadowing on Windows."""
    for host in ("127.0.0.1", "::1"):
        try:
            with socket.create_connection((host, port), timeout=0.2):
                return host
        except OSError:
            continue
    return None


def make_handler(serve_dir: str):
    root_abs = os.path.abspath(serve_dir)
    gzip_cache = {}  # (file_path, mtime_ns, size) -> gzipped bytes

    class GzipHandler(SimpleHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def translate_path(self, path: str) -> str:
            path = path.split("?", 1)[0].split("#", 1)[0]
            path = posixpath.normpath(unquote(path))
            parts = [p for p in path.split("/") if p and p not in (".", "..")]
            full = root_abs
            for part in parts:
                full = os.path.join(full, part)
            return full

        def _etag_matches(self, if_none_match: str, etag: str) -> bool:
            if not if_none_match:
                return False
            for raw_tag in if_none_match.split(","):
                tag = raw_tag.strip()
                if tag == "*" or tag == etag:
                    return True
            return False

        def _serve(self, send_body: bool):
            file_path = self.translate_path(self.path)
            if os.path.isdir(file_path):
                index_path = os.path.join(file_path, "index.html")
                if os.path.isfile(index_path):
                    file_path = index_path
            if not os.path.isfile(file_path):
                self.send_error(404, "File not found")
                return

            basename = os.path.basename(file_path)
            _, ext = os.path.splitext(file_path.lower())
            ctype = self.guess_type(file_path)
            accept_enc = (self.headers.get("Accept-Encoding") or "").lower()
            is_compressible = ext in COMPRESSIBLE_EXTS
            st = os.stat(file_path)
            use_gzip = "gzip" in accept_enc and is_compressible and st.st_size >= 512

            etag = f'W/"{st.st_mtime_ns:x}-{st.st_size:x}{"-gz" if use_gzip else ""}"'
            is_immutable_asset = ext == ".wasm" or ("app.bundle." in basename and "?v=" in self.path)
            cache_control = "public, max-age=86400" if is_immutable_asset else "no-cache"

            if self._etag_matches(self.headers.get("If-None-Match", ""), etag):
                self.send_response(304)
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", cache_control)
                if is_compressible:
                    self.send_header("Vary", "Accept-Encoding")
                self.end_headers()
                return

            if use_gzip:
                ck = (file_path, st.st_mtime_ns, st.st_size)
                body = gzip_cache.get(ck)
                if body is None:
                    with open(file_path, "rb") as f:
                        raw = f.read()
                    body = gzip.compress(raw, compresslevel=4)
                    gzip_cache[ck] = body
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Vary", "Accept-Encoding")
            else:
                if send_body:
                    with open(file_path, "rb") as f:
                        body = f.read()
                    content_len = len(body)
                else:
                    body = b""
                    content_len = st.st_size
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                if is_compressible:
                    self.send_header("Vary", "Accept-Encoding")
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", cache_control)
                self.send_header("Content-Length", str(content_len))
                self.end_headers()
                if send_body:
                    try:
                        self.wfile.write(body)
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                        pass
                return

            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache_control)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if send_body:
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass

        def do_GET(self):
            self._serve(send_body=True)

        def do_HEAD(self):
            self._serve(send_body=False)

        def log_message(self, format, *args):
            pass

    return GzipHandler


def main():
    parser = argparse.ArgumentParser(description="Gzip local server for Chess Training Studio")
    parser.add_argument("--dir", default=".", help="Directory to serve (default: .)")
    parser.add_argument("--port", type=int, default=8000, help="Port to bind (default: 8000)")
    parser.add_argument("--bind", default="0.0.0.0", help="Host/IP to bind (default: 0.0.0.0)")
    args = parser.parse_args()

    occupied_host = is_port_in_use(args.port)
    if occupied_host is not None:
        print(
            f"ERROR: Port {args.port} is already in use on {occupied_host}. "
            "Stop the other server (e.g. `python -m http.server`) before starting dev_server.py "
            "so it does not shadow requests over IPv6/localhost.",
            file=sys.stderr,
        )
        sys.exit(1)

    handler = make_handler(args.dir)
    server = ThreadingHTTPServer((args.bind, args.port), handler)
    print(f"Serving {os.path.abspath(args.dir)} on http://{args.bind}:{args.port} (HTTP/1.1 + gzip + ETag)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
