#!/usr/bin/env python3
import math
import sqlite3
import threading
from bisect import bisect_right
from datetime import datetime, timedelta, timezone
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parent.parent
ROOT = APP_ROOT.parent if APP_ROOT.name == "code" and ((APP_ROOT.parent / "notes").is_dir() or (APP_ROOT.parent / ".git").exists()) else APP_ROOT
DB_PATH = ROOT / "config" / "metrics.db"
LOCK = threading.Lock()

DURATION_MS = {
    "week": 7 * 24 * 3600 * 1000,
    "month": 30 * 24 * 3600 * 1000,
    "year": 365 * 24 * 3600 * 1000,
}
HISTORY_POINTS = {"week": 7, "month": 30, "year": 12}
DAY_MS = 24 * 3600 * 1000
LOCAL_TZ = timezone(timedelta(hours=8))
MAX_POINTS = 80
MAX_HISTORY = 5000
DEFAULT_ROW_BYTES = 96

_CONN = None


def numeric_value(raw):
    if raw in (None, ""):
        return None
    if isinstance(raw, bool):
        return float(int(raw))
    if isinstance(raw, (int, float)):
        number = float(raw)
        return number if math.isfinite(number) else None
    text = str(raw).strip().replace(",", "")
    for token in text.replace("/", " ").split():
        token = token.rstrip("CFcf%hH")
        try:
            number = float(token)
            if math.isfinite(number):
                return number
        except ValueError:
            continue
    try:
        number = float(text.split()[0])
        return number if math.isfinite(number) else None
    except (TypeError, ValueError):
        return None


def connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS samples (
            device_id TEXT NOT NULL,
            metric_id TEXT NOT NULL,
            ts INTEGER NOT NULL,
            value REAL NOT NULL,
            PRIMARY KEY (device_id, metric_id, ts)
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_samples_lookup ON samples(device_id, metric_id, ts)")
    conn.commit()
    return conn


def db():
    global _CONN
    if _CONN is None:
        _CONN = connect()
    return _CONN


def downsample(points, limit=MAX_POINTS):
    limit = _clamp_int(limit, 0, 1000000, MAX_POINTS)
    if limit <= 0 or not points:
        return []
    if len(points) <= limit:
        return points
    if limit == 1:
        return [points[-1]]
    if limit <= 2:
        return [points[0], points[-1]]
    step = (len(points) - 1) / (limit - 1)
    out = []
    seen = set()
    for i in range(limit):
        idx = min(len(points) - 1, round(i * step))
        point = points[idx]
        key = point["t"]
        if key in seen:
            continue
        seen.add(key)
        out.append(point)
    if out and out[-1]["t"] != points[-1]["t"]:
        out.append(points[-1])
    return out


def _bool(value, default=False):
    if value in (True, False):
        return value
    if value in (1, "1", "true", "True", "on", "yes"):
        return True
    if value in (0, "0", "false", "False", "off", "no", None, ""):
        return False
    return default


def _clamp_int(value, minimum, maximum, fallback):
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        return fallback
    return max(minimum, min(maximum, number))


def normalize_retention(raw):
    data = raw if isinstance(raw, dict) else {}
    return {
        "enable_duration": _bool(data.get("enable_duration"), False),
        "duration_days": _clamp_int(data.get("duration_days"), 1, 36500, 400),
        "enable_samples_device": _bool(data.get("enable_samples_device"), False),
        "max_samples_device": _clamp_int(data.get("max_samples_device"), 1, 10000000, 100000),
        "enable_samples_total": _bool(data.get("enable_samples_total"), False),
        "max_samples_total": _clamp_int(data.get("max_samples_total"), 1, 100000000, 1000000),
        "enable_size_device": _bool(data.get("enable_size_device"), False),
        "max_mb_device": _clamp_int(data.get("max_mb_device"), 1, 1000000, 256),
        "enable_size_total": _bool(data.get("enable_size_total"), False),
        "max_mb_total": _clamp_int(data.get("max_mb_total"), 1, 1000000, 1024),
    }


def _retention_enabled(spec):
    return any((
        spec.get("enable_duration"),
        spec.get("enable_samples_device"),
        spec.get("enable_samples_total"),
        spec.get("enable_size_device"),
        spec.get("enable_size_total"),
    ))


def _delete_oldest_rows(conn, extra, device_id=None):
    extra = int(extra or 0)
    if extra <= 0:
        return 0
    if device_id:
        cur = conn.execute(
            """
            DELETE FROM samples WHERE rowid IN (
                SELECT rowid FROM samples WHERE device_id=? ORDER BY ts ASC, metric_id ASC LIMIT ?
            )
            """,
            (device_id, extra),
        )
    else:
        cur = conn.execute(
            """
            DELETE FROM samples WHERE rowid IN (
                SELECT rowid FROM samples ORDER BY ts ASC, device_id ASC, metric_id ASC LIMIT ?
            )
            """,
            (extra,),
        )
    return cur.rowcount or 0


def _delete_oldest_events(conn, extra, device_id=None):
    extra = int(extra or 0)
    if extra <= 0:
        return 0
    if device_id:
        stamps = [
            row[0]
            for row in conn.execute(
                "SELECT DISTINCT ts FROM samples WHERE device_id=? ORDER BY ts ASC LIMIT ?",
                (device_id, extra),
            ).fetchall()
        ]
        for ts in stamps:
            conn.execute("DELETE FROM samples WHERE device_id=? AND ts=?", (device_id, ts))
        return len(stamps)
    pairs = conn.execute(
        """
        SELECT device_id, ts FROM samples
        GROUP BY device_id, ts
        ORDER BY ts ASC, device_id ASC
        LIMIT ?
        """,
        (extra,),
    ).fetchall()
    for row_device_id, ts in pairs:
        conn.execute("DELETE FROM samples WHERE device_id=? AND ts=?", (row_device_id, ts))
    return len(pairs)


def _file_size():
    return DB_PATH.stat().st_size if DB_PATH.exists() else 0


def _row_bytes(conn):
    total = conn.execute("SELECT COUNT(*) FROM samples").fetchone()[0] or 0
    size = _file_size()
    if total <= 0:
        return DEFAULT_ROW_BYTES, 0, size
    return max(DEFAULT_ROW_BYTES, int(size / total)), int(total), size


def prune_retention(retention=None, now_ts=None):
    spec = normalize_retention(retention)
    if not _retention_enabled(spec):
        return 0
    now_ts = int(now_ts or 0)
    deleted = 0
    vacuum = False
    with LOCK:
        conn = db()
        if spec["enable_duration"] and now_ts > 0:
            cutoff = now_ts - spec["duration_days"] * 24 * 3600 * 1000
            deleted += conn.execute("DELETE FROM samples WHERE ts < ?", (cutoff,)).rowcount or 0
        if spec["enable_samples_device"]:
            limit = spec["max_samples_device"]
            devices = [row[0] for row in conn.execute("SELECT DISTINCT device_id FROM samples").fetchall()]
            for device_id in devices:
                count = conn.execute("SELECT COUNT(DISTINCT ts) FROM samples WHERE device_id=?", (device_id,)).fetchone()[0]
                extra = _delete_oldest_events(conn, count - limit, device_id)
                deleted += extra
        if spec["enable_samples_total"]:
            total = conn.execute("SELECT COUNT(*) FROM (SELECT DISTINCT device_id, ts FROM samples)").fetchone()[0] or 0
            extra = _delete_oldest_events(conn, total - spec["max_samples_total"])
            deleted += extra
        row_bytes = total = size = 0
        if spec["enable_size_device"] or spec["enable_size_total"]:
            row_bytes, total, size = _row_bytes(conn)
        if spec["enable_size_device"]:
            max_bytes = spec["max_mb_device"] * 1024 * 1024
            keep = max(1, max_bytes // max(row_bytes, 1))
            devices = [row[0] for row in conn.execute("SELECT DISTINCT device_id FROM samples").fetchall()]
            for device_id in devices:
                count = conn.execute("SELECT COUNT(*) FROM samples WHERE device_id=?", (device_id,)).fetchone()[0]
                extra = _delete_oldest_rows(conn, count - keep, device_id)
                if extra:
                    deleted += extra
                    vacuum = True
        if spec["enable_size_total"]:
            row_bytes, total, size = _row_bytes(conn)
            max_bytes = spec["max_mb_total"] * 1024 * 1024
            keep = max(1, max_bytes // max(row_bytes, 1))
            extra = _delete_oldest_rows(conn, total - keep)
            if extra:
                deleted += extra
                vacuum = True
            elif size > max_bytes:
                vacuum = True
        conn.commit()
        if vacuum:
            conn.execute("VACUUM")
            conn.commit()
    return int(deleted or 0)


def record_devices(devices, ts, retention=None):
    rows = []
    for device in devices if isinstance(devices, list) else []:
        if not isinstance(device, dict):
            continue
        if not device.get("online"):
            continue
        device_id = device.get("id")
        if not device_id:
            continue
        temp = numeric_value(device.get("temperature"))
        if temp is not None:
            rows.append((device_id, "temp", ts, temp))
        poh = numeric_value(device.get("power_on_hrs"))
        if poh is not None:
            rows.append((device_id, "power_on_hrs", ts, poh))
        smart = device.get("smart")
        for attr in smart if isinstance(smart, list) else []:
            if not isinstance(attr, dict):
                continue
            metric_id = str(attr.get("id") or "")
            if not metric_id:
                continue
            value = numeric_value(attr.get("raw"))
            if value is None:
                value = numeric_value(attr.get("transformed"))
            if value is None:
                continue
            rows.append((device_id, metric_id, ts, value))
    if rows:
        with LOCK:
            conn = db()
            conn.executemany(
                "INSERT OR REPLACE INTO samples(device_id, metric_id, ts, value) VALUES (?, ?, ?, ?)",
                rows,
            )
            conn.commit()
    prune_retention(retention, ts)
    return len(rows)


def load_metrics(device_id, start_ts):
    with LOCK:
        conn = db()
        rows = conn.execute(
            "SELECT metric_id, ts, value FROM samples WHERE device_id=? AND ts>=? ORDER BY ts ASC",
            (device_id, start_ts),
        ).fetchall()
    by_metric: dict = {}
    for metric_id, ts, value in rows:
        by_metric.setdefault(metric_id, []).append({"t": int(ts), "v": float(value)})
    for metric_id, points in list(by_metric.items()):
        by_metric[metric_id] = downsample(points)
    return by_metric


def history_bounds(now_ts, duration):
    key = duration if duration in HISTORY_POINTS else "month"
    try:
        now_ms = int(now_ts)
    except (TypeError, ValueError, OverflowError):
        now_ms = 0
    now_local = datetime.fromtimestamp(now_ms / 1000, LOCAL_TZ)
    if key in ("week", "month"):
        today = now_local.date()
        count = HISTORY_POINTS[key]
        bounds = []
        for offset in range(count - 1, -1, -1):
            day = today - timedelta(days=offset)
            start = datetime(day.year, day.month, day.day, tzinfo=LOCAL_TZ)
            start_ms = int(start.timestamp() * 1000)
            bounds.append((start_ms, start_ms + DAY_MS))
        return bounds
    month_index = now_local.year * 12 + (now_local.month - 1)
    bounds = []
    for offset in range(HISTORY_POINTS[key] - 1, -1, -1):
        index = month_index - offset
        year, month_zero = divmod(index, 12)
        start = datetime(year, month_zero + 1, 1, tzinfo=LOCAL_TZ)
        next_index = index + 1
        next_year, next_month_zero = divmod(next_index, 12)
        end = datetime(next_year, next_month_zero + 1, 1, tzinfo=LOCAL_TZ)
        bounds.append((int(start.timestamp() * 1000), int(end.timestamp() * 1000)))
    return bounds


def _load_metric_rows(device_id, start_ts, end_ts):
    with LOCK:
        conn = db()
        rows = conn.execute(
            "SELECT metric_id, ts, value FROM samples WHERE device_id=? AND ts>=? AND ts<? ORDER BY ts ASC",
            (device_id, int(start_ts), int(end_ts)),
        ).fetchall()
    by_metric: dict = {}
    for metric_id, ts, value in rows:
        number = float(value)
        if not math.isfinite(number):
            continue
        by_metric.setdefault(metric_id, []).append({"t": int(ts), "v": number})
    return by_metric


def fixed_history(device_id, now_ts, duration="month"):
    """Return one fixed-length history series per metric.

    Week and month use final 7/30 local days; year uses final 12 natural
    months. Buckets with samples are averaged, missing buckets are linearly
    interpolated between neighbors (or held flat at the nearest edge value).
    """
    bounds = history_bounds(now_ts, duration)
    if not bounds:
        return {}
    starts = [item[0] for item in bounds]
    rows = _load_metric_rows(device_id, bounds[0][0], bounds[-1][1])
    result: dict = {}
    for metric_id, points in rows.items():
        sums = [0.0 for _ in bounds]
        counts = [0 for _ in bounds]
        for point in points:
            index = bisect_right(starts, point["t"]) - 1
            if index < 0 or index >= len(bounds) or point["t"] >= bounds[index][1]:
                continue
            sums[index] += point["v"]
            counts[index] += 1
        known = {index: sums[index] / counts[index] for index in range(len(bounds)) if counts[index]}
        if not known:
            continue
        known_indices = sorted(known)
        series = []
        for index, (start_ms, _end_ms) in enumerate(bounds):
            if index in known:
                series.append({"t": start_ms, "v": known[index], "interpolated": False})
                continue
            left = max((item for item in known_indices if item < index), default=None)
            right = min((item for item in known_indices if item > index), default=None)
            if left is not None and right is not None:
                ratio = (index - left) / (right - left)
                value = known[left] + (known[right] - known[left]) * ratio
            elif left is not None:
                value = known[left]
            else:
                value = known[right]
            series.append({"t": start_ms, "v": float(value), "interpolated": True})
        result[metric_id] = series
    return result


def attach_history(device, now_ts, duration="month"):
    if not isinstance(device, dict) or not device:
        return device
    if not isinstance(duration, str):
        duration = "month"
    metrics = fixed_history(device.get("id"), now_ts, duration)
    device["temp_history"] = metrics.get("temp") or []
    smart = device.get("smart")
    for attr in smart if isinstance(smart, list) else []:
        if not isinstance(attr, dict):
            continue
        attr["history"] = metrics.get(str(attr.get("id"))) or []
    return device


def query_metric(device_id, metric_id, start_ts=0, end_ts=None, limit=200):
    end_ts = int(end_ts or 0) or 2 ** 62
    try:
        limit = int(limit)
    except (TypeError, ValueError):
        limit = 200
    limit = max(1, min(limit, MAX_HISTORY))
    with LOCK:
        conn = db()
        total = conn.execute(
            "SELECT COUNT(*) FROM samples WHERE device_id=? AND metric_id=? AND ts>=? AND ts<=?",
            (device_id, metric_id, int(start_ts or 0), end_ts),
        ).fetchone()[0]
        rows = conn.execute(
            "SELECT ts, value FROM samples WHERE device_id=? AND metric_id=? AND ts>=? AND ts<=? ORDER BY ts DESC LIMIT ?",
            (device_id, metric_id, int(start_ts or 0), end_ts, limit),
        ).fetchall()
    points = [{"t": int(ts), "v": float(value)} for ts, value in reversed(rows)]
    return {"points": points, "returned": len(points), "total": int(total), "limit": limit}


def delete_device_metrics(device_id):
    device_id = str(device_id or "")
    if not device_id:
        return 0
    with LOCK:
        conn = db()
        cur = conn.execute("DELETE FROM samples WHERE device_id=?", (device_id,))
        conn.commit()
        return cur.rowcount


def db_stats():
    size = _file_size()
    with LOCK:
        conn = db()
        rows = conn.execute("SELECT COUNT(*) FROM samples").fetchone()[0]
        samples = conn.execute("SELECT COUNT(*) FROM (SELECT DISTINCT device_id, ts FROM samples)").fetchone()[0]
        devices = conn.execute("SELECT COUNT(DISTINCT device_id) FROM samples").fetchone()[0]
    return {
        "path": str(DB_PATH),
        "bytes": int(size),
        "samples": int(samples),
        "metric_rows": int(rows),
        "metric_devices": int(devices),
    }


def device_metric_stats():
    size = _file_size()
    with LOCK:
        conn = db()
        rows = conn.execute("SELECT device_id, COUNT(*), COUNT(DISTINCT ts) FROM samples GROUP BY device_id").fetchall()
        total = conn.execute("SELECT COUNT(*) FROM samples").fetchone()[0] or 0
    row_bytes = (size / total) if total else 0
    out = {}
    for device_id, row_count, sample_count in rows:
        out[str(device_id)] = {
            "samples": int(sample_count),
            "metric_rows": int(row_count),
            "bytes": round(row_bytes * row_count) if total else 0,
        }
    return out
