from collector.smart import parse_zpool_status, path_variants, serials_from_byid, strip_partition, parse_scsi_attributes, parse_temp, transform_attr
from collector.identity import assign_unique_ids
import collector.smart as smart


def test_parse_truenas_zpool_status():
    text = """
  pool: tank
 state: ONLINE
config:

        NAME                                          STATE     READ WRITE CKSUM
        tank                                          ONLINE       0     0     0
          raidz2-0                                    ONLINE       0     0     0
            /dev/disk/by-id/ata-ST16000_ZA2K88-part2  ONLINE       0     0     0
            /dev/gptid/1111-aaaa                      ONLINE       0     0     0
            /dev/da2p2                                ONLINE       0     0     0

  pool: boot-pool
 state: ONLINE
config:

        NAME        STATE     READ WRITE CKSUM
        boot-pool   ONLINE       0     0     0
          mirror-0  ONLINE       0     0     0
            /dev/sda2  ONLINE       0     0     0
            gptid/2222-bbbb ONLINE       0     0     0
"""
    mapping = parse_zpool_status(text)
    assert mapping["/dev/disk/by-id/ata-ST16000_ZA2K88-part2"]["group"] == "tank"
    assert mapping["/dev/disk/by-id/ata-ST16000_ZA2K88-part2"]["group_type"] == "raidz2"
    assert mapping["/dev/gptid/1111-aaaa"]["group"] == "tank"
    assert mapping["/dev/sda2"]["group"] == "boot-pool"
    assert mapping["/dev/sda2"]["group_type"] == "mirror"
    assert mapping["gptid/2222-bbbb"]["group"] == "boot-pool"


def test_path_variants_partition_and_wwn():
    variants = path_variants("/dev/disk/by-id/nvme-eui.0025385b91b12345-part2")
    assert "/dev/disk/by-id/nvme-eui.0025385b91b12345" in variants
    assert "0025385b91b12345" in variants
    assert strip_partition("/dev/nvme0n1p2") == "/dev/nvme0n1"
    assert strip_partition("/dev/sda2") == "/dev/sda"
    assert strip_partition("/dev/da2p2") == "/dev/da2"
    assert strip_partition("nvme0n1p1") == "nvme0n1"
    assert strip_partition("sda1") == "sda"
    assert strip_partition("ada0p2") == "ada0"
    assert strip_partition("da0s1") == "da0"
    assert strip_partition("/dev/ada0s1") == "/dev/ada0"
    bare_variants = path_variants("sda1")
    assert "/dev/sda" in bare_variants
    assert "sda" in bare_variants
    assert "ZA2K88" in serials_from_byid("/dev/disk/by-id/ata-ST16000_ZA2K88-part2")


def test_attach_groups_by_serial():
    devices = [{"id": "X|ZA2K88", "path": "/dev/sda", "serial": "ZA2K88", "wwn": ""}]
    smart.parse_mdadm_groups = lambda: {}
    smart.parse_zfs_groups = lambda: {
        "/dev/disk/by-id/ata-ST16000_ZA2K88-part2": {"group": "tank", "group_type": "raidz2", "member": "/dev/disk/by-id/ata-ST16000_ZA2K88-part2"}
    }
    smart.index_block_devices = lambda: ({}, {})
    out = smart.attach_groups(devices)
    assert out[0]["group"] == "tank"
    assert out[0]["group_type"] == "raidz2"


def test_parse_raid10_layout():
    text = """
  pool: tank
 state: ONLINE
config:

        NAME                                          STATE     READ WRITE CKSUM
        tank                                          ONLINE       0     0     0
          mirror-0                                    ONLINE       0     0     0
            /dev/sda                                  ONLINE       0     0     0
            /dev/sdb                                  ONLINE       0     0     0
          mirror-1                                    ONLINE       0     0     0
            /dev/sdc                                  ONLINE       0     0     0
            /dev/sdd                                  ONLINE       0     0     0
          mirror-2                                    ONLINE       0     0     0
            /dev/sde                                  ONLINE       0     0     0
            /dev/sdf                                  ONLINE       0     0     0
          mirror-3                                    ONLINE       0     0     0
            /dev/sdg                                  ONLINE       0     0     0
            /dev/sdh                                  ONLINE       0     0     0
"""
    mapping = parse_zpool_status(text)
    assert mapping["/dev/sda"]["group"] == "tank"
    assert mapping["/dev/sda"]["group_type"] == "nested"
    assert "4x mirror" in mapping["/dev/sda"]["group_layout"]
    assert mapping["/dev/sda"]["vdev"].startswith("mirror")
    assert mapping["/dev/sdh"]["group_type"] == "nested"


