from pathlib import Path
import http.client
import io
import json
import tempfile
import threading
import time
from datetime import datetime
from http.server import ThreadingHTTPServer
import pytest
import mock_server as server


@pytest.fixture(autouse=True)
def _close_metrics_after_test():
    yield
    import collector.metrics as metrics
    conn = getattr(metrics, "_CONN", None)
    if conn is not None:
        try:
            conn.close()
        except Exception:
            pass
        metrics._CONN = None

def test_auth_tokens():
    defaults = server.default_config()
    assert defaults["admin"] == {"username": "admin", "password": "admin"}
    assert defaults["readonly_users"] == [{"username": "viewer", "password": "viewer"}]
    tmp = Path(tempfile.mkdtemp())
    server.CONFIG = tmp / "system.json"
    server.SESSION_ITEMS = []
    server.DATA = tmp / "devices.json"
    server.save_config(server.default_config())
    server.SESSION_ITEMS = []
    user = server.find_user("admin")
    first = server.create_session(user)
    second = server.create_session(user)
    assert first["token"] != second["token"]
    assert server.resolve_session(first["token"])["username"] == "admin"
    assert server.resolve_session(second["token"])["username"] == "admin"
    assert server.resolve_session("nope") is None
    first["created_at"] = server.now_ms() - (server.TOKEN_TTL_DEFAULT + 1) * 1000
    server.SESSION_ITEMS = [first, second]
    assert server.resolve_session(first["token"]) is None
    assert server.resolve_session(second["token"])["token"] == second["token"]
    server.revoke_token(second["token"])
    assert server.resolve_session(second["token"]) is None
    print("auth tests ok")


def test_existing_sessions_follow_current_ttl():
    tmp = Path(tempfile.mkdtemp())
    server.CONFIG = tmp / "system.json"
    server.SESSION_ITEMS = []
    server.save_config(server.default_config())
    user = server.find_user("admin")
    session = server.create_session(user)
    token = session["token"]
    created = session["created_at"]

    config = server.load_config()
    config["auth"]["token_ttl_seconds"] = 120
    server.save_config(config)
    resolved = server.resolve_session(token)
    assert resolved is not None
    assert resolved["expires_at"] == created + 120 * 1000

    config = server.load_config()
    config["auth"]["token_ttl_seconds"] = 60
    server.save_config(config)
    session["created_at"] = server.now_ms() - 61 * 1000
    server.SESSION_ITEMS = [session]
    assert server.resolve_session(token) is None

def test_load_json_backup():
    tmp = Path(tempfile.mkdtemp())
    path = tmp / 'system.json'
    path.write_text('{not json', encoding='utf-8')
    data = server.load_json(path, {'ok': True})
    assert data == {'ok': True}
    assert json.loads(path.read_text(encoding='utf-8')) == {'ok': True}
    backups = list(tmp.glob('system.json.broken-*'))
    assert len(backups) == 1
    assert backups[0].read_text(encoding='utf-8') == '{not json'


