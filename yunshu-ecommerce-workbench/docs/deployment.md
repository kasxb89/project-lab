# 服务器部署与受控工作区

当前版本支持单台服务器、单个 Node 进程、SQLite 持久化、排队执行和按工作区隔离素材、项目、角色、任务及下载。验证码登录/账号绑定、支付/开票桥接、兑换与可配置积分账本已有实现和受控协议测试；真实渠道尚未验收，不应描述为已上线收费系统。身份与业务配置见 [身份服务](identity-adapter.md)、[账户业务](commerce-adapter.md)。任务计费默认关闭，独立配置明确费率后才能启用。

## 运行环境

- Node.js 24 LTS：服务使用内置 `node:sqlite`，无需额外数据库依赖。
- Docker 运行层使用 Python 3.12 / Debian bookworm，并复制同发行版构建层的 Node 24；视觉锁定依赖中的 NumPy 2.5.4 要求 Python 至少 3.12，不能直接使用 bookworm 系统自带的 Python 3.11。
- FFmpeg：本地抽帧、剪辑、声音混合、导出均依赖它。
- 生图、生视频、视觉分析接口通过服务端环境变量配置。
- 声音服务独立运行。本机使用 Apple Silicon/MLX，Linux GPU 使用 Qwen/CUDA worker；前端调用相同业务接口。
- 本地 AI 画质增强与区域修复使用 CPU ONNX worker。Dockerfile 包含 Python 虚拟环境和锁定依赖，模型由宿主机下载后只读挂载；不在镜像构建中下载模型。
- 人体姿态、相对深度与自动人脸保护使用独立 CPU 视觉 worker：MediaPipe Pose Landmarker Lite、Depth Anything V2 Small 和 BlazeFace。其 Python 环境与画质 worker 隔离，避免 NumPy 依赖相互覆盖。账号与充值/支付使用独立服务端桥接配置，未配置时拒绝相关外部动作。

## Docker 启动

在项目目录新建仅服务器可读的 `.env.server`，参考 `.env.example` 填入模型配置，并添加：

```dotenv
PROVIDER_MODE=live
TASK_CONCURRENCY=16
ALLOWED_ORIGINS=https://video.example.com
WORKSPACE_SECURE_COOKIE=1
WORKSPACE_SESSION_SECRET=替换为至少32字符的随机密钥
WORKSPACE_TOKENS='[{"ownerId":"workspace_a","token":"替换为至少24字符的随机访问凭证"}]'
SPEECH_API_BASE_URL=http://127.0.0.1:4191
```

每个客户配置独立 `ownerId` 和随机 `token`，勿把模型 API Key 分发给客户。`ownerId` 不从浏览器提交的 `userId` 或类似 header 读取。旧本地数据统一迁入 `local`；若希望管理账号读取它，可给管理工作区配置 `ownerId: "local"`。

```sh
chmod 600 .env.server
node scripts/setup-media-models.mjs
node scripts/setup-vision-models.mjs
chmod 755 .models .models/media-ai .models/vision
chmod 644 .models/media-ai/*.onnx
chmod 644 .models/vision/*.onnx .models/vision/*.task .models/vision/*.tflite .models/vision/manifest.json
docker compose up --build -d workbench
```

模型下载会验证固定版本、文件大小与 SHA-256，总计约 213 MB。这里将公开模型文件设为可读，让容器中的 `node` 用户能够读取只读挂载；账户密钥与工作区数据仍使用私有权限。容器默认使用 `/opt/media-ai/bin/python` 与 `/app/.models/media-ai`，对应 `MEDIA_AI_PYTHON`、`MEDIA_AI_MODEL_DIR`。缺少模型时相关工具应报告不可用，不能将普通 FFmpeg 转码显示成 AI 修复。模型许可证与本机验证见 [本地 AI 媒体说明](local-ai-media.md)。

另外三个视觉模型合计约 105 MB，下载脚本验证写在代码中的文件大小与 SHA-256；已有正确文件不会重复下载。Compose 将 `.models/vision` 只读挂载到 `/app/.models/vision`，默认使用 `VISION_MEDIA_PYTHON=/opt/vision/bin/python` 和 `VISION_MEDIA_MODEL_DIR=/app/.models/vision`。Docker 内安装锁定版本的 MediaPipe、ONNX Runtime、OpenCV、NumPy 和 Pillow，并提供 OpenCV/MediaPipe 所需的 Linux 图形与 OpenMP 运行库；推理使用 CPU，无需 CUDA。模型、参考图测试素材、密钥和本机虚拟环境均被排除在镜像构建上下文外。

连接工作区后，检查 `GET /api/media-ai/info` 的 `vision.models.pose.ready`、`vision.models.depth.ready`、`vision.models['face-privacy'].ready` 均为 `true`。这里的 ready 表示运行文件及模型大小检查通过；实际任务还会验证 SHA-256 并运行模型。运行时、模型缺失或校验失败时，相应任务会返回明确错误，不会退成灰度图、手动区域处理或模拟输出。下载目录不存在时，先运行上述下载脚本；不要只创建空目录后就宣称功能已启用。

