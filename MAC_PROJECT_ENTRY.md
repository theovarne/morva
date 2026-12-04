# QUNORIN — Mac 项目入口

## 当前入口（2026-12-05）

当前产品为 **QUNORIN — Quantum Life Archive**，标语为 **Quantum-born. Identity endures.**。这是现有签名档案项目的展示更名：保留真实 `milono:` 身份、协议常量、`window.Milono`、`MILONO_*` 环境变量与原 IndexedDB/登记数据。源码远端仍为 `theovarne/morva`，网页 X/GitHub 入口为空。原正式域名仍为 `https://milono.xyz/`；本轮只准备 Preview，最终新域名尚未提供。

按 [README](README.md) 和 [开发说明](docs/development.md) 运行当前 Node 24.x/Worker/API 项目。品牌兼容、域名恢复与回滚见 [迁移说明](docs/qunorin-migration.md)。

## 历史机器迁移记录

以下迁移记录及 [MAC_HANDOFF.md](MAC_HANDOFF.md) 保留历史状态，不能据此判断当前线上暂停或部署状态。

这是从 Windows 当前工作目录整理的源码快照，包含未提交的项目文件。

## 目录

- `.`：Current main website source.

## 交接与启动说明

- [MAC_HANDOFF.md](MAC_HANDOFF.md)
- [NEW_MACHINE_SETUP.md](NEW_MACHINE_SETUP.md)
- [docs/brand-migration.md](docs/brand-migration.md)
- [qa/NEW_MACHINE_SETUP.pre-mac-migration.txt](qa/NEW_MACHINE_SETUP.pre-mac-migration.txt)
- [qa/mac-migration-20261011/SHA256SUMS.txt](qa/mac-migration-20261011/SHA256SUMS.txt)

Mac 克隆后，进入上述项目目录，按照对应说明安装依赖并启动。实际密钥、数据库、浏览器存档和原 Git 历史应通过单独备份迁移。

本次上传只保存源码与说明；未执行线上部署、链上交易或生产数据库写入。
