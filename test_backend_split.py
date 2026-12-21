"""End to-end: the web app pulls from a running collector over HTTP.

The collector is stubbed only at smartctl level; transport, auth, merge, grouping and
the device layer all run for real.
"""
import json
import threading
import time
from http.server import ThreadingHTTPServer

import collector_client
import collector_service
import collector.smart as smart
import mock_server as server


SLOG_A = "/dev/disk/by-id/nvme-SLOG1-part1"
SLOG_B = "/dev/disk/by-id/nvme-SLOG2-part1"
DATA_A = "/dev/disk/by-id/ata-DISK1-part1"

ZPOOL_TEXT = """  pool: tank
 state: ONLINE
config:

\tNAME                              STATE     READ WRITE CKSUM
\ttank                              ONLINE       0     0     0
\t  mirror-0                        ONLINE       0     0     0
\t    %s                    ONLINE       0     0     0
\t  logs                            ONLINE       0     0     0
\t    mirror-1                      ONLINE       0     0     0
\t      %s                ONLINE       0     0     0
\t      %s                ONLINE       0     0     0

errors: No known data errors
""" % (DATA_A, SLOG_A, SLOG_B)


def _smart(path, serial, model):
    return {
        "device": {"name": path.replace("/dev/", ""), "type": ["nvme", "0"], "protocol": "ATA"},
        "model_name": model,
        "serial_number": serial,
        "user_capacity": {"blocks": 1000000000, "bytes": 512 * 1000000000},
        "temperature": {"current": 33},
        "power_on_time": {"hours": 100},
        "smart_status": {"passed": True},
        "ata_smart_attributes": {"table": []},
    }


def start_collector(devices, token=""):
    collector_service.TOKEN = token
    collector_service.SNAPSHOT.update({"devices": devices, "captured_at": 1, "runs": 1, "errors": 0, "last_error": ""})
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), collector_service.Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def make_disk(path, serial, model, group=None):
    """A disk as a collector reports it, including topology when it has one."""
    device = {
        "model": model, "serial": serial, "path": path, "protocol": "ata",
        "capacity": 512 * 1000000000, "temperature": 33, "power_on_hrs": 100,
        "status": "ok", "smart_passed": True, "online": True, "smart": [],
        "group": "", "group_type": "", "group_layout": "", "group_topology": None,
        "vdev": "", "vdev_type": "",
    }
    if group:
        device.update(group)
    return device


def isolated_config(monkeypatch, tmp_path):
    server.CONFIG = tmp_path / "system.json"
    server.DATA = tmp_path / "devices.json"
    server.USER_PREFS = tmp_path / "user-prefs.json"
    server.MAIL_DIR = tmp_path / "mail"
    server.COLLECTOR_STATE_PATH = tmp_path / "collector-state.json"
    server.BACKEND_STATE_PATH = tmp_path / "backend-state.json"
    server.COLLECT_CANCEL = threading.Event()
    server.COLLECTOR_STATE.clear()
    server.COLLECTOR_STATE.update({
        "last_run": 0,
        "last_cancelled": False,
        "busy": False,
        "loaded": True,
        "run_id": 0,
        "progress_total": 0,
        "progress_done": 0,
        "progress_ok": 0,
        "progress_failed": 0,
        "progress_stopping": False,
        "disk_progress_done": 0,
        "disk_progress_total": 0,
    })
    server.SESSION_ITEMS = []
    defaults = server.default_config()
    defaults["backends"][0]["enabled"] = False
    defaults["collector"]["retry_count"] = 0
    server.save_config(defaults)
    server.save_devices([])


def wait_until(predicate, timeout=3):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return bool(predicate())


