# 云枢视频电商工作台 · 安装与接入

先在本机运行 Web 和 Node 服务，用自己的 PostgreSQL 空库打开工作台。接下来根据需要接入模型、媒体、声音、小程序和电商管理后台。本文命令以 macOS 或 Linux 的 shell 为例，起始目录为仓库根目录。

| 想做的事 | 需要准备 | 可以先跳过 |
| --- | --- | --- |
| 预览界面、检查工作区连接 | Node.js 24、pnpm（建议 11）、PostgreSQL、可写数据目录 | Go、Python、GPU、付费渠道 |
| 检查视频、抽帧、剪辑与合成 | FFmpeg、ffprobe、可读的测试素材和输出空间 | 本地推理模型 |
| 生成图片或视频、分析视频、用 Agent 编排 | 相应模型的接口地址、鉴权、模型 ID 和调用额度 | 其他未使用的渠道 |
| 获取运营内容、接入统一钱包 | 单独运行的电商 API、独立数据库、对应桥接配置 | 支付和开票可分别接入 |
| 使用小程序 | 微信开发者工具、自己的 AppID、可访问的工作台 API | 本机兼容代理 |

> 首次检查请保留所有供应商密钥为空。服务程序仅支持 `live` 模式。关闭站内积分扣费后，外部模型、短信、上传存储等服务仍可能向接入方计费。健康检查不需要提交创作任务。

## 1. 第一次打开工作台

### 准备 PostgreSQL

新建一个只供工作台使用的 PostgreSQL 数据库。应用角色应能连接它，并能在目标 schema 创建表和索引、读写数据。已有专用空库可跳过建库。下面以可创建角色和数据库的 PostgreSQL 管理用户执行，密码由终端交互输入。

```sh
createuser --login --pwprompt workbench_app
createdb --owner=workbench_app yunshu_video
psql -h 127.0.0.1 -U workbench_app -d yunshu_video -W -c 'select 1'
```

Node 首次连接会创建 `metadata`、`resources` 和索引。同一数据库、同一 schema 只允许一个工作台写入实例。数据库保存业务记录，上传和输出文件还会用到 `DATA_DIR`。两部分都需要持久化。

