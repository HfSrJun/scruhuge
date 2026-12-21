#!/usr/bin/env python3
"""Pull SMART reports from one or more Scruhuge collectors.

The web app owns storage, users, and mail. Collectors only answer `GET /api/report`.
A collector is addressed by base URL plus an optional token kept in system.json.
"""
import json
import urllib.error
import urllib.request
from urllib.parse import urlparse


DEFAULT_TIMEOUT = 30
MAX_REPORT_BYTES = 16 * 1024 * 1024


def reject_json_constant(value):
    raise ValueError("invalid JSON constant: %s" % value)


def report_url(address):
    """Normalize a configured address into the collector report endpoint."""
    text = str(address or "").strip()
    if not text:
        return ""
    if any(ord(ch) <= 32 or ord(ch) == 127 for ch in text):
        return ""
    if "://" not in text:
        if text.lower().startswith(("http:/", "https:/")):
            return ""
        text = "http://" + text
    try:
        parsed = urlparse(text)
    except ValueError:
        return ""
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        return ""
    if parsed.netloc.endswith(":"):
        return ""
    if "?" in text or "#" in text or parsed.query or parsed.fragment:
        return ""
    try:
        port = parsed.port
    except ValueError:
        return ""
    if not parsed.hostname or (port is not None and not (1 <= port <= 65535)):
        return ""
    text = text.rstrip("/")
    if text.endswith("/api/report"):
        return text
    return text + "/api/report"


def normalize_backends(items):
    """Keep backend entries, including blank-address drafts. Order is preserved."""
    if not isinstance(items, (list, tuple)):
        return []
    result = []
    seen = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        address = str(item.get("address") or "").strip()
        if not address:
            result.append({
                "id": str(item.get("id") or "").strip(),
                "address": "",
                "name": str(item.get("name") or "").strip(),
                "enabled": item.get("enabled", True) is not False,
                "auth_token": str(item.get("auth_token") or ""),
            })
            continue
        url = report_url(address)
        if not url or url in seen:
            continue
        seen.add(url)
        result.append({
            "id": str(item.get("id") or "").strip(),
            "address": address,
            "name": str(item.get("name") or "").strip(),
            "enabled": item.get("enabled", True) is not False,
            "auth_token": str(item.get("auth_token") or ""),
        })
    return result


def fetch_report(backend, timeout=DEFAULT_TIMEOUT):
    """Fetch one collector. Returns (devices, error_message)."""
    if not isinstance(backend, dict):
        return [], "invalid address"
    address = str(backend.get("address") or "").strip()
    url = report_url(address)
    if not url:
        return [], ("invalid address" if address else "no address")
    headers = {"Accept": "application/json"}
    token = str(backend.get("auth_token") or "")
    if token:
        headers = {**headers, "Authorization": "Bearer " + token}
    try:
        request = urllib.request.Request(url, headers=headers)
    except ValueError:
        return [], "invalid request"
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:  # nosec B310
            raw = response.read(MAX_REPORT_BYTES + 1)
            if len(raw) > MAX_REPORT_BYTES:
                return [], "report too large"
            payload = json.loads(raw.decode("utf-8") or "{}", parse_constant=reject_json_constant)
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = (exc.read() or b"").decode("utf-8", "ignore")[:200]
        except Exception:
            detail = ""
        code = getattr(exc, "code", "")
        if code in (401, 403):
            return [], "unauthorized"
        return [], ("http %s %s" % (code, detail)).strip()
    except urllib.error.URLError as exc:
        return [], "unreachable: %s" % (getattr(exc, "reason", "") or exc)
    except TimeoutError:
        return [], "timeout"
    except (UnicodeError, ValueError):
        return [], "bad json"
    except Exception as exc:
        return [], "network error: %s" % exc
    if not isinstance(payload, dict):
        return [], "no devices in report"
    runs = payload.get("runs")
    if isinstance(runs, (int, float)) and not isinstance(runs, bool) and runs <= 0:
        return [], "collector not ready"
    devices = payload.get("devices")
    if not isinstance(devices, list):
        return [], "no devices in report"
    if any(not isinstance(item, dict) for item in devices):
        return [], "invalid device entry"
    return devices, ""


def stamp_backend(devices, backend):
    """Tag every disk with the collector that produced it.

    The id stays the disk UUID so history survives a collector move; only the
    presentation grouping changes.
    """
    stamped = []
    backend = backend if isinstance(backend, dict) else {}
    for device in devices if isinstance(devices, list) else []:
        if not isinstance(device, dict):
            continue
        item = dict(device)
        item["backend"] = str(backend.get("id") or "")
        item["backend_name"] = str(backend.get("name") or "")
        item["backend_address"] = str(backend.get("address") or "")
        stamped.append(item)
    return stamped


def merge_backend_devices(results):
    """Combine reports, preferring the first backend that reported a disk.

    The same physical disk can be visible from two collectors. The first healthy
    answer wins so a disk never appears twice in one array.
    """
    merged = []
    seen = set()
    duplicates = 0
    for entry in results if isinstance(results, list) else []:
        if not isinstance(entry, dict):
            continue
        devices = entry.get("devices")
        if not isinstance(devices, list):
            continue
        for device in devices:
            if not isinstance(device, dict):
                continue
            device_id = device.get("id")
            if not device_id:
                continue
            if device_id in seen:
                duplicates += 1
                continue
            seen.add(device_id)
            merged.append(device)
    return merged, duplicates


def backend_status_entry(backend, devices, error, started_ms, finished_ms):
    backend = backend if isinstance(backend, dict) else {}
    return {
        "id": backend.get("id"),
        "name": str(backend.get("name") or ""),
        "address": str(backend.get("address") or ""),
        "enabled": backend.get("enabled", True) is not False,
        "ok": not error,
        "error": error or "",
        "device_count": len(devices) if isinstance(devices, list) else 0,
        "last_attempt": int(started_ms),
        "last_success": 0 if error else int(finished_ms),
        "duration_ms": int(max(0, finished_ms - started_ms)),
    }


def public_backend_status(status):
    """Status without secrets, safe to send to the browser."""
    items = []
    for entry in status if isinstance(status, list) else []:
        if not isinstance(entry, dict):
            continue
        item = dict(entry)
        item.pop("auth_token", None)
        items.append(item)
    return items


def backend_names(backends):
    """id -> display name, used when labeling stored disks."""
    mapping = {}
    for backend in backends if isinstance(backends, list) else []:
        if not isinstance(backend, dict):
            continue
        key = str(backend.get("id") or "").strip()
        if not key:
            continue
        mapping[key] = str(backend.get("name") or "").strip() or str(backend.get("address") or "")
    return mapping