视觉处理支持最长 5 分钟、默认输入不超过 1920×1080、最多 18000 帧。CPU 耗时取决于片长、帧数和机器，服务超时默认 2 小时；先用短片验证资源和速度，再放行长片。姿态输出为实际检测到的人体 33 点骨架；深度输出为逐帧估计的相对深度，不是米制距离；自动人脸保护会逐帧检测并对短暂漏检做光流跟随，仍需检查遮挡、侧脸和快速运动。未识别到人体或人脸的任务会明确失败，隐私工具可另外添加手选区域。当前可回看的记录见 [图片和画布验收](图片和画布补齐验收.md)及 本地模型状态快照（本机验收资料）；历史 `research/qa/vision-and-utilities-completion.md` 未包含在当前交付目录。

容器仅发布到宿主机 `127.0.0.1:4174`。在 Nginx/Caddy 反向代理后配置 HTTPS、上传大小至少 101 MB、较长读取超时；将实际站点完整 origin 填入 `ALLOWED_ORIGINS`。服务器非本地绑定时，未配置工作区凭证会直接拒绝启动。

若启用 Linux GPU 声音服务，先按声音服务说明下载模型至 `models/qwen3-tts-cuda`，将其至少 24 字符的内部访问凭证配置在 `.env.voice-server` 的 `VOICE_SERVICE_TOKEN` 与 `.env.server` 的 `SPEECH_API_KEY`（同一值）：

```sh
chmod 600 .env.voice-server
docker compose --profile voice up --build -d
```

GPU worker 作为 sidecar 共享 workbench 的网络命名空间，仅监听 `127.0.0.1:4191`，无宿主机公开端口。这符合业务适配器的内部模型地址校验。当前适配器也允许 `voice-worker`、`.internal` 主机名与 RFC1918 私网 IP 的 HTTP 根地址；本 Compose 仍使用回环地址，不必改成单独容器名称。`http://voice:4191` 不在允许的名称中。CPU 云服务器可以仅运行 workbench，将声音指向另一台带 HTTPS 的 GPU 服务或已有声音接口。

换音色是“原台词转写 → 参考音色重新朗读 → 替换整条声音轨”，会移除原有背景音乐，也不会自动同步人物口型。Mac worker 带 Whisper，可留空原台词进行转写；当前 Linux CUDA 模板只运行 Qwen TTS，未提供 ASR，因此服务器上须明确填写 `sourceText` 和参考逐字稿 `referenceText` 后才能走手填台词分支。留空时会报告 ASR 未配置，不会用虚构台词继续生成；仅配置 Gemini 视频分析也不会自动给这个声音适配器增加转写能力。自动转写需要后续部署并接入同一声音业务链路的 ASR 服务。可调用模型与生成流程通过不代表商品名称、数字或每句话都读对，生成后应试听。

## 工作区连接

业务 API 接受 `Authorization: Bearer <工作区凭证>`，或通过下列请求建立一天有效的 HttpOnly、SameSite=Strict cookie。此端点只验证已有访问凭证，不提供用户注册。

```http
POST /api/session
Content-Type: application/json

{"token":"客户自己的工作区访问凭证"}
```

`GET /api/session` 返回当前工作区 ID；`DELETE /api/session` 清除连接 cookie。视频、声音和图片标签使用同域 cookie，因此浏览器能正常预览受保护的媒体。跨工作区读取、修改、任务恢复、清单及媒体文件均由服务端校验。`/api/health` 仅公开基础健康状态。

未启用验证码账号登录、使用 `WORKSPACE_TOKENS` 的受控部署，可在已打开的站点浏览器控制台执行下面的连接操作；它是工作区凭证连接方式，不替代当前已提供的账号登录页。凭证只填写在本机弹框中，成功后刷新工作台；不要将它写入网址参数或公开截图。对外绑定允许配置工作区凭证，或启用已配置验证码渠道的 `AUTH_REQUIRED=1`。

```js
const token = window.prompt('填写你的工作区访问凭证');
if (token) {
  const response = await fetch('/api/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  if (response.ok) window.location.reload();
  else window.alert('工作区凭证无效');
}
```

轮换 token 后，旧 token 的直接访问即失效。若需同时撤销已经签发的工作区 cookie，轮换 `WORKSPACE_SESSION_SECRET` 并重启服务。验证码账号会话使用独立的身份配置，不能将工作区凭证轮换当作撤销全部账号会话；账号和付费渠道的生产配置仍需部署验收。

## 数据、重启与备份