def test_parse_raid10_tabs():
    text = """
  pool: tank
 state: ONLINE
config:

\tNAME\tSTATE\tREAD WRITE CKSUM
\ttank\tONLINE\t0\t0\t0
\t  mirror-0\tONLINE\t0\t0\t0
\t    /dev/sda\tONLINE\t0\t0\t0
\t    /dev/sdb\tONLINE\t0\t0\t0
\t  mirror-1\tONLINE\t0\t0\t0
\t    /dev/sdc\tONLINE\t0\t0\t0
\t    /dev/sdd\tONLINE\t0\t0\t0
"""
    mapping = parse_zpool_status(text)
    assert mapping["/dev/sda"]["group_type"] == "nested"
    assert mapping["/dev/sda"]["vdev"].startswith("mirror")
    assert mapping["/dev/sdc"]["group_type"] == "nested"


def test_pool_name_with_space():
    sample = """
  pool: fast storage
 state: ONLINE
config:

        NAME           STATE     READ WRITE CKSUM
        fast storage   ONLINE       0     0     0
          mirror-0     ONLINE       0     0     0
            sdc1       ONLINE       0     0     0
            sde1       ONLINE       0     0     0
          mirror-1     ONLINE       0     0     0
            sdf1       ONLINE       0     0     0
            sdg1       ONLINE       0     0     0
"""
    mapping = parse_zpool_status(sample)
    assert mapping["sdc1"]["group"] == "fast storage"
    assert mapping["sdc1"]["group_type"] == "nested"
    assert mapping["/dev/sdc1"]["group"] == "fast storage"


def test_parse_boot_pool_status_prose():
    text = """
  pool: boot-pool
 state: ONLINE
status: One or more devices has experienced an unrecoverable error.  An
        attempt was made to correct the error.  Applications are unaffected.
action: Determine if the device needs to be replaced, and clear the errors
        using 'zpool clear' or replace the device with 'zpool replace'.
  see: https://openzfs.github.io/openzfs-docs/msg/ZFS-8000-9P
  scan: scrub repaired 100K in 00:00:06 with 0 errors on Tue Sep 29 03:45:08 2026
config:

        NAME           STATE     READ WRITE CKSUM
        boot-pool      ONLINE       0     0     0
          mirror-0     ONLINE       0     0     0
            nvme1n1p3  ONLINE       0     0     0
            nvme0n1p3  ONLINE       1     0     0

errors: No known data errors
"""
    mapping = parse_zpool_status(text)
    assert mapping["nvme1n1p3"]["group"] == "boot-pool"
    assert mapping["/dev/nvme1n1p3"]["group"] == "boot-pool"
    assert mapping["nvme0n1p3"]["group"] == "boot-pool"
    assert mapping["nvme1n1p3"]["group_type"] == "mirror"
    topo = mapping["nvme1n1p3"]["group_topology"]
    names = [child.get("name") for child in (topo.get("children") or [])]
    assert names == ["mirror-0"]
    leaves = [child.get("name") for child in topo["children"][0]["children"]]
    assert leaves == ["nvme1n1p3", "nvme0n1p3"]
    blob = str(mapping)
    assert "attempt" not in blob
    assert "using" not in blob


def test_parse_scsi_attributes():
    info = {
        "scsi_grown_defect_list": 0,
        "temperature": {"current": 31, "drive_trip": 85},
        "power_on_time": {"hours": 399},
        "scsi_start_stop_cycle_counter": {"accumulated_start_stop_cycles": 241, "accumulated_load_unload_cycles": 2556},
        "scsi_error_counter_log": {
            "read": {"errors_corrected_by_eccdelayed": 35, "total_errors_corrected": 35, "total_uncorrected_errors": 0},
            "write": {"errors_corrected_by_rereads_rewrites": 1, "total_uncorrected_errors": 0},
        },
    }
    from collector.thresholds import apply_device_thresholds
    device = {"protocol": "scsi", "smart": parse_scsi_attributes(info), "smart_passed": True, "raw_smartctl": {"exit_status": 0}}
    apply_device_thresholds(device, {})
    attrs = {item["id"]: item for item in device["smart"]}
    assert "scsi_grown_defect_list" in attrs
    assert attrs["read_errors_corrected_by_eccdelayed"]["raw"] == 35
    assert attrs["write_errors_corrected_by_rereads_rewrites"]["status"] == "ok"
    assert attrs["write_errors_corrected_by_rereads_rewrites"].get("recommended_spec") in (None, {})
    assert attrs["scsi_grown_defect_list"]["status"] == "ok"
    assert attrs["scsi_grown_defect_list"]["recommended_spec"]["source"] == "smart"
    assert attrs["temperature"]["transformed"] == "31 °C"
    assert device["status"] == "ok"


