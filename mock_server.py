#!/usr/bin/env python3
import json
import inspect
import math
import os
import secrets
import sys
import re
import smtplib
import tempfile
import threading
import time
import uuid
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait as wait_futures
from functools import lru_cache
import collector_client
from collector.smart import collect_live_devices, refresh_temperature, strip_partition
from collector.metrics import attach_history, query_metric, record_devices, delete_device_metrics, db_stats, device_metric_stats, prune_retention, normalize_retention
from collector.identity import assign_unique_ids, is_device_uuid
from collector.thresholds import apply_device_thresholds, validate_custom_spec
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

ROOT = Path(__file__).resolve().parent
WORKSPACE_ROOT = ROOT.parent if ROOT.name == "code" and ((ROOT.parent / "notes").is_dir() or (ROOT.parent / ".git").exists()) else ROOT
FRONTEND = ROOT / "frontend"
CONFIG_DIR = WORKSPACE_ROOT / "config"
CONFIG = CONFIG_DIR / "system.json"
DATA = CONFIG_DIR / "devices.json"
MAIL_DIR = CONFIG_DIR / "mail"
COLLECTOR_STATE_PATH = CONFIG_DIR / "collector-state.json"
BACKEND_STATE_PATH = CONFIG_DIR / "backend-state.json"
LOCAL_BACKEND_ID = "local"
SESSION_ITEMS: list = []
USER_PREFS = CONFIG_DIR / "user-prefs.json"
USER_PREFS_LOCK = threading.RLock()
STATE_LOCK = threading.RLock()
JSON_IO_LOCK = threading.RLock()
TZ = timezone(timedelta(hours=8))
COLLECTOR_STATE = {"last_run": 0, "last_cancelled": False, "busy": False, "loaded": False, "run_id": 0}
COLLECTOR_LOCK = threading.Lock()
COLLECT_PROGRESS_LOCK = threading.RLock()
COLLECT_CANCEL = threading.Event()
MAX_PULL_WORKERS = 8
RULE_STATE: dict = {}
MAIL_STATE = {"last_sent": 0, "busy": False}
MAIL_LOCK = threading.Lock()
SESSION_LOCK = threading.Lock()
TOKEN_TTL_MIN = 60
TOKEN_TTL_MAX = 31536000
TOKEN_TTL_DEFAULT = 604800
MAX_JSON_BYTES = 1024 * 1024
MAX_JSON_DRAIN_BYTES = 8 * 1024 * 1024
DRAIN_TIMEOUT_SECONDS = 2.0
MAIL_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")


class ApiError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def safe_dict(value):
    return value if isinstance(value, dict) else {}


def safe_text(value, fallback=""):
    if isinstance(value, str):
        return value
    if value is None:
        return fallback
    return str(value)


def safe_float(value, fallback=0.0):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if math.isfinite(number) else fallback


def reject_json_constant(value):
    raise ValueError("invalid JSON constant: %s" % value)


def constant_time_equal(left, right):
    left_bytes = safe_text(left).encode("utf-8", "surrogatepass")
    right_bytes = safe_text(right).encode("utf-8", "surrogatepass")
    return secrets.compare_digest(left_bytes, right_bytes)


def clamp_int(value, minimum, maximum, fallback):
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        return fallback
    return max(minimum, min(maximum, number))


def strict_positive_int(value, maximum):
    return isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= maximum


def query_int(values, label, minimum, maximum, fallback):
    raw = values[0] if isinstance(values, list) and values else None
    if raw in (None, ""):
        return fallback
    try:
        value = int(raw)
    except (TypeError, ValueError, OverflowError):
        raise ApiError("invalid %s" % label, 400) from None
    if value < minimum or value > maximum:
        raise ApiError("invalid %s" % label, 400)
    return value


def default_local_backend(enabled=True):
    return {
        "id": LOCAL_BACKEND_ID,
        "name": "",
        "address": "",
        "auth_token": "",
        "enabled": enabled is not False,
        "builtin": True,
    }


def default_config():
    return {
        "admin": {"username": "admin", "password": "admin"},
        "readonly_users": [{"username": "viewer", "password": "viewer"}],
        "backends": [default_local_backend()],
        "collector": {
            "schedule_mode": "interval",
            "interval_seconds": 3600,
            "cron_expression": "",
            "manual_next_run": 0,
            "retry_interval_seconds": 5,
            "retry_count": 3,
            "timeout_seconds": 30,
        },
        "smtp": {
            "host": "",
            "port": 587,
            "username": "",
            "password": "",
            "from_address": "",
            "from_name": "",
            "encryption": "tls",
            "to_addresses": [],
            "min_interval_seconds": 60,
            "retry_count": 3,
            "retry_interval_seconds": 5,
        },
        "mail_rules": [],
        "layout": {"group_order": [], "card_slots": {}, "widgets": {}},
        "thresholds": {"devices": {}, "models": {}, "overall": {"devices": {}}},
        "auth": {"token_ttl_seconds": TOKEN_TTL_DEFAULT},
        "retention": {
            "enable_duration": False,
            "duration_days": 400,
            "enable_samples_device": False,
            "max_samples_device": 100000,
            "enable_samples_total": False,
            "max_samples_total": 1000000,
            "enable_size_device": False,
            "max_mb_device": 256,
            "enable_size_total": False,
            "max_mb_total": 1024,
        },
    }


def normalize_addresses(value):
    if isinstance(value, list):
        return [str(item).strip() for item in value if item is not None and str(item).strip()]
    if isinstance(value, str):
        return [item.strip() for item in value.replace(";", ",").split(",") if item.strip()]
    return []


def normalize_mail_rule(rule):
    item = dict(rule) if isinstance(rule, dict) else {}
    for key in ("id", "name", "subject", "template", "template_key", "trigger", "condition", "frequency", "attr_id", "attr_op"):
        if key in item and item[key] is not None and not isinstance(item[key], str):
            item[key] = str(item[key])
    recipients = item.get("recipients")
    if recipients is None:
        recipients = item.get("to")
    item["recipients"] = normalize_addresses(recipients)
    item.pop("to", None)
    if item.get("condition") == "status_not_ok":
        item["condition"] = "status_failed"
    disks = item.get("disks")
    if disks != "all":
        if isinstance(disks, list):
            item["disks"] = [str(value).strip() for value in disks if isinstance(value, str) and str(value).strip()]
        elif isinstance(disks, str) and disks.strip():
            item["disks"] = [disks.strip()]
        elif "disks" in item:
            item["disks"] = []
    if "enabled" in item:
        item["enabled"] = bool(item.get("enabled"))
    for key in ("temp_threshold", "attr_value"):
        if key in item:
            item[key] = safe_float(item.get(key), 0)
    item["delta_seconds"] = clamp_int(item.get("delta_seconds"), 1, 2592000, 3600)
    item["cooldown_seconds"] = clamp_int(item.get("cooldown_seconds"), 1, 2592000, 3600)
    item["schedule_every"] = clamp_int(item.get("schedule_every"), 1, 2592000, 86400)
    return item


def normalize_users(value):
    if not isinstance(value, list):
        return []
    users = []
    for item in value:
        if not isinstance(item, dict):
            continue
        entry = dict(item)
        name = safe_text(entry.get("username")).strip()
        if not name:
            continue
        entry["username"] = name
        entry["password"] = safe_text(entry.get("password"))
        users.append(entry)
    return users


def normalize_admin(value):
    defaults = default_config()["admin"]
    admin = {**defaults, **safe_dict(value)}
    admin["username"] = safe_text(admin.get("username")).strip() or defaults["username"]
    admin["password"] = safe_text(admin.get("password"))
    return admin


def normalize_collector(value):
    collector = {**default_config()["collector"], **safe_dict(value)}
    mode = safe_text(collector.get("schedule_mode"), "interval").strip().lower()
    if mode not in ("interval", "cron"):
        mode = "interval"
    collector["schedule_mode"] = mode
    collector["cron_expression"] = safe_text(collector.get("cron_expression"), "").strip()
    collector["manual_next_run"] = clamp_int(collector.get("manual_next_run"), 0, 10 ** 15, 0)
    collector["interval_seconds"] = clamp_int(collector.get("interval_seconds"), 1, 2592000, 3600)
    collector["retry_interval_seconds"] = clamp_int(collector.get("retry_interval_seconds"), 1, 86400, 5)
    collector["retry_count"] = clamp_int(collector.get("retry_count"), 0, 10, 3)
    collector["timeout_seconds"] = clamp_int(collector.get("timeout_seconds"), 1, 600, 30)
    return collector


CRON_MONTH_NAMES = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}
CRON_DOW_NAMES = {
    "sun": 0, "mon": 1, "tue": 2, "wed": 3, "thu": 4, "fri": 5, "sat": 6,
}


def cron_field_value(token, names):
    text = str(token or "").strip().lower()
    if text in names:
        return names[text]
    if re.fullmatch(r"[0-9]+", text):
        return int(text)
    return None


def expand_cron_field(token, minimum, maximum, names=None):
    text = str(token or "").strip().lower()
    if not text:
        return None
    values = set()
    names = names or {}
    for part in text.split(","):
        part = part.strip()
        if not part:
            return None
        step = 1
        has_step = "/" in part
        if has_step:
            base, step_text = part.split("/", 1)
            if not re.fullmatch(r"[0-9]+", step_text or ""):
                return None
            step = int(step_text)
            if step <= 0:
                return None
        else:
            base = part
        if base in ("*", "?"):
            start, end = minimum, maximum
        elif "-" in base:
            left, right = base.split("-", 1)
            start = cron_field_value(left, names)
            end = cron_field_value(right, names)
            if start is None or end is None or start > end:
                return None
        else:
            start = cron_field_value(base, names)
            if start is None:
                return None
            end = maximum if has_step else start
        for value in range(start, end + 1, step):
            if minimum <= value <= maximum:
                values.add(value)
    if maximum == 7 and 7 in values:
        values.discard(7)
        values.add(0)
    if not values:
        return None
    return frozenset(values)


@lru_cache(maxsize=128)
def parse_cron_expression(expression):
    text = safe_text(expression).strip()
    parts = text.split()
    if len(parts) != 5:
        return None
    minutes = expand_cron_field(parts[0], 0, 59)
    hours = expand_cron_field(parts[1], 0, 23)
    doms = expand_cron_field(parts[2], 1, 31)
    months = expand_cron_field(parts[3], 1, 12, CRON_MONTH_NAMES)
    dows = expand_cron_field(parts[4], 0, 7, CRON_DOW_NAMES)
    if not (minutes and hours and doms and months and dows):
        return None
    dom_restricted = parts[2] not in ("*", "?", "*/1")
    dow_restricted = parts[4] not in ("*", "?", "*/1")
    return (minutes, hours, doms, months, dows, dom_restricted, dow_restricted)


def cron_expression_valid(expression):
    return parse_cron_expression(expression) is not None


def cron_day_matches(moment, parsed):
    _, _, doms, months, dows, dom_restricted, dow_restricted = parsed
    if moment.month not in months:
        return False
    dom_ok = moment.day in doms
    dow_ok = ((moment.weekday() + 1) % 7) in dows
    if dom_restricted and dow_restricted:
        return dom_ok or dow_ok
    return dom_ok and dow_ok


def cron_next_run(expression, after_ms=None):
    parsed = parse_cron_expression(expression)
    if not parsed:
        return None
    minutes, hours, doms, months, dows, dom_restricted, dow_restricted = parsed
    moment_ms = now_ms() if after_ms is None else clamp_int(after_ms, 0, 10 ** 15, 0)
    current = datetime.fromtimestamp(moment_ms / 1000, TZ).replace(second=0, microsecond=0) + timedelta(minutes=1)
    minute_list = sorted(minutes)
    hour_list = sorted(hours)
    limit = current + timedelta(days=366 * 8)
    while current <= limit:
        if current.month not in months:
            if current.month == 12:
                current = current.replace(year=current.year + 1, month=1, day=1, hour=0, minute=0)
            else:
                current = current.replace(month=current.month + 1, day=1, hour=0, minute=0)
            continue
        if not cron_day_matches(current, parsed):
            current = (current + timedelta(days=1)).replace(hour=0, minute=0)
            continue
        if current.hour not in hours:
            later_hours = [value for value in hour_list if value > current.hour]
            if later_hours:
                current = current.replace(hour=later_hours[0], minute=0)
            else:
                current = (current + timedelta(days=1)).replace(hour=0, minute=0)
            continue
        if current.minute not in minutes:
            later_minutes = [value for value in minute_list if value > current.minute]
            if later_minutes:
                current = current.replace(minute=later_minutes[0])
            else:
                current = (current + timedelta(hours=1)).replace(minute=0)
            continue
        return int(current.timestamp() * 1000)
    return None