def test_save_json_never_exposes_partial_files(tmp_path):
    path = tmp_path / "system.json"
    server.save_json(path, {"seq": 0, "padding": "x" * 40})
    errors = []

    def writer():
        try:
            for seq in range(1, 60):
                server.save_json(path, {"seq": seq, "padding": "y" * 20000})
        except Exception as exc:
            errors.append(exc)

    def reader():
        try:
            for _ in range(300):
                payload = server.load_json(path, None)
                assert isinstance(payload, dict)
                assert isinstance(payload.get("seq"), int)
        except Exception as exc:
            errors.append(exc)

    threads = [threading.Thread(target=writer) for _ in range(2)] + [threading.Thread(target=reader) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert errors == []
    assert not list(tmp_path.glob("*.broken-*"))
    assert not list(tmp_path.glob("*.tmp-*"))
    assert json.loads(path.read_text(encoding="utf-8"))["seq"] >= 1


def test_save_json_rejects_invalid_payload_and_keeps_previous_file(tmp_path):
    path = tmp_path / "system.json"
    server.save_json(path, {"ok": True})
    with pytest.raises(ValueError):
        server.save_json(path, {"bad": float("nan")})
    assert json.loads(path.read_text(encoding="utf-8")) == {"ok": True}
    assert not list(tmp_path.glob("*.tmp-*"))




def test_hide_archive_purge():
    tmp = Path(tempfile.mkdtemp())
    server.CONFIG = tmp / "system.json"
    server.DATA = tmp / "devices.json"
    server.USER_PREFS = tmp / "user-prefs.json"
    server.save_config(server.default_config())
    from collector.identity import assign_unique_ids
    stored = assign_unique_ids([
        {"name": "A", "model": "M", "serial": "S1", "online": True, "group": "boot-pool"},
        {"name": "B", "model": "M", "serial": "S2", "online": False, "group": "boot-pool", "archived": True},
    ])
    server.save_devices(stored)
    first_id = stored[0]["id"]
    second_id = stored[1]["id"]
    server.set_device_hidden("viewer", first_id, True)
    prefs = server.user_prefs("viewer")
    assert first_id in prefs["hidden_ids"]
    viewed = server.overlay_user_devices(server.load_json(server.DATA, []), "viewer")
    by_id = {item["id"]: item for item in viewed}
    assert by_id[first_id]["hidden"] is True
    assert by_id[second_id]["hidden"] is False
    live = [{"name": "B", "model": "M", "serial": "S2"}]
    merged = server.merge_collected(server.load_json(server.DATA, []), live)
    revived = next(item for item in merged if item["id"] == second_id)
    assert revived["archived"] is False
    assert revived["online"] is True
    server.purge_device(first_id)
    left = server.load_json(server.DATA, [])
    assert all(item["id"] != first_id for item in left)
    prefs = server.user_prefs("viewer")
    assert first_id not in prefs["hidden_ids"]
    print("hide archive purge ok")




def test_mobile_profile_isolation():
    tmp = Path(tempfile.mkdtemp())
    server.CONFIG = tmp / "system.json"
    server.DATA = tmp / "devices.json"
    server.USER_PREFS = tmp / "user-prefs.json"
    server.save_config(server.default_config())
    server.save_user_prefs("viewer", {"ui": {"cardColumns": "3"}, "layout": {"group_order": ["desktop"], "card_slots": {"all:3": ["a"]}, "widgets": {}}})
    server.save_user_prefs("viewer", {"ui": {"cardColumns": "2"}, "layout": {"group_order": ["mobile"], "card_slots": {"all:2": ["b"]}, "widgets": {}}}, "mobile")
    desktop = server.user_prefs("viewer")
    mobile = server.user_prefs("viewer", "mobile")
    assert desktop["ui"]["cardColumns"] == "3"
    assert mobile["ui"]["cardColumns"] == "2"
    assert desktop["layout"]["group_order"] == ["desktop"]
    assert mobile["layout"]["group_order"] == ["mobile"]
    stored = server.load_json(server.USER_PREFS, {})
    assert isinstance(stored["viewer"].get("mobile"), dict)
    assert stored["viewer"]["ui"]["cardColumns"] == "3"
    device_id = "disk-mobile-test"
    server.set_device_hidden("viewer", device_id, True)
    server.set_device_hidden("viewer", device_id, False, "mobile")
    assert device_id in server.user_prefs("viewer")["hidden_ids"]
    assert device_id not in server.user_prefs("viewer", "mobile")["hidden_ids"]
    server.save_user_prefs("viewer", {"custom_order": [device_id]})
    server.save_user_prefs("viewer", {"custom_order": [device_id]}, "mobile")
    server.save_user_prefs("viewer", {"display": {"devices": {device_id: {"capacity_preset": "GB"}}, "models": {}}})
    server.save_user_prefs("viewer", {"display": {"devices": {device_id: {"capacity_preset": "TB"}}, "models": {}}}, "mobile")
    server.purge_device_from_prefs(device_id)
    desktop = server.user_prefs("viewer")
    mobile = server.user_prefs("viewer", "mobile")
    assert device_id not in desktop["custom_order"]
    assert device_id not in mobile["custom_order"]
    assert device_id not in desktop["display"]["devices"]
    assert device_id not in mobile["display"]["devices"]
    assert desktop["ui"]["cardColumns"] == "3"
    assert mobile["ui"]["cardColumns"] == "2"


def topology_disk_names(tree):
    names = []

    def walk(node):
        if not node:
            return
        children = node.get("children") or []
        kind = node.get("type")
        if not children or kind == "disk":
            names.append(node.get("name"))
            return
        for child in children:
            walk(child)

    walk(tree)
    return names


def test_replaced_mirror_uses_live_topology():
    old_tree = {
        "name": "tank",
        "type": "mirror",
        "children": [
            {
                "name": "mirror-0",
                "type": "mirror",
                "children": [
                    {"name": "/dev/sda", "type": "disk", "children": []},
                    {"name": "/dev/sdb", "type": "disk", "children": []},
                ],
            }
        ],
    }
    new_tree = {
        "name": "tank",
        "type": "mirror",
        "children": [
            {
                "name": "mirror-0",
                "type": "mirror",
                "children": [
                    {"name": "/dev/sdc", "type": "disk", "children": []},
                    {"name": "/dev/sdd", "type": "disk", "children": []},
                ],
            }
        ],
    }
    mixed_tree = {
        "name": "tank",
        "type": "mirror",
        "children": [
            {
                "name": "mirror-0",
                "type": "mirror",
                "children": [
                    {
                        "name": "replacing-0",
                        "type": "replacing",
                        "children": [
                            {"name": "/dev/sda", "type": "disk", "children": []},
                            {"name": "/dev/sdc", "type": "disk", "children": []},
                        ],
                    },
                    {
                        "name": "replacing-1",
                        "type": "replacing",
                        "children": [
                            {"name": "/dev/sdb", "type": "disk", "children": []},
                            {"name": "/dev/sdd", "type": "disk", "children": []},
                        ],
                    },
                ],
            }
        ],
    }
    devices = [
        {"id": "old-a", "path": "/dev/sda", "group": "tank", "group_type": "mirror", "group_topology": old_tree, "online": False, "archived": True, "last_seen": 1},
        {"id": "old-b", "path": "/dev/sdb", "group": "tank", "group_type": "mirror", "group_topology": old_tree, "online": False, "archived": True, "last_seen": 1},
        {"id": "new-a", "path": "/dev/sdc", "group": "tank", "group_type": "mirror", "group_topology": new_tree, "online": True, "archived": False, "last_seen": 9, "vdev": "mirror-0", "vdev_type": "mirror"},
        {"id": "new-b", "path": "/dev/sdd", "group": "tank", "group_type": "mirror", "group_topology": new_tree, "online": True, "archived": False, "last_seen": 9, "vdev": "mirror-0", "vdev_type": "mirror"},
    ]
    groups = server.discovered_groups(devices)
    assert topology_disk_names(groups["tank"]["system_topology"]) == ["/dev/sdc", "/dev/sdd"]
    stale = [
        {"id": "old-a", "path": "/dev/sda", "group": "tank", "group_type": "mirror", "group_topology": old_tree, "online": False, "archived": True, "last_seen": 1},
        {"id": "new-a", "path": "/dev/sdc", "group": "tank", "group_type": "mirror", "online": True, "archived": False, "last_seen": 9, "vdev": "mirror-0", "vdev_type": "mirror"},
        {"id": "new-b", "path": "/dev/sdd", "group": "tank", "group_type": "mirror", "online": True, "archived": False, "last_seen": 9, "vdev": "mirror-0", "vdev_type": "mirror"},
    ]
    rebuilt = server.discovered_groups(stale)
    assert topology_disk_names(rebuilt["tank"]["system_topology"]) == ["/dev/sdc", "/dev/sdd"]
    mixed = [
        {"id": "old-a", "path": "/dev/sda", "group": "tank", "group_type": "mirror", "group_topology": mixed_tree, "online": False, "archived": True, "last_seen": 1},
        {"id": "old-b", "path": "/dev/sdb", "group": "tank", "group_type": "mirror", "group_topology": mixed_tree, "online": False, "archived": True, "last_seen": 1},
        {"id": "new-a", "path": "/dev/sdc", "group": "tank", "group_type": "mirror", "group_topology": mixed_tree, "online": True, "archived": False, "last_seen": 9, "vdev": "mirror-0", "vdev_type": "mirror"},
        {"id": "new-b", "path": "/dev/sdd", "group": "tank", "group_type": "mirror", "group_topology": mixed_tree, "online": True, "archived": False, "last_seen": 9, "vdev": "mirror-0", "vdev_type": "mirror"},
    ]
    pruned = server.discovered_groups(mixed)
    assert topology_disk_names(pruned["tank"]["system_topology"]) == ["/dev/sdc", "/dev/sdd"]
    blob = str(pruned["tank"]["system_topology"])
    assert "sda" not in blob
    assert "sdb" not in blob
    assert "replacing" not in blob
    offline_old = [
        {"id": "old-a", "path": "/dev/sda", "group": "tank", "group_type": "mirror", "group_topology": old_tree, "online": False, "archived": False, "last_seen": 1},
        {"id": "old-b", "path": "/dev/sdb", "group": "tank", "group_type": "mirror", "group_topology": old_tree, "online": False, "archived": False, "last_seen": 1},
        {"id": "new-a", "path": "/dev/sdc", "group": "tank", "group_type": "mirror", "group_topology": new_tree, "online": True, "archived": False, "last_seen": 9, "vdev": "mirror-0", "vdev_type": "mirror"},
        {"id": "new-b", "path": "/dev/sdd", "group": "tank", "group_type": "mirror", "group_topology": new_tree, "online": True, "archived": False, "last_seen": 9, "vdev": "mirror-0", "vdev_type": "mirror"},
    ]
    live = server.discovered_groups(offline_old)
    assert topology_disk_names(live["tank"]["system_topology"]) == ["/dev/sdc", "/dev/sdd"]
    degraded_tree = {
        "name": "tank",
        "type": "mirror",
        "children": [
            {
                "name": "mirror-0",
                "type": "mirror",
                "children": [
                    {"name": "/dev/sda", "type": "disk", "children": []},
                    {"name": "/dev/sdb", "type": "disk", "children": []},
                ],
            }
        ],
    }
    degraded = [
        {"id": "a", "path": "/dev/sda", "group": "tank", "group_type": "mirror", "group_topology": degraded_tree, "online": True, "archived": False, "last_seen": 9, "vdev": "mirror-0", "vdev_type": "mirror"},
        {"id": "b", "path": "/dev/sdb", "group": "tank", "group_type": "mirror", "group_topology": degraded_tree, "online": False, "archived": False, "last_seen": 8, "vdev": "mirror-0", "vdev_type": "mirror"},
    ]
    degraded_groups = server.discovered_groups(degraded)
    assert topology_disk_names(degraded_groups["tank"]["system_topology"]) == ["/dev/sda", "/dev/sdb"]
    print("replaced mirror topology ok")


def test_incomplete_offline_topology_rebuilds_from_members():
    partial_tree = {
        "name": "tank",
        "type": "mirror",
        "children": [{"name": "/dev/sda", "type": "disk", "children": []}],
    }
    devices = [
        {"id": "a", "path": "/dev/sda", "group": "tank", "group_type": "mirror", "group_topology": partial_tree,
         "online": False, "archived": False, "last_seen": 9},
        {"id": "b", "path": "/dev/sdb", "group": "tank", "group_type": "mirror", "group_topology": partial_tree,
         "online": False, "archived": False, "last_seen": 8},
    ]
    rebuilt = server.discovered_groups(devices)
    assert topology_disk_names(rebuilt["tank"]["system_topology"]) == ["/dev/sda", "/dev/sdb"]


def _isolated_app(monkeypatch, tmp_path):
    import collector.metrics as metrics
    monkeypatch.setattr(server, "CONFIG", tmp_path / "system.json")
    monkeypatch.setattr(server, "DATA", tmp_path / "devices.json")
    monkeypatch.setattr(server, "MAIL_DIR", tmp_path / "mail")
    monkeypatch.setattr(server, "COLLECTOR_STATE_PATH", tmp_path / "collector-state.json")
    monkeypatch.setattr(server, "BACKEND_STATE_PATH", tmp_path / "backend-state.json")
    monkeypatch.setattr(server, "USER_PREFS", tmp_path / "user-prefs.json")
    monkeypatch.setattr(server, "SESSION_ITEMS", [])
    monkeypatch.setattr(server, "RULE_STATE", {})
    monkeypatch.setattr(server, "COLLECTOR_STATE", {"last_run": 0, "busy": False, "loaded": False})
    monkeypatch.setattr(server, "MAIL_STATE", {"last_sent": 0, "busy": False})
    monkeypatch.setattr(metrics, "DB_PATH", tmp_path / "metrics.db")
    monkeypatch.setattr(metrics, "_CONN", None)
    server.save_config(server.default_config())
    server.save_devices([])


class _QuietHandler(server.Handler):
    def log_message(self, format, *args):
        pass


def _start_app():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), _QuietHandler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def _request(port, method, path, body=None, headers=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        if isinstance(body, (dict, list)):
            body = json.dumps(body)
        if isinstance(body, str):
            body = body.encode("utf-8")
        conn.request(method, path, body=body, headers=dict(headers or {}))
        response = conn.getresponse()
        return response.status, response.getheader("Content-Type") or "", response.read()
    finally:
        conn.close()


def _login(port, username="admin", password="admin"):
    status, _, raw = _request(
        port,
        "POST",
        "/api/login",
        json.dumps({"username": username, "password": password}),
        {"Content-Type": "application/json"},
    )
    assert status == 200
    return json.loads(raw.decode("utf-8"))["token"]


def test_mail_ids_reject_traversal_and_delete_valid_items(monkeypatch, tmp_path):
    _isolated_app(monkeypatch, tmp_path)
    secret = tmp_path / "secret.json"
    secret.write_text('{"secret": "do-not-leak"}', encoding="utf-8")
    mail_id = server.new_mail_id()
    server.save_json(server.mail_path(mail_id), {"id": mail_id, "subject": "ok", "triggered_at": 1})
    httpd = _start_app()
    try:
        port = httpd.server_address[1]
        token = _login(port)
        auth = {"Authorization": "Bearer " + token}

        status, _, raw = _request(port, "GET", "/api/mail/%2e%2e%2fsecret", headers=auth)
        assert status == 404
        assert b"do-not-leak" not in raw
        status, _, raw = _request(port, "GET", "/api/mail/" + mail_id, headers=auth)
        assert status == 200
        assert json.loads(raw.decode("utf-8"))["mail"]["id"] == mail_id

        payload = json.dumps({"ids": ["../secret", "..\\secret", mail_id]})
        status, _, raw = _request(port, "DELETE", "/api/mail", payload, {**auth, "Content-Type": "application/json"})
        assert status == 200
        assert json.loads(raw.decode("utf-8"))["removed"] == [mail_id]
        assert secret.exists()
        assert server.load_mail("../secret") is None
        assert server.delete_mails(["../secret", "..\\secret"]) == []
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_json_request_validation_and_api_errors(monkeypatch, tmp_path):
    _isolated_app(monkeypatch, tmp_path)
    httpd = _start_app()
    try:
        port = httpd.server_address[1]
        token = _login(port)
        auth = {"Authorization": "Bearer " + token}
        content_type = {"Content-Type": "application/json"}

        for body in (b"{bad", b"[]", b'{"username": NaN}', b'{"username": Infinity}'):
            status, _, raw = _request(port, "POST", "/api/login", body, content_type)
            assert status == 400
            assert json.loads(raw.decode("utf-8"))["error"]

        oversized = b'{"x":"' + b"a" * server.MAX_JSON_BYTES + b'"}'
        status, _, raw = _request(port, "POST", "/api/login", oversized, content_type)
        assert status == 413
        assert json.loads(raw.decode("utf-8"))["error"] == "request body too large"

        status, content, raw = _request(port, "GET", "/api/not-a-route", headers=auth)
        assert status == 404
        assert content.startswith("application/json")
        assert json.loads(raw.decode("utf-8")) == {"error": "not found"}

        for query in ("limit=0", "limit=abc", "limit=5001", "start=-1", "end=nope"):
            status, content, raw = _request(port, "GET", "/api/devices/missing/history?" + query, headers=auth)
            assert status == 400
            assert content.startswith("application/json")
            assert json.loads(raw.decode("utf-8"))["error"].startswith("invalid ")

        status, _, _ = _request(
            port,
            "PUT",
            "/api/thresholds",
            json.dumps({"device_id": "disk", "attr_id": "5", "mode": "custom", "op": "gte", "warn": "NaN", "fail": "Infinity"}),
            {**auth, **content_type},
        )
        assert status == 400
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_json_body_rejects_bad_lengths_and_shapes():
    class FakeRequest:
        def __init__(self, length, raw=b""):
            self.headers = {"Content-Length": str(length)}
            self.rfile = io.BytesIO(raw)

    for length, raw, status in (
        ("bad", b"{}", 400),
        (-1, b"{}", 400),
        (server.MAX_JSON_BYTES + 1, b"", 413),
        (3, b"{}", 400),
        (2, b"[]", 400),
    ):
        try:
            server.json_body(FakeRequest(length, raw))
            raise AssertionError("json_body accepted invalid input")
        except server.ApiError as exc:
            assert exc.status == status


def test_json_body_drains_rejected_oversized_body():
    raw = b"x" * (server.MAX_JSON_BYTES + 64)

    class FakeRequest:
        def __init__(self):
            self.headers = {"Content-Length": str(len(raw))}
            self.rfile = io.BytesIO(raw)

    request = FakeRequest()
    try:
        server.json_body(request)
        raise AssertionError("json_body accepted oversized input")
    except server.ApiError as exc:
        assert exc.status == 413
    assert request.rfile.tell() == len(raw)


def test_public_config_does_not_persist_runtime_status(monkeypatch, tmp_path):
    _isolated_app(monkeypatch, tmp_path)
    config = server.load_config()
    config["backends"] = [{"id": "nas", "address": "http://nas:3100", "name": "NAS"}]
    server.save_config(config)
    public = server.public_system_config()
    assert "collector_status" in public and "backend_status" in public
    server.save_config(public)
    stored = json.loads(server.CONFIG.read_text(encoding="utf-8"))
    assert "collector_status" not in stored
    assert "backend_status" not in stored


def test_system_config_rejects_invalid_collector_interval(monkeypatch, tmp_path):
    _isolated_app(monkeypatch, tmp_path)
    httpd = _start_app()
    try:
        port = httpd.server_address[1]
        admin = _login(port)
        headers = {"Authorization": "Bearer " + admin, "Content-Type": "application/json"}
        config = server.load_config()
        for bad in (0, -1, 1.5, "3600", True):
            payload = json.loads(json.dumps(config))
            payload["collector"]["interval_seconds"] = bad
            status, _, _ = _request(port, "PUT", "/api/system-config", json.dumps(payload), headers)
            assert status == 400
        assert server.load_config()["collector"]["interval_seconds"] == 3600
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_system_config_persists_blank_backend_row(monkeypatch, tmp_path):
    _isolated_app(monkeypatch, tmp_path)
    httpd = _start_app()
    try:
        port = httpd.server_address[1]
        admin = _login(port)
        headers = {"Authorization": "Bearer " + admin, "Content-Type": "application/json"}
        config = server.load_config()
        config["backends"] = [{"name": "Draft", "address": "", "auth_token": "", "enabled": True}]
        status, _, raw = _request(port, "PUT", "/api/system-config", json.dumps(config), headers)
        assert status == 200
        backends = json.loads(raw.decode("utf-8"))["backends"]
        assert backends[0]["id"] == "local" and backends[0]["builtin"] is True
        draft = backends[1]
        assert len(backends) == 2 and draft["address"] == "" and draft["id"]
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_malformed_json_structures_recover_without_crashing(monkeypatch, tmp_path):
    _isolated_app(monkeypatch, tmp_path)
    server.CONFIG.write_text("[]", encoding="utf-8")
    loaded = server.load_config()
    assert loaded["admin"]["username"] == "admin"
    assert list(tmp_path.glob("system.json.broken-*"))

    weird = {
        "admin": [],
        "readonly_users": "not a list",
        "backends": "bad",
        "collector": [],
        "smtp": [],
        "layout": {"group_order": "bad", "card_slots": [], "widgets": []},
        "thresholds": {"devices": [], "models": {"m": []}, "overall": []},
        "mail_rules": [{"id": 5, "recipients": {"x": 1}, "temp_threshold": "NaN", "delta_seconds": "bad", "disks": {}}],
        "auth": {"token_ttl_seconds": "bad"},
        "retention": {"duration_days": "bad"},
    }
    server.CONFIG.write_text(json.dumps(weird), encoding="utf-8")
    config = server.load_config()
    assert config["admin"]["username"] == "admin"
    assert config["readonly_users"] == []
    assert [item["id"] for item in config["backends"]] == ["local"]
    assert config["collector"]["interval_seconds"] == 3600
    assert config["collector"]["schedule_mode"] == "interval"
    assert config["collector"]["manual_next_run"] == 0
    assert config["smtp"]["port"] == 587
    assert config["layout"]["group_order"] == []
    assert config["thresholds"] == {"devices": {}, "models": {}, "overall": {"devices": {}}}
    assert config["mail_rules"][0]["id"] == "5"
    assert config["mail_rules"][0]["recipients"] == []
    assert config["mail_rules"][0]["temp_threshold"] == 0.0
    assert config["mail_rules"][0]["delta_seconds"] == 3600
    assert config["auth"]["token_ttl_seconds"] == server.TOKEN_TTL_DEFAULT
    assert config["retention"]["duration_days"] == 400

    server.DATA.write_text(json.dumps([{}, {"name": "no id"}, "x", {"id": "not-a-uuid"}]), encoding="utf-8")
    assert server.load_devices() == []
    unassigned = server.discovered_groups([{}, {"online": True}, "x"])["none"]
    assert unassigned["system_type"] == "none"
    assert unassigned["system_name"] == "No array"
    assert isinstance(server.merge_backend_meta([{}, {"backend_name": "X"}]), dict)
    assert isinstance(server.merge_group_meta([{}]), dict)
    assert isinstance(server.data_summary(), dict)


def test_threshold_validation_rejects_nonfinite_numbers():
    assert server.validate_custom_spec({"op": "gte", "warn": "NaN", "fail": "Infinity"}) == "thresholdBothEmpty"
    assert server.validate_custom_spec({"op": "lte", "warn": True, "fail": "inf"}) == "thresholdBothEmpty"
    assert server.validate_custom_spec({"op": "gte", "warn": float("nan"), "fail": 10}) is None
    assert server.validate_custom_spec({"op": "gte", "warn": 5, "fail": float("inf")}) is None
    assert server.validate_custom_spec({"op": "gte", "warn": 5, "fail": 10}) is None


def test_readonly_permissions_and_deleted_viewer(monkeypatch, tmp_path):
    _isolated_app(monkeypatch, tmp_path)
    devices = [{"name": "A", "model": "M", "serial": "S1", "path": "/dev/sda", "online": True, "group": "tank"}]
    from collector.identity import assign_unique_ids
    assign_unique_ids(devices)
    device_id = devices[0]["id"]
    server.save_devices(devices)
    httpd = _start_app()
    try:
        port = httpd.server_address[1]
        admin = _login(port)
        viewer = _login(port, "viewer", "viewer")
        viewer_auth = {"Authorization": "Bearer " + viewer, "Content-Type": "application/json"}
        admin_auth = {"Authorization": "Bearer " + admin, "Content-Type": "application/json"}

        for method, path, body in (
            ("GET", "/api/system-config", None),
            ("GET", "/api/data-summary", None),
            ("POST", "/api/collect", None),
            ("PUT", "/api/thresholds", {"device_id": device_id, "ignore_smart_overall": True}),
            ("DELETE", "/api/devices/" + device_id, None),
            ("PUT", "/api/devices/" + device_id, {"name": "renamed"}),
        ):
            status, _, _ = _request(port, method, path, body, viewer_auth)
            assert status == 403
            assert server.load_devices()[0]["name"] == "A"

        status, _, raw = _request(
            port,
            "PUT",
            "/api/devices/" + device_id,
            json.dumps({"hidden": True}),
            viewer_auth,
        )
        assert status == 200
        assert json.loads(raw.decode("utf-8"))["device"]["hidden"] is True

        config = server.load_config()
        config["readonly_users"] = []
        status, _, _ = _request(port, "PUT", "/api/system-config", json.dumps(config), admin_auth)
        assert status == 200
        status, _, _ = _request(
            port,
            "GET",
            "/api/devices",
            headers={"Authorization": "Bearer " + viewer},
        )
        assert status == 401
        status, _, _ = _request(
            port,
            "POST",
            "/api/login",
            json.dumps({"username": "viewer", "password": "viewer"}),
            {"Content-Type": "application/json"},
        )
        assert status == 401
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_cron_scheduler_and_manual_once(monkeypatch, tmp_path):
    _isolated_app(monkeypatch, tmp_path)
    assert server.default_config()["collector"]["interval_seconds"] == 3600
    assert server.default_config()["collector"]["retry_interval_seconds"] == 5
    assert server.normalize_collector({})["retry_interval_seconds"] == 5
    assert server.cron_expression_valid("0 3 * * *")
    assert server.cron_expression_valid("*/15 6-18 * jan-mar mon-fri")
    assert not server.cron_expression_valid("61 * * * *")
    assert not server.cron_expression_valid("* * * *")

    before = datetime(2026, 1, 5, 2, 59, tzinfo=server.TZ)
    before_ms = int(before.timestamp() * 1000)
    next_ms = server.cron_next_run("0 3 * * *", before_ms)
    assert datetime.fromtimestamp(next_ms / 1000, server.TZ) == datetime(2026, 1, 5, 3, 0, tzinfo=server.TZ)

    manual = before_ms + 20 * 60 * 1000
    config = server.load_config()
    config["collector"]["manual_next_run"] = manual
    server.save_config(config)
    assert server.collector_due(False, manual - 1) is False
    assert server.collector_due(False, manual) is True
    assert server.collector_next_run_ms(server.load_config()["collector"], 1, before_ms) == manual
    assert server.collector_status()["next_run_manual"] is True
    assert server.consume_manual_next_run(manual) is True
    assert server.load_config()["collector"]["manual_next_run"] == 0
    assert server.consume_manual_next_run(manual + 1) is False

    httpd = _start_app()
    try:
        port = httpd.server_address[1]
        admin = _login(port)
        headers = {"Authorization": "Bearer " + admin, "Content-Type": "application/json"}
        config = server.load_config()
        config["collector"]["schedule_mode"] = "cron"
        config["collector"]["cron_expression"] = "not a cron expression"
        status, _, _ = _request(port, "PUT", "/api/system-config", config, headers)
        assert status == 400
        config["collector"]["cron_expression"] = "0 3 * * *"
        status, _, raw = _request(port, "PUT", "/api/system-config", config, headers)
        assert status == 200
        saved = json.loads(raw.decode("utf-8"))
        assert saved["collector"]["schedule_mode"] == "cron"
        assert saved["collector_status"]["schedule_mode"] == "cron"
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_main_pool_topology_keeps_slog_separate_from_data_mirrors():
    data_children = []
    devices = []
    for index in range(4):
        left = "/dev/sd%s" % chr(ord("a") + index * 2)
        right = "/dev/sd%s" % chr(ord("a") + index * 2 + 1)
        data_children.append({
            "name": "mirror-%d" % index,
            "type": "mirror",
            "children": [
                {"name": left, "type": "disk", "children": []},
                {"name": right, "type": "disk", "children": []},
            ],
        })
        for path in (left, right):
            devices.append({"id": path, "path": path, "group": "main", "group_type": "nested", "online": True, "archived": False, "vdev": "mirror-%d" % index, "vdev_type": "mirror"})
    slog = {
        "name": "logs",
        "type": "log",
        "children": [
            {
                "name": "mirror-4",
                "type": "mirror",
                "children": [
                    {"name": "/dev/nvme0", "type": "disk", "children": []},
                    {"name": "/dev/nvme1", "type": "disk", "children": []},
                ],
            }
        ],
    }
    for path in ("/dev/nvme0", "/dev/nvme1"):
        devices.append({"id": path, "path": path, "group": "main", "group_type": "nested", "online": True, "archived": False, "vdev": "mirror-4", "vdev_type": "log"})
    tree = {"name": "main", "type": "nested", "children": data_children + [slog]}
    for device in devices:
        device["group_topology"] = tree
    groups = server.discovered_groups(devices)
    topology = groups["main"]["system_topology"]
    assert [child["type"] for child in topology["children"]] == ["mirror", "mirror", "mirror", "mirror", "log"]
    assert groups["main"]["system_layout"] == ""


def test_bare_topology_names_match_devices_and_keep_slog_branch():
    from collector.smart import parse_zpool_status
    text = """
  pool: main
 state: ONLINE
config:

        NAME        STATE     READ WRITE CKSUM
        main        ONLINE       0     0     0
          mirror-0  ONLINE       0     0     0
            sda1    ONLINE       0     0     0
            sdb1    ONLINE       0     0     0
          mirror-1  ONLINE       0     0     0
            sdc1    ONLINE       0     0     0
            sdd1    ONLINE       0     0     0
          mirror-2  ONLINE       0     0     0
            sde1    ONLINE       0     0     0
            sdf1    ONLINE       0     0     0
          mirror-3  ONLINE       0     0     0
            sdg1    ONLINE       0     0     0
            sdh1    ONLINE       0     0     0
          logs      ONLINE       0     0     0
            mirror-4 ONLINE      0     0     0
              nvme0n1p1 ONLINE   0     0     0
              nvme1n1p1 ONLINE   0     0     0
"""
    mapping = parse_zpool_status(text)
    pairs = [
        ("sda1", "/dev/sda"), ("sdb1", "/dev/sdb"), ("sdc1", "/dev/sdc"), ("sdd1", "/dev/sdd"),
        ("sde1", "/dev/sde"), ("sdf1", "/dev/sdf"), ("sdg1", "/dev/sdg"), ("sdh1", "/dev/sdh"),
        ("nvme0n1p1", "/dev/nvme0"), ("nvme1n1p1", "/dev/nvme1"),
    ]
    devices = []
    for leaf, physical in pairs:
        info = mapping[leaf]
        devices.append({
            "id": physical,
            "path": physical,
            "group": info["group"],
            "group_type": info["group_type"],
            "group_layout": info["group_layout"],
            "group_topology": info["group_topology"],
            "vdev": info["vdev"],
            "vdev_type": info["vdev_type"],
            "online": True,
            "archived": False,
            "last_seen": 1,
        })
    groups = server.discovered_groups(devices)
    tree = groups["main"]["system_topology"]
    assert [child["type"] for child in tree["children"]] == ["mirror", "mirror", "mirror", "mirror", "log"]
    assert groups["main"]["system_layout"] == "4x mirror"
    slog = tree["children"][-1]
    assert slog["name"] == "logs"
    assert slog["children"][0]["name"] == "mirror-4"
    assert slog["children"][0]["type"] == "mirror"
    assert [leaf["name"] for leaf in slog["children"][0]["children"]] == ["nvme0n1p1", "nvme1n1p1"]


def test_email_rule_sends_one_mail_per_matching_disk(monkeypatch, tmp_path):
    _isolated_app(monkeypatch, tmp_path)
    import collector.metrics as metrics
    now = int(time.time() * 1000)
    monkeypatch.setattr(server, "process_mail_queue", lambda: None)
    devices = [
        {"id": "d1", "name": "Disk A", "model": "M1", "serial": "S1", "online": True, "group": "main", "smart": [{"id": "194", "raw": 20}]},
        {"id": "d2", "name": "Disk B", "model": "M2", "serial": "S2", "online": True, "group": "main", "smart": [{"id": "194", "raw": 22}]},
        {"id": "d3", "name": "Disk C", "model": "M3", "serial": "S3", "online": True, "group": "main", "smart": [{"id": "194", "raw": 30}]},
    ]
    metrics.record_devices([{"id": "d1", "online": True, "smart": [{"id": "194", "raw": 10}]}], now - 60_000, {})
    metrics.record_devices([{"id": "d1", "online": True, "smart": [{"id": "194", "raw": 20}]}], now, {})
    metrics.record_devices([{"id": "d2", "online": True, "smart": [{"id": "194", "raw": 10}]}], now - 120_000, {})
    metrics.record_devices([{"id": "d2", "online": True, "smart": [{"id": "194", "raw": 22}]}], now, {})
    metrics.record_devices([{"id": "d3", "online": True, "smart": [{"id": "194", "raw": 30}]}], now, {})
    config = server.load_config()
    config["mail_rules"] = [{
        "id": "delta-rule",
        "name": "Delta",
        "enabled": True,
        "trigger": "condition",
        "condition": "attr_delta",
        "attr_id": "194",
        "attr_value": 1,
        "delta_seconds": 3600,
        "frequency": "once",
        "disks": ["d1", "d2", "d3"],
        "recipients": ["ops@example.com"],
        "subject": "Alert {disk_name}",
        "template": "Disk: {disk_name}; Delta: {attr_delta}",
    }]
    server.save_config(config)
    server.evaluate_mail_rules(devices)
    mails = server.list_mails()
    assert len(mails) == 2
    assert {mail["subject"] for mail in mails} == {"Alert Disk A", "Alert Disk B"}
    bodies = {mail["body"] for mail in mails}
    assert "Disk: Disk A; Delta: 10.0" in bodies
    assert "Disk: Disk B; Delta: 12.0" in bodies


def test_concurrent_group_updates_serialize_without_losing_edits(monkeypatch, tmp_path):
    _isolated_app(monkeypatch, tmp_path)
    httpd = _start_app()
    original_load = server.load_config

    def slow_load():
        data = original_load()
        time.sleep(0.01)
        return data

    monkeypatch.setattr(server, "load_config", slow_load)
    try:
        port = httpd.server_address[1]
        token = _login(port)
        headers = {"Authorization": "Bearer " + token, "Content-Type": "application/json"}
        errors = []

        def worker(index):
            try:
                body = json.dumps({"key": "g%d" % index, "custom_name": "Name %d" % index, "note": "n"})
                status, _, raw = _request(port, "PUT", "/api/groups", body, headers)
                if status != 200:
                    errors.append((index, status, raw))
            except Exception as exc:
                errors.append((index, exc))

        workers = [threading.Thread(target=worker, args=(index,)) for index in range(10)]
        for thread in workers:
            thread.start()
        for thread in workers:
            thread.join()
        assert errors == []
        stored = json.loads((tmp_path / "system.json").read_text(encoding="utf-8"))
        assert set(stored["groups"]) == {"g%d" % index for index in range(10)}
        assert not list(tmp_path.glob("system.json.broken-*"))
        assert not list(tmp_path.glob("*.tmp-*"))
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == '__main__':
    test_auth_tokens()
    test_load_json_backup()
    test_replaced_mirror_uses_live_topology()
