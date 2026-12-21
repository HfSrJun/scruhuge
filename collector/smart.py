#!/usr/bin/env python3
import json
import math
import os
import re
import shutil
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path


CRITICAL_ATA = {5, 10, 184, 187, 188, 196, 197, 198, 201}
WARNING_ATA = {1, 7, 197, 198, 199}
HOST_ROOT = Path(os.environ.get("SCRUHUGE_HOST_ROOT", "/host"))
SMART_DEVICE_WORKERS = 6


def run_cmd(args, timeout=40, cancel_event=None):
    if cancel_event is None:
        try:
            result = subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=False)
        except (FileNotFoundError, subprocess.TimeoutExpired, OSError) as exc:
            return "", 127, str(exc)
        output = result.stdout or result.stderr or ""
        return output, result.returncode, ""
    try:
        process = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    except (FileNotFoundError, OSError) as exc:
        return "", 127, str(exc)
    deadline = time.monotonic() + timeout
    try:
        while True:
            if cancel_event.is_set():
                process.terminate()
                try:
                    stdout, stderr = process.communicate(timeout=1)
                except subprocess.TimeoutExpired:
                    process.kill()
                    stdout, stderr = process.communicate()
                return stdout or stderr or "", 130, "cancelled"
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                process.kill()
                stdout, stderr = process.communicate()
                return stdout or stderr or "", 127, "timed out"
            try:
                stdout, stderr = process.communicate(timeout=min(0.1, remaining))
                return stdout or stderr or "", process.returncode, ""
            except subprocess.TimeoutExpired:
                continue
    except OSError as exc:
        process.kill()
        process.communicate()
        return "", 127, str(exc)


def run_host_cmd(args, timeout=40):
    attempts = []
    if args:
        if HOST_ROOT.exists():
            attempts.append(["chroot", str(HOST_ROOT), *args])
            attempts.append(["chroot", str(HOST_ROOT), "/usr/sbin/" + args[0], *args[1:]])
            attempts.append(["chroot", str(HOST_ROOT), "/sbin/" + args[0], *args[1:]])
        attempts.append(list(args))
        binary = args[0]
        if not os.path.isabs(binary):
            for prefix in ("/usr/sbin", "/sbin", "/usr/bin", "/bin"):
                attempts.append([f"{prefix}/{binary}", *args[1:]])
        attempts.append(["nsenter", "-t", "1", "-m", "-u", "-i", "-n", "-p", "--", *args])
        host_proc = HOST_ROOT / "proc" / "1" / "ns" / "mnt"
        if host_proc.exists():
            attempts.append(["nsenter", f"--mount={host_proc}", "--", *args])
            attempts.append(["nsenter", f"--mount={host_proc}", "--", f"/usr/sbin/{args[0]}", *args[1:]])
    seen = set()
    last_out, last_code = "", 127
    for cmd in attempts:
        key = tuple(cmd)
        if key in seen:
            continue
        seen.add(key)
        stdout, code, err = run_cmd(cmd, timeout=timeout)
        last_out, last_code = stdout, code
        if code == 0 and stdout.strip():
            print("cmd ok: %s" % " ".join(cmd), flush=True)
            return stdout, code
        print("cmd fail(%s): %s %s" % (code, " ".join(cmd), (err or stdout.strip().splitlines()[-1] if stdout.strip() else err)), flush=True)
    return last_out, last_code


def smartctl_bin():
    return shutil.which("smartctl") or "/usr/sbin/smartctl"


def smartctl_json(args, timeout=40, cancel_event=None):
    binary = smartctl_bin()
    if not Path(binary).exists() and not shutil.which("smartctl"):
        return None, 127
    stdout, code, _err = run_cmd([binary, "--json=c", *args], timeout=timeout, cancel_event=cancel_event)
    if not stdout.strip():
        return None, code
    try:
        return json.loads(stdout), code
    except json.JSONDecodeError:
        return None, code


def slug(value):
    return re.sub(r"[^A-Za-z0-9]+", "", str(value or "")).upper() or "DISK"


def device_id(model, serial):
    return f"{model}|{serial}"


def parse_capacity(info):
    capacity = ((info or {}).get("user_capacity") or {}).get("bytes")
    try:
        return int(capacity or 0)
    except (TypeError, ValueError):
        return 0


def celsius_from_raw(raw):
    if raw in (None, ""):
        return None
    if isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        try:
            number = float(raw)
        except (TypeError, ValueError, OverflowError):
            return None
        if not math.isfinite(number):
            return None
        value = int(number)
        if -40 <= value <= 127:
            return value
        return value & 0xFF
    text = str(raw).replace("℃", " ").replace("°C", " ").replace("C", " ")
    for token in text.replace("(", " ").replace(")", " ").replace("/", " ").replace(",", " ").split():
        try:
            value = int(float(token))
        except (TypeError, ValueError, OverflowError):
            continue
        if -40 <= value <= 127:
            return value
        return value & 0xFF
    return None


