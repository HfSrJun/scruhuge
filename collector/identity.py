#!/usr/bin/env python3
import hashlib
import re
import uuid


NAMESPACE = uuid.UUID("3ea22b35-682b-49fb-a655-abffed108e48")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)


def is_device_uuid(value):
    return bool(UUID_RE.match(str(value or "").strip()))


def stable_uuid(model, serial, wwn="", extra=""):
    name = "|".join([
        str(model or "").strip(),
        str(serial or "").strip(),
        str(wwn or "").strip().lower(),
        str(extra or "").strip(),
    ])
    return str(uuid.uuid5(NAMESPACE, name))


def assign_unique_ids(devices):
    """Give every disk a UUID that survives a collector change.

    Identity is model + serial + WWN, never the device path: the same disk has a
    different `/dev/sdX` on each host and may be answered by either collector. The path
    is only a tiebreaker for identical disks on one report.
    """
    used = set()
    for device in devices:
        model = device.get("model") or ""
        serial = device.get("serial") or ""
        wwn = device.get("wwn") or ""
        path = device.get("path") or ""
        candidate = stable_uuid(model, serial, wwn, "")
        if candidate in used:
            extra = path or hashlib.sha256(repr(sorted(device.items())).encode("utf-8")).hexdigest()[:12]
            candidate = stable_uuid(model, serial, wwn, extra)
            n = 2
            while candidate in used:
                candidate = stable_uuid(model, serial, wwn, "%s#%s" % (extra, n))
                n += 1
        used.add(candidate)
        device["id"] = candidate
    return devices