def test_pull_from_two_collectors_keeps_device_layer(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)

    # Collector A sees the whole pool including a mirrored slog. B sees one data disk.
    topology = {"name": "tank", "type": "nested", "children": []}

    def pool(vdev, vdev_type):
        return {
            "group": "tank", "group_type": "nested", "group_layout": "mirror",
            "group_topology": topology, "vdev": vdev, "vdev_type": vdev_type,
        }

    disks_a = [
        make_disk(DATA_A, "SER1", "Model A", pool("mirror-0", "mirror")),
        make_disk(SLOG_A, "SLOG1", "Model S1", pool("mirror-1", "log")),
        make_disk(SLOG_B, "SLOG2", "Model S2", pool("mirror-1", "log")),
    ]
    disks_b = [make_disk(DATA_A, "SER1", "Model A", pool("mirror-0", "mirror"))]

    def fake_fetch(backend, timeout=30):
        if "host-a" in backend.get("address", ""):
            return list(disks_a), ""
        return list(disks_b), ""

    monkeypatch.setattr(collector_client, "fetch_report", fake_fetch)

    config = server.load_config()
    config["backends"] = [
        {"id": "hosta", "address": "http://host-a:3100", "name": "NAS-A", "auth_token": "", "enabled": True},
        {"id": "hostb", "address": "http://host-b:3100", "name": "NAS-B", "auth_token": "", "enabled": True},
    ]
    server.save_config(config)

    stored = server.maybe_collect(force=True)

    # The duplicate disk from B is not added twice.
    ids = [item["id"] for item in stored]
    assert len(ids) == len(set(ids)) == 3

    by_serial = {item["serial"]: item for item in stored}
    # First healthy backend wins, so every disk belongs to NAS-A.
    assert all(item["backend"] == "hosta" for item in stored)
    assert by_serial["SLOG1"]["vdev_type"] == "log"

    backends = server.merge_backend_meta(stored)
    assert set(backends) >= {"hosta", "hostb"}
    assert backends["hosta"]["name"] == "NAS-A"

    groups = server.merge_group_meta(stored)
    assert groups["tank"]["system_type"] == "nested"

    status = server.backend_status_payload()
    by_id = {item["id"]: item for item in status}
    assert by_id["hosta"]["ok"] is True and by_id["hosta"]["device_count"] == 3


def test_one_backend_failing_does_not_hide_the_other(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)

    def fake_fetch(backend, timeout=30):
        if backend.get("id") == "bad":
            return [], "unreachable: refused"
        return [make_disk(DATA_A, "SER1", "Model A")], ""

    monkeypatch.setattr(collector_client, "fetch_report", fake_fetch)
    config = server.load_config()
    config["backends"] = [
        {"id": "bad", "address": "http://down:3100", "name": "Down", "auth_token": "", "enabled": True},
        {"id": "good", "address": "http://up:3100", "name": "Up", "auth_token": "", "enabled": True},
    ]
    server.save_config(config)

    stored = server.maybe_collect(force=True)
    assert len(stored) == 1
    assert stored[0]["backend"] == "good"

    by_id = {item["id"]: item for item in server.backend_status_payload()}
    assert by_id["bad"]["ok"] is False and "unreachable" in by_id["bad"]["error"]
    assert by_id["good"]["ok"] is True


def test_unexpected_backend_exception_does_not_hide_the_other(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)

    def fake_fetch(backend, timeout=30):
        if backend.get("id") == "bad":
            raise RuntimeError("boom")
        return [make_disk(DATA_A, "SER1", "Model A")], ""

    monkeypatch.setattr(collector_client, "fetch_report", fake_fetch)
    config = server.load_config()
    config["backends"] = [
        {"id": "bad", "address": "http://down:3100", "name": "Down", "auth_token": "", "enabled": True},
        {"id": "good", "address": "http://up:3100", "name": "Up", "auth_token": "", "enabled": True},
    ]
    server.save_config(config)

    stored = server.maybe_collect(force=True)
    assert len(stored) == 1
    assert stored[0]["backend"] == "good"
    by_id = {item["id"]: item for item in server.backend_status_payload()}
    assert by_id["bad"]["ok"] is False and by_id["bad"]["error"] == "network error: boom"
    assert by_id["good"]["ok"] is True