def parse_temp(info, attrs):
    current = ((info or {}).get("temperature") or {}).get("current")
    parsed = celsius_from_raw(current)
    if parsed not in (None, 0):
        return parsed
    for item in attrs or []:
        if str(item.get("id")) not in {"194", "190", "temperature"}:
            continue
        for candidate in (item.get("raw"), item.get("transformed"), item.get("value")):
            parsed = celsius_from_raw(candidate)
            if parsed not in (None, 0):
                return parsed
    return 0


def refresh_temperature(device):
    if not isinstance(device, dict):
        return device
    device["temperature"] = parse_temp(None, device.get("smart") or [])
    return device


def parse_power_on(info, attrs):
    hours = ((info or {}).get("power_on_time") or {}).get("hours")
    if hours not in (None, ""):
        try:
            return int(hours)
        except (TypeError, ValueError):
            pass
    attr = next((item for item in attrs if str(item.get("id")) in {"9", "power_on_hours"}), None)
    if not attr:
        return 0
    try:
        return int(str(attr.get("raw")).split()[0])
    except (TypeError, ValueError):
        return 0


def parse_wwn(info):
    wwn = (info or {}).get("wwn")
    if isinstance(wwn, dict):
        try:
            naa = int(str(wwn.get("naa") or "0"))
            oui = int(str(wwn.get("oui") or "0"))
            ident = int(str(wwn.get("id") or "0"))
            value = (naa << 60) | (oui << 36) | ident
            return format(value, "x")
        except (TypeError, ValueError):
            pass
    for key in ("logical_unit_id",):
        val = (info or {}).get(key)
        if isinstance(val, str) and val.strip():
            return normalize_id(val)
    return ""


def normalize_id(value):
    text = str(value or "").strip().lower()
    text = text.replace("0x", "").replace(":", "").replace("-", "").replace(" ", "")
    return text


def firmware_attr_status(item):
    reasons = []
    status = "ok"
    when = str(item.get("when_failed") or "").strip().lower()
    if when in {"failing_now", "now"}:
        status = "failed"
        reasons = ["smart_firmware"]
    elif when in {"in_the_past", "past"}:
        status = "warning"
        reasons = ["smart_past"]
    else:
        try:
            value = int(item.get("value"))
            thresh = int(item.get("thresh"))
            if thresh > 0 and value <= thresh:
                status = "failed"
                reasons = ["smart_firmware"]
        except (TypeError, ValueError):
            pass
    if str(item.get("id") or "") == "critical_warning":
        try:
            if int(item.get("raw") or 0) > 0:
                status = "failed"
                if "smart_firmware" not in reasons:
                    reasons.append("smart_firmware")
        except (TypeError, ValueError):
            pass
    return status, reasons


def attr_status(item):
    status, _reasons = firmware_attr_status(item)
    return status


def transform_attr(item):
    attr_id = str(item.get("id") or "")
    raw = item.get("raw")
    raw_text = str(raw)
    if attr_id in {"194", "190", "temperature"}:
        parsed = celsius_from_raw(raw)
        if parsed is not None:
            return "%s °C" % parsed
        return raw_text
    if attr_id in {"9", "power_on_hours"}:
        try:
            hours = int(str(raw).split()[0])
            years = round(hours / 8760, 1)
            return f"{years} yr / {hours} h"
        except (TypeError, ValueError):
            return raw_text
    return raw_text


def parse_ata_attributes(info):
    table = ((info or {}).get("ata_smart_attributes") or {}).get("table") or []
    attrs = []
    for row in table:
        attr_id = row.get("id")
        raw = ((row.get("raw") or {}).get("value"))
        if raw is None:
            raw = ((row.get("raw") or {}).get("string")) or ""
        item = {
            "id": str(attr_id),
            "name": row.get("name") or f"SMART {attr_id}",
            "value": row.get("value"),
            "worst": row.get("worst"),
            "thresh": row.get("thresh"),
            "when_failed": row.get("when_failed") or "",
            "raw": raw,
            "critical": int(attr_id or 0) in CRITICAL_ATA,
        }
        item["transformed"] = transform_attr(item)
        item["status"], item["fail_reasons"] = firmware_attr_status(item)
        attrs.append(item)
    return attrs


def parse_nvme_attributes(info):
    log = (info or {}).get("nvme_smart_health_information_log") or {}
    mapping = [
        ("critical_warning", "Critical Warning", True),
        ("temperature", "Temperature", False),
        ("available_spare", "Available Spare", True),
        ("percentage_used", "Percentage Used", True),
        ("data_units_read", "Data Units Read", False),
        ("data_units_written", "Data Units Written", False),
        ("media_errors", "Media Errors", True),
        ("num_err_log_entries", "Error Log Entries", True),
        ("power_on_hours", "Power On Hours", False),
        ("power_cycles", "Power Cycles", False),
        ("unsafe_shutdowns", "Unsafe Shutdowns", False),
    ]
    attrs = []
    for key, name, critical in mapping:
        if key not in log:
            continue
        value = log.get(key)
        status = "ok"
        reasons = []
        if key == "critical_warning" and int(value or 0) > 0:
            status = "failed"
            reasons = ["smart_firmware"]
        attrs.append({
            "id": key,
            "name": name,
            "raw": value,
            "transformed": value,
            "threshold": log.get("available_spare_threshold") if key == "available_spare" else "",
            "status": status,
            "fail_reasons": reasons,
            "critical": critical,
        })
    return attrs


