# 云枢电商管理后台

这里包含管理界面、Go 服务、模型目录和任务插件。运营人员用它查看工作台任务、调整并发上限和零售价，核对钱包流水，并管理创作素材。创作者日常使用的网页和小程序由[工作台主项目](../../README.md)提供。

| 操作 | 入口与结果 |
| --- | --- |
| 排查生成失败 | 在任务列表找到任务，结合用量日志核对模型、状态和计费。查看任务需要管理员权限，取消任务需要超级管理员权限。 |
| 调整模型价格 | 先在模型目录核对计价单位与参数。超级管理员在零售价页面保存调整时，后台会检查版本，避免覆盖其他人的修改。 |
| 限制并发 | 查看工作台并发配置，按实际渠道容量设置上限。工作台需要启用后台控制和统一钱包才能联动。 |
| 核对一笔扣费 | 根据任务标识对照预占、结算或退回记录。钱包、支付和短信分别配置，各自的服务密钥只在服务端使用。 |

[工作台图解](../../README.md) · [全栈安装与接入](../../docs/SETUP.md) · [上游管理界面的示例图](assets/screenshots/) · [接口文档](docs/openapi/)

## 单独启动管理后台

从仓库根目录进入 `backend/ecommerce-api`。准备 Go 1.26、Bun 和一个专供管理后台使用的 PostgreSQL 空库。数据库账号需要有建表和迁移权限。工作台的 Node 服务使用另一套数据库配置。以下命令适用于 macOS 或 Linux。

### 1. 构建

```sh
cd backend/ecommerce-api
(
  set -e
  (cd web && bun install --frozen-lockfile && bun run build)
  mkdir -p yunshu/.data/bin yunshu/.data/logs
  GOWORK=off go build -o yunshu/.data/bin/ecommerce-api .
)
```

Go 会把 `web/dist/index.html` 和静态资源编进可执行文件。遇到 `pattern web/dist: no matching files found` 时，先检查前端构建。主模块通过 `replace` 引用同级的 `relaykit` 和 `tokenkit`，这两个目录也要随源码保留。

### 2. 配置并运行

在干净的终端会话中，先通过本机私有配置或密钥管理器设置三个变量。下方只列格式，不要直接使用示例值。服务启动时会执行数据库迁移，请先核对目标库。

| 变量 | 设置方法 |
| --- | --- |
| `SQL_DSN` | 使用形如 `postgresql://USER:PASSWORD@127.0.0.1:5432/ecommerce_admin?sslmode=disable` 的地址。该示例仅用于本机回环连接。远程数据库应设置证书验证。 |
| `SESSION_SECRET` | 生成并保存一份独立随机值。可使用 `openssl rand -hex 32`。 |
| `CRYPTO_SECRET` | 另生成一份随机值并持久保存。重启时使用原值。 |

```sh
(
  set -eu
  case "$SQL_DSN" in
    postgres://*|postgresql://*) ;;
    *) echo '请先配置管理后台专用的 PostgreSQL 连接地址' >&2; exit 1 ;;
  esac
  : "${SESSION_SECRET:?请配置会话密钥}" "${CRYPTO_SECRET:?请配置加密密钥}"
  export SQL_DSN SESSION_SECRET CRYPTO_SECRET
  export HOST=127.0.0.1 PORT=4181 YUNSHU_VIDEO_MODE=1
  export GIN_MODE=release DEFAULT_LANGUAGE=zh-CN
  export TASK_PLUGIN_ENABLED=true UPDATE_TASK=false GENERATE_DEFAULT_TOKEN=false
  export CHANNEL_TEST_ENABLED=false CHANNEL_UPSTREAM_MODEL_UPDATE_TASK_ENABLED=false
  export LOG_SQL_DSN='' REDIS_CONN_STRING='' ENABLE_PPROF=false
  cd yunshu/.data
  exec ./bin/ecommerce-api --log-dir ./logs
)
```

