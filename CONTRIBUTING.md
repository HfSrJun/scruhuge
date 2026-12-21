# Contributing

Language: [English](CONTRIBUTING.md) | [简体中文](CONTRIBUTING.zh-CN.md)

Scruhuge ships two small images: the web container stores/displays and includes a built-in local collector for
its own host; the optional collector container serves additional hosts. No bundler, no database server, no
framework. Keep it that way.

## Before you change behavior

Read `README.md` and the code for your area. The running code is the source of truth; if the README
disagrees with it, fix the README in the same pull request.

## Setup

```bash
git clone <this repository>
cd scruhuge
python -m pytest collector/test_grouping.py collector/test_metrics.py collector/test_zfs_roles.py test_auth.py test_collector_client.py test_backend_split.py -q
```

To see real grouping, run the web app on a Linux host with disks (the built-in Local collector reads that host);
optionally run a remote collector on another machine:

```bash
python mock_server.py         # http://127.0.0.1:3000, admin/admin; includes Local collection
python collector_service.py   # optional remote host: http://<host>:3100/api/report
```

The built-in Local row is always present, enabled by default and not deletable; add remote collector addresses
in System settings -> Data collectors and save. `config/` is git-ignored runtime data - reset it before opening
a pull request so local disks do not leak into screenshots. See `README.md` for the Docker build and TrueNAS
mount requirements.

## Rules that matter

- Keep changes surgical and match the style of the file you edit.
- Collectors store nothing; remote collectors only answer `/api/report`. The web container's built-in Local
  collector uses the same collection code in-process; do not let remote collectors write state.
- Every new UI string gets a key in both locale files, and no key may be reused for a second meaning.
- No data migration code. If stored JSON or SQLite is incompatible, say in the pull request that users
  should delete `config/devices.json` and `config/metrics.db`.
- Server sessions stay in memory only. Browser storage holds only the login token.
- Every new UI string gets a key in both `frontend/i18n/zh_cn.json` and `frontend/i18n/en_us.json`.
- Temperature renders as `°C`; vdev counts render with a space, e.g. `4x mirror`.
- Do not copy third-party source. Independent implementation only.
- Add a test when you change collector parsing, topology, auth, thresholds, retention, or backend pulling.
- Visually check GUI changes in a browser before opening the pull request.

## Pull requests

One behavior change per pull request. Include the command you ran to verify it, and note any config file
that users must delete after upgrading.