def overall_status(info, attrs, exit_code):
    smart_passed = ((info or {}).get("smart_status") or {}).get("passed")
    if smart_passed is False or (exit_code & 8):
        return "failed"
    if any(item.get("status") == "failed" and "smart_firmware" in (item.get("fail_reasons") or []) for item in attrs):
        return "failed"
    return "ok"


def scan_devices():
    info, code = smartctl_json(["--scan"])
    if not info:
        print("smartctl --scan failed code=%s" % code, flush=True)
        return []
    devices = []
    for item in info.get("devices") or []:
        name = item.get("name") or ""
        if not name:
            continue
        dev_type = item.get("type") or ""
        devices.append({"name": name, "type": dev_type, "info_name": item.get("info_name") or name})
    print("smartctl scan disks=%s" % len(devices), flush=True)
    return devices



def scsi_attr(attr_id, name, raw, threshold="", critical=False, status="ok"):
    return {
        "id": attr_id,
        "name": name,
        "raw": raw,
        "transformed": raw if raw is not None else "",
        "threshold": "" if threshold in (None, "", -1) else threshold,
        "status": status,
        "fail_reasons": [],
        "critical": critical,
    }


def parse_scsi_attributes(info):
    attrs = []
    counters = (info or {}).get("scsi_error_counter_log") or {}
    mapping = [
        ("read", "errors_corrected_by_eccfast", "Read Errors Corrected by ECC Fast", False, ""),
        ("read", "errors_corrected_by_eccdelayed", "Read Errors Corrected by ECC Delayed", False, ""),
        ("read", "errors_corrected_by_rereads_rewrites", "Read Errors Corrected by ReReads/ReWrites", True, 0),
        ("read", "total_errors_corrected", "Read Total Errors Corrected", False, ""),
        ("read", "correction_algorithm_invocations", "Read Correction Algorithm Invocations", False, ""),
        ("read", "total_uncorrected_errors", "Read Total Uncorrected Errors", True, 0),
        ("write", "errors_corrected_by_eccfast", "Write Errors Corrected by ECC Fast", False, ""),
        ("write", "errors_corrected_by_eccdelayed", "Write Errors Corrected by ECC Delayed", False, ""),
        ("write", "errors_corrected_by_rereads_rewrites", "Write Errors Corrected by ReReads/ReWrites", True, 0),
        ("write", "total_errors_corrected", "Write Total Errors Corrected", False, ""),
        ("write", "correction_algorithm_invocations", "Write Correction Algorithm Invocations", False, ""),
        ("write", "total_uncorrected_errors", "Write Total Uncorrected Errors", True, 0),
        ("verify", "errors_corrected_by_eccfast", "Verify Errors Corrected by ECC Fast", False, ""),
        ("verify", "errors_corrected_by_eccdelayed", "Verify Errors Corrected by ECC Delayed", False, ""),
        ("verify", "errors_corrected_by_rereads_rewrites", "Verify Errors Corrected by ReReads/ReWrites", True, 0),
        ("verify", "total_errors_corrected", "Verify Total Errors Corrected", False, ""),
        ("verify", "correction_algorithm_invocations", "Verify Correction Algorithm Invocations", False, ""),
        ("verify", "total_uncorrected_errors", "Verify Total Uncorrected Errors", True, 0),
    ]
    if "scsi_grown_defect_list" in (info or {}) or counters:
        grown = (info or {}).get("scsi_grown_defect_list", 0)
        attrs.append(scsi_attr(
            "scsi_grown_defect_list",
            "Grown Defect List",
            grown,
            0,
            True,
        ))
    for section, key, name, critical, thresh in mapping:
        block = counters.get(section) or {}
        if key not in block:
            continue
        attr_id = "%s_%s" % (section, key) if key != "errors_corrected_by_eccfast" else "%s_errors_corrected_by_eccfast" % section
        if key == "errors_corrected_by_eccfast":
            attr_id = "%s_errors_corrected_by_eccfast" % section
        elif key == "errors_corrected_by_eccdelayed":
            attr_id = "%s_errors_corrected_by_eccdelayed" % section
        elif key == "errors_corrected_by_rereads_rewrites":
            attr_id = "%s_errors_corrected_by_rereads_rewrites" % section
        elif key == "total_errors_corrected":
            attr_id = "%s_total_errors_corrected" % section
        elif key == "correction_algorithm_invocations":
            attr_id = "%s_correction_algorithm_invocations" % section
        elif key == "total_uncorrected_errors":
            attr_id = "%s_total_uncorrected_errors" % section
        attrs.append(scsi_attr(attr_id, name, block.get(key), thresh, critical))
    cycles = (info or {}).get("scsi_start_stop_cycle_counter") or {}
    if cycles.get("accumulated_start_stop_cycles") not in (None, ""):
        attrs.append(scsi_attr("start_stop_cycles", "Start Stop Cycles", cycles.get("accumulated_start_stop_cycles")))
    if cycles.get("accumulated_load_unload_cycles") not in (None, ""):
        attrs.append(scsi_attr("load_unload_cycles", "Load Unload Cycles", cycles.get("accumulated_load_unload_cycles")))
    temp = ((info or {}).get("temperature") or {}).get("current")
    if temp not in (None, ""):
        trip = ((info or {}).get("temperature") or {}).get("drive_trip")
        item = scsi_attr("temperature", "Temperature", temp, trip if trip not in (None, "") else "")
        item["transformed"] = "%s °C" % temp
        attrs.append(item)
    hours = ((info or {}).get("power_on_time") or {}).get("hours")
    if hours not in (None, ""):
        item = scsi_attr("power_on_hours", "Power On Hours", hours)
        try:
            item["transformed"] = "%s yr / %s h" % (round(int(hours) / 8760, 1), hours)
        except (TypeError, ValueError):
            pass
        attrs.append(item)
    return attrs