在浏览器打开 [http://127.0.0.1:4181](http://127.0.0.1:4181)，按照初始化页面创建首个管理员。另开终端检查结果。

```sh
curl -fsS http://127.0.0.1:4181/api/status
curl -fsS http://127.0.0.1:4181/api/setup
curl -fsS http://127.0.0.1:4181/api/yunshu-video/capabilities
```

`/api/status` 返回 `success: true` 表明服务可响应。完成初始化后，`/api/setup` 的 `data.status` 应为 `true`。能力接口列出已启用的支付和云存储等功能，未配置时对应开关会关闭。上述操作不提交生成任务。

如果希望工作台在开发时一起启动管理后台，请改用[全栈安装说明的第 4 节](../../docs/SETUP.md)。启动器从 `ECOMMERCE_DATABASE_URL` 读取管理库连接，并读取私有文件 `yunshu/.data/runtime-secrets.json`。两种启动方式不要同时占用 4181 端口。目录中的上游 Compose 和旧版网关启动器使用其他默认值，请按本文配置本项目。

## 可选接入

| 目的 | 管理后台配置 |
| --- | --- |
| 共享运营内容 | 通过 `CREATION_CONTENT_DIR` 指定持久化目录，工作台设置对应的内容服务地址。 |
| 统一钱包 | 设置双方共用的 `ECOMMERCE_WALLET_KEY`，至少 32 个字符。独立启动时若未设置，服务不会注册内部钱包路由。 |
| 短信验证码 | 通过 `ECOMMERCE_OTP_KEY` 连接工作台的验证码服务，另配短信供应商。密钥为 32 至 256 位字母、数字、下划线或连字符。 |
| 查看云端素材 | 参照 [OSS 桥接模板](yunshu/oss-bridge.example.json) 创建仅服务账号可读的私有配置，使用 `YUNSHU_OSS_BRIDGE_CONFIG` 指向该文件。构建管理界面时设置 `VITE_YUNSHU_ARTIFACT_HOST`，运行 Go 时设置 `YUNSHU_ARTIFACT_HOST`。两者应为同一 HTTPS 主机名，无协议和路径。默认 `oss.example.invalid` 仅作占位。 |
| 核对模型目录 | 从本目录运行 `node yunshu/catalog/sync-catalog.mjs --check`，比对源目录、接口约定、价格表与 Go 内嵌镜像。 |

### 公开样例的边界

- 公开目录保留了模型标识、参数、零售价和计价单位。示例渠道使用虚构编号，零售价表中的示例采购成本按零售价的 75% 计算。部署时按供应商合同替换渠道与成本，并重新核对账单与费率。
- 本仓库包含代码、测试、模板与构建依赖清单。数据库、账户、商户证书、密钥、真实流水、用户媒体、构建产物和特定服务器的迁移或恢复脚本不属于公开示例。
- 前端测试可在 `web` 下运行 `bun run test`。Go 侧部分集成测试需要独立、可丢弃的测试库。未设置 `ECOMMERCE_RETAIL_TEST_DSN` 时，相关零售价数据库测试会跳过。仅为该组测试使用 `host=/tmp` 且库名前缀为 `codex_ecommerce_price_link_` 的本机测试库。

## 源码与许可

此目录是 [QuantumNous/new-api](https://github.com/QuantumNous/new-api) 的修改版。2026 年 12 月 14 日整理公开源码时保留了电商任务、计费、身份、模型目录和管理界面的改动，并将专用存储地址、测试环境标识和采购数据替换为可配置项或样例。可查阅[原分支说明](README.fork.md)与[上游说明](README.upstream.md)。

Frontend design and development by New API contributors.

本目录沿用 GNU AGPL v3.0。请保留 [LICENSE](LICENSE)、[NOTICE](NOTICE)、[第三方许可](THIRD-PARTY-LICENSES.md) 和界面中的上游链接与署名。