### 安装依赖并配置本机

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile
```

在根目录新建私有文件 `.env`。如果已经有这个文件，只修改需要的字段。将下方的 `REPLACE_DB_PASSWORD` 换成建库时使用的密码，密码中的特殊字符按 URL 规则编码。其他可选项见 [环境变量样例](../.env.example)。

```dotenv
HOST=127.0.0.1
PORT=4174
DATA_DIR=.data
DATABASE_URL=postgresql://workbench_app:REPLACE_DB_PASSWORD@127.0.0.1:5432/yunshu_video
PROVIDER_MODE=live
TASK_CONCURRENCY=1
ECOMMERCE_MANAGEMENT_MODE=remote
AUTH_REQUIRED=0
WORKSPACE_TOKENS=[]
WORKSPACE_SECURE_COOKIE=0
LAN_OPEN_ACCESS=0
YCAPI_ENABLED=0
ASR_ENABLED=0
CREDIT_BILLING_ENABLED=0
WALLET_BACKEND=
```

这组配置仅用于个人电脑上的回环访问，使用本地工作区。并发先设为 1，程序未指定时默认 16。`remote` 表示开发启动器不拉起 Go 后台。没有配置运营内容服务时，内容代理仍默认尝试本机 4181 端口，相关栏目可能提示服务不可用。终端已导出的同名变量优先于文件，修改后重启进程。

```sh
chmod 600 .env
pnpm dev
```

[开发启动器](../scripts/dev-lifecycle.mjs) 会检查本机声音服务，然后启动 Node API 和 Vite。另开终端检查两个只读端点。

```sh
curl -fsS http://127.0.0.1:4174/api/health
curl -fsS http://127.0.0.1:4174/api/auth/status
```

1. 健康检查应返回 `status` 为 `ok`、`mode` 为 `live`。这一步只检查服务响应。
2. 以上述本机配置启动时，身份状态应包含 `required: false` 和工作区标识 `workspaceOwnerId`。
3. 打开 [首页](http://127.0.0.1:5173/)、[全部工具](http://127.0.0.1:5173/tools) 或 [分镜工作台](http://127.0.0.1:5173/workbench)。先检查导航和输入表单，暂不提交分析、规划或生成请求。
4. 结束开发时在启动终端按 `Ctrl+C`，等待进程退出。开发服务器占用固定端口 5173，`/api` 代理固定转发到 4174。若调整 API 端口，请同步修改 [Vite 配置](../vite.config.ts)。

### 构建与独立启动

先停止同一工作区的开发服务，再运行以下命令。

```sh
pnpm build
pnpm start
```

`build` 依次运行 TypeScript 检查、Vite 构建和 [生产产物检查](../scripts/verify-production-build.mjs)。`start` 只运行 [Node 入口](../server/index.mjs)，从 `dist/` 提供网页，浏览器改用 [4174 端口](http://127.0.0.1:4174/)。声音服务和 Go 后台需自行启动。部署时须保留 Node 运行依赖，包括 `pg`。

`pnpm test` 对应 `server/*.test.mjs` 和 `server/providers/*.test.mjs`。请在隔离环境中运行，移除生产凭据、生产数据库连接和付费渠道配置。此命令不包含小程序、Go 后台或真实收费链路验收。

## 2. 从本机访问切换到受控访问

若 Node 绑定非回环地址，包括容器内的 `0.0.0.0`，应先选定工作区访问码或账号登录。以下示例使用保留域名和无效占位符。上线前替换为自己的域名和独立随机值，切勿把私有配置、地址中的密码、用户素材或访问码放入前端代码和截图。

### 工作区访问码

适合没有短信服务的小范围协作。将下列字段合并到服务端配置，保持 `AUTH_REQUIRED=0`。每个访问码至少 24 字符且不可重复，签名密钥至少 32 字符。每个秘密可分别用 `openssl rand -hex 32` 生成，保存在私有环境中。

```dotenv
AUTH_REQUIRED=0
WORKSPACE_TOKENS='[{"ownerId":"studio_a","token":"REPLACE_ACCESS_CODE"}]'
WORKSPACE_SESSION_SECRET=REPLACE_SESSION_SECRET
WORKSPACE_SECURE_COOKIE=1
ALLOWED_ORIGINS=https://studio.example.org
```

首次打开网页会进入访问码连接页。同一个 `ownerId` 对应同一个工作区，分离素材和任务应使用不同 ID。ID 可用 1–80 位字母、数字、下划线和连字符。示例要求 HTTPS，本机 HTTP 调试使用 `WORKSPACE_SECURE_COOKIE=0` 和实际本机来源。

### 账号登录

当前 [Web 登录表单](../src/SignInDialog.tsx) 使用手机验证码。接入自有短信桥接时改用下列字段，`AUTH_SECRET` 至少 32 字符并保持稳定。验证码桥接的请求约定见 [身份服务](../server/identity.mjs)。

```dotenv
AUTH_REQUIRED=1
AUTH_SECRET=REPLACE_AUTH_SECRET
AUTH_PASSWORD_LOGIN=0
AUTH_OTP_BRIDGE_URL=https://identity.example.org/otp
AUTH_OTP_BRIDGE_KEY=REPLACE_BRIDGE_KEY
WORKSPACE_TOKENS=[]
WORKSPACE_SECURE_COOKIE=1
ALLOWED_ORIGINS=https://studio.example.org
```

- 后端密码通道默认开启，可用 `AUTH_PASSWORD_LOGIN=0` 关闭。配置足够长的 `AUTH_SECRET` 后可通过 `GET /api/auth/password/status` 检查该通道。用户名为 3–32 位字母、数字或下划线，密码长 10–128 位，注册时须明确接受协议。当前 Web 登录表单没有密码注册入口。
- 开启强制登录后，密码、验证码、微信通道至少一个须配置有效。仅启用微信或密码时，Web 手机验证码入口仍需要独立短信服务。
- 反向代理应将网页和 `/api` 转发到同一个工作台。将允许的来源按完整的协议、域名和端口写入 `ALLOWED_ORIGINS`，多个值用逗号分隔。按需给 `AUTH_TRUSTED_PROXY_IPS` 填入真实可信代理的精确 IP。生产环境禁止本地测试登录。

## 3. 按功能接入模型与业务服务

从 [模型配置解析器](../server/provider-environment.mjs) 和 [业务配置解析器](../server/commerce-environment.mjs) 能查到各字段的实际读取方式。只开启打算使用的通道。

| 功能 | 服务端配置 | 使用前检查 |
| --- | --- | --- |
| 图像生成 | `IMAGE_PROVIDER`、`IMAGE_API_BASE_URL`、`IMAGE_API_KEY`、`IMAGE_MODEL_ID` | 接口须支持所选模型和图片用途，编辑还需要相应的参考图或蒙版能力 |
| 视频生成 | `VIDEO_API_BASE_URL`、`VIDEO_API_KEY`、`VIDEO_MODEL_ID` | 检查参考媒体、时长、分辨率和轮询协议 |
| 文本、编导和 Agent | `TEXT_API_BASE_URL`、`TEXT_API_KEY`、`TEXT_MODEL_ID` | 未填文本地址或密钥时会分别回退到图片渠道配置，需留意请求流向 |
| 原片分析 | `ANALYSIS_PROVIDER`、`ANALYSIS_API_BASE_URL`、`ANALYSIS_API_KEY`、`ANALYSIS_MODEL_ID` | 没有分析服务时可手工编辑分镜，自动分析会不可用 |
| 多模型路由 | `MODEL_ROUTES`、`YCAPI_ENABLED`、`YCAPI_API_BASE_URL`、`YCAPI_API_KEY` 或 `YCAPI_API_KEY_FILE` | 密钥文件须为当前用户私有的普通文件，最大 4096 字节。没有文件时将文件路径留空 |
| 参考素材上传与角色注册 | `MODEL_REFERENCE_UPLOAD_URL`、`MODEL_REFERENCE_UPLOAD_KEY`、`ROLE_REGISTRATION_BRIDGE_URL`、`ROLE_REGISTRATION_BRIDGE_KEY` | 检查上传目的地、素材授权和服务端保留策略 |
| 支付与发票 | `PAYMENT_BRIDGE_ADAPTER`、`PAYMENT_BRIDGE_URL`、`PAYMENT_BRIDGE_KEY`、`PAYMENT_WEBHOOK_SECRET` 和相应的 `INVOICE_BRIDGE_URL`、`INVOICE_BRIDGE_KEY`、`INVOICE_WEBHOOK_SECRET` | 分别接入商户服务与回调验签，按渠道核对订单状态 |

模型出现在目录中只表示当前系统能展示该选项。首次联调请选择有权使用的少量素材，核对报价、参数和接收方。Agent 规划、文本改写、媒体生成或重试可能分别产生费用。提交后遇到超时，先查原任务或原订单状态，避免重复计费。涉及人像、声音克隆、角色注册和对外分享时，请先确认授权范围。

## 4. 电商管理后台和统一钱包

[电商 API](../backend/ecommerce-api/) 是单独的 Go 服务。工作台的 `DATABASE_URL` 与管理后台的数据库应彼此独立。不要把已有业务库当作新安装的初始化库。

**已部署独立后台时**，在 Go 服务端设置自己的 `SQL_DSN`、`SESSION_SECRET`、`CRYPTO_SECRET`。启用工作台专用路由需设置 `YUNSHU_VIDEO_MODE=1`。运营素材目录可通过 `CREATION_CONTENT_DIR` 指定，需持久化。工作台只需连接所用的后台能力。以下示例只接入运营内容。

```dotenv
ECOMMERCE_MANAGEMENT_MODE=remote
CREATION_CONTENT_BASE_URL=https://commerce.example.org
```

**需要统一钱包时**，在双方使用相同且至少 32 字符的独立钱包密钥，并在工作台增加下列设置。启用前确认后台的定价、用户映射、余额、预占、结算和退款能力。钱包接入会影响工作区账本，已切换的工作区会阻止退回旧的本地扣费模式。

```dotenv
WALLET_BACKEND=ecommerce-api
ECOMMERCE_WALLET_BASE_URL=https://commerce.example.org/api/yunshu-video/wallet
ECOMMERCE_WALLET_KEY=REPLACE_WALLET_KEY
CREDIT_BILLING_ENABLED=1
```

如需本地定价表，`CREDIT_PRICES` 按服务端支持的 JSON 数组填写。公开版的示例渠道和成本数据仅供理解配置结构，接入自己的服务前请核实实际价格。接入管理后台控制模型与并发另需 `ECOMMERCE_WORKBENCH_CONTROL_ENABLED=1` 和可用的统一钱包。

| 可选接入 | 工作台端配置 | Go 端与网络条件 |
| --- | --- | --- |
| 发送短信验证码 | `AUTH_OTP_BRIDGE_URL=https://commerce.example.org/api/yunshu-video/otp/send`，另设 `AUTH_OTP_BRIDGE_KEY` | Go 的 `ECOMMERCE_OTP_KEY` 与工作台桥接密钥一致，使用 32–256 位字母、数字、下划线或连字符。还需配置短信供应商 |
| 查询支付能力和下单 | `PAYMENT_BRIDGE_ADAPTER=ecommerce-api` 和 `PAYMENT_BRIDGE_URL=https://commerce.example.org/api/yunshu-video/payments` | 完成商户配置、桥接鉴权、回调与验签。工作台支付和发票回调密钥分别至少 32 字符 |

钱包和短信桥接是服务端调用，Go 端会检查 TLS 或回环连接。经反向代理访问时，还需核对代理转发到 Go 的那一段连接。请勿将内部桥接密钥发给浏览器。

**需要本机联调 Go 时**，先准备 Go 1.26、Bun 和独立的 PostgreSQL 空库。管理前端的 `web/dist` 由 Go 编译时嵌入。请确认 `relaykit/go.mod`、`tokenkit/go.mod` 及对应源码齐全。以下步骤按 [管理后台构建文件](../backend/ecommerce-api/Dockerfile) 的依赖顺序构建本机程序。

```sh
(
  set -e
  cd backend/ecommerce-api
  (cd web && bun install --frozen-lockfile && bun run build)
  mkdir -p yunshu/.data/bin yunshu/.data/logs
  GOWORK=off go build -o yunshu/.data/bin/ecommerce-api .
)
```

[本机管理启动器](../scripts/start-management.mjs) 还要求 `backend/ecommerce-api/yunshu/.data/runtime-secrets.json` 包含 `session` 和 `crypto` 两个独立的 64 位小写十六进制随机串。只在全新实例上生成一次，以下命令遇到已有文件会停止。

```sh
node --input-type=module <<'JS'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
const key = () => randomBytes(32).toString('hex')
writeFileSync('backend/ecommerce-api/yunshu/.data/runtime-secrets.json',
  JSON.stringify({session: key(), crypto: key()}), {flag: 'wx', mode: 0o600})
JS
```

随后将根目录 `.env` 的相应字段改为下例，替换管理库的独立用户和密码，再执行 `pnpm dev`。检查后台自身的首次初始化界面和服务状态。

```dotenv
ECOMMERCE_MANAGEMENT_MODE=local
ECOMMERCE_DATABASE_URL=postgresql://commerce_app:REPLACE_DB_PASSWORD@127.0.0.1:5432/ecommerce_api
YUNSHU_GATEWAY_PORT=4181
CREATION_CONTENT_BASE_URL=http://127.0.0.1:4181
```

本机启动器只调用已构建的二进制程序，缺少编译产物或私有配置会导致启动失败。它会关闭后台更新任务，且只向 Go 传递指定字段，当前不会转发独立短信服务使用的 `ECOMMERCE_OTP_KEY`。联调这条短信链路时需独立运行已配置的 Go 后台。启动工作台不需要执行迁移、归档、补单或历史导入脚本。

## 5. 本地媒体和声音

### 视频、画质与视觉处理

先在终端检查 `ffmpeg -version` 与 `ffprobe -version`。必要时将 `FFMPEG_PATH` 设为可执行文件绝对路径，确保 `ffprobe` 在其同级目录或 `PATH` 中。可选模型安装脚本会创建虚拟环境、联网下载依赖和权重，需要事先确认磁盘空间及模型使用条件。

| 功能 | 安装命令 | 产物 |
| --- | --- | --- |
| Real-ESRGAN 增强、LaMa 区域修复 | `sh scripts/setup-media-ai.sh`，Python ≥ 3.11 | `.venv-media`、`.models/media-ai` |
| 姿态检测、人脸隐私、深度估计 | `sh scripts/setup-vision.sh`，Python ≥ 3.12 | `.venv-vision`、`.models/vision` |

两个环境都需支持 `venv` 和 pip。按需在根目录的 `.env` 显式指定运行路径，再重启工作台。

```dotenv
MEDIA_AI_PYTHON=.venv-media/bin/python
MEDIA_AI_MODEL_DIR=.models/media-ai
VISION_MEDIA_PYTHON=.venv-vision/bin/python
VISION_MEDIA_MODEL_DIR=.models/vision
```

视频插帧还需单独准备兼容的 `INTERPOLATION_BINARY`、`INTERPOLATION_MODEL_DIR`、`INTERPOLATION_MANIFEST` 和对应 GPU 配置。以上两个安装脚本不负责安装插帧程序。

### 配音与转写

本地声音安装脚本要求 Python ≥ 3.10。以下两条命令按硬件选一条运行。macOS 的 MLX 路径适用于 Apple 芯片，CUDA 路径要求兼容的 NVIDIA 驱动及 GPU，脚本会检查 PyTorch 的 CUDA 可用性。

```sh
VOICE_BACKEND=mlx sh scripts/setup-voice.sh
# 或
VOICE_BACKEND=cuda sh scripts/setup-voice.sh
```

在工作台 `.env` 中加入以下设置，按需指定与安装一致的 `VOICE_BACKEND`。默认 macOS 选 MLX，其他系统选 CUDA。

```dotenv
SPEECH_PROVIDER=local-http
SPEECH_API_BASE_URL=http://127.0.0.1:4191
SPEECH_TOKEN_FILE=.data/voice/service-token
ASR_ENABLED=0
```

- `pnpm dev` 可复用或启动本机 4191 的声音服务。它检查 `.venv-voice` 和本机模型，缺失时工作台仍可启动。MLX 使用 `.models/qwen3-tts-0.6b`，CUDA 使用 `.models/qwen3-tts-cuda`。自定义模型路径用 `VOICE_MODEL` 指定。
- 单独运行 `sh scripts/start-voice.sh` 时，工作进程从 shell 读取 `VOICE_*`。CUDA 本机模型请先设置 `export VOICE_MODEL="$PWD/.models/qwen3-tts-cuda"`。默认本机进程使用私有令牌文件。若改用显式令牌，Node 的 `SPEECH_API_KEY` 和声音服务的 `VOICE_SERVICE_TOKEN` 应相同，长度至少 24 字符。
- MLX 安装流程还会准备 `.models/whisper-small`。启用原片音轨转写可设置 `ASR_ENABLED=1`。本地声音客户端走同一个 4191 服务。CUDA 安装流程仅准备配音权重，不能据此假定已有 Whisper 转写。
- 在 `SPEECH_PROVIDER=qwen-tts` 等使用独立识别客户端的配置下，按实际服务补充 `ASR_API_BASE_URL`（默认 `http://127.0.0.1:4391`）、`ASR_API_KEY` 或 `ASR_TOKEN_FILE`、`ASR_TIMEOUT_MS`。开发启动器不会自动提供 4391 服务。

## 6. 微信小程序

1. 在微信开发者工具导入 [miniprogram](../miniprogram/)，使用自己的 AppID。把 [config.ts](../miniprogram/config.ts) 中的 `apiBaseUrl` 改成你的工作台地址。模拟器联调可使用 `http://127.0.0.1:4174`，按开发者工具的本机调试条件配置。
2. 在 Node 私有环境中设置 `AUTH_REQUIRED=1`、`AUTH_SECRET`、`WECHAT_MINIPROGRAM_APP_ID`、`WECHAT_MINIPROGRAM_APP_SECRET`，重启 Node。微信密钥仅保存在后端。已有账号验证码登录还需要验证码桥接。
3. 默认的 4183 是兼容入口。`node scripts/start-wechat-local.mjs` 需要已有的本机统一身份配置才能代理 4174，否则会读取另行维护的 `.env.wechat.local` 等配置。全新安装可直接连工作台 API，避免额外启动独立账号库。
4. 真机上的 `127.0.0.1` 指向手机本身。真机和体验版应配置可访问的 HTTPS 服务，并在微信后台配置 request、uploadFile 和 downloadFile 合法域名。检查登录、上传、私有素材下载和退出后的会话失效，再按自己的运营主体更新协议、隐私说明、权限用途与提审资料。

## 7. Docker Compose 部署

根目录的 [Compose 文件](../docker-compose.yml) 提供工作台和可选 CUDA 声音服务。PostgreSQL、Go 管理后台、HTTPS 反向代理与模型权重需要自行准备。

1. 在根目录创建私有的 `.env.server`。使用第 1 节的基本字段，将数据库主机改成容器可访问的数据库地址。容器内的 `127.0.0.1` 只指向自身。再合并第 2 节的一种受控访问配置。Compose 在容器内固定设置 `HOST=0.0.0.0`，匿名模式会被拒绝。
2. 让反向代理经宿主机 `127.0.0.1:4174` 转发请求。工作台数据卷挂载到 `/var/lib/reframe`。如启用本地推理，准备宿主机的 `.models/media-ai`、`.models/vision`，确保容器运行用户能读取只读挂载中的文件。
3. 仅运行工作台时使用以下命令。先通过健康检查，再经配置好的 HTTPS 地址验证受控访问。

```sh
chmod 600 .env.server
docker compose up -d --build workbench
docker compose ps
curl -fsS http://127.0.0.1:4174/api/health
```

4. 启用可选声音服务时，先确认容器能使用 GPU。准备 CUDA 版 Qwen 权重，Compose 默认挂载宿主机的 `./models/qwen3-tts-cuda`。安装脚本输出在 `./.models/qwen3-tts-cuda`，若沿用脚本目录，可调整 Compose 挂载源路径。将相同的私有随机值分别填入 `.env.server` 的 `SPEECH_API_KEY` 和 `.env.voice-server` 的 `VOICE_SERVICE_TOKEN`。工作台使用 `SPEECH_PROVIDER=local-http` 与 `SPEECH_API_BASE_URL=http://127.0.0.1:4191`。

```sh
chmod 600 .env.voice-server
docker compose --profile voice up -d --build
```

声音容器共享工作台网络，声音数据单独持久化在 `/data`。不要向公网暴露声音端口。发布前核对构建上下文排除规则，确保私有配置、素材、运行目录和模型权重没有进入镜像或版本库。

## 8. 常见故障

| 现象 | 先检查 |
| --- | --- |
| 无法连接工作区 | 先请求 4174 的 `/api/health`，再查 `/api/auth/status`。检查 5173 是否已占用，代理端口是否与 Node 一致 |
| 数据库连接失败或只允许单实例 | 检查 `DATABASE_URL`、schema 权限、数据库容器网络和进程数量。先正常停止同库的旧进程 |
| 登录循环、403 或无法发送验证码 | 检查浏览器来源、HTTPS、Cookie 设置和短信桥接，确认选用的是工作区访问码还是账号登录 |
| 运营内容为空或 502 | 检查 `CREATION_CONTENT_BASE_URL`、后台是否已启动、对应内容是否已发布 |
| 模型显示不可用或报价失败 | 检查模型 ID、协议、额度、定价以及服务端实际读取的环境变量。不要用重复提交排查 |
| 视频检查、修复或转写不可用 | 检查 ffprobe、虚拟环境、权重路径与读取权限，再区分 4191 本地声音和独立 ASR 客户端 |
| 容器启动后反复退出 | 在本机查看 `docker compose logs --tail=80 workbench`，检查数据库可达性、登录配置、运行依赖和数据卷权限。对外反馈前清除日志中的私有信息 |

项目源码和样例配置可用于搭建自己的实例。第三方模型、商户资格、微信应用、短信渠道、真实用户数据和生产密钥均需由部署方独立管理。判断一项能力是否接通，应以该实例的实际授权、接口响应和可核验结果为准。