def collect_device(scan_item, cancel_event=None):
    if cancel_event and cancel_event.is_set():
        return None
    args = []
    if scan_item.get("type") and scan_item["type"] not in {"scsi", "ata", "sat", "nvme"}:
        args.extend(["-d", scan_item["type"]])
    args.extend(["--xall", scan_item["name"]])
    info, code = smartctl_json(args, timeout=60, cancel_event=cancel_event)
    if cancel_event and cancel_event.is_set():
        return None
    if not info:
        print("smartctl failed path=%s code=%s" % (scan_item.get("name"), code), flush=True)
        return None
    protocol = ((info.get("device") or {}).get("protocol") or scan_item.get("type") or "").lower()
    device_type = ((info.get("device") or {}).get("type") or scan_item.get("type") or "").lower()
    if "nvme" in protocol or device_type == "nvme":
        attrs = parse_nvme_attributes(info)
    elif "scsi" in protocol or device_type == "scsi" or not ((info.get("ata_smart_attributes") or {}).get("table")):
        attrs = parse_scsi_attributes(info)
        if not attrs:
            attrs = parse_ata_attributes(info)
    else:
        attrs = parse_ata_attributes(info)
    model = info.get("model_name") or info.get("scsi_model_name") or scan_item.get("info_name") or scan_item["name"]
    serial = info.get("serial_number") or info.get("scsi_serial_number") or slug(scan_item["name"])
    interface = ""
    speed = (info.get("interface_speed") or {}).get("current") or {}
    if isinstance(speed, dict):
        interface = speed.get("string") or ""
    form_factor = ((info.get("form_factor") or {}).get("name") or "")
    return {
        "model": model,
        "serial": serial,
        "path": scan_item["name"],
        "device_type": ((info.get("device") or {}).get("type") or scan_item.get("type") or ""),
        "protocol": protocol or device_type or "ata",
        "capacity": parse_capacity(info),
        "temperature": parse_temp(info, attrs),
        "power_on_hrs": parse_power_on(info, attrs),
        "firmware": info.get("firmware_version") or "",
        "wwn": parse_wwn(info),
        "rotation_rate": info.get("rotation_rate") or "",
        "form_factor": form_factor,
        "interface": interface,
        "status": overall_status(info, attrs, code),
        "smart_passed": ((info.get("smart_status") or {}).get("passed") is not False),
        "online": True,
        "smart": attrs,
        "raw_smartctl": {"exit_status": code},
    }


def strip_partition(path):
    text = str(path or "")
    if not text:
        return text
    text = re.sub(r"-part\d+$", "", text, flags=re.I)
    text = re.sub(r"((?:/dev/)?nvme\d+n\d+)p\d+$", r"\1", text)
    text = re.sub(r"((?:/dev/)?mmcblk\d+)p\d+$", r"\1", text)
    text = re.sub(r"((?:/dev/)?(?:ada|da|nvd|vtbd|cd)\d+)p\d+$", r"\1", text)
    text = re.sub(r"((?:/dev/)?[shv]d[a-z]+)\d+$", r"\1", text)
    text = re.sub(r"((?:/dev/)?xvd[a-z]+)\d+$", r"\1", text)
    text = re.sub(r"((?:/dev/)?(?:ada|da|nvd|vtbd)\d+)s\d+$", r"\1", text)
    return text


def path_variants(path):
    variants: set = set()
    if not path:
        return variants
    raw = str(path).strip().split()[0]
    if not raw:
        return variants
    candidates = [raw, strip_partition(raw)]
    try:
        real = os.path.realpath(raw)
        candidates.extend([real, strip_partition(real)])
    except OSError:
        pass
    for item in candidates:
        if not item:
            continue
        variants.add(item)
        variants.add(item.replace("by-partuuid", "gptid"))
        variants.add(item.replace("/dev/gptid/", "/dev/disk/by-partuuid/"))
        base = os.path.basename(item)
        variants.add(base)
        if not item.startswith("/dev/"):
            variants.add("/dev/" + base)
        variants.add("/dev/" + base)
        variants.add(strip_partition("/dev/" + base))
        lowered = base.lower()
        if lowered.startswith("wwn-"):
            variants.add(normalize_id(base[4:]))
        if lowered.startswith("nvme-eui."):
            variants.add(normalize_id(base.split(".", 1)[-1]))
    return {item for item in variants if item}