def test_scsi_grown_small_not_failed():
    info = {"scsi_grown_defect_list": 1, "scsi_error_counter_log": {"write": {"errors_corrected_by_rereads_rewrites": 1, "total_uncorrected_errors": 0}}}
    from collector.thresholds import apply_device_thresholds
    device = {"protocol": "scsi", "smart": parse_scsi_attributes(info), "smart_passed": True, "raw_smartctl": {"exit_status": 0}}
    apply_device_thresholds(device, {})
    attrs = {item["id"]: item for item in device["smart"]}
    assert attrs["scsi_grown_defect_list"]["status"] == "ok"
    assert attrs["scsi_grown_defect_list"]["recommended_spec"]["fail"] == 1
    assert attrs["write_errors_corrected_by_rereads_rewrites"]["status"] == "ok"
    assert not attrs["write_errors_corrected_by_rereads_rewrites"].get("recommended_spec")
    assert device["status"] == "ok"


def test_threshold_reform():
    from collector.thresholds import apply_device_thresholds
    chopped: dict = {
        "id": "disk-1",
        "model": "Chopped",
        "protocol": "ata",
        "smart_passed": True,
        "raw_smartctl": {"exit_status": 0},
        "smart": [{"id": "198", "name": "Offline_Uncorrectable", "raw": 72, "value": 100, "thresh": 0, "when_failed": ""}],
    }
    apply_device_thresholds(chopped, {})
    attr = chopped["smart"][0]
    assert attr["status"] == "ok"
    assert attr["threshold_source"] == "disabled"
    assert attr["recommended_spec"]["source"] == "backblaze"
    assert chopped["status"] == "ok"

    apply_device_thresholds(chopped, {"thresholds": {"devices": {"disk-1": {"198": {"mode": "custom", "op": "gte", "fail": 1}}}}})
    assert chopped["smart"][0]["status"] == "failed"
    assert chopped["status"] == "failed"
    assert "custom_threshold" in chopped["fail_reasons"]

    unknown: dict = {
        "id": "disk-2",
        "model": "YMTC SC001-256GB-B",
        "protocol": "ata",
        "smart_passed": True,
        "raw_smartctl": {"exit_status": 0},
        "smart": [{"id": "169", "name": "Unknown_Attribute", "raw": 917548, "value": 100, "thresh": 10, "when_failed": ""}],
    }
    apply_device_thresholds(unknown, {})
    assert unknown["smart"][0]["status"] == "ok"
    assert not unknown["smart"][0].get("recommended_spec")
    assert unknown["status"] == "ok"

    firmware: dict = {
        "id": "disk-3",
        "model": "X",
        "protocol": "ata",
        "smart_passed": False,
        "raw_smartctl": {"exit_status": 8},
        "smart": [{"id": "5", "name": "Reallocated_Sector_Ct", "raw": 0, "value": 100, "thresh": 50, "when_failed": ""}],
    }
    apply_device_thresholds(firmware, {})
    assert firmware["smart"][0]["status"] == "ok"
    assert firmware["status"] == "failed"
    assert firmware["smart_overall_status"] == "failed"
    assert firmware["smart_overall_ignored"] is False
    assert firmware["fail_reasons"] == ["smart_overall"]

    apply_device_thresholds(firmware, {"thresholds": {"overall": {"devices": {"disk-3": {"disabled": True}}}}})
    assert firmware["smart_overall_status"] == "failed"
    assert firmware["smart_overall_ignored"] is True
    assert firmware["status"] == "ok"
    assert firmware["fail_reasons"] == []

    past = {
        "id": "disk-4",
        "model": "X",
        "protocol": "ata",
        "smart_passed": True,
        "raw_smartctl": {"exit_status": 0},
        "smart": [{"id": "5", "name": "Reallocated_Sector_Ct", "raw": 0, "value": 100, "thresh": 50, "when_failed": "In_the_past"}],
    }
    apply_device_thresholds(past, {})
    assert past["smart"][0]["status"] == "warning"
    assert past["smart"][0]["fail_reasons"] == ["smart_past"]
    assert past["status"] == "ok"

    now = {
        "id": "disk-5",
        "model": "X",
        "protocol": "ata",
        "smart_passed": True,
        "raw_smartctl": {"exit_status": 0},
        "smart": [{"id": "5", "name": "Reallocated_Sector_Ct", "raw": 12, "value": 40, "thresh": 50, "when_failed": "FAILING_NOW"}],
    }
    apply_device_thresholds(now, {})
    assert now["smart"][0]["status"] == "failed"
    assert now["status"] == "failed"
    assert now["fail_reasons"] == ["smart_firmware"]

    now["smart_passed"] = False
    now["raw_smartctl"] = {"exit_status": 8}
    apply_device_thresholds(now, {})
    assert now["fail_reasons"] == ["smart_overall", "smart_firmware"]
    apply_device_thresholds(now, {"thresholds": {"overall": {"devices": {"disk-5": {"disabled": True}}}}})
    assert now["smart_overall_ignored"] is True
    assert now["fail_reasons"] == ["smart_firmware"]
    assert now["status"] == "failed"

    old_default = {
        "id": "disk-6",
        "model": "X",
        "protocol": "scsi",
        "smart_passed": True,
        "raw_smartctl": {"exit_status": 0},
        "smart": [{"id": "scsi_grown_defect_list", "name": "Grown Defect List", "raw": 1}],
    }
    apply_device_thresholds(old_default, {"thresholds": {"devices": {"disk-6": {"scsi_grown_defect_list": {"mode": "default", "fail": 1}}}}})
    assert old_default["smart"][0]["threshold_source"] == "disabled"
    assert old_default["status"] == "ok"

    empty_custom = {
        "id": "disk-9",
        "model": "X",
        "protocol": "ata",
        "smart_passed": True,
        "raw_smartctl": {"exit_status": 0},
        "smart": [{"id": "198", "name": "Offline_Uncorrectable", "raw": 72, "value": 100, "thresh": 0, "when_failed": ""}],
    }
    apply_device_thresholds(empty_custom, {"thresholds": {"devices": {"disk-9": {"198": {"mode": "custom", "op": "gte"}}}}})
    assert empty_custom["smart"][0]["threshold_source"] == "disabled"
    assert empty_custom["status"] == "ok"

    from collector.thresholds import validate_custom_spec
    assert validate_custom_spec({"op": "gte"}) == "thresholdBothEmpty"
    assert validate_custom_spec({"op": "gte", "warn": 10, "fail": 5}) == "thresholdOrderGte"
    assert validate_custom_spec({"op": "lte", "warn": 10, "fail": 20}) == "thresholdOrderLte"
    assert validate_custom_spec({"op": "gte", "warn": 5, "fail": 10}) is None
    assert validate_custom_spec({"op": "lte", "fail": 10}) is None

    both = {
        "id": "disk-7",
        "model": "X",
        "protocol": "ata",
        "smart_passed": True,
        "raw_smartctl": {"exit_status": 0},
        "smart": [{"id": "5", "name": "Reallocated_Sector_Ct", "raw": 12, "value": 40, "thresh": 50, "when_failed": "FAILING_NOW"}],
    }
    apply_device_thresholds(both, {"thresholds": {"devices": {"disk-7": {"5": {"mode": "custom", "op": "gte", "fail": 1}}}}})
    assert both["smart"][0]["status"] == "failed"
    assert set(both["smart"][0]["fail_reasons"]) == {"smart_firmware", "custom_threshold"}
    assert set(both["fail_reasons"]) == {"smart_firmware", "custom_threshold"}

    custom_only = {
        "id": "disk-8",
        "model": "X",
        "protocol": "ata",
        "smart_passed": True,
        "raw_smartctl": {"exit_status": 0},
        "smart": [{"id": "198", "name": "Offline_Uncorrectable", "raw": 72, "value": 100, "thresh": 0, "when_failed": ""}],
    }
    apply_device_thresholds(custom_only, {
        "thresholds": {
            "overall": {"devices": {"disk-8": {"disabled": True}}},
            "devices": {"disk-8": {"198": {"mode": "custom", "op": "gte", "fail": 1}}},
        }
    })
    assert custom_only["smart_overall_status"] == "ok"
    assert custom_only["smart"][0]["status"] == "failed"
    assert custom_only["fail_reasons"] == ["custom_threshold"]
    assert custom_only["status"] == "failed"


