# QUNORIN 新机器使用说明

更新日期：2026-12-05，Asia/Shanghai。历史迁移背景、架构、Git 状态、安全清单、私密仓库准备和部署位置见 [Windows 到 Mac 交接说明](MAC_HANDOFF.md)。

## Mac 快速启动

安装 Node.js 24 和 Git，在项目根目录执行：

```bash
npm ci
npm run build
npm run dev
```

打开 `http://127.0.0.1:4173/`。停止用 Ctrl+C。静态可编辑源码就在 `dist/`，必须保留；不要迁移 Windows 的 node_modules。

## 浏览器测试

```bash
unset MILONO_CHROME MILONO_TEST_URL
npx playwright install chromium
npm test
```

测试自动使用隔离本地 4187 端口与临时 SQLite。当前变量名为 `MILONO_PORT`、`PORT`、`MILONO_CHROME`、`MILONO_TEST_URL`，不是旧 AMEBA 变量。生产运行需已有持久化云登记服务；本地默认 `.local/quantum.sqlite`。配置见 [后端](docs/quantum-server.md)。

## 当前状态

当前品牌为 **QUNORIN**，副标题 **Quantum Life Archive**，标语 **Quantum-born. Identity endures.**。沿用用户提供的米白/陶土橙角色，CA 为空，网页 X/GitHub 入口为空。当前是实际 Worker 签名与登记档案，个人加密密钥存在原 IndexedDB，公开档案与加密备份分开。保留 `window.Milono`、`MILONO_*`、真实 `milono:` ID 与既有协议/数据库命名空间。实际源码远端仍为 `theovarne/morva`。正式站仍为 `https://milono.xyz/`；QUNORIN 本轮准备 Preview，最终新域名尚未提供。见 [品牌/域名迁移](docs/qunorin-migration.md)。

`MAC_HANDOFF.md` 记录的是 2026-10-11 的迁移状态，其中暂停信息不代表当前线上状态。开发和测试无需重新部署网站。

更换机器前先保存源码和 Git 历史，并核对目标私密仓库权限。历史迁移时遇到的远端访问问题见交接说明；当前权限以实际登录后检查为准。

旧版本说明的完整备份位于被忽略的 `qa/NEW_MACHINE_SETUP.pre-mac-migration.txt`，包含旧机路径，仅供本机追溯，不应上传。