def looks_like_disk_member(token):
    text = str(token or "")
    if not text or text in {"NAME", "STATE", "READ", "WRITE", "CKSUM"}:
        return False
    if text.startswith("/dev/") or text.startswith("gptid/") or text.startswith("disk/"):
        return True
    if re.match(r"^(ada|da|nvd|vtbd|cd|sd|hd|xvd|vd)[a-z0-9]+(?:p\d+|s\d+)?$", text, re.I):
        return True
    if re.match(r"^nvme\d+n\d+(?:p\d+)?$", text, re.I):
        return True
    if re.match(r"^wwn-0x[0-9a-f]+", text, re.I):
        return True
    return False


# vdev roles that never hold pool data. Kept out of the layout calculation.
AUX_VDEVS = {"spare", "spares", "log", "logs", "cache", "special", "dedup", "replacing", "hotspares"}

# Bare role headers printed by `zpool status` with no index, e.g. a `logs` container
# holding a mirrored slog, or the `spares` list. They are containers, not disks.
ROLE_CONTAINERS = {"logs", "cache", "spares", "special", "dedup", "hotspares"}


def line_indent(line):
    expanded = str(line).expandtabs(8)
    return len(expanded) - len(expanded.lstrip(" "))


def vdev_kind(token):
    text = str(token or "")
    match = re.match(r"(mirror|raidz\d*|replacing|spares?|logs?|cache|special|dedup|hotspares)(?:-\d+)?$", text, re.I)
    if not match:
        return None
    kind = match.group(1).lower()
    if kind == "raidz":
        return "raidz1"
    if kind == "logs":
        return "log"
    if kind in {"spares", "hotspares"}:
        return "spare"
    return kind


def is_role_container(token):
    """True for a bare role header such as `logs` or `spares`.

    These wrap real vdevs (`logs` -> `mirror-2`) or list standalone disks. Treating them
    as ordinary nodes loses the slog role and mislabels members as unassigned.
    """
    return str(token or "").strip().lower() in ROLE_CONTAINERS


def classify_pool_layout(top_kinds):
    data = [item for item in top_kinds if item not in AUX_VDEVS]
    if not data:
        return "unknown", ""
    counts: dict = {}
    for kind in data:
        counts[kind] = counts.get(kind, 0) + 1
    parts = []
    for kind, count in counts.items():
        parts.append("%sx %s" % (count, kind) if count > 1 else kind)
    layout = " + ".join(parts)
    simple = {"mirror", "raidz1", "raidz2", "raidz3", "disk"}
    if len(data) == 1:
        kind = data[0]
        if kind == "disk":
            return "single", layout
        if kind in simple:
            return kind, layout
        return "nested", layout
    return "nested", layout


def walk_disks(node, path=None):
    path = list(path or [])
    name = node.get("name")
    children = node.get("children") or []
    if not children:
        if looks_like_disk_member(name):
            yield node, path
        return
    next_path = [*path, node]
    for child in children:
        yield from walk_disks(child, next_path)


POOL_STATES = {"ONLINE", "DEGRADED", "FAULTED", "OFFLINE", "UNAVAIL", "REMOVED", "SUSPENDED"}


def is_pool_header(stripped, current):
    if not current:
        return False
    if stripped == current:
        return True
    prefix = current + " "
    if stripped.startswith(prefix):
        rest = stripped[len(prefix):].strip()
        if not rest:
            return True
        return rest.split()[0].upper() in POOL_STATES
    return False


