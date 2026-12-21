#!/usr/bin/env python3
"""Scruhuge collector. Serves SMART and array topology for one host.

This process holds no user data, no sessions, and no history. It answers a single
authenticated read so the frontend can pull from one or more collectors.
"""
import json
import os
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from collector.identity import assign_unique_ids
from collector.smart import collect_live_devices


HOST = os.environ.get("SCRUHUGE_COLLECTOR_HOST", "0.0.0.0")  # nosec B104
PORT = int(os.environ.get("SCRUHUGE_COLLECTOR_PORT", "3100"))
TOKEN = os.environ.get("SCRUHUGE_COLLECTOR_TOKEN", "")

STATE_LOCK = threading.Lock()
SNAPSHOT: dict = {
    "devices": [],
    "captured_at": 0,
    "duration_ms": 0,
    "busy": False,
    "runs": 0,
    "errors": 0,
    "last_error": "",
}


def public_snapshot():
    items = []
    for device in SNAPSHOT["devices"]:
        item = dict(device)
        item.pop("raw_smartctl", None)
        items.append(item)
    return items


def collect_once():
    started = time.time()
    try:
        live = assign_unique_ids(collect_live_devices())
    except Exception as exc:
        with STATE_LOCK:
            SNAPSHOT["errors"] += 1
            SNAPSHOT["last_error"] = str(exc)
        print("collect failed: %s" % exc, flush=True)
        return []
    elapsed = int((time.time() - started) * 1000)
    with STATE_LOCK:
        SNAPSHOT["devices"] = live
        SNAPSHOT["captured_at"] = int(time.time() * 1000)
        SNAPSHOT["duration_ms"] = elapsed
        SNAPSHOT["runs"] += 1
        SNAPSHOT["last_error"] = ""
    print("collect ok disks=%s in %sms" % (len(live), elapsed), flush=True)
    return live


def snapshot_payload():
    with STATE_LOCK:
        return {
            "devices": public_snapshot(),
            "captured_at": SNAPSHOT["captured_at"],
            "duration_ms": SNAPSHOT["duration_ms"],
            "runs": SNAPSHOT["runs"],
            "errors": SNAPSHOT["errors"],
            "last_error": SNAPSHOT["last_error"],
        }


def authorized(header):
    if not TOKEN:
        return True
    value = str(header or "")
    if value.startswith("Bearer "):
        value = value[len("Bearer "):]
    return secrets.compare_digest(value.encode("utf-8"), TOKEN.encode("utf-8"))


class Handler(BaseHTTPRequestHandler):
    server_version = "scruhuge-collector"

    def _send(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()

    def do_GET(self):
        path = urlparse(self.path).path
        if path in ("/api/health", "/api/health/"):
            self._send({"ok": True, "service": "scruhuge-collector"})
            return
        if not authorized(self.headers.get("Authorization") or self.headers.get("X-Collector-Token")):
            self._send({"error": "unauthorized"}, 401)
            return
        if path in ("/api/report", "/api/report/"):
            payload = snapshot_payload()
            if not payload.get("runs") or not payload.get("captured_at"):
                self._send({"error": "collector not ready"}, 503)
                return
            self._send(payload)
            return
        self._send({"error": "not found"}, 404)

    def log_message(self, format, *args):
        print("collector %s" % (format % args), flush=True)


def delayed_collect():
    time.sleep(1)
    collect_once()


def main():
    threading.Thread(target=delayed_collect, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print("Scruhuge collector listening on http://%s:%s" % (HOST, PORT), flush=True)
    if not TOKEN:
        print("collector auth disabled (SCRUHUGE_COLLECTOR_TOKEN is empty)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
