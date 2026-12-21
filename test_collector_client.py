import json
import threading
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import collector_client
from collector_client import (
    backend_names,
    fetch_report,
    merge_backend_devices,
    normalize_backends,
    public_backend_status,
    report_url,
    stamp_backend,
)


class CollectorStub(BaseHTTPRequestHandler):
    """Stands in for a real collector on another host."""

    def do_GET(self):
        token = self.headers.get("Authorization") or ""
        if self.server.required_token and token != "Bearer " + self.server.required_token:
            self._send({"error": "unauthorized"}, 401)
            return
        if self.path == "/api/report" and self.server.bad_payload:
            self._send("not json at all", 200, raw=True)
            return
        if self.path == "/api/report" and self.server.raw_body is not None:
            self._send(self.server.raw_body, 200, raw=True)
            return
        if self.path == "/api/report":
            if self.server.no_device_list:
                self._send('{"devices": "not a list"}', 200, raw=True)
                return
            self._send({"devices": list(self.server.devices)})
            return
        self._send({"error": "not found"}, 404)

    def _send(self, payload, status=200, raw=False):
        body = payload if raw else json.dumps(payload)
        data = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format, *args):
        pass


def serve(devices, required_token="", bad_payload=False, no_device_list=False, raw_body=None):
    server = ThreadingHTTPServer(("127.0.0.1", 0), CollectorStub)
    server.devices = devices
    server.required_token = required_token
    server.bad_payload = bad_payload
    server.no_device_list = no_device_list
    server.raw_body = raw_body
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def stop(server):
    server.shutdown()
    server.server_close()


def test_report_url_normalizes_addresses():
    assert report_url("192.168.1.20:3100") == "http://192.168.1.20:3100/api/report"
    assert report_url("https://nas.example/collector/") == "https://nas.example/collector/api/report"
    assert report_url("http://h:3100/api/report") == "http://h:3100/api/report"
    assert report_url("http://[::1]:3100") == "http://[::1]:3100/api/report"
    assert report_url("http://h:3100/") == "http://h:3100/api/report"
    assert report_url("  ") == ""


def test_report_url_rejects_unsafe_and_malformed_addresses():
    for value in (
        "file:///etc/passwd",
        "ftp://host:3100",
        "ftp://",
        "http://",
        "https://",
        "http:///host:3100",
        "http:/host:3100",
        "https:/host:3100",
        "http://host:",
        "javascript:alert(1)",
        "http://[::1",
        "http://host:3100?",
        "http://host:3100?x=1",
        "http://host:3100#",
        "http://host:3100#frag",
        "http://host:99999",
        "http://host:bad",
        "http://@",
        "http://ho st:3100",
        "http://host:3100/\x00",
    ):
        assert report_url(value) == ""


def test_normalize_backends_keeps_blanks_and_drops_duplicates():
    items = normalize_backends([
        {"id": "a", "address": "host-a:3100", "name": "NAS"},
        {"id": "", "address": "   "},
        {"id": "draft", "address": "", "name": "Draft"},
        {"id": "b", "address": "host-a:3100/"},
        {"id": "c", "address": "host-c:3100", "enabled": False},
    ])
    assert [item["id"] for item in items] == ["a", "", "draft", "c"]
    assert items[0]["name"] == "NAS"
    assert items[1]["address"] == "" and items[1]["enabled"] is True
    assert items[2]["name"] == "Draft" and items[2]["address"] == ""
    assert items[3]["enabled"] is False


def test_normalize_backends_drops_invalid_and_non_object_items():
    items = normalize_backends([
        "not an object",
        {"id": "file", "address": "file:///etc/passwd"},
        {"id": "query", "address": "http://host:3100?x=1"},
        {"id": "ok", "address": "http://host:3100"},
    ])
    assert [item["id"] for item in items] == ["ok"]
    assert normalize_backends("not a list") == []


def test_fetch_report_uses_token():
    server = serve([{"id": "u1", "path": "/dev/sda"}], required_token="secret")
    try:
        base = "http://127.0.0.1:%s" % server.server_address[1]
        devices, error = fetch_report({"address": base, "auth_token": "wrong"})
        assert devices == [] and error == "unauthorized"
        devices, error = fetch_report({"address": base, "auth_token": "secret"})
        assert error == "" and devices[0]["id"] == "u1"
    finally:
        stop(server)


def test_fetch_report_treats_forbidden_as_auth_failure(monkeypatch):
    def forbidden(*_args, **_kwargs):
        raise urllib.error.HTTPError("http://collector/api/report", 403, "Forbidden", {}, None)

    monkeypatch.setattr(collector_client.urllib.request, "urlopen", forbidden)
    devices, error = fetch_report({"address": "http://collector:3100"})
    assert devices == [] and error == "unauthorized"