def parse_zpool_status(text):
    mapping = {}
    current = None
    skip_prefixes = ("state:", "status:", "action:", "see:", "scan:", "errors:", "config:")
    skip_tokens = {"NAME", "STATE", "READ", "WRITE", "CKSUM", "config:", "errors:", "status:", "action:", "see:", "scan:", "config"}
    pending: dict = {}
    stack = []
    for raw in (text or "").splitlines():
        if not raw.strip():
            continue
        stripped = raw.strip()
        if stripped.startswith("pool:"):
            current = stripped.split(":", 1)[1].strip()
            pending[current] = {"root": {"name": current, "type": "pool", "children": []}}
            stack = [(-1, pending[current]["root"])]
            continue
        if not current:
            continue
        if stripped.lower().startswith(skip_prefixes):
            continue
        first = stripped.split()[0]
        if first in skip_tokens:
            continue
        if not (is_pool_header(stripped, current) or vdev_kind(first) or is_role_container(first) or looks_like_disk_member(first)):
            continue
        indent = line_indent(raw)
        while stack and stack[-1][0] >= indent:
            stack.pop()
        parent = stack[-1][1] if stack else pending[current]["root"]
        if is_pool_header(stripped, current):
            stack.append((indent, pending[current]["root"]))
            continue
        kind = vdev_kind(first)
        node: dict = {
            "name": first,
            "type": kind or ("disk" if looks_like_disk_member(first) else "other"),
            "children": [],
        }
        parent.setdefault("children", []).append(node)
        stack.append((indent, node))
    for pool, info in pending.items():
        root = info["root"]
        top_kinds = [child.get("type") or "other" for child in (root.get("children") or [])]
        group_type, layout = classify_pool_layout(top_kinds)
        root["type"] = group_type
        root["layout"] = layout
        for disk, ancestors in walk_disks(root):
            real = [item for item in ancestors if item.get("type") not in {"pool", None}]
            vdev = real[-1] if real else None
            # A mirror under `logs` is a slog, not a data mirror. The outer role wins.
            role = next((item for item in reversed(real) if item.get("type") in AUX_VDEVS), None)
            item = {
                "group": pool,
                "group_type": group_type,
                "group_layout": layout,
                "group_topology": root,
                "vdev": (vdev or {}).get("name") or "",
                "vdev_type": (role or vdev or {}).get("type") or "",
                "vdev_role": (role or {}).get("type") or "",
                "member": disk.get("name"),
            }
            path = disk.get("name")
            mapping[path] = item
            if path and not str(path).startswith("/dev/"):
                mapping["/dev/" + path] = item
    return mapping


def serials_from_byid(name):
    base = os.path.basename(str(name or ""))
    base = re.sub(r"-part\d+$", "", base, flags=re.I)
    found: set = set()
    if not base:
        return found
    lowered = base.lower()
    if lowered.startswith("wwn-0x") or lowered.startswith("wwn-"):
        found.add(normalize_id(base.split("-", 1)[-1]))
        return found
    if lowered.startswith("nvme-eui."):
        found.add(normalize_id(base.split(".", 1)[-1]))
        return found
    if "_" in base:
        tail = base.rsplit("_", 1)[-1]
        tail = re.sub(r"p\d+$", "", tail)
        if len(tail) >= 4:
            found.add(tail)
            found.add(tail.lower())
    return found


def collect_udev_aliases():

    aliases = {}
    folders = [
        "/dev/disk/by-id",
        "/dev/disk/by-path",
        "/dev/disk/by-partuuid",
        "/dev/disk/by-partlabel",
        "/dev/disk/by-uuid",
        "/dev/disk/by-label",
        "/dev/gptid",
        "/dev/disk/by-dname",
    ]
    if HOST_ROOT.exists():
        folders.extend([
            str(HOST_ROOT / "dev/disk/by-id"),
            str(HOST_ROOT / "dev/disk/by-path"),
            str(HOST_ROOT / "dev/disk/by-partuuid"),
            str(HOST_ROOT / "dev/gptid"),
        ])
    for folder in folders:
        path = Path(folder)
        if not path.exists():
            continue
        try:
            entries = list(path.iterdir())
        except OSError:
            continue
        for item in entries:
            try:
                real = os.path.realpath(item)
            except OSError:
                continue
            aliases[str(item)] = real
            aliases[item.name] = real
            aliases["/dev/" + item.name] = real
            for serial in serials_from_byid(item.name):
                aliases.setdefault("serial:" + serial, real)
    return aliases


def flatten_lsblk(node, parent=None, acc=None):
    acc = acc if acc is not None else []
    current = dict(node or {})
    current["_parent"] = parent
    acc.append(current)
    for child in current.get("children") or []:
        flatten_lsblk(child, current, acc)
    return acc


def iter_sys_block():
    roots = [Path("/sys/block")]
    if HOST_ROOT.exists():
        roots.append(HOST_ROOT / "sys" / "block")
    for root in roots:
        if not root.exists():
            continue
        try:
            entries = list(root.iterdir())
        except OSError:
            continue
        for item in entries:
            yield item


def sysfs_text(*parts):
    for root in (Path("/"), HOST_ROOT if HOST_ROOT.exists() else None):
        if root is None:
            continue
        path = root.joinpath(*parts) if str(root) != str(Path("/")) else Path("/").joinpath(*parts)
        if str(root) == "/":
            path = Path("/").joinpath(*parts)
        else:
            path = root.joinpath(*parts)
        try:
            if path.exists():
                return path.read_text(encoding="utf-8", errors="ignore").strip()
        except OSError:
            continue
    return ""


