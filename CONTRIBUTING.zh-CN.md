# 贡献指南

语言：[English](CONTRIBUTING.md) | [简体中文](CONTRIBUTING.zh-CN.md)

Scruhuge 由两个小型镜像组成：Web 容器负责存储与展示，并内置采集器采集所在主机的数据；可选的采集器容器用于其他主机。项目不使用打包器、数据库服务器或框架，请保持这一简洁结构。

## 修改行为之前

阅读 `README.md` 与你要修改部分的代码。运行中的代码是最终依据；如果 README 与实际行为不一致，请在同一个 Pull Request 中修正 README。

## 开发环境

```bash
git clone <this repository>
cd scruhuge
python -m pytest collector/test_grouping.py collector/test_metrics.py collector/test_zfs_roles.py test_auth.py test_collector_client.py test_backend_split.py -q
```

如需查看真实的分组效果，请在挂有硬盘的 Linux 主机上运行 Web 应用（内置“本地”采集器会读取该主机）；也可以选择在另一台机器上运行远程采集器：

```bash
python mock_server.py         # http://127.0.0.1:3000，admin/admin；包含内置本地采集
python collector_service.py   # 可选远程主机：http://<host>:3100/api/report
```

内置“本地”采集器条目始终存在，默认启用且不可删除；在“系统设置 → 数据采集器”中添加远程采集器地址并保存。`config/` 是被 git 忽略的运行数据，提交 Pull Request 前请重置它，避免本地硬盘信息出现在截图或其他产物中。Docker 构建与 TrueNAS 挂载要求见 `README.md`。

## 重要规则

- 改动保持聚焦，遵循所编辑文件的现有风格。
- 采集器不保存任何状态；远程采集器只响应 `/api/report`。Web 容器内置的“本地”采集器在同一进程内复用相同采集代码，不要允许远程采集器写入状态。
- 每个新增界面文案都必须在两个语言文件中添加对应的 key，且一个 key 不能复用于另一种含义。
- 不编写数据迁移代码。如果存储的 JSON 或 SQLite 不兼容，请在 Pull Request 中说明用户应删除 `config/devices.json` 与 `config/metrics.db`。
- 服务端会话只保存在内存中。浏览器存储只保留登录凭证。
- 每个新增界面文案都要同时添加到 `frontend/i18n/zh_cn.json` 与 `frontend/i18n/en_us.json`。
- 温度显示为 `°C`；vdev 数量显示时保留空格，例如 `4x mirror`。
- 不要复制第三方源码，只做独立实现。
- 修改采集器解析、拓扑、认证、阈值、数据保留或后端拉取逻辑时，请补充测试。
- 提交 Pull Request 前，请在浏览器中实际检查界面改动。

## Pull Request

每个 Pull Request 只包含一项行为变更。请写明你用于验证的命令，并列出升级后用户需要删除的配置文件。
