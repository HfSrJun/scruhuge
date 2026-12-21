# Scruhuge

Scruhuge is an independent, self-hosted SMART disk health monitoring tool for Linux. Inspired by scrutiny ([project page](https://github.com/Analog-Devices-UK/scrutiny)), it aims for a more comprehensive feature set. Its interface, collector, and storage layer are original implementations. It continuously records disk health history, presents array topology, and notifies you by email when a drive needs attention.

Scruhuge 是一款独立的、可自托管的 Linux 硬盘健康检测工具。它受到 scrutiny 启发（[项目主页](https://github.com/Analog-Devices-UK/scrutiny)），但功能设计上更加全面。界面、采集器与存储层均为原创实现。它会持续记录硬盘健康历史、呈现阵列拓扑，并在硬盘出现异常时通过邮件通知你。

## Screenshots / 界面预览

Below are the dashboard in English with the light theme, the drag-and-drop layout editor in motion, and a disk detail page in Chinese with the dark theme.

下面依次展示英文浅色主题的仪表盘、拖放式布局编辑动图，以及中文深色主题的硬盘详情页。

![English dashboard in light theme / 英文浅色主题仪表盘](docs/images/dashboard.png)

![Drag-and-drop layout editing / 拖放式布局编辑](docs/images/layout-drag.gif)

![Chinese disk detail page in dark theme / 中文深色主题硬盘详情页](docs/images/disk-detail-zh.png)

## Highlights / 特点

- **Highly customizable layout.** Rearrange disk and text cards by drag and drop, with card columns that adapt to the screen automatically. Adapted for mobile browsers, with support for editing the layout on mobile devices. Text cards, card borders, theme, hidden disks, and more can all be adjusted to your preference.
- **高度可自定义的界面。** 支持拖放重排硬盘卡片与文本卡片，卡片列数可随屏幕自适应。适配移动端浏览器，支持移动端修改布局。文本卡片、卡片彩边、主题与隐藏设备等均可按个人偏好调整。

- **Multi-device by design.** The web image includes a built-in Local collector for its own host. Deploy lightweight collectors on other Linux machines to manage multiple devices from one dashboard; each collector can be enabled or disabled independently.
- **原生支持多设备。** Web 镜像内置“本地”采集器，直接采集所在主机的硬盘；在其他 Linux 机器上部署轻量采集器后，即可在一个仪表盘中统一管理多台设备，各采集器均可单独停用或启用。

- **Clear array topology.** ZFS pools and mdadm arrays are presented in layers by device and array. Multiple ZFS vdev types are recognized and their topology is shown.
- **清晰的阵列拓扑。** 按设备、阵列分层展示 ZFS 池与 mdadm 阵列。可识别ZFS池的多种VDEV类型并显示其拓扑。

- **Reliable health assessment.** SMART self-assessment, user-defined attribute and temperature thresholds, full history, per-attribute charts, and flexible email alert rules with cooldowns or schedules.
- **可靠的健康判定。** 支持 SMART 自检、自定义属性与温度阈值、完整历史记录、单项属性曲线，以及带冷却时间或定时规则的邮件告警。

- **Localized and theme-aware.** Includes a multilingual framework so the community can submit or edit language files; supports light and dark themes, or following the system theme.
- **本地化与主题适配。** 内置多语言框架，社区可提交或修改语言文件；支持浅色、深色主题或跟随系统。

- **Simple to run.** No external database or message queue: two linux/amd64 images, one config volume, and nothing but Python and static front-end assets.
- **部署简单。** 无需外部数据库或消息队列，仅需两个 linux/amd64 镜像与一个配置卷，完全由 Python 与静态前端资源构成。

## Deployment / 部署

Images are published on Docker Hub as `hfsr/scruhuge-web` and `hfsr/scruhuge-collector` (`linux/amd64`). The web image includes the built-in Local collector, so a single machine only needs the web container; run the collector container on additional disk hosts.

镜像发布在 Docker Hub：`hfsr/scruhuge-web` 与 `hfsr/scruhuge-collector`（`linux/amd64`）。Web 镜像已内置“本地”采集器，单机部署只需运行 Web 容器；如需管理其他挂有硬盘的主机，再运行采集器容器。

### Web container / Web 容器

Run with `docker run`:

使用 `docker run` 启动：

```bash
docker run -d --name scruhuge-web --restart unless-stopped \
  --privileged --pid=host -p 3000:3000 \
  -v /path/to/scruhuge/config:/opt/scruhuge/config \
  -v /dev:/dev:ro -v /run/udev:/run/udev:ro -v /:/host:ro \
  -e SCRUHUGE_HOST_ROOT=/host -e TZ=Asia/Shanghai \
  hfsr/scruhuge-web:latest
```

Or save the following as `compose.yaml` and run `docker compose up -d` (on TrueNAS SCALE, point the config volume at a dataset such as `/mnt/POOL/DATASET`):

也可以将以下内容保存为 `compose.yaml` 并运行 `docker compose up -d`（TrueNAS SCALE 下将配置卷指向数据集路径，例如 `/mnt/POOL/DATASET`）：

```yaml
services:
  scruhuge-web:
    image: hfsr/scruhuge-web:latest
    container_name: scruhuge-web
    restart: unless-stopped
    privileged: true
    pid: host
    ports:
      - "3000:3000"
    volumes:
      - /path/to/scruhuge/config:/opt/scruhuge/config
      - /dev:/dev:ro
      - /run/udev:/run/udev:ro
      - /:/host:ro
    environment:
      TZ: Asia/Shanghai
      SCRUHUGE_HOST_ROOT: /host
```

To change the listen port, edit the host side of `-p 3000:3000` (or `ports` in the compose file), for example `-p 8080:3000`. To change where configuration and history are stored, edit the host side of `-v /path/to/scruhuge/config:/opt/scruhuge/config` (or the config volume in compose). Then open `http://<host>:<port>`.

如需修改访问端口，调整 `-p 3000:3000` 中冒号左侧的宿主机端口（或 compose 文件中的 `ports`），例如 `-p 8080:3000`。如需修改配置与历史数据的存储位置，调整 `-v /path/to/scruhuge/config:/opt/scruhuge/config` 冒号左侧的宿主机路径（或 compose 文件中的配置卷路径）。随后访问 `http://<主机>:<端口>`。

Default accounts are `admin/admin` and `viewer/viewer`; change their passwords after the first login.

默认账号为 `admin/admin` 与 `viewer/viewer`，首次登录后请修改密码。

### Collector container / 采集器容器

On each additional Linux host, run:

在每台额外的 Linux 主机上运行：

```bash
docker run -d --name scruhuge-collector --restart unless-stopped \
  --privileged --pid=host -p 3100:3100 \
  -v /dev:/dev:ro -v /run/udev:/run/udev:ro -v /:/host:ro \
  -e SCRUHUGE_HOST_ROOT=/host -e TZ=Asia/Shanghai \
  -e SCRUHUGE_COLLECTOR_TOKEN=<shared-secret> \
  hfsr/scruhuge-collector:latest
```

Or save the following as `collector-compose.yaml` and run `docker compose -f collector-compose.yaml up -d`. To change the port, edit the host side of `-p 3100:3100` (or `ports` in the compose file). Set `SCRUHUGE_COLLECTOR_TOKEN` to the same shared secret in the container and under **System settings → Data collectors** in the web UI; leave it empty on both sides to disable authentication.

也可以将以下内容保存为 `collector-compose.yaml` 并运行 `docker compose -f collector-compose.yaml up -d`。如需修改端口，调整 `-p 3100:3100` 冒号左侧的宿主机端口（或 compose 文件中的 `ports`）。在容器环境变量和 Web 界面“系统设置 → 数据采集器”中填写相同的 `SCRUHUGE_COLLECTOR_TOKEN`；两边都留空则关闭鉴权。

```yaml
services:
  scruhuge-collector:
    image: hfsr/scruhuge-collector:latest
    container_name: scruhuge-collector
    restart: unless-stopped
    privileged: true
    pid: host
    ports:
      - "3100:3100"
    volumes:
      - /dev:/dev:ro
      - /run/udev:/run/udev:ro
      - /:/host:ro
    environment:
      TZ: Asia/Shanghai
      SCRUHUGE_HOST_ROOT: /host
      SCRUHUGE_COLLECTOR_TOKEN: ${SCRUHUGE_COLLECTOR_TOKEN:-}
```

## Configuration and data / 配置与数据

All runtime state lives in the single config volume mapped to `/opt/scruhuge/config`:

所有运行状态都保存在映射到 `/opt/scruhuge/config` 的单个配置卷中：

| File / 文件 | Contents / 内容 |
| --- | --- |
| `system.json` | Accounts, collectors and keys, pull interval, SMTP, mail rules, layout / 账户、采集器与密钥、拉取间隔、SMTP、邮件规则、布局 |
| `devices.json` | Disk inventory and array topology / 硬盘清单与阵列拓扑 |
| `metrics.db` | SMART history in SQLite / SQLite 中的 SMART 历史 |
| `backend-state.json` | Last pull result per collector / 各采集器上次拉取结果 |
| `user-prefs.json` | Per-user settings, including the mobile profile / 每用户设置（含移动端档案） |
| `collector-state.json` | Enabled/disabled state for collectors / 采集器启用状态 |
| `mail/` | Queued and sent messages / 待发送与已发送邮件 |

There is no automatic migration. If stored files become incompatible after an upgrade, delete `devices.json` and `metrics.db` and restart; accounts and settings stay in `system.json`. Browser-side storage holds only the login token.

不提供自动迁移。升级后若旧文件不兼容，删除 `devices.json` 与 `metrics.db` 并重启即可；账户和设置仍保存在 `system.json`。客户端仅保存登录凭证。

## Local development / 本地开发

For UI work, run the server from the repository root with `python mock_server.py` and open `http://127.0.0.1:3000`; `start-scruhuge.bat` does the same on Windows. Windows has no `smartctl`, so the built-in Local collector finds no disks unless a remote collector is added. This is a development convenience, not a deployment method. Empty `config/` before opening a pull request.

进行界面开发时，可在仓库根目录运行 `python mock_server.py`，然后打开 `http://127.0.0.1:3000`；Windows 上也可以使用 `start-scruhuge.bat`。Windows 没有 `smartctl`，因此内置“本地”采集器找不到硬盘，除非添加远程采集器。这只是开发辅助方式，不是部署方案。提交 PR 前请清空 `config/`。

## Contributing / 贡献指南

Contributions are welcome: bug fixes, new tests, documentation, and translations. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup and pull request expectations (also available in [简体中文](CONTRIBUTING.zh-CN.md)).

欢迎贡献代码、测试、文档与翻译。开发环境与 PR 约定见 [CONTRIBUTING.zh-CN.md](CONTRIBUTING.zh-CN.md)（[English](CONTRIBUTING.md)）。

Run the test suite from the repository root before submitting, and visually check any UI or copy changes in a browser; use English as the reference language:

提交前请在仓库根目录运行测试；涉及界面或文案的改动还应在浏览器中实际检查，语言以英文为准。

```bash
python -m pytest collector/test_grouping.py collector/test_metrics.py collector/test_zfs_roles.py test_auth.py test_collector_client.py test_backend_split.py -q
```

### Translating / 翻译贡献

UI strings live in `frontend/i18n/en_us.json` and `frontend/i18n/zh_cn.json`. Each locale file is a JSON object with `code`, `name`, and `messages` fields. To add or change a string, update the same key in both files; never reuse a key for a different meaning, and keep placeholders such as `{n}` intact. Missing keys fall back to `en_us`, then to the raw key—English is the default fallback.

界面文案位于 `frontend/i18n/en_us.json` 与 `frontend/i18n/zh_cn.json`。每个语言文件都是包含 `code`、`name`、`messages` 三个字段的 JSON 对象。新增或修改文案时，请在两个文件中同步更新同一个 key；不要用同一个 key 表示不同含义，并保留 `{n}` 等占位符。缺失的 key 会先回退到 `en_us`，再回退为 key 本身，英文是默认回退语言。

To add a new language, create `frontend/i18n/<code>.json` with the same three fields and a matching `code`. The server discovers it through `/api/locales` and adds it to the language selector automatically—no JavaScript changes are needed.

如需添加新语言，只需创建 `frontend/i18n/<code>.json`，填入相同的三个字段并让文件名与 `code` 一致。服务端会通过 `/api/locales` 自动发现该文件，语言下拉框也会自动列出，无需修改 JavaScript。

To submit a translation: fork the repository, create a branch, edit the JSON files, start the app, switch to your language, and inspect the affected pages. Empty `config/` before committing, and never include runtime data, real host names, personal screenshots, or secrets. Open a pull request describing what you changed and how you verified it.

提交翻译的流程：fork 仓库并创建分支，修改对应 JSON 文件，启动应用切换到目标语言检查相关页面；提交前清空 `config/`，不要附带运行数据、真实主机名、含个人信息的截图或任何密钥。随后发起 Pull Request，说明修改内容与验证方式。

## Releases / 发版

To release, maintainers only need to publish a new tag and GitHub Release. The [release workflow](.github/workflows/release.yml) runs on every published release, builds both `linux/amd64` images, and pushes them to Docker Hub as `hfsr/scruhuge-web:<tag>`, `hfsr/scruhuge-web:latest`, `hfsr/scruhuge-collector:<tag>`, and `hfsr/scruhuge-collector:latest`.

发版时只需在 GitHub 上创建并发布带新标签的 Release。[发布工作流](.github/workflows/release.yml) 会在每次 Release 发布后自动运行，构建两个 `linux/amd64` 镜像并推送到 Docker Hub：`hfsr/scruhuge-web:<tag>`、`hfsr/scruhuge-web:latest`、`hfsr/scruhuge-collector:<tag>`、`hfsr/scruhuge-collector:latest`。

## License / 许可证

Scruhuge is released under the [MIT License](LICENSE). Copyright (c) 2026 HfSr.

Scruhuge 采用 [MIT 许可证](LICENSE) 发布，版权归 HfSr 所有（Copyright (c) 2026 HfSr）。
