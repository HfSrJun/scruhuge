import tempfile
from pathlib import Path
import collector.metrics as metrics


def _reset_db(tmp):
    metrics._CONN = None
    metrics.DB_PATH = Path(tmp) / "metrics.db"
    if metrics.DB_PATH.exists():
        metrics.DB_PATH.unlink()


def test_layout_spacing():
    from collector.smart import classify_pool_layout
    assert classify_pool_layout(["mirror", "mirror", "mirror", "mirror"]) == ("nested", "4x mirror")
    assert classify_pool_layout(["raidz2"]) == ("raidz2", "raidz2")


def test_retention_disabled_keeps_data():
    tmp = tempfile.mkdtemp()
    _reset_db(tmp)
    now = 1_700_000_000_000
    devices = [{"id": "d1", "online": True, "temperature": 30, "smart": [{"id": "5", "raw": 1}]}]
    metrics.record_devices(devices, now, {})
    stats = metrics.db_stats()
    assert stats["samples"] == 1
    assert stats["metric_rows"] == 2
    deleted = metrics.prune_retention({}, now)
    assert deleted == 0
    assert metrics.db_stats()["samples"] == stats["samples"]


def test_retention_duration_and_device_samples():
    tmp = tempfile.mkdtemp()
    _reset_db(tmp)
    now = 1_700_000_000_000
    day = 24 * 3600 * 1000
    for i in range(5):
        metrics.record_devices(
            [{"id": "d1", "online": True, "temperature": 20 + i, "smart": []}],
            now - (4 - i) * day,
            {},
        )
    assert metrics.db_stats()["samples"] == 5
    deleted = metrics.prune_retention({"enable_duration": True, "duration_days": 1}, now)
    assert deleted == 3
    assert metrics.db_stats()["samples"] == 2
    metrics.record_devices(
        [{"id": "d1", "online": True, "temperature": 40}],
        now,
        {"enable_samples_device": True, "max_samples_device": 1},
    )
    assert metrics.db_stats()["samples"] == 1


def test_retention_total_samples_leaves_other_disk():
    tmp = tempfile.mkdtemp()
    _reset_db(tmp)
    now = 1_700_000_000_000
    for i in range(3):
        metrics.record_devices([{"id": "a", "online": True, "temperature": 10 + i}], now + i, {})
        metrics.record_devices([{"id": "b", "online": True, "temperature": 20 + i}], now + i + 10, {})
    assert metrics.db_stats()["samples"] == 6
    deleted = metrics.prune_retention({"enable_samples_device": True, "max_samples_device": 2}, now + 100)
    assert deleted == 2
    stats = metrics.device_metric_stats()
    assert stats["a"]["samples"] == 2
    assert stats["b"]["samples"] == 2
    deleted = metrics.prune_retention({"enable_samples_total": True, "max_samples_total": 3}, now + 100)
    assert deleted == 1
    assert metrics.db_stats()["samples"] == 3


def test_device_metric_stats():
    tmp = tempfile.mkdtemp()
    _reset_db(tmp)
    now = 1_700_000_000_000
    metrics.record_devices(
        [
            {"id": "a", "online": True, "temperature": 10, "smart": [{"id": "5", "raw": 1}]},
            {"id": "b", "online": True, "temperature": 20},
        ],
        now,
        {},
    )
    stats = metrics.device_metric_stats()
    assert stats["a"]["samples"] == 1
    assert stats["a"]["metric_rows"] == 2
    assert stats["b"]["samples"] == 1
    assert stats["a"]["bytes"] > 0


def test_samples_count_collection_events_not_smart_attributes():
    tmp = tempfile.mkdtemp()
    _reset_db(tmp)
    base = 1_700_000_000_000
    device = {
        "id": "d1",
        "online": True,
        "temperature": 31,
        "smart": [{"id": "5", "raw": 1}, {"id": "194", "raw": 10}, {"id": "197", "raw": 0}, {"id": "198", "raw": 0}],
    }
    metrics.record_devices([device], base, {})
    device["temperature"] = 32
    device["smart"][1]["raw"] = 12
    metrics.record_devices([device], base + 3600_000, {})
    stats = metrics.db_stats()
    assert stats["samples"] == 2
    assert stats["metric_rows"] == 10
    assert metrics.device_metric_stats()["d1"]["samples"] == 2

    deleted = metrics.prune_retention({"enable_samples_device": True, "max_samples_device": 1}, base + 3600_000)
    assert deleted == 1
    stats = metrics.db_stats()
    assert stats["samples"] == 1
    assert stats["metric_rows"] == 5


def test_numeric_value_ignores_nonfinite_numbers():
    assert metrics.numeric_value("NaN") is None
    assert metrics.numeric_value("Infinity") is None
    assert metrics.numeric_value(float("nan")) is None
    assert metrics.numeric_value(float("inf")) is None
    assert metrics.numeric_value(True) == 1.0
    assert metrics.numeric_value("42 C") == 42.0


