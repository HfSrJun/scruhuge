## What changes

- 

## Why

## How to verify

```
python -m pytest collector/test_grouping.py collector/test_metrics.py collector/test_zfs_roles.py test_auth.py test_collector_client.py test_backend_split.py -q
```

Which pages did you open in a browser, and what did you verify?

## Checklist

- [ ] Behavior, API, config, permission, or release changes are documented under `docs/`
- [ ] New UI strings exist in both `frontend/i18n/zh_cn.json` and `frontend/i18n/en_us.json`
- [ ] Collector parsing, topology, auth, thresholds, retention, or backend-pulling changes have a test
- [ ] GUI changes were checked visually in both locales
- [ ] No demo or scratch file (`_*.py`, fake disks, test-only fixtures) is included
- [ ] No migration code; users told to delete `config/devices.json` / `config/metrics.db` if needed
- [ ] No build output, runtime data, or caches committed