def collect_sysfs_inventory():
    devices: list = []
    for item in iter_sys_block():
        name = item.name
        if name.startswith(("loop", "ram", "sr", "fd", "md", "dm-", "zd", "zram")):
            continue
        serial = ""
        wwn = ""
        model = ""
        for rel in (
            ("device", "serial"),
            ("device", "vpd_pg80"),
            ("device", "wwid"),
        ):
            value = ""
            try:
                path = item.joinpath(*rel)
                if path.exists():
                    value = path.read_text(encoding="utf-8", errors="ignore").strip()
            except OSError:
                value = ""
            if not value:
                continue
            if rel[-1] in {"serial", "vpd_pg80"} and not serial:
                serial = re.sub(r"[^A-Za-z0-9_-]+", "", value)
            if rel[-1] == "wwid" and not wwn:
                wwn = normalize_id(value)
        nvme = re.match(r"(nvme\d+)n\d+$", name)
        if nvme:
            candidates = [
                item / "device" / "serial",
                item.parent.parent / "class" / "nvme" / nvme.group(1) / "serial",
                Path("/sys/class/nvme") / nvme.group(1) / "serial",
            ]
            if HOST_ROOT.exists():
                candidates.append(HOST_ROOT / "sys" / "class" / "nvme" / nvme.group(1) / "serial")
            for path in candidates:
                try:
                    if path.exists():
                        serial = serial or path.read_text(encoding="utf-8", errors="ignore").strip()
                        model_path = path.parent / "model"
                        if model_path.exists():
                            model = model or model_path.read_text(encoding="utf-8", errors="ignore").strip()
                except OSError:
                    continue
        devices.append({
            "name": "/dev/" + name,
            "kname": name,
            "path": "/dev/" + name,
            "serial": serial,
            "wwn": wwn,
            "model": model,
            "type": "disk",
            "_parent": None,
        })
    return devices


def collect_lsblk_inventory():

    stdout, code = run_host_cmd(["lsblk", "-J", "-p", "-b", "-o", "NAME,KNAME,PATH,PKNAME,TYPE,SERIAL,WWN,MODEL,PARTUUID,UUID,TRAN"])
    if code != 0 or not stdout.strip():
        stdout, code, _err = run_cmd(["lsblk", "-J", "-p", "-b", "-o", "NAME,KNAME,PATH,PKNAME,TYPE,SERIAL,WWN,MODEL,PARTUUID,UUID,TRAN"])
    if code != 0 or not stdout.strip():
        return []
    try:
        payload = json.loads(stdout)
    except json.JSONDecodeError:
        return []
    devices: list = []
    for node in payload.get("blockdevices") or []:
        flatten_lsblk(node, None, devices)
    return devices


def disk_identity_from_lsblk(node):
    cursor = node
    while cursor:
        if str(cursor.get("type") or "").lower() in {"disk", "nvme"} or not cursor.get("_parent"):
            break
        cursor = cursor.get("_parent")
    cursor = cursor or node
    return {
        "serial": str(cursor.get("serial") or node.get("serial") or "").strip(),
        "wwn": normalize_id(cursor.get("wwn") or node.get("wwn") or ""),
        "path": cursor.get("path") or cursor.get("name") or "",
        "kname": cursor.get("kname") or "",
        "model": cursor.get("model") or "",
    }


def index_block_devices():
    aliases = collect_udev_aliases()
    inventory = collect_lsblk_inventory() + collect_sysfs_inventory()
    by_key: dict = {}

    def add(key, info):
        if not key:
            return
        by_key.setdefault(key, info)

    for node in inventory:
        ident = disk_identity_from_lsblk(node)
        keys = path_variants(node.get("path") or node.get("name") or "")
        keys.update(path_variants(node.get("kname") or ""))
        keys.update(path_variants("/dev/" + str(node.get("kname") or "")))
        if node.get("partuuid"):
            keys.add(str(node.get("partuuid")))
            keys.add("/dev/disk/by-partuuid/" + str(node.get("partuuid")))
            keys.add("/dev/gptid/" + str(node.get("partuuid")))
        if node.get("uuid"):
            keys.add(str(node.get("uuid")))
        if ident.get("serial"):
            keys.add(ident["serial"])
            keys.add(ident["serial"].lower())
        if ident.get("wwn"):
            keys.add(ident["wwn"])
            keys.add("wwn-0x" + ident["wwn"])
            keys.add("wwn-" + ident["wwn"])
        for key in keys:
            add(key, ident)
    for alias, real in aliases.items():
        ident = by_key.get(real) or by_key.get(strip_partition(real)) or {
            "serial": "",
            "wwn": "",
            "path": strip_partition(real),
            "kname": os.path.basename(strip_partition(real)),
            "model": "",
        }
        for key in path_variants(alias) | path_variants(real):
            add(key, ident)
        extracted = serials_from_byid(alias)
        if extracted and not ident.get("serial"):
            ident["serial"] = next(iter(extracted))
        for serial in extracted:
            add(serial, ident)
            add(serial.lower(), ident)
    return by_key, aliases


def parse_zfs_groups():
    texts = []
    for args in (["zpool", "status", "-P"], ["zpool", "status", "-PL"], ["zpool", "status", "-L"], ["zpool", "status"]):
        stdout, code = run_host_cmd(args)
        if code == 0 and stdout.strip():
            texts.append(stdout)
    mapping: dict = {}
    for text in texts:
        parsed = parse_zpool_status(text)
        for key, info in parsed.items():
            mapping.setdefault(key, info)
    print("zfs members parsed=%s" % len(mapping), flush=True)
    return mapping