- 数据卷保存 `workspace.sqlite`、素材、生成产物及任务清单；数据库事务包含任务快照和提交 checkpoint。
- 第一次启动导入已有 `store.json`，保留原文件。迁移后 SQLite 为权威存储，再修改 JSON 不会改变线上数据。
- 等待中的任务尚未开始，可重启后继续排队；已经运行的任务会中断并保留 checkpoint。已有上游任务可走原任务恢复查询，未确认的提交不会自动重复发送。
- 正常停止会先关闭队列启动，再中断本地等待，并保存状态。上游已经接受的任务可能仍继续执行，后续恢复使用记录的上游任务 ID。
- `instance.lock` 防止同一目录同时运行多个服务。异常退出后会自动清理已不存在的进程锁；不要强行删除仍在运行实例的锁。

可靠的整套备份方式是停止 workbench 后备份完整数据卷，再启动。只复制 `workspace.sqlite` 而忽略 WAL 与素材文件不是完整备份。声音模型可以重新下载，但 `voice-data` 中的音色和录音也应单独备份。

## 扩容边界

目前使用 SQLite 事务快照及进程内队列，适合受控小规模单实例部署。不要启动多个容器共享此卷或使用 PM2 cluster。扩大规模前应迁移 PostgreSQL、对象存储和外部队列，扩展现有积分账本的分布式事务能力，并按部署规模评估服务限流及独立 GPU worker。并发参数先从 2 起步，根据上游限额、内存和实际生成时间调节。

## 真实进程启动与重启验收

2026-10-11 在本机执行：

```sh
node scripts/deployment-smoke.mjs
node --test server/server-readiness.test.mjs
```

脚本创建独立临时工作目录和数据目录，启动实际 `server/index.mjs` 子进程，使用 `mock` 模式与临时生成的两份工作区凭证。它不会读取项目 `.env`、写入现有数据或提交付费模型请求。验收结束正常停止子进程并清理临时数据。

已验证的 HTTP 与重启结果：

| 检查 | 实测结果 |
| --- | --- |
| 构建后的工作台入口 | HTTP 200 |
| 未连接的业务 API | HTTP 401 |
| 连接后通过 HttpOnly cookie 读取素材 | HTTP 200 |
| 另一工作区读取同一素材或任务 | HTTP 404 |
| 服务停止、再次启动后的 cookie | 仍能连接原工作区 |
| 停止前正在运行的任务 | 转为失败，保留记录，不自动重复提交 |
| 停止前等待的另一工作区任务 | 重启后完成，归属保持正确 |
| 本机声音 worker `4191/health` 无内部凭证访问 | HTTP 401，内部鉴权生效 |
| 付费模型请求 | 0 次 |

声音 worker 的 HTTP 401 只证明端口可达和内部鉴权，不能据此宣称模型加载或声音质量已验收。此部署 smoke 没有读取 worker 凭证，也没有调用克隆、配音或转写。

另外核对了 Compose 中 worker 端口 4191、sidecar 网络和业务默认地址的一致性，以及媒体 AI、视觉 worker 的独立 Python 路径、worker 文件、只读模型挂载与构建排除规则。本机已实际运行视觉模型 6 项测试；这不等同于 Linux 容器验收。当前机器没有 Docker，**未实际构建或启动 Docker 容器**；容器验收需在装有 Docker Compose、NVIDIA runtime（启用 voice 时）的目标服务器执行。

本轮还检查了本机已安装包的 `Requires-Python` 与 PyPI 发布文件：[NumPy 2.5.4](https://pypi.org/project/numpy/2.5.4/) 要求 Python 3.12，视觉清单中的五个锁定包均提供适用于 Linux x86_64 和 aarch64 的 Python 3.12 wheel（MediaPipe 为通用 Python、OpenCV 为稳定 ABI wheel）。因此将运行层改为 Python 3.12 bookworm，并从同一 Debian 发行版的构建层复制 Node 24，修正原先 bookworm Python 3.11 无法安装的问题。该检查确认包的发布兼容范围，不能代替 Docker 实际构建及目标机器模型推理。

## Web／小程序共钱包（2026-10-27）

当前没有正式 HTTPS 域名，继续使用各自隔离的本地开发库，不自动合并账号、账本或余额。正式共用时，两端必须指向一个 `server/index.mjs` 实例和同一 `DATA_DIR`；不能启动两个进程同时打开该目录。保留稳定 `AUTH_SECRET`，配置已开通的 Web OTP 和微信身份渠道；用户须完成验证绑定后才使用同一 owner 的钱包。

新充值及人民币报价统一 `CREDIT_BILLING_CREDITS_PER_CNY=1000`，即1元=1000积分。现存订单及已确认任务使用原冻结额度和比例。未开通微信商户时不配置支付桥，本机现已按用户授权启用 `CREDIT_BILLING_ENABLED=1`，示例配置仍默认关闭；启用扣分不等于开通收款。收费开关与商户、模型人民币售价、供应商 CREDIT/token 成本是不同配置。

后台统计继续只读一个明确指定的权威账本。迁移到正式 `DATA_DIR` 时，应给4182添加新的 sourceId，并让私有 bridge 的 commerceSourceId 指向它；保留旧归档绑定，不覆盖 local 来源或拼接两个测试库。账号绑定及历史数据迁移需要独立制定对应关系。