def normalize_smtp(value):
    smtp = {**default_config()["smtp"], **safe_dict(value)}
    for key in ("host", "username", "password", "from_address", "from_name"):
        smtp[key] = safe_text(smtp.get(key))
    smtp["port"] = clamp_int(smtp.get("port"), 1, 65535, 587)
    smtp["to_addresses"] = normalize_addresses(smtp.get("to_addresses"))
    smtp["encryption"] = safe_text(smtp.get("encryption"), "tls").lower()
    if smtp["encryption"] not in ("none", "ssl", "tls"):
        smtp["encryption"] = "tls"
    smtp["min_interval_seconds"] = clamp_int(smtp.get("min_interval_seconds"), 1, 86400, 60)
    smtp["retry_count"] = clamp_int(smtp.get("retry_count"), 0, 10, 3)
    smtp["retry_interval_seconds"] = clamp_int(smtp.get("retry_interval_seconds"), 1, 86400, 5)
    return smtp


def normalize_layout(value):
    layout = {**default_config()["layout"], **safe_dict(value)}
    order = layout.get("group_order")
    layout["group_order"] = [item for item in order if isinstance(item, str) and item] if isinstance(order, list) else []
    layout["card_slots"] = safe_dict(layout.get("card_slots"))
    layout["widgets"] = safe_dict(layout.get("widgets"))
    return layout


def normalize_threshold_entries(value):
    if not isinstance(value, dict):
        return {}
    return {str(key): dict(spec) for key, spec in value.items() if isinstance(key, str) and isinstance(spec, dict)}


def normalize_thresholds(value):
    thresholds = safe_dict(value)
    overall = safe_dict(thresholds.get("overall"))
    return {
        "devices": normalize_threshold_entries(thresholds.get("devices")),
        "models": normalize_threshold_entries(thresholds.get("models")),
        "overall": {"devices": normalize_threshold_entries(overall.get("devices"))},
    }


def normalize_groups(value):
    groups = {}
    for key, item in safe_dict(value).items():
        if not isinstance(key, str) or not isinstance(item, dict):
            continue
        entry = dict(item)
        entry["custom_name"] = safe_text(entry.get("custom_name") if entry.get("custom_name") is not None else entry.get("name"), "")
        entry["note"] = safe_text(entry.get("note"), "")
        groups[key] = entry
    return groups


def normalize_auth(value):
    auth = {**default_config()["auth"], **safe_dict(value)}
    auth["token_ttl_seconds"] = clamp_int(auth.get("token_ttl_seconds"), TOKEN_TTL_MIN, TOKEN_TTL_MAX, TOKEN_TTL_DEFAULT)
    return auth


def backup_broken_json(path):
    stamp = datetime.now(TZ).strftime("%Y%m%d-%H%M%S")
    dest = path.with_name(path.name + ".broken-" + stamp)
    index = 1
    while dest.exists():
        dest = path.with_name(path.name + ".broken-" + stamp + "-" + str(index))
        index += 1
    try:
        path.replace(dest)
        print("config parse failed: %s, backed up as %s" % (path, dest.name), flush=True)
    except OSError as exc:
        print("config parse failed: %s (%s)" % (path, exc), flush=True)
    return dest


def load_json(path, fallback):
    with JSON_IO_LOCK:
        return _load_json_locked(path, fallback)


def _load_json_locked(path, fallback):
    if not path.exists():
        return fallback
    try:
        text = path.read_text(encoding="utf-8")
        if not str(text).strip():
            raise json.JSONDecodeError("empty file", text or "", 0)
        data = json.loads(text, parse_constant=reject_json_constant)
    except (OSError, UnicodeDecodeError, ValueError) as exc:
        print("config parse failed: %s (%s)" % (path, exc), flush=True)
        backup_broken_json(path)
        if fallback is not None:
            save_json(path, fallback)
        return fallback
    if fallback is not None and type(data) is not type(fallback):
        if isinstance(fallback, dict) and not isinstance(data, dict):
            print("config parse failed: %s (expected object)" % path, flush=True)
            backup_broken_json(path)
            if fallback is not None:
                save_json(path, fallback)
            return fallback
        if isinstance(fallback, list) and not isinstance(data, list):
            print("config parse failed: %s (expected list)" % path, flush=True)
            backup_broken_json(path)
            if fallback is not None:
                save_json(path, fallback)
            return fallback
    return data


def save_json(path, data):
    with JSON_IO_LOCK:
        _save_json_locked(path, data)