def parse_mdadm_groups():
    mapping = {}
    candidates = [Path("/proc/mdstat")]
    if HOST_ROOT.exists():
        candidates.append(HOST_ROOT / "proc" / "mdstat")
    for mdstat in candidates:
        if not mdstat.exists():
            continue
        current = None
        current_type = "raid"
        for line in mdstat.read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.startswith("md"):
                parts = line.split()
                current = parts[0]
                raid = next((item for item in parts if item.startswith("raid")), "raid")
                current_type = raid
                for token in parts:
                    if "[" in token and token.split("[", 1)[0]:
                        name = token.split("[", 1)[0]
                        path = f"/dev/{name}"
                        mapping[path] = {"group": current, "group_type": current_type, "member": path}
                        mapping[name] = mapping[path]
    return mapping


def attach_groups(devices):
    block_index, aliases = index_block_devices()
    groups = {}
    groups.update(parse_mdadm_groups())
    groups.update(parse_zfs_groups())
    member_lookup = {}
    for member, info in groups.items():
        keys = path_variants(member)
        real = aliases.get(member) or aliases.get(os.path.basename(member))
        if real:
            keys.update(path_variants(real))
        ident = block_index.get(member) or block_index.get(real or "") or {}
        if ident.get("serial"):
            keys.add(ident["serial"])
            keys.add(ident["serial"].lower())
        if ident.get("wwn"):
            keys.add(ident["wwn"])
        if ident.get("path"):
            keys.update(path_variants(ident["path"]))
        for serial in serials_from_byid(member):
            keys.add(serial)
            keys.add(serial.lower())
        for key in keys:
            member_lookup[key] = {**info, "ident": ident}
    matched = 0
    for device in devices:
        path = device.get("path") or ""
        keys = path_variants(path)
        serial = str(device.get("serial") or "")
        if serial:
            keys.add(serial)
            keys.add(serial.lower())
        if device.get("wwn"):
            keys.add(normalize_id(device["wwn"]))
        try:
            real_path = os.path.realpath(path) if path else ""
        except OSError:
            real_path = ""
        ident = block_index.get(path) or block_index.get(real_path) or block_index.get(serial) or block_index.get(serial.lower()) or {}
        if ident.get("serial"):
            keys.add(ident["serial"])
            keys.add(ident["serial"].lower())
        if ident.get("wwn"):
            keys.add(ident["wwn"])
        if ident.get("path"):
            keys.update(path_variants(ident["path"]))
        info = {}
        for key in keys:
            if key in member_lookup:
                info = member_lookup[key]
                break
        if not info and serial and len(serial) >= 4:
            serial_l = serial.lower()
            for member, group in groups.items():
                if serial_l in str(member).lower():
                    info = group
                    break
        device["group"] = info.get("group") or ""
        device["group_type"] = info.get("group_type") or ("none" if not info else "unknown")
        device["group_layout"] = info.get("group_layout") or ""
        device["group_topology"] = info.get("group_topology") or None
        device["vdev"] = info.get("vdev") or ""
        device["vdev_type"] = info.get("vdev_type") or ""
        if info:
            matched += 1
        else:
            print("group unmatched path=%s serial=%s wwn=%s" % (path, device.get("serial"), device.get("wwn")), flush=True)
    print("group matched=%s/%s members=%s" % (matched, len(devices), len(groups)), flush=True)
    return devices


def collect_live_devices(progress_callback=None, cancel_event=None):
    if cancel_event and cancel_event.is_set():
        return []
    scanned = scan_devices()
    total = len(scanned)
    if cancel_event and cancel_event.is_set():
        return []
    if progress_callback:
        progress_callback(0, total)
    if not scanned:
        return attach_groups([])
    results = [None] * total
    futures = {}
    executor = ThreadPoolExecutor(
        max_workers=min(SMART_DEVICE_WORKERS, max(1, total)),
        thread_name_prefix="scruhuge-smart",
    )
    for index, item in enumerate(scanned):
        if cancel_event and cancel_event.is_set():
            break
        futures[executor.submit(collect_device, item, cancel_event=cancel_event)] = index
    completed = 0
    try:
        for future in as_completed(futures):
            if cancel_event and cancel_event.is_set():
                for pending in futures:
                    pending.cancel()
                break
            index = futures[future]
            try:
                results[index] = future.result()
            except Exception as exc:
                print("smartctl worker failed path=%s error=%s" % (scanned[index].get("name"), exc), flush=True)
            completed += 1
            if progress_callback:
                progress_callback(completed, total)
            if cancel_event and cancel_event.is_set():
                for pending in futures:
                    pending.cancel()
                break
    finally:
        if cancel_event and cancel_event.is_set():
            executor.shutdown(wait=False, cancel_futures=True)
        else:
            executor.shutdown(wait=True)
    if cancel_event and cancel_event.is_set():
        return []
    collected = [device for device in results if device]
    print("collect live disks=%s" % len(collected), flush=True)
    return attach_groups(collected)
