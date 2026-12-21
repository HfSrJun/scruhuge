import math

from collector.smart import firmware_attr_status


def _mapping(value):
    return value if isinstance(value, dict) else {}


def _list(value):
    return value if isinstance(value, list) else []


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
        token = token.rstrip("CFcf%hH°")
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


def vendor_thresh(attr):
    attr = _mapping(attr)
    thresh = attr.get("thresh")
    if thresh in (None, ""):
        thresh = attr.get("threshold")
    try:
        value = float(thresh)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


BACKBLAZE_ATTRS = {
    "5", "10", "187", "197", "198",
    "reallocated_sector_ct", "spin_retry_count", "reported_uncorrect",
    "current_pending_sector", "offline_uncorrectable",
}
COUNT_DOWN_ATTRS = {
    "available_spare", "percent_lifetime_remain", "available_reservd_space",
}


def add_reason(reasons, reason):
    if reason and reason not in reasons:
        reasons.append(reason)
    return reasons


def worse_status(left, right):
    rank = {"ok": 0, "warning": 1, "failed": 2}
    if rank.get(right, 0) > rank.get(left, 0):
        return right
    return left or "ok"


def recommended_spec(attr, protocol=""):
    attr = _mapping(attr)
    attr_id = str(attr.get("id") or "")
    name = str(attr.get("name") or "").lower()
    proto = str(protocol or "").lower()
    if attr_id in BACKBLAZE_ATTRS or name in BACKBLAZE_ATTRS:
        return {"op": "gte", "warn": None, "fail": 1, "critical": True, "source": "backblaze"}
    if attr_id == "scsi_grown_defect_list" or attr_id.endswith("_total_uncorrected_errors"):
        return {"op": "gte", "warn": None, "fail": 1, "critical": True, "source": "smart"}
    if attr_id == "available_spare" or name in COUNT_DOWN_ATTRS:
        thresh = vendor_thresh(attr)
        if thresh in (None, ""):
            return None
        return {"op": "lte", "warn": None, "fail": thresh, "critical": True, "source": "smart"}
    if "scsi" in proto or attr_id.startswith(("read_", "write_", "verify_", "scsi_")):
        return None
    return None


def normalize_op(op):
    op = str(op or "gte").lower()
    if op in {"lt", "lte"}:
        return "lte"
    return "gte"


def normalize_mode(mode):
    return "custom" if str(mode or "").strip().lower() == "custom" else "disabled"


def optional_number(value):
    if value in (None, ""):
        return None
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def validate_custom_spec(spec):
    spec = _mapping(spec)
    warn = optional_number(spec.get("warn"))
    fail = optional_number(spec.get("fail"))
    if warn is None and fail is None:
        return "thresholdBothEmpty"
    if warn is not None and fail is not None:
        if normalize_op(spec.get("op")) == "lte":
            if not (warn > fail):
                return "thresholdOrderLte"
        elif not (warn < fail):
            return "thresholdOrderGte"
    return None


def compare(value, threshold, op):
    if value is None or threshold in (None, ""):
        return False
    try:
        value = float(value)
        threshold = float(threshold)
    except (TypeError, ValueError):
        return False
    if not math.isfinite(value) or not math.isfinite(threshold):
        return False
    if normalize_op(op) == "lte":
        return value <= threshold
    return value >= threshold


def evaluate_spec(attr, spec):
    if not isinstance(spec, dict) or not spec:
        return "ok"
    attr = _mapping(attr)
    value = numeric_value(attr.get("raw"))
    if value is None:
        value = numeric_value(attr.get("transformed"))
    if compare(value, spec.get("fail"), spec.get("op") or "gte"):
        return "failed"
    if compare(value, spec.get("warn"), spec.get("op") or "gte"):
        return "warning"
    return "ok"


def public_spec(spec):
    if not isinstance(spec, dict) or not spec:
        return None
    fail = spec.get("fail")
    warn = spec.get("warn")
    if fail in (None, "") and warn in (None, ""):
        return None
    payload = {
        "op": normalize_op(spec.get("op")),
        "warn": warn,
        "fail": fail,
        "critical": bool(spec.get("critical")),
    }
    if spec.get("source"):
        payload["source"] = spec.get("source")
    return payload