def test_duplicate_uuid_differs():
    devices = [
        {"model": "HGST", "serial": "SAME", "wwn": "", "path": "/dev/sda"},
        {"model": "HGST", "serial": "SAME", "wwn": "", "path": "/dev/sdb"},
    ]
    assign_unique_ids(devices)
    assert devices[0]["id"] != devices[1]["id"]


def test_assign_unique_ids_is_stable_and_unique():
    from collector.identity import stable_uuid
    devices = [
        {"model": "Model A", "serial": "SER1", "wwn": "", "path": "/dev/sda"},
        {"model": "Model B", "serial": "SER2", "wwn": "5000", "path": "/dev/sdb"},
        {"model": "Model A", "serial": "", "wwn": "", "path": "/dev/sdc"},
    ]
    first = [item["id"] for item in assign_unique_ids(devices)]
    second = [item["id"] for item in assign_unique_ids(devices)]
    assert first == second
    assert len(set(first)) == len(first)
    assert stable_uuid("Model A", "SER1", "", "") == stable_uuid(" Model A ", "SER1", "", "")


def test_nonfinite_threshold_values_are_ignored():
    from collector.thresholds import apply_device_thresholds, evaluate_spec, validate_custom_spec
    assert validate_custom_spec({"op": "gte", "warn": "NaN", "fail": "Infinity"}) == "thresholdBothEmpty"
    assert validate_custom_spec({"op": "lte", "warn": float("inf"), "fail": 10}) is None
    assert evaluate_spec({"raw": "NaN"}, {"op": "gte", "fail": 1}) == "ok"
    assert evaluate_spec({"raw": "Infinity"}, {"op": "gte", "fail": 1}) == "ok"
    device = {
        "id": "disk",
        "model": "M",
        "protocol": "ata",
        "smart_passed": True,
        "raw_smartctl": {"exit_status": 0},
        "smart": [{"id": "198", "name": "Offline_Uncorrectable", "raw": 3}],
    }
    apply_device_thresholds(device, {
        "thresholds": {
            "devices": {"disk": {"198": {"mode": "custom", "op": "gte", "warn": "NaN", "fail": "Infinity"}}},
        }
    })
    smart = device.get("smart")
    assert isinstance(smart, list) and isinstance(smart[0], dict)
    assert smart[0]["threshold_source"] == "disabled"
    assert device["status"] == "ok"