def test_fetch_report_reports_unreachable():
    server = serve([])
    port = server.server_address[1]
    stop(server)
    devices, error = fetch_report({"address": "http://127.0.0.1:%s" % port}, timeout=2)
    assert devices == [] and error.startswith("unreachable")


def test_fetch_report_rejects_malformed_body():
    server = serve([], bad_payload=True)
    try:
        base = "http://127.0.0.1:%s" % server.server_address[1]
        devices, error = fetch_report({"address": base})
        assert devices == [] and error == "bad json"
    finally:
        stop(server)


def test_fetch_report_rejects_nonstandard_json_constants():
    for raw_body in ('{"devices": [NaN]}', '{"devices": [Infinity]}', '{"devices": [-Infinity]}'):
        server = serve([], raw_body=raw_body)
        try:
            base = "http://127.0.0.1:%s" % server.server_address[1]
            devices, error = fetch_report({"address": base})
            assert devices == [] and error == "bad json"
        finally:
            stop(server)


def test_fetch_report_enforces_size_limit(monkeypatch):
    monkeypatch.setattr(collector_client, "MAX_REPORT_BYTES", 32)
    server = serve([{"id": "u1", "serial": "x" * 100}])
    try:
        base = "http://127.0.0.1:%s" % server.server_address[1]
        devices, error = fetch_report({"address": base})
        assert devices == [] and error == "report too large"
    finally:
        stop(server)


def test_fetch_report_rejects_invalid_backend_configuration(monkeypatch):
    called = []
    monkeypatch.setattr(collector_client.urllib.request, "urlopen", lambda *args, **kwargs: called.append(args))
    assert fetch_report({"address": "file:///etc/passwd"}) == ([], "invalid address")
    assert fetch_report({"address": "http://[::1"}) == ([], "invalid address")
    assert fetch_report({"address": "   "}) == ([], "no address")
    assert fetch_report({}) == ([], "no address")
    assert fetch_report("bad") == ([], "invalid address")
    assert called == []


def test_fetch_report_requires_device_list():
    server = serve([], no_device_list=True)
    try:
        base = "http://127.0.0.1:%s" % server.server_address[1]
        devices, error = fetch_report({"address": base})
        assert devices == [] and error == "no devices in report"
    finally:
        stop(server)


def test_fetch_report_rejects_uninitialized_snapshot():
    server = serve([], raw_body='{"devices": [], "captured_at": 0, "runs": 0}')
    try:
        base = "http://127.0.0.1:%s" % server.server_address[1]
        devices, error = fetch_report({"address": base})
        assert devices == [] and error == "collector not ready"
    finally:
        stop(server)


def test_fetch_report_rejects_non_object_devices():
    server = serve([], raw_body='{"devices": ["not an object"]}')
    try:
        base = "http://127.0.0.1:%s" % server.server_address[1]
        devices, error = fetch_report({"address": base})
        assert devices == [] and error == "invalid device entry"
    finally:
        stop(server)


def test_stamp_backend_tags_every_disk():
    stamped = stamp_backend([{"id": "u1"}, {"id": "u2"}], {"id": "be1", "name": "NAS-A", "address": "10.0.0.5:3100"})
    assert all(item["backend"] == "be1" for item in stamped)
    assert stamped[0]["backend_name"] == "NAS-A"
    assert stamped[0]["backend_address"] == "10.0.0.5:3100"


def test_merge_prefers_first_backend_for_shared_disk():
    merged, duplicates = merge_backend_devices([
        {"devices": [{"id": "u1", "backend": "a"}, {"id": "u2", "backend": "a"}]},
        {"devices": [{"id": "u1", "backend": "b"}, {"id": "u3", "backend": "b"}]},
    ])
    assert [item["id"] for item in merged] == ["u1", "u2", "u3"]
    assert next(item for item in merged if item["id"] == "u1")["backend"] == "a"
    assert duplicates == 1


def test_backend_names_falls_back_to_address():
    names = backend_names([{"id": "a", "name": "", "address": "10.0.0.5:3100"}, {"id": "b", "name": "NAS-B"}])
    assert names == {"a": "10.0.0.5:3100", "b": "NAS-B"}


def test_public_backend_status_hides_token():
    items = public_backend_status([{"id": "a", "auth_token": "secret", "ok": True}])
    assert "auth_token" not in items[0]


def test_collector_client_type_guards():
    assert stamp_backend(["bad", {"id": "u1"}, None], "bad") == [
        {"id": "u1", "backend": "", "backend_name": "", "backend_address": ""}
    ]
    merged, duplicates = merge_backend_devices(["bad", {"devices": "bad"}, {"devices": [{"id": "u1"}, "bad"]}])
    assert merged == [{"id": "u1"}] and duplicates == 0
    assert backend_names("bad") == {}
    assert public_backend_status(["bad", {"id": "x"}]) == [{"id": "x"}]