def test_invalid_backend_address_is_dropped_without_hiding_valid(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)
    called = []

    def fake_fetch(backend, timeout=30):
        called.append(backend["id"])
        return [make_disk(DATA_A, "SER1", "Model A")], ""

    monkeypatch.setattr(collector_client, "fetch_report", fake_fetch)
    config = server.load_config()
    config["backends"] = [
        {"id": "file", "address": "file:///etc/passwd", "name": "Bad", "enabled": True},
        {"id": "good", "address": "http://up:3100", "name": "Up", "enabled": True},
    ]
    server.save_config(config)
    assert [item["id"] for item in server.load_config()["backends"]] == ["local", "good"]

    stored = server.maybe_collect(force=True)
    assert called == ["good"]
    assert len(stored) == 1 and stored[0]["backend"] == "good"


def test_blank_backend_row_is_saved_and_reports_no_address(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    config = server.load_config()
    config["backends"] = [{"name": "Draft collector", "address": "", "auth_token": "", "enabled": True}]
    server.save_config(config)

    stored = server.load_config()["backends"]
    assert len(stored) == 2
    draft = stored[1]
    assert draft["name"] == "Draft collector"
    assert draft["address"] == "" and draft["id"]

    server.maybe_collect(force=True)
    status = server.backend_status_payload()
    by_id = {item["id"]: item for item in status}
    assert len(status) == 2
    assert by_id[draft["id"]]["ok"] is False and by_id[draft["id"]]["error"] == "no address"


def test_collector_retries_failures_without_delaying_healthy_backend(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)
    config = server.load_config()
    config["collector"]["retry_count"] = 2
    config["collector"]["retry_interval_seconds"] = 7
    config["backends"] = [
        {"id": "flaky", "address": "http://flaky:3100", "name": "Flaky", "enabled": True},
        {"id": "good", "address": "http://good:3100", "name": "Good", "enabled": True},
    ]
    server.save_config(config)
    calls = []
    sleeps = []
    seen = {}
    seen_lock = threading.Lock()
    good_done = threading.Event()

    def fake_fetch(backend, timeout=30):
        key = backend["id"]
        with seen_lock:
            calls.append(key)
            seen[key] = seen.get(key, 0) + 1
            attempt = seen[key]
        if key == "flaky" and attempt == 1:
            return [], "unreachable: refused"
        if key == "flaky":
            if not good_done.is_set():
                return [], "healthy backend was delayed"
            return [make_disk(SLOG_A, "FLAKY1", "Flaky Model")], ""
        good_done.set()
        return [make_disk(DATA_A, "GOOD1", "Good Model")], ""

    monkeypatch.setattr(collector_client, "fetch_report", fake_fetch)

    def fake_wait(seconds, cancel_event):
        sleeps.append(seconds)
        waited = good_done.wait(3)
        return not waited or cancel_event.is_set()

    monkeypatch.setattr(server, "_wait_for_retry", fake_wait)

    stored = server.maybe_collect(force=True)
    assert calls.count("good") == 1
    assert calls.count("flaky") == 2
    assert sleeps == [7]
    assert {item["serial"] for item in stored} == {"FLAKY1", "GOOD1"}
    status = {item["id"]: item for item in server.backend_status_payload()}
    assert status["flaky"]["ok"] is True and status["flaky"]["attempts"] == 2
    assert status["good"]["ok"] is True and status["good"]["attempts"] == 1


def test_backends_run_concurrently_and_report_completion_progress(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)
    config = server.load_config()
    config["backends"] = [
        {"id": "first", "address": "http://first:3100", "name": "First", "enabled": True},
        {"id": "second", "address": "http://second:3100", "name": "Second", "enabled": True},
    ]
    server.save_config(config)
    started = {"first": threading.Event(), "second": threading.Event()}
    gates = {"first": threading.Event(), "second": threading.Event()}

    def fake_fetch(backend, timeout=30):
        key = backend["id"]
        started[key].set()
        gates[key].wait(3)
        serial = "FIRST1" if key == "first" else "SECOND1"
        return [make_disk(DATA_A, serial, key + " Model")], ""

    monkeypatch.setattr(collector_client, "fetch_report", fake_fetch)
    status = server.start_collect(force=True)
    try:
        assert status["busy"] is True
        assert status["progress_total"] == 2 and status["progress_done"] == 0
        assert started["first"].wait(3) and started["second"].wait(3)
        gates["first"].set()
        assert wait_until(lambda: server.collector_status().get("progress_done") == 1)
        mid = server.collector_status()
        assert mid["busy"] is True and mid["progress_ok"] == 1 and mid["progress_done"] == 1
        assert mid["progress_total"] == 2
        gates["second"].set()
    finally:
        gates["first"].set()
        gates["second"].set()
    assert wait_until(lambda: not server.collector_status().get("busy"))
    final = server.collector_status()
    assert final["progress_total"] == 0 and final["progress_done"] == 0
    assert final["last_run"] > 0 and final["last_cancelled"] is False
    assert {item["serial"] for item in server.load_devices()} == {"FIRST1", "SECOND1"}


def test_manual_stop_updates_status_and_preserves_stored_devices(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)
    config = server.load_config()
    config["backends"][0]["enabled"] = True
    server.save_config(config)
    original = make_disk(DATA_A, "ORIGINAL", "Original Model")
    monkeypatch.setattr(server, "collect_live_devices", lambda: [dict(original)])
    first = server.maybe_collect(force=True)
    assert first[0]["serial"] == "ORIGINAL" and first[0]["online"] is True

    started = threading.Event()
    release = threading.Event()

    def slow_local(progress_callback=None, cancel_event=None):
        if progress_callback:
            progress_callback(0, 3)
            progress_callback(1, 3)
        started.set()
        while not release.wait(0.05):
            if cancel_event and cancel_event.is_set():
                return []
        return [make_disk(SLOG_A, "NEW", "New Model")]

    monkeypatch.setattr(server, "collect_live_devices", slow_local)
    server.start_collect(force=True)
    try:
        assert started.wait(2)
        busy = server.collector_status()
        assert busy["busy"] is True and busy["progress_total"] == 1
        assert busy["disk_progress_done"] == 1 and busy["disk_progress_total"] == 3
        stopped = server.stop_collect()
        assert stopped["busy"] is True and stopped["stopping"] is True
        assert wait_until(lambda: not server.collector_status().get("busy"), timeout=2)
    finally:
        release.set()
    final = server.collector_status()
    assert final["busy"] is False and final["stopping"] is False
    assert final["last_run"] > 0 and final["last_cancelled"] is True
    stored = server.load_devices()
    assert len(stored) == 1 and stored[0]["serial"] == "ORIGINAL" and stored[0]["online"] is True
    persisted = json.loads(server.COLLECTOR_STATE_PATH.read_text(encoding="utf-8"))
    assert persisted["last_run"] == final["last_run"] and persisted["last_cancelled"] is True


def test_disabled_backend_is_not_queried(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)
    called = []

    def fake_fetch(backend, timeout=30):
        called.append(backend["id"])
        return [], ""

    monkeypatch.setattr(collector_client, "fetch_report", fake_fetch)
    config = server.load_config()
    config["backends"] = [
        {"id": "off", "address": "http://x:3100", "name": "", "auth_token": "", "enabled": False},
    ]
    server.save_config(config)
    server.maybe_collect(force=True)
    assert called == []


def test_startup_collect_retries_until_collector_answers(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)
    attempts = []

    def fake_fetch(backend, timeout=30):
        attempts.append(backend["id"])
        if len(attempts) < 3:
            return [], "unreachable: [Errno 111] Connection refused"
        return [make_disk(DATA_A, "SER1", "Model A")], ""

    monkeypatch.setattr(collector_client, "fetch_report", fake_fetch)
    monkeypatch.setattr(server.time, "sleep", lambda _seconds: None)
    config = server.load_config()
    config["backends"] = [
        {"id": "remote", "address": "http://collector:3100", "name": "Remote", "auth_token": "", "enabled": True},
    ]
    server.save_config(config)

    server.startup_collect()

    assert len(attempts) == 3
    status = server.backend_status_payload()
    by_id = {item["id"]: item for item in status}
    assert len(status) == 2 and by_id["remote"]["ok"] is True
    assert server.load_devices()[0]["serial"] == "SER1"


def test_local_backend_is_always_present_and_only_toggleable(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    defaults = server.default_config()
    local = defaults["backends"][0]
    assert local == {
        "id": "local", "name": "", "address": "", "auth_token": "", "enabled": True, "builtin": True,
    }

    config = server.load_config()
    config["backends"] = [
        {"id": "local", "name": "Renamed", "address": "http://evil:3100", "auth_token": "leak", "enabled": False, "builtin": True},
        {"name": "NAS", "address": "http://nas:3100", "enabled": True},
    ]
    server.save_config(config)
    stored = server.load_config()["backends"]
    assert stored[0] == {
        "id": "local", "name": "", "address": "", "auth_token": "", "enabled": False, "builtin": True,
    }
    assert stored[1]["id"].startswith("be") and stored[1]["name"] == "NAS"

    # Omitting the built-in row cannot delete it; its disabled state is retained.
    config["backends"] = [{"id": stored[1]["id"], "name": "NAS", "address": "http://nas:3100", "enabled": True}]
    server.save_config(config)
    again = server.load_config()["backends"]
    assert again[0]["id"] == "local" and again[0]["builtin"] is True and again[0]["enabled"] is False
    assert [item["id"] for item in again[1:]] == [stored[1]["id"]]

    meta = server.merge_backend_meta([])
    assert meta["local"]["builtin"] is True and meta["local"]["enabled"] is False
    assert meta["local"]["address"] == ""
    assert meta[stored[1]["id"]]["address"] == "http://nas:3100"
    status = server.backend_status_payload()
    assert status[0]["id"] == "local" and status[0]["builtin"] is True and status[0]["enabled"] is False


def test_local_backend_collects_in_process(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)
    calls = []

    def fake_local():
        calls.append("local")
        return [make_disk(DATA_A, "SER1", "Model A")]

    monkeypatch.setattr(server, "collect_live_devices", fake_local)

    def no_http(*args, **kwargs):
        raise AssertionError("built-in collector must not use HTTP")

    monkeypatch.setattr(collector_client, "fetch_report", no_http)
    config = server.load_config()
    config["backends"][0]["enabled"] = True
    server.save_config(config)

    stored = server.maybe_collect(force=True)
    assert calls == ["local"]
    assert len(stored) == 1 and stored[0]["backend"] == "local"
    status = server.backend_status_payload()
    assert len(status) == 1
    assert status[0]["id"] == "local" and status[0]["builtin"] is True
    assert status[0]["ok"] is True and status[0]["device_count"] == 1
    assert server.merge_backend_meta(stored)["local"]["builtin"] is True


def test_collect_live_devices_reads_disks_concurrently(monkeypatch):
    scanned = [{"name": "/dev/sd%s" % chr(97 + index), "type": "sat"} for index in range(4)]
    barrier = threading.Barrier(len(scanned))
    progress = []
    monkeypatch.setattr(smart, "scan_devices", lambda: scanned)
    monkeypatch.setattr(smart, "attach_groups", lambda devices: devices)

    def fake_collect(item, cancel_event=None):
        barrier.wait(timeout=2)
        return {"path": item["name"], "serial": item["name"]}

    monkeypatch.setattr(smart, "collect_device", fake_collect)
    devices = smart.collect_live_devices(progress_callback=lambda done, total: progress.append((done, total)))
    assert len(devices) == 4
    assert progress[0] == (0, 4) and progress[-1] == (4, 4)


def test_collect_live_devices_stops_running_workers_after_cancel(monkeypatch):
    scanned = [{"name": "/dev/sd%s" % chr(97 + index), "type": "sat"} for index in range(4)]
    cancel = threading.Event()
    started = threading.Event()
    monkeypatch.setattr(smart, "scan_devices", lambda: scanned)
    monkeypatch.setattr(smart, "attach_groups", lambda devices: devices)

    def fake_collect(item, cancel_event=None):
        started.set()
        while not cancel_event.wait(0.05):
            pass
        return {"path": item["name"], "serial": item["name"]}

    monkeypatch.setattr(smart, "collect_device", fake_collect)
    result = []
    thread = threading.Thread(target=lambda: result.append(smart.collect_live_devices(cancel_event=cancel)))
    thread.start()
    assert started.wait(2)
    cancel.set()
    thread.join(2)
    assert not thread.is_alive()
    assert result == [[]]


def test_disabled_local_backend_is_not_collected(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    calls = []
    monkeypatch.setattr(server, "collect_live_devices", lambda: calls.append("local") or [])
    server.maybe_collect(force=True)
    assert calls == []
    status = server.backend_status_payload()
    assert status[0]["id"] == "local" and status[0]["enabled"] is False


def test_disabled_backend_marks_devices_offline_and_reenable_restores(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)
    config = server.load_config()
    config["backends"][0]["enabled"] = True
    server.save_config(config)
    disk = make_disk(DATA_A, "SER1", "Model A")
    monkeypatch.setattr(server, "collect_live_devices", lambda: [dict(disk)])

    first = server.maybe_collect(force=True)
    assert len(first) == 1 and first[0]["online"] is True
    assert first[0]["archived"] is False

    config = server.load_config()
    config["backends"][0]["enabled"] = False
    server.save_config(config)
    offline = server.maybe_collect(force=True)
    assert len(offline) == 1
    assert offline[0]["online"] is False
    assert offline[0]["archived"] is False
    assert offline[0]["backend"] == "local"

    config = server.load_config()
    config["backends"][0]["enabled"] = True
    server.save_config(config)
    revived = server.maybe_collect(force=True)
    assert len(revived) == 1 and revived[0]["online"] is True


def test_failed_collection_marks_previously_seen_devices_offline(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)
    config = server.load_config()
    config["backends"][0]["enabled"] = True
    server.save_config(config)
    disk = make_disk(DATA_A, "SER1", "Model A")
    monkeypatch.setattr(server, "collect_live_devices", lambda: [dict(disk)])
    first = server.maybe_collect(force=True)
    assert first[0]["online"] is True

    def broken():
        raise RuntimeError("smartctl unavailable")

    monkeypatch.setattr(server, "collect_live_devices", broken)
    failed = server.maybe_collect(force=True)
    assert len(failed) == 1 and failed[0]["online"] is False
    by_id = {item["id"]: item for item in server.backend_status_payload()}
    assert by_id["local"]["ok"] is False


def test_local_collection_failure_is_reported(monkeypatch, tmp_path):
    isolated_config(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "evaluate_mail_rules", lambda devices: None)

    def broken():
        raise RuntimeError("no smartctl")

    monkeypatch.setattr(server, "collect_live_devices", broken)
    config = server.load_config()
    config["backends"][0]["enabled"] = True
    server.save_config(config)
    server.maybe_collect(force=True)
    status = server.backend_status_payload()
    assert status[0]["ok"] is False
    assert status[0]["error"] == "local collector failed: no smartctl"


def test_collector_service_requires_token():
    httpd = start_collector([make_disk("/dev/sda", "S", "M")], token="sekret")
    base = "http://127.0.0.1:%s/api/report" % httpd.server_address[1]
    try:
        devices, error = _get(base, None)
        assert devices == [] and error == "unauthorized"
        devices, error = _get(base, "Bearer sekret")
        assert error == "" and len(devices) == 1
    finally:
        httpd.shutdown()
        httpd.server_close()
        collector_service.TOKEN = ""


def test_collector_service_report_not_ready_before_first_snapshot():
    httpd = start_collector([])
    base = "http://127.0.0.1:%s/api/report" % httpd.server_address[1]
    try:
        collector_service.SNAPSHOT.update({"devices": [], "captured_at": 0, "runs": 0})
        devices, error = _get(base, None)
        assert devices == [] and error == "http 503"

        collector_service.SNAPSHOT.update({"devices": [], "captured_at": 1, "runs": 1})
        devices, error = _get(base, None)
        assert devices == [] and error == ""
    finally:
        httpd.shutdown()
        httpd.server_close()


def _get(url, auth_header):
    import urllib.error
    import urllib.request

    headers = {}
    if auth_header:
        headers["Authorization"] = auth_header
    request = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return [], "unauthorized" if exc.code == 401 else "http %s" % exc.code
    return payload.get("devices", []), ""