def smart_overall_failed(device):
    device = _mapping(device)
    raw = _mapping(device.get("raw_smartctl")).get("exit_status") or 0
    try:
        raw = int(raw)
    except (TypeError, ValueError, OverflowError):
        raw = 0
    return device.get("smart_passed") is False or bool(raw & 8)


def overall_ignored(device, config=None):
    thresholds = _mapping(_mapping(config).get("thresholds"))
    devices = _mapping(_mapping(thresholds.get("overall")).get("devices"))
    item = _mapping(devices.get(_mapping(device).get("id")))
    return bool(item.get("disabled"))


def apply_device_thresholds(device, config=None):
    if not isinstance(device, dict):
        return device
    config = _mapping(config)
    thresholds = _mapping(config.get("thresholds"))
    device_map = _mapping(_mapping(thresholds.get("devices")).get(device.get("id")))
    model_map = _mapping(_mapping(thresholds.get("models")).get(device.get("model")))
    protocol = device.get("protocol") or ""
    smart = _list(device.get("smart"))
    for attr in smart:
        if not isinstance(attr, dict):
            continue
        attr_id = str(attr.get("id") or "")
        recommended = recommended_spec(attr, protocol)
        rec_public = public_spec(recommended)
        attr["recommended_spec"] = rec_public
        attr["default_spec"] = rec_public
        custom = _mapping(device_map.get(attr_id)) or _mapping(model_map.get(attr_id))
        mode = normalize_mode(custom.get("mode"))
        fw_status, fw_reasons = firmware_attr_status(attr)
        status = fw_status
        reasons = list(_list(fw_reasons))
        if mode == "custom":
            spec = {
                "op": custom.get("op") or (recommended or {}).get("op") or "gte",
                "warn": custom.get("warn"),
                "fail": custom.get("fail"),
                "critical": custom.get("critical", (recommended or {}).get("critical")),
            }
            if validate_custom_spec(spec):
                mode = "disabled"
        if mode == "custom":
            attr["threshold_source"] = "custom"
            attr["custom_spec"] = public_spec(spec) or {
                "op": normalize_op(spec.get("op")),
                "warn": spec.get("warn"),
                "fail": spec.get("fail"),
                "critical": bool(spec.get("critical")),
            }
            attr["threshold"] = spec.get("fail") if spec.get("fail") not in (None, "") else ""
            custom_status = evaluate_spec(attr, spec)
            if custom_status in {"failed", "warning"}:
                add_reason(reasons, "custom_threshold")
            status = worse_status(status, custom_status)
            attr["critical"] = bool(spec.get("critical") or attr.get("critical"))
        else:
            attr["threshold_source"] = "disabled"
            attr["custom_spec"] = None
            attr["threshold"] = ""
        attr["status"] = status or "ok"
        attr["fail_reasons"] = reasons
    fail_reasons: list = []
    overall_failed = smart_overall_failed(device)
    ignored = overall_ignored(device, config)
    device["smart_overall_status"] = "failed" if overall_failed else "ok"
    device["smart_overall_ignored"] = ignored
    if overall_failed and not ignored:
        add_reason(fail_reasons, "smart_overall")
    for item in smart:
        if not isinstance(item, dict):
            continue
        if item.get("status") != "failed":
            continue
        for reason in _list(item.get("fail_reasons")):
            if reason != "smart_past":
                add_reason(fail_reasons, reason)
    custom_warning = any(
        item.get("status") == "warning" and "custom_threshold" in _list(item.get("fail_reasons"))
        for item in smart if isinstance(item, dict)
    )
    if fail_reasons:
        device["status"] = "failed"
        device["fail_reasons"] = fail_reasons
    elif custom_warning:
        device["status"] = "warning"
        device["fail_reasons"] = ["custom_threshold"]
    else:
        device["status"] = "ok"
        device["fail_reasons"] = []
    return device