if __name__ == "__main__":
    test_parse_truenas_zpool_status()
    test_path_variants_partition_and_wwn()
    test_attach_groups_by_serial()
    test_parse_raid10_layout()
    test_parse_raid10_tabs()
    test_pool_name_with_space()
    test_parse_boot_pool_status_prose()
    test_parse_scsi_attributes()
    test_scsi_grown_small_not_failed()
    test_threshold_reform()
    test_duplicate_uuid_differs()
    print("collector grouping tests ok")


def test_parse_temp_phison_raw_celsius():
    info = {"temperature": {"current": 0}}
    attrs = [{"id": "194", "name": "Temperature_Celsius", "raw": 45, "value": 45, "transformed": "45 °C"}]
    assert parse_temp(info, attrs) == 45
    assert transform_attr({"id": "194", "raw": 45}) == "45 °C"


def test_parse_temp_packed_raw():
    info = {"temperature": {"current": 29}}
    attrs = [{"id": "194", "raw": 386547187741, "transformed": "29 °C"}]
    assert parse_temp(info, attrs) == 29
    assert transform_attr({"id": "194", "raw": 386547187741}) == "29 °C"
    assert parse_temp({}, [{"id": "194", "raw": "29 (Min/Max 2/90)"}]) == 29


def test_parse_temp_ignores_zero_current():
    info = {"temperature": {"current": 0}}
    attrs = [{"id": "194", "raw": "46"}]
    assert parse_temp(info, attrs) == 46

def test_refresh_temperature_from_smart():
    from collector.smart import refresh_temperature
    device = {'temperature': 0, 'smart': [{'id': '194', 'raw': 45, 'transformed': '45 °C'}]}
    refresh_temperature(device)
    assert device['temperature'] == 45