def _save_json_locked(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False)
    fd, temp_name = tempfile.mkstemp(prefix=path.name + ".tmp-", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        try:
            if path.exists():
                mode = path.stat().st_mode & 0o777
            else:
                mode = 0o644
            os.chmod(temp_name, mode)
        except OSError:
            pass
        for attempt in range(8):
            try:
                os.replace(temp_name, path)
                break
            except PermissionError:
                if os.name != "nt" or attempt == 7:
                    raise
                time.sleep(0.005 * (attempt + 1))
    except BaseException:
        try:
            os.unlink(temp_name)
        except OSError:
            pass
        raise


def load_config():
    with STATE_LOCK:
        data = load_json(CONFIG, default_config())
    merged = default_config()
    merged.update(data)
    merged["admin"] = normalize_admin(data.get("admin"))
    merged["backends"] = normalize_config_backends(data.get("backends"))
    merged["collector"] = normalize_collector(data.get("collector"))
    merged["smtp"] = normalize_smtp(data.get("smtp"))
    merged["layout"] = normalize_layout(data.get("layout"))
    merged["thresholds"] = normalize_thresholds(data.get("thresholds"))
    if "readonly_users" in data:
        merged["readonly_users"] = normalize_users(data.get("readonly_users"))
    else:
        merged["readonly_users"] = default_config()["readonly_users"]
    rules = data.get("mail_rules") if isinstance(data.get("mail_rules"), list) else []
    merged["mail_rules"] = [normalize_mail_rule(item) for item in rules if isinstance(item, dict)]
    merged["groups"] = normalize_groups(data.get("groups"))
    merged["auth"] = normalize_auth(data.get("auth"))
    merged["retention"] = normalize_retention({**default_config()["retention"], **safe_dict(data.get("retention"))})
    return merged


def normalize_config_backends(items):
    """Keep the built-in local collector first; it can be disabled but never removed."""
    local_enabled = True
    remote = []
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        if str(item.get("id") or "").strip() == LOCAL_BACKEND_ID:
            local_enabled = item.get("enabled", True) is not False
            continue
        remote.append(item)
    return [default_local_backend(local_enabled), *collector_client.normalize_backends(remote)]


def assign_backend_ids(items):
    """Give every remote backend a stable id so disk grouping survives address edits."""
    result = []
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        entry = dict(item)
        if str(entry.get("id") or "").strip() == LOCAL_BACKEND_ID:
            result.append(entry)
            continue
        if not str(entry.get("id") or "").strip():
            entry["id"] = "be" + uuid.uuid4().hex[:12]
        result.append(entry)
    return normalize_config_backends(result)


def local_backend_enabled_from(data):
    for item in data if isinstance(data, list) else []:
        if isinstance(item, dict) and str(item.get("id") or "").strip() == LOCAL_BACKEND_ID:
            return item.get("enabled", True) is not False
    return None


def save_config(data):
    payload = dict(data) if isinstance(data, dict) else {}
    payload.pop("collector_status", None)
    payload.pop("backend_status", None)
    payload["admin"] = normalize_admin(payload.get("admin"))
    incoming_backends = payload.get("backends")
    assigned = assign_backend_ids(incoming_backends)
    local_enabled = local_backend_enabled_from(incoming_backends)
    if local_enabled is None:
        existing = load_config().get("backends") or []
        local_enabled = local_backend_enabled_from(existing)
        if local_enabled is None:
            local_enabled = True
    payload["backends"] = [default_local_backend(local_enabled), *assigned[1:]]
    payload["collector"] = normalize_collector(payload.get("collector"))
    payload["smtp"] = normalize_smtp(payload.get("smtp"))
    rules = payload.get("mail_rules")
    if not isinstance(rules, list):
        rules = []
    payload["mail_rules"] = [normalize_mail_rule(item) for item in rules if isinstance(item, dict)]
    payload["readonly_users"] = normalize_users(payload.get("readonly_users"))
    payload["auth"] = normalize_auth(payload.get("auth"))
    payload["layout"] = normalize_layout(payload.get("layout"))
    payload["thresholds"] = normalize_thresholds(payload.get("thresholds"))
    payload["groups"] = normalize_groups(payload.get("groups"))
    payload["retention"] = normalize_retention({**default_config()["retention"], **safe_dict(payload.get("retention"))})
    with STATE_LOCK:
        save_json(CONFIG, payload)


def load_compatible_devices(devices):
    if not isinstance(devices, list):
        return []
    valid = [item for item in devices if isinstance(item, dict) and is_device_uuid(item.get("id"))]
    if len(valid) != len(devices):
        print("config/devices.json is incompatible. Delete config/devices.json and config/metrics.db, then restart.", flush=True)
        return []
    return valid


def load_devices():
    with STATE_LOCK:
        devices = load_json(DATA, [])
        devices = load_compatible_devices(devices)
        config = load_config()
    out = []
    for item in devices:
        refresh_temperature(item)
        out.append(apply_device_thresholds(item, config))
    return out


def save_devices(devices):
    with STATE_LOCK:
        save_json(DATA, devices)


def now_ms():
    return int(datetime.now(TZ).timestamp() * 1000)


def member_name_keys(value):
    text = str(value or "").strip()
    if not text:
        return set()
    keys = {text}
    normalized = text.replace("\\", "/")
    keys.add(normalized)
    base = normalized.split("/")[-1]
    if base:
        keys.add(base)
        keys.add("/dev/" + base)
    stripped = strip_partition(normalized)
    if stripped:
        keys.add(stripped)
        keys.add(stripped.split("/")[-1])
        keys.add("/dev/" + stripped.split("/")[-1])
        nvme = re.match(r"^(?:/dev/)?(nvme\d+)n\d+$", stripped, flags=re.I)
        if nvme:
            keys.add(nvme.group(1))
            keys.add("/dev/" + nvme.group(1))
    return {item for item in keys if item}


def device_member_keys(device):
    if not isinstance(device, dict):
        return set()
    keys = set()
    for value in (
        device.get("path"),
        device.get("member"),
        device.get("device"),
        device.get("name"),
        device.get("serial"),
    ):
        keys.update(member_name_keys(value))
    return keys


def topology_leaf_keys(node):
    keys = set()

    def walk(item):
        if not isinstance(item, dict):
            return
        children = item.get("children")
        if not isinstance(children, list):
            children = []
        name = item.get("name")
        kind = item.get("type")
        if not children or kind == "disk":
            keys.update(member_name_keys(name))
        for child in children:
            walk(child)

    walk(node)
    return keys


def topology_matches_members(tree, members):
    leaves = topology_leaf_keys(tree)
    if not leaves or not members:
        return False
    for device in members:
        if not leaves.intersection(device_member_keys(device)):
            return False
    return True


def prune_topology_to_members(tree, keep_members, drop_members=None):
    if not isinstance(tree, dict):
        return None
    keep_keys = set()
    for item in keep_members or []:
        keep_keys.update(device_member_keys(item))
    drop_keys = set()
    for item in drop_members or []:
        drop_keys.update(device_member_keys(item))
    if not keep_keys:
        return None

    def keep_leaf(name):
        keys = member_name_keys(name)
        if keys.intersection(keep_keys):
            return True
        if keys.intersection(drop_keys):
            return False
        return False

    def walk(node):
        if not isinstance(node, dict):
            return None
        children = node.get("children")
        if not isinstance(children, list):
            children = []
        kind = str(node.get("type") or "")
        name = node.get("name")
        if not children or kind == "disk":
            if not keep_leaf(name):
                return None
            out: dict = {"name": name, "type": kind or "disk", "children": []}
            if node.get("layout"):
                out["layout"] = node.get("layout")
            if children and kind != "disk":
                kept = [walk(child) for child in children]
                kept = [child for child in kept if child]
                if kept:
                    out["type"] = kind or out["type"]
                    out["children"] = kept
            return out
        kept = []
        for child in children:
            pruned = walk(child)
            if not pruned:
                continue
            child_kind = str(pruned.get("type") or "").lower()
            child_kids = pruned.get("children") or []
            if child_kind in ("replacing", "spare") and len(child_kids) == 1:
                pruned = child_kids[0]
            kept.append(pruned)
        if not kept:
            return None
        out = {"name": name, "type": kind, "children": kept}
        if node.get("layout"):
            out["layout"] = node.get("layout")
        return out

    pruned = walk(tree)
    if not pruned:
        return None
    return pruned


def rebuild_group_topology(key, group_type, layout, members):
    vdevs: dict = {}
    disks = []
    for device in members:
        name = device.get("path") or device.get("member") or device.get("name") or device.get("serial") or ""
        if not name:
            continue
        node: dict = {"name": name, "type": "disk", "children": []}
        vdev = str(device.get("vdev") or "").strip()
        vdev_type = str(device.get("vdev_type") or "").strip().lower()
        if vdev and vdev_type not in ("", "disk", "pool"):
            bucket = vdevs.setdefault(vdev, {"name": vdev, "type": vdev_type, "children": []})
            bucket["children"].append(node)
        else:
            disks.append(node)
    children = list(vdevs.values()) + disks
    if not children:
        return None
    return {
        "name": key,
        "type": group_type or "unknown",
        "layout": layout or "",
        "children": children,
    }


def pick_group_field(members, field):
    ranked = sorted(
        members,
        key=lambda item: (0 if item.get("online") else 1, -clamp_int(item.get("last_seen"), 0, 10 ** 15, 0)),
    )
    for device in ranked:
        value = device.get(field)
        if value not in (None, "", "unknown"):
            return value
    return ""


def discovered_groups(devices=None):
    devices = devices if devices is not None else load_devices()
    devices = devices if isinstance(devices, list) else []
    buckets: dict = {}
    for device in devices:
        if not isinstance(device, dict):
            continue
        key = device.get("group") or "none"
        buckets.setdefault(key, []).append(device)
    found = {}
    for key, members in buckets.items():
        if key == "none":
            found[key] = {
                "key": key,
                "system_name": "No array",
                "system_type": "none",
                "system_layout": "",
                "system_topology": None,
            }
            continue
        active = [item for item in members if not item.get("archived")]
        online = [item for item in active if item.get("online")]
        source = online or active or members
        group_type = pick_group_field(source, "group_type") or "unknown"
        layout = pick_group_field(source, "group_layout")
        drop = [item for item in members if item.get("archived")]
        keep = active or members
        topology = None
        ranked = sorted(
            keep,
            key=lambda item: (0 if item.get("online") else 1, -(int(item.get("last_seen") or 0))),
        )
        for device in ranked:
            tree = device.get("group_topology")
            if not tree:
                continue
            pruned = prune_topology_to_members(tree, keep, drop)
            if not pruned:
                continue
            if not topology_matches_members(pruned, online or keep):
                continue
            topology = pruned
            break
        if not topology:
            topology = rebuild_group_topology(key, group_type, layout, source)
        found[key] = {
            "key": key,
            "system_name": key,
            "system_type": group_type or "unknown",
            "system_layout": layout or "",
            "system_topology": topology,
        }
    return found


def merge_group_meta(devices=None):
    discovered = discovered_groups(devices)
    config = load_config()
    stored = safe_dict(config.get("groups"))
    merged = {}
    for key, info in discovered.items():
        extra = safe_dict(stored.get(key))
        merged[key] = {
            "key": key,
            "system_name": info["system_name"],
            "system_type": info["system_type"] or "unknown",
            "system_layout": info.get("system_layout") or "",
            "system_topology": info.get("system_topology"),
            "custom_name": safe_text(extra.get("custom_name") if extra.get("custom_name") is not None else extra.get("name"), ""),
            "note": safe_text(extra.get("note"), ""),
        }
    return merged


def merge_backend_meta(devices=None):
    """One record per configured collector, plus any backend id still seen on a disk.

    Disks that report no backend land in `local`, which keeps a single-host setup and an
    upgraded config rendering the same box instead of scattering orphan disks.
    """
    devices = devices if devices is not None else load_devices()
    config = load_config()
    stored = config.get("backends") if isinstance(config.get("backends"), list) else []
    meta = {}
    for backend in stored:
        if not isinstance(backend, dict):
            continue
        key = str(backend.get("id") or "").strip()
        if not key:
            continue
        meta[key] = {
            "key": key,
            "name": safe_text(backend.get("name"), ""),
            "address": safe_text(backend.get("address"), ""),
            "enabled": backend.get("enabled", True) is not False,
            "builtin": key == LOCAL_BACKEND_ID,
        }
    for device in devices:
        if not isinstance(device, dict):
            continue
        key = str(device.get("backend") or "local").strip() or "local"
        meta.setdefault(key, {
            "key": key,
            "name": str(device.get("backend_name") or "").strip(),
            "address": str(device.get("backend_address") or "").strip(),
            "enabled": True,
            "builtin": key == LOCAL_BACKEND_ID,
        })
    if not meta:
        # Nothing configured and nothing stored: one implicit device box.
        meta["local"] = {"key": "local", "name": "", "address": "", "enabled": True, "builtin": True}
    for key, item in meta.items():
        item["custom_name"] = ""
        item["system_name"] = item.get("name") or ("" if key == "local" else key)
    return meta


def public_device(device):
    item = dict(device)
    item.pop("smart", None)
    item.pop("raw_smartctl", None)
    return item


def empty_user_prefs():
    return {
        "layout": {"group_order": [], "card_slots": {}, "widgets": {}},
        "custom_order": [],
        "hidden_ids": [],
        "display": {"devices": {}, "models": {}},
        "ui": {},
    }


def normalize_display_entries(value):
    if not isinstance(value, dict):
        return {}
    return {str(key): dict(item) for key, item in value.items() if isinstance(key, str) and isinstance(item, dict)}


def load_all_user_prefs():
    with USER_PREFS_LOCK:
        data = load_json(USER_PREFS, {})
        return data if isinstance(data, dict) else {}


def save_all_user_prefs(data):
    with USER_PREFS_LOCK:
        save_json(USER_PREFS, data if isinstance(data, dict) else {})


def prefs_profile_name(profile):
    return "mobile" if str(profile or "").strip().lower() == "mobile" else "desktop"


def request_prefs_profile(handler):
    raw = ""
    try:
        raw = handler.headers.get("X-Scruhuge-Profile", "") if handler is not None else ""
    except Exception:
        raw = ""
    return prefs_profile_name(raw)


def normalize_prefs_profile(stored):
    item: dict = dict(empty_user_prefs())
    if isinstance(stored, dict):
        layout = stored.get("layout")
        if not isinstance(layout, dict):
            layout = {}
        item["layout"] = {
            "group_order": layout.get("group_order") if isinstance(layout.get("group_order"), list) else [],
            "card_slots": layout.get("card_slots") if isinstance(layout.get("card_slots"), dict) else {},
            "widgets": layout.get("widgets") if isinstance(layout.get("widgets"), dict) else {},
        }
        item["custom_order"] = stored.get("custom_order") if isinstance(stored.get("custom_order"), list) else []
        item["hidden_ids"] = [str(value) for value in (stored.get("hidden_ids") or []) if value] if isinstance(stored.get("hidden_ids"), list) else []
        display = stored.get("display")
        if not isinstance(display, dict):
            display = {}
        item["display"] = {
            "devices": normalize_display_entries(display.get("devices")),
            "models": normalize_display_entries(display.get("models")),
        }
        stored_ui = stored.get("ui")
        item["ui"] = stored_ui if isinstance(stored_ui, dict) else {}
    return item


def user_prefs(username, profile="desktop"):
    name = str(username or "").strip()
    all_prefs = load_all_user_prefs()
    stored = all_prefs.get(name) if name else {}
    if prefs_profile_name(profile) == "mobile":
        nested = stored.get("mobile") if isinstance(stored, dict) else None
        stored = nested if isinstance(nested, dict) else {}
    return normalize_prefs_profile(stored)


def save_user_prefs(username, prefs, profile="desktop"):
    with USER_PREFS_LOCK:
        return _save_user_prefs_locked(username, prefs, profile)


def _save_user_prefs_locked(username, prefs, profile="desktop"):
    name = str(username or "").strip()
    if not name:
        return empty_user_prefs()
    profile_name = prefs_profile_name(profile)
    current = user_prefs(name, profile_name)
    incoming = prefs if isinstance(prefs, dict) else {}
    if "layout" in incoming and isinstance(incoming.get("layout"), dict):
        layout = incoming.get("layout") or {}
        current["layout"] = {
            "group_order": layout.get("group_order") if isinstance(layout.get("group_order"), list) else current["layout"]["group_order"],
            "card_slots": layout.get("card_slots") if isinstance(layout.get("card_slots"), dict) else current["layout"]["card_slots"],
            "widgets": layout.get("widgets") if isinstance(layout.get("widgets"), dict) else current["layout"]["widgets"],
        }
    custom_order = incoming.get("custom_order")
    if isinstance(custom_order, list):
        current["custom_order"] = [str(item) for item in custom_order if item]
    hidden_ids = incoming.get("hidden_ids")
    if isinstance(hidden_ids, list):
        seen = set()
        hidden = []
        for item in hidden_ids:
            value = str(item or "").strip()
            if value and value not in seen:
                seen.add(value)
                hidden.append(value)
        current["hidden_ids"] = hidden
    if "display" in incoming and isinstance(incoming.get("display"), dict):
        display = incoming.get("display") or {}
        if isinstance(display.get("devices"), dict):
            current["display"]["devices"] = normalize_display_entries(display.get("devices"))
        if isinstance(display.get("models"), dict):
            current["display"]["models"] = normalize_display_entries(display.get("models"))
    incoming_ui = incoming.get("ui")
    if isinstance(incoming_ui, dict):
        current["ui"] = incoming_ui
    all_prefs = load_all_user_prefs()
    existing = all_prefs.get(name)
    existing = dict(existing) if isinstance(existing, dict) else {}
    persisted = dict(current)
    if profile_name == "mobile":
        existing["mobile"] = persisted
        all_prefs[name] = existing
    else:
        persisted.pop("mobile", None)
        if isinstance(existing.get("mobile"), dict):
            persisted["mobile"] = existing["mobile"]
        all_prefs[name] = persisted
    save_all_user_prefs(all_prefs)
    return current


def overlay_user_device(device, prefs):
    item = dict(device) if isinstance(device, dict) else {}
    prefs = safe_dict(prefs) or empty_user_prefs()
    display = safe_dict(prefs.get("display"))
    display_map = safe_dict(display.get("devices"))
    model_map = safe_dict(display.get("models"))
    chosen = display_map.get(item.get("id")) or model_map.get(item.get("model"))
    if isinstance(chosen, dict):
        item["display"] = chosen
    order = prefs.get("custom_order") if isinstance(prefs.get("custom_order"), list) else []
    if item.get("id") in order:
        item["order"] = order.index(item.get("id")) + 1
    hidden_ids = prefs.get("hidden_ids") if isinstance(prefs.get("hidden_ids"), list) else []
    item["hidden"] = item.get("id") in hidden_ids
    item["archived"] = bool(item.get("archived"))
    return item


def overlay_user_devices(devices, username, profile="desktop"):
    prefs = user_prefs(username, profile)
    return [overlay_user_device(item, prefs) for item in devices]



def merge_collected(existing, collected):
    now = now_ms()
    collected_items = collected if isinstance(collected, list) else []
    collected = assign_unique_ids([dict(item) for item in collected_items if isinstance(item, dict)])
    existing = load_compatible_devices(existing)
    by_id = {item.get("id"): dict(item) for item in existing if item.get("id")}
    seen = set()
    order_base = max((clamp_int(item.get("order"), 0, 10 ** 9, 0) for item in existing), default=0)
    for live in collected:
        device_id = live.get("id")
        if not device_id:
            continue
        seen.add(device_id)
        current = by_id.get(device_id) or {}
        order_base += 0 if current else 1
        merged = {
            **current,
            **live,
            "id": device_id,
            "name": current.get("name") or "",
            "note": current.get("note") or "",
            "order": current.get("order") or (order_base + len(by_id)),
            "last_seen": now,
            "online": True,
            "archived": False,
        }
        refresh_temperature(merged)
        merged = apply_device_thresholds(merged, load_config())
        by_id[device_id] = merged
    for device_id, current in by_id.items():
        if device_id not in seen:
            current["online"] = False
    devices = sorted(by_id.values(), key=lambda item: clamp_int(item.get("order"), 0, 10 ** 9, 0))
    save_devices(devices)
    try:
        record_devices([item for item in devices if item.get("id") in seen], now, load_config().get("retention"))
    except Exception as exc:
        print("metrics write failed: %s" % exc, flush=True)
    return devices



def set_device_hidden(username, device_id, hidden, profile="desktop"):
    with USER_PREFS_LOCK:
        prefs = user_prefs(username, profile)
        ids = [str(item) for item in (prefs.get("hidden_ids") or []) if item]
        device_id = str(device_id or "")
        if hidden:
            if device_id and device_id not in ids:
                ids.append(device_id)
        else:
            ids = [item for item in ids if item != device_id]
        return save_user_prefs(username, {"hidden_ids": ids}, profile)


def purge_device_from_prefs(device_id):
    with USER_PREFS_LOCK:
        _purge_device_from_prefs_locked(device_id)


def _purge_device_from_one_prefs(prefs, device_id):
    changed = False
    if isinstance(prefs, dict):
        hidden = [item for item in (prefs.get("hidden_ids") or []) if item != device_id]
        if hidden != list(prefs.get("hidden_ids") or []):
            prefs["hidden_ids"] = hidden
            changed = True
        display = prefs.get("display")
        if not isinstance(display, dict):
            display = {}
        devices_for_user = display.get("devices")
        devices_map = dict(devices_for_user) if isinstance(devices_for_user, dict) else {}
        if device_id in devices_map:
            devices_map.pop(device_id, None)
            display["devices"] = devices_map
            prefs["display"] = display
            changed = True
        order = [item for item in (prefs.get("custom_order") or []) if item != device_id]
        if order != list(prefs.get("custom_order") or []):
            prefs["custom_order"] = order
            changed = True
    return changed


def _purge_device_from_prefs_locked(device_id):
    device_id = str(device_id or "")
    all_prefs = load_all_user_prefs()
    changed = False
    for name, prefs in list(all_prefs.items()):
        if not isinstance(prefs, dict):
            continue
        profile_changed = _purge_device_from_one_prefs(prefs, device_id)
        mobile = prefs.get("mobile")
        if isinstance(mobile, dict) and _purge_device_from_one_prefs(mobile, device_id):
            profile_changed = True
        if profile_changed:
            all_prefs[name] = prefs
            changed = True
    if changed:
        save_all_user_prefs(all_prefs)


def purge_device(device_id):
    device_id = str(device_id or "")
    with STATE_LOCK:
        devices = [item for item in load_compatible_devices(load_json(DATA, [])) if item.get("id") != device_id]
        save_devices(devices)
        config = load_config()
        thresholds = config.get("thresholds")
        if not isinstance(thresholds, dict):
            thresholds = {"devices": {}, "models": {}, "overall": {"devices": {}}}
        devices_for_thresholds = thresholds.get("devices")
        devices_map = devices_for_thresholds if isinstance(devices_for_thresholds, dict) else {}
        devices_map.pop(device_id, None)
        thresholds["devices"] = devices_map
        overall = thresholds.get("overall")
        if not isinstance(overall, dict):
            overall = {"devices": {}}
        overall_for_devices = overall.get("devices")
        overall_devices = overall_for_devices if isinstance(overall_for_devices, dict) else {}
        overall_devices.pop(device_id, None)
        overall["devices"] = overall_devices
        thresholds["overall"] = overall
        config["thresholds"] = thresholds
        save_config(config)
    purge_device_from_prefs(device_id)
    try:
        delete_device_metrics(device_id)
    except Exception as exc:
        print("metrics purge failed: %s" % exc, flush=True)
    return devices


def data_summary():
    devices = load_devices()
    online = [item for item in devices if item.get("online")]
    archived = [item for item in devices if item.get("archived")]
    stats = {}
    per_device = {}
    try:
        stats = db_stats()
    except Exception as exc:
        print("db stats failed: %s" % exc, flush=True)
        stats = {"path": str(CONFIG_DIR / "metrics.db"), "bytes": 0, "samples": 0, "metric_rows": 0, "metric_devices": 0}
    try:
        per_device = device_metric_stats()
    except Exception as exc:
        print("device metric stats failed: %s" % exc, flush=True)
        per_device = {}
    return {
        "devices": len(devices),
        "online": len(online),
        "offline": max(0, len(devices) - len(online)),
        "archived": len(archived),
        "database": stats,
        "device_metrics": per_device,
    }


def load_collector_state():
    if COLLECTOR_STATE.get("loaded"):
        return COLLECTOR_STATE
    data = load_json(COLLECTOR_STATE_PATH, {"last_run": 0})
    data = safe_dict(data)
    try:
        COLLECTOR_STATE["last_run"] = int(data.get("last_run") or 0)
    except (TypeError, ValueError):
        COLLECTOR_STATE["last_run"] = 0
    COLLECTOR_STATE["last_cancelled"] = bool(data.get("last_cancelled"))
    COLLECTOR_STATE["loaded"] = True
    return COLLECTOR_STATE


def save_collector_state():
    save_json(COLLECTOR_STATE_PATH, {
        "last_run": int(COLLECTOR_STATE.get("last_run") or 0),
        "last_cancelled": bool(COLLECTOR_STATE.get("last_cancelled")),
    })


def load_backend_status():
    data = safe_dict(load_json(BACKEND_STATE_PATH, {"items": []}))
    items = data.get("items")
    return [dict(item) for item in items if isinstance(item, dict)] if isinstance(items, list) else []


def save_backend_status(statuses):
    with STATE_LOCK:
        entries = statuses if isinstance(statuses, list) else []
        keep = {str(item.get("id") or ""): item for item in entries if isinstance(item, dict) and item.get("id")}
        merged = []
        for item in load_backend_status():
            key = str(item.get("id") or "")
            if key in keep:
                merged.append(keep.pop(key))
            elif any(str(backend.get("id") or "") == key for backend in (load_config().get("backends") or []) if isinstance(backend, dict)):
                merged.append(item)
        merged.extend(keep.values())
        save_json(BACKEND_STATE_PATH, {"items": merged})


def backend_status_payload():
    """Stored status refreshed with live reachability for configured backends."""
    stored = {str(item.get("id") or ""): dict(item) for item in load_backend_status() if isinstance(item, dict)}
    config = load_config()
    names = collector_client.backend_names(config.get("backends"))
    items = []
    for backend in config.get("backends") or []:
        if not isinstance(backend, dict):
            continue
        key = str(backend.get("id") or "")
        entry = stored.get(key) or {}
        entry.update({
            "id": key,
            "name": backend.get("name") or "",
            "address": backend.get("address") or "",
            "enabled": backend.get("enabled", True) is not False,
            "auth_configured": bool(str(backend.get("auth_token") or "")),
            "builtin": key == LOCAL_BACKEND_ID,
        })
        entry["display_name"] = names.get(key) or key
        items.append(entry)
    return collector_client.public_backend_status(items)


def collector_interval_ms():
    return clamp_int(safe_dict(load_config().get("collector")).get("interval_seconds"), 1, 2592000, 3600) * 1000


def collector_due(force=False, now=None):
    now = now_ms() if now is None else now
    if force:
        return True
    config = load_config()
    collector = safe_dict(config.get("collector"))
    manual = clamp_int(collector.get("manual_next_run"), 0, 10 ** 15, 0)
    if manual:
        return now >= manual
    last = int(COLLECTOR_STATE.get("last_run") or 0)
    if not last:
        return True
    mode = safe_text(collector.get("schedule_mode"), "interval").strip().lower()
    if mode == "cron":
        expression = safe_text(collector.get("cron_expression"), "").strip()
        next_at = cron_next_run(expression, last)
        if next_at is not None:
            return now >= next_at
    return now - last >= collector_interval_ms()


def collector_next_run_ms(collector, last, now):
    manual = clamp_int(safe_dict(collector).get("manual_next_run"), 0, 10 ** 15, 0)
    if manual:
        return manual
    if not last:
        return now
    if safe_text(collector.get("schedule_mode"), "interval").strip().lower() == "cron":
        next_at = cron_next_run(safe_text(collector.get("cron_expression"), "").strip(), last)
        if next_at is not None:
            return next_at
    interval = clamp_int(collector.get("interval_seconds"), 1, 2592000, 3600) * 1000
    return last + interval


def consume_manual_next_run(now=None):
    now = now_ms() if now is None else now
    with STATE_LOCK:
        config = load_config()
        collector = safe_dict(config.get("collector"))
        manual = clamp_int(collector.get("manual_next_run"), 0, 10 ** 15, 0)
        if manual and now >= manual:
            collector["manual_next_run"] = 0
            config["collector"] = collector
            save_config(config)
            return True
        return False


def collector_status():
    load_collector_state()
    config = load_config()
    collector = safe_dict(config.get("collector"))
    interval = clamp_int(collector.get("interval_seconds"), 1, 2592000, 3600)
    last = int(COLLECTOR_STATE.get("last_run") or 0)
    now = now_ms()
    with COLLECT_PROGRESS_LOCK:
        busy = bool(COLLECTOR_STATE.get("busy"))
        stopping = bool(COLLECTOR_STATE.get("progress_stopping"))
        progress_total = int(COLLECTOR_STATE.get("progress_total") or 0)
        progress_done = int(COLLECTOR_STATE.get("progress_done") or 0)
        progress_ok = int(COLLECTOR_STATE.get("progress_ok") or 0)
        progress_failed = int(COLLECTOR_STATE.get("progress_failed") or 0)
        disk_progress_done = int(COLLECTOR_STATE.get("disk_progress_done") or 0)
        disk_progress_total = int(COLLECTOR_STATE.get("disk_progress_total") or 0)
        last_cancelled = bool(COLLECTOR_STATE.get("last_cancelled"))
    manual = clamp_int(collector.get("manual_next_run"), 0, 10 ** 15, 0)
    due = collector_next_run_ms(collector, last, now)
    next_run = now if (busy or due <= now) else due
    return {
        "last_run": last,
        "next_run": next_run,
        "next_run_manual": bool(manual),
        "manual_next_run": manual,
        "interval_seconds": interval,
        "schedule_mode": safe_text(collector.get("schedule_mode"), "interval").strip().lower(),
        "cron_expression": safe_text(collector.get("cron_expression"), "").strip(),
        "busy": busy,
        "stopping": stopping if busy else False,
        "progress_total": progress_total if busy else 0,
        "progress_done": progress_done if busy else 0,
        "progress_ok": progress_ok if busy else 0,
        "progress_failed": progress_failed if busy else 0,
        "disk_progress_done": disk_progress_done if busy else 0,
        "disk_progress_total": disk_progress_total if busy else 0,
        "last_cancelled": last_cancelled,
    }


def public_system_config():
    data = load_config()
    data["collector_status"] = collector_status()
    data["backend_status"] = backend_status_payload()
    return data


def active_backends(config=None):
    config = config or load_config()
    return [item for item in (config.get("backends") or []) if isinstance(item, dict) and item.get("enabled", True) is not False]


def is_local_backend(backend):
    return isinstance(backend, dict) and str(backend.get("id") or "").strip() == LOCAL_BACKEND_ID


def collect_local_devices(progress_callback=None, cancel_event=None):
    """Read this container's host directly; the web image bundles the collector code."""
    kwargs = {}
    try:
        params = inspect.signature(collect_live_devices).parameters
        if "progress_callback" in params:
            kwargs["progress_callback"] = progress_callback
        if "cancel_event" in params:
            kwargs["cancel_event"] = cancel_event
    except (TypeError, ValueError):
        pass
    try:
        return assign_unique_ids(collect_live_devices(**kwargs)), ""
    except Exception as exc:
        return [], "local collector failed: %s" % exc


def backend_error_retryable(error):
    text = str(error or "").strip().lower()
    if not text:
        return False
    if text in ("no address", "invalid address", "invalid request", "unauthorized"):
        return False
    if text.startswith("http 4") and not text.startswith(("http 408", "http 429")):
        return False
    return True


def _begin_collect_progress():
    total = len(active_backends(load_config()))
    with COLLECT_PROGRESS_LOCK:
        run_id = int(COLLECTOR_STATE.get("run_id") or 0) + 1
        COLLECTOR_STATE.update({
            "busy": True,
            "run_id": run_id,
            "progress_total": total,
            "progress_done": 0,
            "progress_ok": 0,
            "progress_failed": 0,
            "progress_stopping": False,
            "disk_progress_done": 0,
            "disk_progress_total": 0,
        })
    return run_id


def _collect_backend_finished(run_id, ok):
    with COLLECT_PROGRESS_LOCK:
        if int(COLLECTOR_STATE.get("run_id") or 0) != run_id or not COLLECTOR_STATE.get("busy"):
            return
        COLLECTOR_STATE["progress_done"] = int(COLLECTOR_STATE.get("progress_done") or 0) + 1
        key = "progress_ok" if ok else "progress_failed"
        COLLECTOR_STATE[key] = int(COLLECTOR_STATE.get(key) or 0) + 1


def _collect_disk_progress(run_id, done, total):
    with COLLECT_PROGRESS_LOCK:
        if int(COLLECTOR_STATE.get("run_id") or 0) != run_id or not COLLECTOR_STATE.get("busy"):
            return
        COLLECTOR_STATE["disk_progress_done"] = max(0, int(done))
        COLLECTOR_STATE["disk_progress_total"] = max(0, int(total))


def _clear_collect_disk_progress(run_id):
    with COLLECT_PROGRESS_LOCK:
        if int(COLLECTOR_STATE.get("run_id") or 0) != run_id:
            return
        COLLECTOR_STATE["disk_progress_done"] = 0
        COLLECTOR_STATE["disk_progress_total"] = 0


def _wait_for_retry(seconds, cancel_event):
    return bool(cancel_event.wait(seconds))


def _mark_collect_idle():
    with COLLECTOR_LOCK:
        with COLLECT_PROGRESS_LOCK:
            COLLECTOR_STATE.update({
                "busy": False,
                "progress_total": 0,
                "progress_done": 0,
                "progress_ok": 0,
                "progress_failed": 0,
                "progress_stopping": False,
                "disk_progress_done": 0,
                "disk_progress_total": 0,
            })


def stop_collect():
    with COLLECTOR_LOCK:
        if COLLECTOR_STATE.get("busy"):
            COLLECT_CANCEL.set()
            with COLLECT_PROGRESS_LOCK:
                COLLECTOR_STATE["progress_stopping"] = True
    return collector_status()


def pull_backends(use_retries=True, cancel_event=None):
    """Query every enabled collector concurrently.

    Each collector owns its retry schedule, so a failing or slow collector
    never blocks the first attempt or retries of its siblings.
    """
    cancel_event = cancel_event or COLLECT_CANCEL
    config = load_config()
    collector = safe_dict(config.get("collector"))
    timeout = clamp_int(collector.get("timeout_seconds"), 1, 600, 30)
    retry_count = clamp_int(collector.get("retry_count"), 0, 10, 3)
    retry_interval = clamp_int(collector.get("retry_interval_seconds"), 1, 86400, 5)
    max_attempts = max(1, retry_count) if use_retries else 1
    run_id = int(COLLECTOR_STATE.get("run_id") or 0)
    states = [
        {
            "backend": backend,
            "started": now_ms(),
            "last_attempt": 0,
            "attempts": 0,
            "devices": [],
            "error": "",
            "done": False,
        }
        for backend in active_backends(config)
    ]
    if not states:
        return [], []

    def run_backend(state):
        backend = state["backend"]
        is_local = is_local_backend(backend)
        try:
            for attempt in range(max_attempts):
                if cancel_event.is_set():
                    return
                state["attempts"] += 1
                state["last_attempt"] = now_ms()
                try:
                    if is_local:
                        callback = lambda done, total: _collect_disk_progress(run_id, done, total)
                        devices, error = collect_local_devices(progress_callback=callback, cancel_event=cancel_event)
                    else:
                        devices, error = collector_client.fetch_report(backend, timeout=timeout)
                except Exception as exc:
                    devices, error = [], "network error: %s" % exc
                if cancel_event.is_set():
                    return
                if not error:
                    state["devices"] = devices
                    state["error"] = ""
                    state["done"] = True
                    _collect_backend_finished(run_id, True)
                    return
                state["devices"] = []
                state["error"] = error
                if is_local:
                    _clear_collect_disk_progress(run_id)
                if state["attempts"] >= max_attempts or not use_retries or not backend_error_retryable(error):
                    state["done"] = True
                    _collect_backend_finished(run_id, False)
                    return
                if attempt + 1 < max_attempts:
                    if _wait_for_retry(retry_interval, cancel_event):
                        return
        finally:
            if is_local:
                _clear_collect_disk_progress(run_id)

    executor = ThreadPoolExecutor(
        max_workers=min(MAX_PULL_WORKERS, len(states)),
        thread_name_prefix="scruhuge-pull",
    )
    futures = [executor.submit(run_backend, state) for state in states]
    try:
        while not cancel_event.is_set():
            pending = [future for future in futures if not future.done()]
            if not pending:
                break
            wait_futures(pending, timeout=0.1, return_when=FIRST_COMPLETED)
    finally:
        if cancel_event.is_set():
            for future in futures:
                future.cancel()
            executor.shutdown(wait=False, cancel_futures=True)
        else:
            executor.shutdown(wait=True)

    found_results = []
    statuses = []
    for state in states:
        backend = state["backend"]
        if cancel_event.is_set() and not state["done"]:
            state["error"] = "cancelled"
        found_results.append(state)

    results = []
    for state in found_results:
        backend = state["backend"]
        finished = now_ms()
        entry = collector_client.backend_status_entry(
            backend, state["devices"], state["error"], state["last_attempt"], finished
        )
        entry["attempts"] = state["attempts"]
        entry["duration_ms"] = int(max(0, finished - state["started"]))
        statuses.append(entry)
        if state["error"]:
            print("backend %s failed: %s" % (backend.get("address") or backend.get("id"), state["error"]), flush=True)
            continue
        results.append({"backend": backend, "devices": collector_client.stamp_backend(assign_unique_ids(state["devices"]), backend)})
    merged, duplicates = collector_client.merge_backend_devices(results)
    if duplicates:
        print("duplicate disks across backends=%s" % duplicates, flush=True)
    return merged, statuses


def _run_collect_body(use_retries=True, cancel_event=None):
    cancel_event = cancel_event or COLLECT_CANCEL
    stored = load_devices()
    live, statuses = pull_backends(use_retries=use_retries, cancel_event=cancel_event)
    if cancel_event.is_set():
        finished_at = now_ms()
        with COLLECT_PROGRESS_LOCK:
            COLLECTOR_STATE["last_run"] = finished_at
            COLLECTOR_STATE["last_cancelled"] = True
        save_collector_state()
        consume_manual_next_run(finished_at)
        print("collect manually stopped", flush=True)
        return stored
    reachable = [item for item in statuses if item.get("ok")]
    if not statuses:
        print("no enabled backend, stored=%s" % len(stored), flush=True)
    elif not reachable:
        print("all enabled backends failed, stored=%s" % len(stored), flush=True)
    else:
        print("collect ok disks=%s backends=%s/%s" % (len(live), len(reachable), len(statuses)), flush=True)
    with STATE_LOCK:
        stored = merge_collected(load_devices(), live)
    if reachable:
        try:
            evaluate_mail_rules(stored)
        except Exception as exc:
            print("mail rules failed: %s" % exc, flush=True)
    finished_at = now_ms()
    with COLLECT_PROGRESS_LOCK:
        COLLECTOR_STATE["last_run"] = finished_at
        COLLECTOR_STATE["last_cancelled"] = False
    save_backend_status(statuses)
    save_collector_state()
    consume_manual_next_run(finished_at)
    return stored


def maybe_collect(force=False, use_retries=True):
    global COLLECT_CANCEL
    with COLLECTOR_LOCK:
        load_collector_state()
        if COLLECTOR_STATE.get("busy") or not collector_due(force):
            return load_devices()
        cancel_event = threading.Event()
        COLLECT_CANCEL = cancel_event
        _begin_collect_progress()
    try:
        return _run_collect_body(use_retries=use_retries, cancel_event=cancel_event)
    except Exception as exc:
        print("collect failed: %s" % exc, flush=True)
        return load_devices()
    finally:
        _mark_collect_idle()


def startup_collect(max_attempts=15, delay_seconds=2):
    """Give sibling collector containers time to start before recording a failed pull."""
    if not active_backends():
        maybe_collect(force=True)
        return
    for attempt in range(max_attempts):
        maybe_collect(force=True, use_retries=False)
        backend_ids = {
            str(item.get("id") or "")
            for item in active_backends()
            if isinstance(item, dict) and item.get("id")
        }
        if any(
            str(item.get("id") or "") in backend_ids and item.get("ok")
            for item in load_backend_status()
            if isinstance(item, dict)
        ):
            return
        if attempt + 1 < max_attempts:
            time.sleep(delay_seconds)


def start_collect(force=True):
    global COLLECT_CANCEL
    with COLLECTOR_LOCK:
        load_collector_state()
        if COLLECTOR_STATE.get("busy"):
            return collector_status()
        if not collector_due(force):
            return collector_status()
        cancel_event = threading.Event()
        COLLECT_CANCEL = cancel_event
        _begin_collect_progress()
    def run():
        try:
            _run_collect_body(use_retries=True, cancel_event=cancel_event)
        except Exception as exc:
            print("collect failed: %s" % exc, flush=True)
        finally:
            _mark_collect_idle()
    threading.Thread(target=run, daemon=True).start()
    return collector_status()


def collector_loop():
    while True:
        try:
            maybe_collect(force=False, use_retries=True)
        except Exception as exc:
            print("collector loop failed: %s" % exc, flush=True)
        time.sleep(1)



def locale_messages():
    folder = FRONTEND / "i18n"
    items = {}
    if folder.exists():
        for path in sorted(folder.glob("*.json")):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except Exception:
                continue
            code = str((data or {}).get("code") or path.stem).strip()
            messages = (data or {}).get("messages") or {}
            if code:
                items[code] = messages
    return items


def format_status(status, lang=None):
    locales = locale_messages()
    code = str(lang or "").strip() or "en_us"
    fallback = locales.get("en_us") or {}
    messages = locales.get(code) or fallback
    key = status if status in ("ok", "warning", "failed") else ""
    if key:
        return messages.get(key) or fallback.get(key) or status or ""
    return status or ""


def disk_token(device, devices=None):
    return str(device.get("id") or "")


def smart_lookup(device, attr_id, raw=False):
    for item in device.get("smart") or []:
        if str(item.get("id")) == str(attr_id):
            return item.get("raw") if raw else item.get("transformed")
    return ""


def placeholder_value(field, device, devices, now=None):
    now = now or datetime.now(TZ)
    groups = merge_group_meta(devices)
    group = groups.get(device.get("group") or "none") or {}
    values = {
        "date": now.strftime("%Y-%m-%d"),
        "time": now.strftime("%H:%M:%S"),
        "disk_name": device.get("name") or device.get("model") or "",
        "model": device.get("model") or "",
        "serial": device.get("serial") or "",
        "uuid": device.get("id") or "",
        "status": format_status(device.get("status"), "en_us"),
        "temperature": device.get("temperature"),
        "group": group.get("custom_name") or group.get("system_name") or device.get("group") or "",
        "note": device.get("note") or "",
        "path": device.get("path") or "",
        "last_update": datetime.fromtimestamp((device.get("last_seen") or now_ms()) / 1000, TZ).strftime("%Y-%m-%d %H:%M:%S"),
    }
    if field in values:
        return "" if values[field] is None else str(values[field])
    if field.startswith("status_"):
        return format_status(device.get("status"), field[len("status_"):])
    match = re.fullmatch(r"smart_(.+?)(_raw)?$", field or "")
    if match and match.group(1):
        attr_id = match.group(1)
        raw = bool(match.group(2))
        if attr_id.endswith("_raw") and not match.group(2):
            attr_id = attr_id[: -4]
            raw = True
        return str(smart_lookup(device, attr_id, raw=raw) or "")
    return None


def resolve_placeholder(name, trigger_device, devices, now=None):
    text = str(name or "")
    uuid_match = re.search(r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$", text, re.I)
    if uuid_match:
        token = uuid_match.group(1).lower()
        field = text[: -(len(uuid_match.group(1)) + 1)]
        target = next((item for item in devices if str(item.get("id") or "").lower() == token), None)
        if target is None:
            target = trigger_device or (devices[0] if devices else {})
        value = placeholder_value(field, target, devices, now)
        return "" if value is None else value
    target = trigger_device or (devices[0] if devices else {})
    value = placeholder_value(text, target, devices, now)
    return "" if value is None else value


def render_template(template, trigger_device, devices, now=None, extras=None):
    now = now or datetime.now(TZ)
    template = safe_text(template)
    extras = safe_dict(extras)
    def repl(match):
        name = match.group(1)
        if name in extras and extras[name] is not None:
            return str(extras[name])
        return resolve_placeholder(name, trigger_device, devices, now)
    return re.sub(r"\{([A-Za-z0-9_-]+)\}", repl, template)


def selected_devices(rule, devices):
    rule = safe_dict(rule)
    devices = devices if isinstance(devices, list) else []
    disks = rule.get("disks")
    if disks == "all" or not disks:
        return list(devices)
    if isinstance(disks, list):
        wanted = {value for value in disks if isinstance(value, str)}
    elif isinstance(disks, str):
        wanted = {disks}
    else:
        return []
    return [device for device in devices if isinstance(device, dict) and device.get("id") in wanted]


def attr_number(device, attr_id):
    raw = smart_lookup(device, attr_id, raw=True)
    try:
        value = float(str(raw).split()[0])
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def condition_matches(rule, device):
    rule = safe_dict(rule)
    device = safe_dict(device)
    condition = rule.get("condition") or "status_warning"
    if condition == "status_warning":
        return device.get("status") == "warning"
    if condition == "status_failed":
        return device.get("status") == "failed"
    if condition == "offline":
        return not device.get("online", True)
    if condition == "temp_over":
        return safe_float(device.get("temperature"), 0) > safe_float(rule.get("temp_threshold"), 0)
    if condition == "attr_compare":
        value = attr_number(device, rule.get("attr_id"))
        if value is None:
            return False
        threshold = safe_float(rule.get("attr_value"), 0)
        if rule.get("attr_op") == "lt":
            return value < threshold
        return value > threshold
    if condition == "attr_delta":
        return attr_delta_matches(rule, device)
    return False


def attr_delta_matches(rule, device):
    rule = safe_dict(rule)
    device = safe_dict(device)
    attr_id = str(rule.get("attr_id") or "")
    if not attr_id or not device.get("id"):
        return False
    threshold = safe_float(rule.get("attr_value"), 0)
    window_ms = clamp_int(rule.get("delta_seconds"), 1, 2592000, 3600) * 1000
    now = now_ms()
    try:
        payload = query_metric(device.get("id"), attr_id, now - window_ms, now, 5000)
    except Exception:
        payload = {"points": []}
    values = []
    for point in payload.get("points") or []:
        if isinstance(point, dict) and point.get("v") is not None:
            value = safe_float(point.get("v"), None)
            if value is not None:
                values.append(value)
    current = attr_number(device, attr_id)
    if current is not None:
        values.append(float(current))
    if len(values) < 2:
        return False
    return (max(values) - min(values)) > threshold


def rule_state_key(rule, device):
    return f"{rule.get('id')}|{device.get('id')}"


def can_fire(rule, device, now):
    key = rule_state_key(rule, device)
    state = RULE_STATE.get(key) or {}
    frequency = rule.get("frequency") or "cooldown"
    if frequency == "once":
        if state.get("active"):
            return False
        RULE_STATE[key] = {"active": True, "last": now}
        return True
    cooldown = clamp_int(rule.get("cooldown_seconds"), 1, 2592000, 3600) * 1000
    last = int(state.get("last") or 0)
    if last and now - last < cooldown:
        return False
    RULE_STATE[key] = {"active": True, "last": now}
    return True


def clear_rule_state(rule, device):
    RULE_STATE.pop(rule_state_key(rule, device), None)


def enqueue_rule_mail(rule, device, devices, now):
    rule = safe_dict(rule)
    device = safe_dict(device)
    recipients = normalize_addresses(rule.get("recipients") or (load_config().get("smtp") or {}).get("to_addresses"))
    if not recipients:
        return
    extras = {}
    if rule.get("condition") == "attr_delta":
        extras = {
            "attr_id": rule.get("attr_id") or "",
            "attr_delta": attr_delta_value(rule, device),
            "delta_seconds": rule.get("delta_seconds") or "",
        }
    enqueue_mail({
        "rule_id": rule.get("id"),
        "rule_name": rule.get("name"),
        "subject": render_template(rule.get("subject") or "Scruhuge alert", device, devices, now, extras),
        "body": render_template(rule.get("template") or "", device, devices, now, extras),
        "to": recipients,
        "triggered_at": int(now.timestamp() * 1000) if hasattr(now, "timestamp") else now_ms(),
    })


def attr_delta_value(rule, device):
    rule = safe_dict(rule)
    device = safe_dict(device)
    attr_id = str(rule.get("attr_id") or "")
    window_ms = clamp_int(rule.get("delta_seconds"), 1, 2592000, 3600) * 1000
    now = now_ms()
    try:
        payload = query_metric(device.get("id"), attr_id, now - window_ms, now, 5000)
    except Exception:
        payload = {"points": []}
    values = []
    for point in payload.get("points") or []:
        if isinstance(point, dict) and point.get("v") is not None:
            value = safe_float(point.get("v"), None)
            if value is not None:
                values.append(value)
    current = attr_number(device, attr_id)
    if current is not None:
        values.append(float(current))
    if len(values) < 2:
        return ""
    return max(values) - min(values)


def evaluate_mail_rules(devices):
    config = load_config()
    now_dt = datetime.now(TZ)
    now = now_ms()
    for rule in config.get("mail_rules") or []:
        if not rule.get("enabled"):
            continue
        targets = selected_devices(rule, devices)
        if not targets:
            continue
        if rule.get("trigger") == "schedule":
            key = f"{rule.get('id')}|schedule"
            last = int((RULE_STATE.get(key) or {}).get("last") or 0)
            every = clamp_int(rule.get("schedule_every"), 1, 2592000, 86400) * 1000
            if last and now - last < every:
                continue
            RULE_STATE[key] = {"last": now}
            enqueue_rule_mail(rule, targets[0], targets, now_dt)
            continue
        for device in targets:
            matched = condition_matches(rule, device)
            if matched:
                if can_fire(rule, device, now):
                    enqueue_rule_mail(rule, device, devices, now_dt)
            else:
                clear_rule_state(rule, device)

def find_user(username):
    config = load_config()
    admin = safe_dict(config.get("admin"))
    if username == admin.get("username"):
        return {"username": admin.get("username"), "password": admin.get("password"), "role": "admin"}
    for user in config.get("readonly_users") or []:
        if not isinstance(user, dict):
            continue
        if user.get("username") == username:
            return {"username": user.get("username"), "password": user.get("password"), "role": "readonly"}
    return None


def public_user(user):
    return {"username": user.get("username"), "role": user.get("role")}


def user_map(config):
    mapping = {}
    admin = safe_dict(safe_dict(config).get("admin"))
    if admin.get("username"):
        mapping[admin.get("username")] = {"password": admin.get("password"), "role": "admin"}
    for user in safe_dict(config).get("readonly_users") or []:
        if not isinstance(user, dict):
            continue
        name = user.get("username")
        if name:
            mapping[name] = {"password": user.get("password"), "role": "readonly"}
    return mapping


def _read_sessions_unlocked():
    now = now_ms()
    global SESSION_ITEMS
    items = SESSION_ITEMS if isinstance(SESSION_ITEMS, list) else []
    ttl_seconds = session_ttl_seconds()
    ttl_ms = ttl_seconds * 1000
    valid = []
    for item in items:
        if not isinstance(item, dict):
            continue
        try:
            created = int(item.get("created_at") or 0)
        except (TypeError, ValueError):
            created = 0
        if created > 0:
            expires = created + ttl_ms
            item["expires_at"] = expires
        else:
            try:
                expires = int(item.get("expires_at") or 0)
            except (TypeError, ValueError):
                expires = 0
        if not item.get("token") or expires <= now:
            continue
        valid.append(item)
    SESSION_ITEMS = valid
    return valid


def load_sessions():
    with SESSION_LOCK:
        return _read_sessions_unlocked()


def create_session(user):
    ttl = session_ttl_seconds()
    now = now_ms()
    session = {
        "token": secrets.token_urlsafe(32),
        "username": user.get("username"),
        "role": user.get("role"),
        "created_at": now,
        "expires_at": now + ttl * 1000,
    }
    with SESSION_LOCK:
        global SESSION_ITEMS
        items = _read_sessions_unlocked()
        items.append(session)
        SESSION_ITEMS = list(items)
    return session


def session_ttl_seconds(config=None):
    source = config if isinstance(config, dict) else load_config()
    return clamp_int((source.get("auth") or {}).get("token_ttl_seconds"), TOKEN_TTL_MIN, TOKEN_TTL_MAX, TOKEN_TTL_DEFAULT)


def resolve_session(token):
    token = str(token or "").strip()
    if not token:
        return None
    with SESSION_LOCK:
        items = _read_sessions_unlocked()
    for item in items:
        if constant_time_equal(item.get("token"), token):
            live = find_user(item.get("username"))
            if not live:
                return None
            item["role"] = live.get("role") or item.get("role")
            return item
    return None


def revoke_token(token):
    token = str(token or "").strip()
    if not token:
        return False
    with SESSION_LOCK:
        global SESSION_ITEMS
        items = _read_sessions_unlocked()
        kept = [item for item in items if not constant_time_equal(item.get("token"), token)]
        if len(kept) == len(items):
            return False
        SESSION_ITEMS = list(kept)
        return True


def sync_sessions_after_config(old_config, new_config, keep_token=None):
    old_admin = safe_dict(safe_dict(old_config).get("admin")).get("username")
    new_admin = safe_dict(safe_dict(new_config).get("admin")).get("username")
    old_users = user_map(old_config)
    new_users = user_map(new_config)
    with SESSION_LOCK:
        global SESSION_ITEMS
        items = _read_sessions_unlocked()
        kept = []
        changed = False
        for item in items:
            name = item.get("username")
            if old_admin and new_admin and old_admin != new_admin and name == old_admin:
                item["username"] = new_admin
                name = new_admin
                changed = True
            if name not in new_users:
                changed = True
                continue
            old_pw = (old_users.get(name) or {}).get("password")
            new_pw = (new_users.get(name) or {}).get("password")
            if old_pw != new_pw and not constant_time_equal(item.get("token"), keep_token):
                changed = True
                continue
            role = new_users[name].get("role")
            if item.get("role") != role:
                item["role"] = role
                changed = True
            kept.append(item)
        if changed:
            SESSION_ITEMS = list(kept)


def drain_request_body(handler, length):
    remaining = min(length, MAX_JSON_DRAIN_BYTES)
    conn = getattr(handler, "connection", None)
    previous_timeout = None
    if conn is not None:
        try:
            previous_timeout = conn.gettimeout()
            conn.settimeout(DRAIN_TIMEOUT_SECONDS)
        except OSError:
            conn = None
    try:
        while remaining > 0:
            chunk = handler.rfile.read(min(65536, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
    except (OSError, ValueError):
        pass
    finally:
        if conn is not None and previous_timeout is not None:
            try:
                conn.settimeout(previous_timeout)
            except OSError:
                pass


def json_body(handler):
    raw_length = handler.headers.get("Content-Length", "0")
    try:
        length = int(raw_length)
    except (TypeError, ValueError):
        raise ApiError("invalid content length", 400) from None
    if length < 0:
        raise ApiError("invalid content length", 400)
    if length > MAX_JSON_BYTES:
        if hasattr(handler, "close_connection"):
            handler.close_connection = True
        drain_request_body(handler, length)
        raise ApiError("request body too large", 413)
    if length == 0:
        return {}
    raw = handler.rfile.read(length)
    if len(raw) != length:
        raise ApiError("incomplete request body", 400)
    try:
        data = json.loads(raw.decode("utf-8"), parse_constant=reject_json_constant)
    except (UnicodeError, json.JSONDecodeError, ValueError):
        raise ApiError("invalid JSON", 400) from None
    if not isinstance(data, dict):
        raise ApiError("JSON body must be an object", 400)
    return data



def mail_status_label(status):
    status = safe_text(status, "queued")
    return {
        "queued": "queued",
        "retrying": "retrying",
        "sent": "sent",
        "failed": "failed",
    }.get(status, status or "queued")


def new_mail_id():
    return datetime.now(TZ).strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:8]


def mail_path(mail_id):
    if not isinstance(mail_id, str) or not MAIL_ID_RE.fullmatch(mail_id):
        raise ValueError("invalid mail id")
    MAIL_DIR.mkdir(parents=True, exist_ok=True)
    root = MAIL_DIR.resolve()
    path = (root / (mail_id + ".json")).resolve()
    if path.parent != root:
        raise ValueError("invalid mail id")
    return path


def load_mail(mail_id):
    try:
        path = mail_path(mail_id)
    except ValueError:
        return None
    if not path.exists():
        return None
    return load_json(path, None)


def save_mail(item):
    if not isinstance(item, dict):
        raise ValueError("invalid mail item")
    saved = dict(item)
    saved["id"] = new_mail_id() if not saved.get("id") else safe_text(saved.get("id"))
    save_json(mail_path(saved["id"]), saved)
    item.update(saved)
    return item


def list_mails():
    MAIL_DIR.mkdir(parents=True, exist_ok=True)
    items = []
    for path in MAIL_DIR.glob("*.json"):
        item = load_json(path, None)
        if isinstance(item, dict) and item.get("id"):
            items.append(item)
    items.sort(key=lambda item: clamp_int(item.get("triggered_at"), 0, 10 ** 15, 0), reverse=True)
    return items


def delete_mails(ids):
    removed = []
    for mail_id in ids if isinstance(ids, list) else []:
        if not isinstance(mail_id, str) or not MAIL_ID_RE.fullmatch(mail_id):
            continue
        try:
            path = mail_path(mail_id)
        except ValueError:
            continue
        if path.exists():
            path.unlink()
            removed.append(mail_id)
    return removed


def enqueue_mail(payload):
    payload = safe_dict(payload)
    smtp = safe_dict(load_config().get("smtp"))
    recipients = normalize_addresses(payload.get("to") or payload.get("recipients") or smtp.get("to_addresses"))
    now = now_ms()
    devices = load_devices()
    trigger = None
    trigger_id = payload.get("device_id") or payload.get("trigger_id")
    if trigger_id:
        trigger = next((item for item in devices if item.get("id") == trigger_id), None)
    if trigger is None and devices:
        trigger = devices[0]
    subject = safe_text(payload.get("subject"), "") or "Scruhuge"
    body = safe_text(payload.get("body"), "")
    if payload.get("render"):
        subject = render_template(subject, trigger, devices)
        body = render_template(body, trigger, devices)
    item = {
        "id": new_mail_id(),
        "triggered_at": clamp_int(payload.get("triggered_at"), 0, 10 ** 15, now),
        "queued_at": now,
        "sent_at": None,
        "next_attempt_at": clamp_int(payload.get("triggered_at"), 0, 10 ** 15, now),
        "status": "queued",
        "attempts": 0,
        "rule_id": payload.get("rule_id") or "",
        "rule_name": payload.get("rule_name") or "",
        "subject": subject,
        "body": body,
        "from_address": payload.get("from_address") or smtp.get("from_address") or "",
        "from_name": payload.get("from_name") or smtp.get("from_name") or "",
        "to": recipients,
        "error": "",
    }
    save_mail(item)
    threading.Thread(target=process_mail_queue, daemon=True).start()
    return item


def send_mail_item(item, smtp):
    item = safe_dict(item)
    smtp = safe_dict(smtp)
    host = safe_text(smtp.get("host"), "").strip()
    if not host:
        raise RuntimeError("SMTP host is empty")
    recipients = normalize_addresses(item.get("to"))
    if not recipients:
        raise RuntimeError("No recipients")
    address = (safe_text(item.get("from_address")) or safe_text(smtp.get("from_address")) or safe_text(smtp.get("username"))).strip()
    if not address:
        raise RuntimeError("From address is empty")
    display = (safe_text(item.get("from_name")) or safe_text(smtp.get("from_name"))).strip()
    sender = formataddr((display, address)) if display else address
    message = EmailMessage()
    message["Subject"] = safe_text(item.get("subject"), "") or "Scruhuge"
    message["From"] = sender
    message["To"] = ", ".join(recipients)
    message.set_content(safe_text(item.get("body"), ""))
    port = clamp_int(smtp.get("port"), 1, 65535, 587)
    username = safe_text(smtp.get("username"))
    password = safe_text(smtp.get("password"))
    encryption = safe_text(smtp.get("encryption"), "ssl" if port == 465 else "tls").lower()
    server: smtplib.SMTP | smtplib.SMTP_SSL
    if encryption == "ssl":
        server = smtplib.SMTP_SSL(host, port, timeout=20)
    else:
        server = smtplib.SMTP(host, port, timeout=20)
    try:
        server.ehlo()
        if encryption == "tls":
            server.starttls()
            server.ehlo()
        if username:
            server.login(username, password)
        server.send_message(message)
    finally:
        try:
            server.quit()
        except Exception:
            pass


def process_mail_queue():
    with MAIL_LOCK:
        if MAIL_STATE.get("busy"):
            return
        MAIL_STATE["busy"] = True
    try:
        while True:
            config = load_config()
            smtp = config.get("smtp") or {}
            min_interval = clamp_int(smtp.get("min_interval_seconds"), 1, 86400, 60) * 1000
            retry_count = clamp_int(smtp.get("retry_count"), 0, 10, 3)
            retry_interval = clamp_int(smtp.get("retry_interval_seconds"), 1, 86400, 5) * 1000
            now = now_ms()
            mails = list_mails()
            ready_new = [
                item for item in mails
                if item.get("status") == "queued" and int(item.get("next_attempt_at") or 0) <= now
            ]
            ready_retry = [
                item for item in mails
                if item.get("status") == "retrying" and int(item.get("next_attempt_at") or 0) <= now
            ]
            ready_new.sort(key=lambda item: int(item.get("triggered_at") or 0))
            ready_retry.sort(key=lambda item: int(item.get("next_attempt_at") or item.get("triggered_at") or 0))
            last_sent = int(MAIL_STATE.get("last_sent") or 0)
            wait_ms = last_sent + min_interval - now if last_sent else 0
            item = None
            is_retry = False
            if ready_retry:
                item = ready_retry[0]
                is_retry = True
            elif ready_new:
                if wait_ms > 0:
                    next_wait = wait_ms / 1000
                    pending_retry = [
                        mail for mail in mails
                        if mail.get("status") == "retrying" and mail.get("next_attempt_at")
                    ]
                    if pending_retry:
                        retry_wait = min(int(mail["next_attempt_at"]) for mail in pending_retry) - now
                        if retry_wait > 0:
                            next_wait = min(next_wait, retry_wait / 1000)
                    threading.Timer(max(0.2, next_wait), process_mail_queue).start()
                    return
                item = ready_new[0]
            else:
                pending = [
                    mail for mail in mails
                    if mail.get("status") in ("queued", "retrying") and mail.get("next_attempt_at")
                ]
                if not pending:
                    return
                next_at = min(int(mail["next_attempt_at"]) for mail in pending)
                threading.Timer(max(0.2, (next_at - now) / 1000), process_mail_queue).start()
                return
            item["attempts"] = int(item.get("attempts") or 0) + 1
            item["last_attempt_at"] = now_ms()
            if is_retry:
                item["status"] = "retrying"
            save_mail(item)
            try:
                send_mail_item(item, smtp)
                item["status"] = "sent"
                item["sent_at"] = now_ms()
                item["error"] = ""
                item["next_attempt_at"] = None
                MAIL_STATE["last_sent"] = item["sent_at"]
            except Exception as exc:
                item["error"] = str(exc)
                if item["attempts"] >= retry_count:
                    item["status"] = "failed"
                    item["next_attempt_at"] = None
                else:
                    item["status"] = "retrying"
                    item["next_attempt_at"] = now_ms() + retry_interval
            save_mail(item)
    finally:
        MAIL_STATE["busy"] = False



def list_locales():
    folder = FRONTEND / "i18n"
    items = []
    if folder.exists():
        for path in sorted(folder.glob("*.json")):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except Exception:
                continue
            if isinstance(data, dict) and data.get("code"):
                items.append({
                    "code": data.get("code"),
                    "name": data.get("name") or data.get("code"),
                    "messages": data.get("messages") or {},
                })
    return items


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(FRONTEND), **kwargs)

    def guess_type(self, path):
        ctype = super().guess_type(path)
        if isinstance(ctype, tuple):
            ctype = ctype[0] or "application/octet-stream"
        ctype = ctype or "application/octet-stream"
        if ctype.split(";")[0].strip() in ("text/html", "text/css", "text/javascript", "application/javascript", "application/json"):
            if "charset=" not in ctype:
                ctype += "; charset=utf-8"
        return ctype

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Auth-Token")
        self.end_headers()

    def current_token(self):
        header = self.headers.get("Authorization") or ""
        if header.lower().startswith("bearer "):
            return header[7:].strip()
        return (self.headers.get("X-Auth-Token") or "").strip()

    def wants_html(self):
        accept = (self.headers.get("Accept") or "").lower()
        if "application/json" in accept:
            return False
        return "text/html" in accept

    def reject_unauth(self):
        if self.wants_html():
            self.send_response(302)
            self.send_header("Location", "/login.html")
            self.end_headers()
            return
        self._send_json({"error": "unauthorized"}, 401)

    def require_auth(self, admin=False):
        session = resolve_session(self.current_token())
        if not session:
            self.reject_unauth()
            return None
        if admin and session.get("role") != "admin":
            if self.wants_html():
                self.send_response(302)
                self.send_header("Location", "/login.html")
                self.end_headers()
                return None
            self._send_json({"error": "forbidden"}, 403)
            return None
        self.session = session
        return session

    def guard_api(self):
        path = urlparse(self.path).path
        if not path.startswith("/api/"):
            return True
        norm = path.rstrip("/") or "/"
        method = self.command
        if method == "GET" and norm == "/api/locales":
            return True
        if method == "POST" and norm == "/api/login":
            return True
        admin = True
        if method == "GET" and (norm in ("/api/me", "/api/user-prefs") or norm.startswith("/api/devices")):
            admin = False
        if method == "PUT" and (norm in ("/api/user-prefs", "/api/devices/order") or norm.startswith("/api/devices/")):
            admin = False
        if method == "POST" and norm == "/api/logout":
            admin = False
        return bool(self.require_auth(admin=admin))

    def do_GET(self):
        path = urlparse(self.path).path
        if path in ("/", "/index.html"):
            self.send_response(302)
            self.send_header("Location", "/login.html")
            self.end_headers()
            return
        if not self.guard_api():
            return
        if path in ("/api/locales", "/api/locales/"):
            self._send_json({"locales": list_locales()})
            return
        if path in ("/api/me", "/api/me/"):
            session = getattr(self, "session", None) or resolve_session(self.current_token())
            self._send_json({"user": public_user(session or {}), "expires_at": (session or {}).get("expires_at")})
            return
        if path in ("/api/user-prefs", "/api/user-prefs/"):
            session = getattr(self, "session", None) or {}
            self._send_json({"prefs": user_prefs(session.get("username"), request_prefs_profile(self))})
            return
        if path in ("/api/system-config", "/api/system-config/"):
            self._send_json(public_system_config())
            return
        if path.rstrip("/") in ("/api/data-summary",):
            self._send_json(data_summary())
            return
        if path in ("/api/mail", "/api/mail/"):
            threading.Thread(target=process_mail_queue, daemon=True).start()
            self._send_json({"mails": list_mails()})
            return
        if path.startswith("/api/mail/"):
            mail_id = unquote(path[len("/api/mail/"):].rstrip("/"))
            item = load_mail(mail_id)
            if not item:
                self._send_json({"error": "mail not found"}, 404)
                return
            self._send_json({"mail": item})
            return
        if path in ("/api/devices", "/api/devices/"):
            try:
                devices = maybe_collect() or []
            except Exception as exc:
                print("devices api failed: %s" % exc, flush=True)
                devices = load_devices()
            username = (getattr(self, "session", None) or {}).get("username")
            viewed = overlay_user_devices(devices, username, request_prefs_profile(self))
            self._send_json({"devices": [public_device(item) for item in viewed], "server_time": now_ms(), "groups": merge_group_meta(devices), "backends": merge_backend_meta(devices), "backend_status": backend_status_payload()})
            return
        if path.startswith("/api/devices/"):
            parsed = urlparse(self.path)
            query = parse_qs(parsed.query)
            raw = unquote(parsed.path[len("/api/devices/"):]).rstrip("/")
            if raw.endswith("/smart"):
                device_id = raw[: -len("/smart")]
                devices = load_devices()
                device = next((item for item in devices if item.get("id") == device_id), None)
                if not device:
                    self._send_json({"error": "device not found", "id": device_id}, 404)
                    return
                smart = device.get("smart") if isinstance(device.get("smart"), list) else []
                self._send_json({"device_id": device_id, "smart": [{"id": item.get("id"), "name": item.get("name") or ""} for item in smart if isinstance(item, dict)]})
                return
            if raw.endswith("/history"):
                device_id = raw[: -len("/history")]
                metric_id = (query.get("metric") or [""])[0]
                start_ts = query_int(query.get("start"), "start", 0, 10 ** 15, 0)
                end_ts = query_int(query.get("end"), "end", 0, 10 ** 15, 0)
                limit = query_int(query.get("limit"), "limit", 1, 5000, 200)
                payload = query_metric(device_id, metric_id, start_ts, end_ts, limit)
                self._send_json({"device_id": device_id, "metric": metric_id, **payload})
                return
            device_id = raw
            if not device_id:
                devices = maybe_collect() or []
                username = (getattr(self, "session", None) or {}).get("username")
                viewed = overlay_user_devices(devices, username, request_prefs_profile(self))
                self._send_json({"devices": [public_device(item) for item in viewed], "server_time": now_ms(), "groups": merge_group_meta(devices), "backends": merge_backend_meta(devices), "backend_status": backend_status_payload()})
                return
            try:
                devices = maybe_collect() or []
            except Exception as exc:
                print("device api failed: %s" % exc, flush=True)
                devices = load_devices()
            device = next((item for item in devices if item.get("id") == device_id), None)
            if not device:
                self._send_json({"error": "device not found", "id": device_id}, 404)
                return
            duration_key = (query.get("duration") or ["month"])[0] or "month"
            payload = dict(device)
            try:
                attach_history(payload, now_ms(), duration_key)
            except Exception as exc:
                print("metrics read failed: %s" % exc, flush=True)
            payload = apply_device_thresholds(payload, load_config())
            username = (getattr(self, "session", None) or {}).get("username")
            payload = overlay_user_device(payload, user_prefs(username, request_prefs_profile(self)))
            self._send_json({"device": payload, "groups": merge_group_meta(devices), "backends": merge_backend_meta(devices)})
            return
        if path in ("/dashboard", "/dashboard/"):
            self.path = "/dashboard.html"
        if path.startswith("/api/"):
            self._send_json({"error": "not found"}, 404)
            return
        super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        if path in ("/login.html", "/login", "/login/"):
            path = "/api/login"
        if path not in ("/api/login", "/api/login/") and not self.guard_api():
            return
        if path in ("/api/login", "/api/login/"):
            data = json_body(self)
            username = data.get("username")
            password = data.get("password")
            user = find_user(username) if isinstance(username, str) else None
            if not user or not isinstance(password, str) or not constant_time_equal(user.get("password"), password):
                print("login failed user=%s" % safe_text(username), flush=True)
                self._send_json({"error": "Invalid credentials"}, 401)
                return
            session = create_session(user)
            print("login ok user=%s role=%s" % (user["username"], user["role"]), flush=True)
            self._send_json({"token": session["token"], "expires_at": session["expires_at"], "user": public_user(user)})
            return
        if path in ("/api/logout", "/api/logout/"):
            revoke_token(self.current_token())
            self._send_json({"ok": True})
            return
        if path in ("/api/mail", "/api/mail/"):
            self._send_json({"mail": enqueue_mail(json_body(self))}, 201)
            return
        if path.rstrip("/") in ("/api/collect/stop",):
            status = stop_collect()
            self._send_json({"ok": True, "collector_status": status})
            return
        if path.rstrip("/") in ("/api/collect",):
            status = start_collect(force=True)
            self._send_json({"ok": True, "collector_status": status})
            return
        if path.startswith("/api/devices/") and path.rstrip("/").endswith("/clear-history"):
            device_id = unquote(path[len("/api/devices/"):])
            if device_id.endswith("/clear-history"):
                device_id = device_id[: -len("/clear-history")].rstrip("/")
            devices = load_devices()
            device = next((item for item in devices if item.get("id") == device_id), None)
            if not device:
                self._send_json({"error": "device not found", "id": device_id}, 404)
                return
            deadline = time.time() + 30
            while COLLECTOR_STATE.get("busy") and time.time() < deadline:
                time.sleep(0.2)
            try:
                delete_device_metrics(device_id)
            except Exception as exc:
                print("clear history failed: %s" % exc, flush=True)
            if device.get("online"):
                try:
                    maybe_collect(force=True)
                except Exception as exc:
                    print("collect after clear failed: %s" % exc, flush=True)
            devices = load_devices()
            device = next((item for item in devices if item.get("id") == device_id), None)
            session = getattr(self, "session", None) or {}
            viewed = overlay_user_device(device or {}, user_prefs(session.get("username"), request_prefs_profile(self)))
            self._send_json({"ok": True, "device": public_device(viewed), "summary": data_summary()})
            return
        self._send_json({"error": "not found"}, 404)

    def do_DELETE(self):
        if not self.guard_api():
            return
        path = urlparse(self.path).path
        if path in ("/api/mail", "/api/mail/"):
            payload = json_body(self)
            ids = payload.get("ids")
            if not isinstance(ids, list):
                self._send_json({"error": "ids must be a list"}, 400)
                return
            removed = delete_mails(ids)
            self._send_json({"removed": removed, "mails": list_mails()})
            return
        if path.startswith("/api/devices/"):
            device_id = unquote(path[len("/api/devices/"):]).rstrip("/")
            with STATE_LOCK:
                devices = load_json(DATA, [])
                device = next((item for item in devices if isinstance(item, dict) and item.get("id") == device_id), None)
            if not device:
                self._send_json({"error": "device not found", "id": device_id}, 404)
                return
            purge_device(device_id)
            self._send_json({"ok": True, "id": device_id, "summary": data_summary()})
            return
        self._send_json({"error": "not found"}, 404)

    def do_PUT(self):
        if not self.guard_api():
            return
        path = urlparse(self.path).path
        if path in ("/api/user-prefs", "/api/user-prefs/"):
            session = getattr(self, "session", None) or {}
            prefs = save_user_prefs(session.get("username"), json_body(self), request_prefs_profile(self))
            self._send_json({"prefs": prefs})
            return
        if path in ("/api/groups", "/api/groups/"):
            payload = json_body(self)
            key = payload.get("key")
            if not isinstance(key, str) or not key.strip():
                self._send_json({"error": "invalid group key"}, 400)
                return
            key = key.strip()
            with STATE_LOCK:
                config = load_config()
                groups = safe_dict(config.get("groups"))
                current = dict(groups.get(key)) if isinstance(groups.get(key), dict) else {"custom_name": "", "note": ""}
                if payload.get("reset_name"):
                    current["custom_name"] = ""
                elif "custom_name" in payload:
                    current["custom_name"] = safe_text(payload.get("custom_name"), "")
                elif "name" in payload:
                    current["custom_name"] = safe_text(payload.get("name"), "")
                if "note" in payload:
                    current["note"] = safe_text(payload.get("note"), "")
                groups[key] = current
                config["groups"] = groups
                save_config(config)
            merged = merge_group_meta()
            self._send_json({"groups": merged, "group": merged.get(key) or current})
            return
        if path in ("/api/backends", "/api/backends/"):
            payload = json_body(self)
            key = str(payload.get("key") or "").strip()
            with STATE_LOCK:
                config = load_config()
                backends = [dict(item) for item in (config.get("backends") or []) if isinstance(item, dict)]
                found = False
                for item in backends:
                    if str(item.get("id") or "") != key:
                        continue
                    found = True
                    if key == LOCAL_BACKEND_ID:
                        self._send_json({"error": "built-in collector cannot be changed", "key": key}, 400)
                        return
                    if "custom_name" in payload:
                        item["name"] = safe_text(payload.get("custom_name"), "")
                    elif "name" in payload:
                        item["name"] = safe_text(payload.get("name"), "")
                if not found:
                    self._send_json({"error": "backend not found", "key": key}, 404)
                    return
                config["backends"] = backends
                save_config(config)
            self._send_json({"backends": merge_backend_meta(), "backend_status": backend_status_payload()})
            return
        if path in ("/api/system-config", "/api/system-config/"):
            payload = json_body(self)
            payload.pop("collector_status", None)
            payload.pop("backend_status", None)
            incoming_collector = safe_dict(payload.get("collector"))
            if "interval_seconds" in incoming_collector and not strict_positive_int(incoming_collector.get("interval_seconds"), 2592000):
                self._send_json({"error": "interval_seconds must be a positive integer"}, 400)
                return
            if safe_text(incoming_collector.get("schedule_mode"), "interval").strip().lower() == "cron" and not cron_expression_valid(incoming_collector.get("cron_expression")):
                self._send_json({"error": "invalid cron expression"}, 400)
                return
            with STATE_LOCK:
                old_config = load_config()
                save_config(payload)
                new_config = load_config()
            keep = self.current_token() if getattr(self, "session", {}).get("role") == "admin" else None
            sync_sessions_after_config(old_config, new_config, keep_token=keep)
            try:
                prune_retention(new_config.get("retention"), now_ms())
            except Exception as exc:
                print("retention prune failed: %s" % exc, flush=True)
            self._send_json(public_system_config())
            return
        if path in ("/api/devices/order", "/api/devices/order/"):
            payload = json_body(self)
            ids = payload.get("ids")
            if not isinstance(ids, list):
                self._send_json({"error": "ids must be a list"}, 400)
                return
            ordered_ids = [item for item in ids if isinstance(item, str) and item]
            session = getattr(self, "session", None) or {}
            profile = request_prefs_profile(self)
            prefs = save_user_prefs(session.get("username"), {"custom_order": ordered_ids}, profile)
            devices = overlay_user_devices(load_devices(), session.get("username"), profile)
            self._send_json({"devices": [public_device(item) for item in devices], "prefs": prefs})
            return
        if path.rstrip("/") in ("/api/thresholds",):
            payload = json_body(self)
            device_id = payload.get("device_id")
            attr_id = str(payload.get("attr_id") or "")
            if not isinstance(device_id, str) or not device_id:
                self._send_json({"error": "device_id is required"}, 400)
                return
            spec = None
            if attr_id:
                spec = {
                    "mode": safe_text(payload.get("mode"), "disabled") or "disabled",
                    "op": safe_text(payload.get("op"), "gte") or "gte",
                    "warn": payload.get("warn"),
                    "fail": payload.get("fail"),
                    "critical": bool(payload.get("critical")),
                }
                if spec["mode"] == "custom":
                    error = validate_custom_spec(spec)
                    if error:
                        self._send_json({"error": error}, 400)
                        return
            elif "ignore_smart_overall" not in payload:
                self._send_json({"error": "attr_id is required"}, 400)
                return
            with STATE_LOCK:
                config = load_config()
                thresholds = safe_dict(config.get("thresholds"))
                thresholds.setdefault("devices", {})
                thresholds.setdefault("models", {})
                devices_map = safe_dict(thresholds.get("devices"))
                models_map = safe_dict(thresholds.get("models"))
                if spec is not None:
                    if not isinstance(devices_map.get(device_id), dict):
                        devices_map[device_id] = {}
                    devices_map[device_id][attr_id] = spec
                    if payload.get("apply_model"):
                        model = payload.get("model") if isinstance(payload.get("model"), str) else ""
                        if not model:
                            model = next((item.get("model") for item in load_devices() if item.get("id") == device_id), "")
                        if model:
                            if not isinstance(models_map.get(model), dict):
                                models_map[model] = {}
                            models_map[model][attr_id] = spec
                            for item in load_devices():
                                if item.get("model") == model:
                                    target_id = safe_text(item.get("id"))
                                    if not target_id:
                                        continue
                                    if not isinstance(devices_map.get(target_id), dict):
                                        devices_map[target_id] = {}
                                    devices_map[target_id][attr_id] = spec
                if "ignore_smart_overall" in payload:
                    overall = thresholds.get("overall")
                    if not isinstance(overall, dict):
                        overall = {"devices": {}}
                    overall_for_devices = overall.get("devices")
                    overall_devices = overall_for_devices if isinstance(overall_for_devices, dict) else {}
                    overall_devices[device_id] = {"disabled": bool(payload.get("ignore_smart_overall"))}
                    overall["devices"] = overall_devices
                    thresholds["overall"] = overall
                thresholds["devices"] = devices_map
                thresholds["models"] = models_map
                config["thresholds"] = thresholds
                save_config(config)
                devices = []
                for item in load_compatible_devices(load_json(DATA, [])):
                    refresh_temperature(item)
                    devices.append(apply_device_thresholds(item, config))
                save_devices(devices)
            device = next((item for item in devices if item.get("id") == device_id), None)
            self._send_json({"device": device, "thresholds": thresholds})
            return
        if path.startswith("/api/devices/"):
            device_id = unquote(path[len("/api/devices/"):])
            payload = json_body(self)
            session = getattr(self, "session", None) or {}
            role = session.get("role")
            with STATE_LOCK:
                devices = load_compatible_devices(load_json(DATA, []))
                device = next((item for item in devices if item.get("id") == device_id), None)
                if not device:
                    self._send_json({"error": "device not found", "id": device_id}, 404)
                    return
                if role != "admin" and any(key in payload for key in ("name", "note", "order", "archived")):
                    self._send_json({"error": "forbidden"}, 403)
                    return
                changed = False
                if role == "admin":
                    for key in ("name", "note"):
                        if key in payload:
                            device[key] = safe_text(payload[key], "")
                            changed = True
                    if payload.get("archived"):
                        if device.get("online"):
                            self._send_json({"error": "online"}, 400)
                            return
                        device["archived"] = True
                        changed = True
                if changed:
                    save_devices(devices)
            if "hidden" in payload:
                set_device_hidden(session.get("username"), device_id, bool(payload.get("hidden")), request_prefs_profile(self))
            if "display" in payload:
                display = payload.get("display")
                if not isinstance(display, dict):
                    self._send_json({"error": "display must be an object"}, 400)
                    return
                with USER_PREFS_LOCK:
                    prefs = user_prefs(session.get("username"), request_prefs_profile(self))
                    devices_map = dict((prefs.get("display") or {}).get("devices") or {})
                    models_map = dict((prefs.get("display") or {}).get("models") or {})
                    devices_map[device_id] = display
                    if payload.get("apply_display_model"):
                        model = device.get("model")
                        if model:
                            models_map[model] = display
                            for item in devices:
                                if item.get("model") == model:
                                    devices_map[item.get("id")] = display
                    save_user_prefs(session.get("username"), {"display": {"devices": devices_map, "models": models_map}}, request_prefs_profile(self))
            viewed = overlay_user_device(apply_device_thresholds(device, load_config()), user_prefs(session.get("username"), request_prefs_profile(self)))
            self._send_json({"device": viewed})
            return
        self._send_json({"error": "not found"}, 404)

    def _send_json(self, data, status=200):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, format, *args):
        sys.stderr.write("%s - %s\n" % (self.log_date_time_string(), format % args))

    def handle(self):
        try:
            super().handle()
        except ApiError as exc:
            try:
                self._send_json({"error": str(exc)}, exc.status)
            except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError, TimeoutError):
                pass
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError, TimeoutError):
            pass

    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError, TimeoutError):
            pass


if __name__ == "__main__":
    if not CONFIG.exists():
        save_config(default_config())
    if not DATA.exists():
        save_devices([])
    MAIL_DIR.mkdir(parents=True, exist_ok=True)
    threading.Thread(target=process_mail_queue, daemon=True).start()
    threading.Thread(target=startup_collect, daemon=True).start()
    threading.Thread(target=collector_loop, daemon=True).start()
    host = "0.0.0.0"  # nosec B104
    port = 3000
    try:
        server = ThreadingHTTPServer((host, port), Handler)
    except OSError as exc:
        print("Port 3000 is already in use.")
        print("Close the other Scruhuge window, then run this script again.")
        raise SystemExit(1) from exc
    print("Scruhuge listening on http://0.0.0.0:3000", flush=True)
    print("Open http://<host>:3000  Close this process to stop.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