def test_retention_spec_is_finite_and_bounded():
    spec = metrics.normalize_retention({
        "duration_days": 0,
        "max_samples_device": -5,
        "max_samples_total": 10 ** 99,
        "max_mb_device": "bad",
        "max_mb_total": float("inf"),
        "enable_duration": "yes",
    })
    assert spec["duration_days"] == 1
    assert spec["max_samples_device"] == 1
    assert spec["max_samples_total"] == 100000000
    assert spec["max_mb_device"] == 256
    assert spec["max_mb_total"] == 1024
    assert spec["enable_duration"] is True


def test_downsample_respects_limit():
    points = [{"t": index, "v": index} for index in range(100)]
    for limit in (1, 2, 3, 10, 80):
        result = metrics.downsample(points, limit)
        assert len(result) <= limit
        assert result[-1] == points[-1]
    assert metrics.downsample(points, 0) == []


def test_fixed_history_uses_daily_average_and_interpolation():
    tmp = tempfile.mkdtemp()
    _reset_db(tmp)
    now = 1_700_000_000_000
    bounds = metrics.history_bounds(now, "week")
    assert len(bounds) == 7
    day_one = bounds[1][0]
    day_five = bounds[5][0]
    metrics.record_devices([{"id": "d1", "online": True, "temperature": 20}], day_one + 60_000, {})
    metrics.record_devices([{"id": "d1", "online": True, "temperature": 40}], day_five + 60_000, {})
    device = {"id": "d1", "smart": []}
    metrics.attach_history(device, now, "week")
    history = device["temp_history"]
    assert len(history) == 7
    assert [point["v"] for point in history] == [20.0, 20.0, 25.0, 30.0, 35.0, 40.0, 40.0]
    assert [point["interpolated"] for point in history] == [True, False, True, True, True, False, True]
    assert history[-1]["t"] == bounds[-1][0]


def test_fixed_history_month_uses_all_samples_in_day_and_local_timezone():
    tmp = tempfile.mkdtemp()
    _reset_db(tmp)
    bounds = metrics.history_bounds(1_700_000_000_000, "month")
    assert len(bounds) == 30
    now = bounds[-1][0] + 12 * 3600 * 1000
    metrics.record_devices(
        [{"id": "d1", "online": True, "temperature": 24, "smart": [{"id": "5", "raw": 2}]}],
        bounds[-1][0] + 1000,
        {},
    )
    metrics.record_devices(
        [{"id": "d1", "online": True, "temperature": 36, "smart": [{"id": "5", "raw": 4}]}],
        bounds[-1][0] + 2 * 3600 * 1000,
        {},
    )
    device = {"id": "d1", "smart": [{"id": "5"}]}
    metrics.attach_history(device, now, "month")
    temp = device["temp_history"]
    assert len(temp) == 30 and temp[-1]["v"] == 30.0 and temp[-1]["interpolated"] is False
    assert temp[0]["interpolated"] is True and temp[0]["v"] == 30.0
    assert device["smart"][0]["history"][-1]["v"] == 3.0


def test_fixed_history_year_has_twelve_month_averages():
    tmp = tempfile.mkdtemp()
    _reset_db(tmp)
    now = 1_700_000_000_000
    bounds = metrics.history_bounds(now, "year")
    assert len(bounds) == 12
    metrics.record_devices([{"id": "d1", "online": True, "temperature": 10}], bounds[0][0] + 1000, {})
    metrics.record_devices([{"id": "d1", "online": True, "temperature": 40}], bounds[-1][0] + 1000, {})
    metrics.record_devices([{"id": "d1", "online": True, "temperature": 60}], bounds[-1][0] + 3_600_000, {})
    device = {"id": "d1", "smart": []}
    metrics.attach_history(device, now, "year")
    history = device["temp_history"]
    assert len(history) == 12
    assert history[0]["v"] == 10.0 and history[0]["interpolated"] is False
    assert history[-1]["v"] == 50.0 and history[-1]["interpolated"] is False
    assert history[1]["interpolated"] is True and 10.0 < history[1]["v"] < 50.0


def test_metrics_ignore_malformed_devices_and_attributes():
    tmp = tempfile.mkdtemp()
    _reset_db(tmp)
    now = 1_700_000_000_000
    recorded = metrics.record_devices(
        [
            None,
            "bad",
            {"id": "", "online": True, "temperature": 30},
            {
                "id": "a",
                "online": True,
                "temperature": "NaN",
                "power_on_hrs": "Infinity",
                "smart": [None, "bad", {"id": "5", "raw": "NaN"}, {"id": "6", "raw": 3}],
            },
        ],
        now,
        {},
    )
    assert recorded == 1
    device = {"id": "a", "smart": [None, "bad", {"id": "6"}]}
    metrics.attach_history(device, now, "month")
    assert device["temp_history"] == []
    smart = device.get("smart")
    assert isinstance(smart, list) and isinstance(smart[2], dict)
    history = smart[2].get("history")
    assert isinstance(history, list) and isinstance(history[-1], dict)
    assert len(history) == 30
    assert history[0]["interpolated"] is True
    assert history[-1]["v"] == 3.0


if __name__ == "__main__":
    test_layout_spacing()
    test_retention_disabled_keeps_data()
    test_retention_duration_and_device_samples()
    test_retention_total_samples_leaves_other_disk()
    test_device_metric_stats()
    print("metrics retention tests ok")
