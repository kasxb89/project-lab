# 深度复刻服务与模型适配器

默认使用 **mock 模拟适配器**。历史联调曾以 ToAPIs `gpt-image-2` 和秘塔 `MiniMax-H3` 各一次收费创建跑通一图一视频；新分阶段、多素材分段、创作工具与恢复逻辑经过假上游和真实 FFmpeg 测试，本轮已在额外20元授权内提交2次Kimi分析、2次Poryf生图（首次响应读取失败、修复后成功一次）及1次H3标准480p四秒视频，未自动重发。保守预留16元，并非上游实际账单。真实单镜成片、Qwen业务配音与剪辑台混音已验证；多镜收费成片尚未实测。

生图/生视频、原片分析和文字创作使用不同配置入口。真实原片分析需要独立 `ANALYSIS_*`，支持兼容视觉模型＋可选本地 Whisper 音轨转写，以及 Gemini 原生视频适配器；Gemini 尚未进行真实上游调用。缺少分析配置时提供明确标记的示例分镜，已配置路径失败不静默回退示例。编导、对话和提示词辅助有附件时提供实际解码图片、视频采样帧与本地转写，优先使用兼容视觉配置，不以附件名称代替识别。声音克隆、配音与本地 AI 媒体处理使用各自独立运行时。原生多模型能力另见 [Ark/Wan 适配](./native-model-adapters.md)。

## 启动与本地存储

需要 Node.js 24。项目根目录执行 `npm run dev` 同时启动页面与后端，或用 `npm start` 单独启动后端。后端默认监听 `127.0.0.1:4174`；页面开发服务通过 `/api` 代理访问。服务器可通过 `HOST` 绑定其他地址，须配置工作区凭证或启用已配置验证码渠道的 `AUTH_REQUIRED`。`npm run build` 完成后，后端也可以直接提供 `dist` 中的页面。部署配置见 [服务器部署说明](./deployment.md)。

可复制 `.env.example` 为 `.env`。Node 内置环境文件加载器读取配置；环境变量优先。

| 配置 | 默认值 | 用途 |
|---|---|---|
| `PORT` | `4174` | 本地服务端口 |
| `HOST` | `127.0.0.1` | 服务器监听地址；非本地绑定须配置工作区凭证或启用验证码登录 |
| `DATA_DIR` | `.data` | 素材、项目与任务存储目录 |
| `TASK_CONCURRENCY` | `16` | 单实例后台任务队列并发数，1–16；图片/视频另共用16个生成名额，本地媒体处理独立限2 |
| `WORKSPACE_TOKENS` | `[]` | 受控部署的工作区 ID 与访问凭证列表；未配置时使用 `local` 工作区 |
| `WORKSPACE_SESSION_SECRET` | 本地随机生成 | 配置工作区凭证时需至少 32 字符；用于会话签名 |
| `WORKSPACE_SECURE_COOKIE` | 关闭 | HTTPS 部署设为 `1`，启用 Secure 会话 cookie |
| `ALLOWED_ORIGINS` | 本地来源 | 允许请求来源，多个地址以逗号分隔 |
| `PROVIDER_MODE` | `mock` | `live` 按所选模型路由调用实际服务，缺少配置时拒绝生成；示例分镜可继续编辑 |
| `MOCK_STEP_MS` | `1100` | 每个模拟步骤耗时；分析约 4.4 秒，生成约 6.6 秒 |
| `IMAGE_PROVIDER` | `toapis` | `toapis` 异步协议或 `poryf` 同步图片协议 |
| `IMAGE_API_BASE_URL` | `https://toapis.cn/v1` | ToAPIs 官方建议的大陆入口，可改 `https://toapis.com/v1` |
| `IMAGE_MODEL_ID` | `gpt-image-2` | 本次图片接口准确 ID |
| `IMAGE_API_KEY` | 空 | ToAPIs Key，仅服务端读取 |
| `VIDEO_API_BASE_URL` | `https://metaso.cn/api/minimax` | 秘塔原生多模态视频协议 |
| `VIDEO_MODEL_ID` | `MiniMax-H3` | 本次视频接口准确 ID |
| `VIDEO_API_KEY` | 空 | 秘塔 H3 Key，仅服务端读取 |
| `ANALYSIS_PROVIDER` | `openai-compatible` | 兼容关键帧视觉接口；可切换为原生 `gemini` |
| `ANALYSIS_API_BASE_URL` | 空 | 兼容视觉接口地址；Gemini 路径使用其原生 REST 地址 |
| `ANALYSIS_API_KEY` | 空 | 视觉分析接口密钥，无图片/文字密钥回退 |
| `ANALYSIS_MODEL_ID` | 空 | 对应路径的视觉/视频理解模型，禁止拿生图模型充当分析 |
| `ASR_ENABLED` | 关闭 | 设为 `1` 时，兼容视觉分析先调用本地音轨转写；Gemini 原生路径不另调用 ASR |
| `TEXT_API_BASE_URL` | 图片接口地址 | 文字编导/Agent的对话接口，可独立设置 |
| `TEXT_API_KEY` | 图片接口密钥 | 文字接口密钥，可独立设置 |
| `TEXT_MODEL_ID` | `kimi-k2.6` | 纯文字工具模型；附件路径优先使用独立兼容视觉配置 |
| `FFMPEG_PATH` | 自动寻找 | 本机媒体转换、时长验证与去音轨 |
| `SPEECH_PROVIDER` | `local-http` | 本地 Qwen/Whisper 服务；可切换为未真实联调的 `minimax` 云端备用 |
| `SPEECH_API_BASE_URL` | `http://127.0.0.1:4191` | 本地声音服务地址；云端路径默认使用 MiniMax 地址 |
| `SPEECH_API_KEY` | 空 | 分机声音服务内部 token 或 MiniMax 密钥；同机默认读取 `DATA_DIR/voice/service-token` |
| `MEDIA_AI_PYTHON` | `.venv-media/bin/python` | CPU ONNX 媒体运行时，需要 Python 3.11+ |
| `MEDIA_AI_MODEL_DIR` | `.models/media-ai` | SHA256 锁定的 Real-ESRGAN 与 LaMa 模型目录 |

`.data/workspace.sqlite` 是素材元数据、草稿、分析、角色、任务、快照及 checkpoint 的权威存储，使用 SQLite WAL 与事务保存。首次初始化时一次性导入已有 `.data/store.json`，保留原文件，历史数据归入 `local` 工作区；迁移完成后再次修改旧 JSON 不会更新数据库。项目配置与 `.data/manifests/<jobId>.json` 继续使用可导出的 JSON 清单格式，这些导出不代替数据库和媒体备份。

`.data/assets/<assetId>` 保存上传素材及注册到素材库的生成文件，`.data/outputs/` 保存模型下载、合成结果及任务临时文件。备份需包含完整数据目录、SQLite/WAL、媒体及独立声音数据，可靠方式为停止实例后整体复制。

当前支持单台服务器、单个 Node 实例及按工作区隔离。验证码账号会话或工作区凭证确定 `ownerId`，素材、项目、记录、后台任务、生成文件与下载均检查归属；异步执行和恢复任务保留原工作区上下文。未启用身份要求的本地启动仍可使用 `local` 工作区。验证码登录/绑定、订单/开票桥接、兑换与可配置积分账本已有实现及受控测试，真实渠道尚待验收，详见 [身份](./identity-adapter.md)、[账户业务](./commerce-adapter.md)。通用对象存储和多实例共享仍未交付。

服务重启会把已开始的 `running` 任务标记为中断失败，保留已确认上游 ID 和产物；尚未执行的 `queued` 任务重新进入后台队列。真实生成已有上游任务 ID 时可手动继续原任务；恢复不会静默把中断任务视为已完成或重复提交已确认的生成步骤。

## 适配器契约

入口为 `server/providers/index.mjs`。`live.mjs` 和 `mock.mjs` 保留旧默认链路，显式阶段分别委托 `staged-generation.mjs` 和 `staged-mock.mjs`；`analysis.mjs`、`audio-transcription.mjs` 和 `gemini-analysis.mjs` 分别处理兼容视觉、音轨转写前置步骤及原生视频分析；`toapis.mjs`、`poryf.mjs` 和 `metaso.mjs` 封装供应商协议；`media-files.mjs` 负责真实媒体转换、裁剪、规范化与拼接。`creative-tools.mjs` 提供独立创作任务，`media-processing.mjs` 提供基础 FFmpeg 工具，`ai-media.mjs` 提供真正运行本地 ONNX 模型的清晰修复与补绘。`speech.mjs` 提供独立声音客户端，`speech-routes.mjs` 管理角色音色及配音任务。

```js
// 两个方法都是异步方法。project / assets 是执行时的只读快照。
class Provider {
  info() {
    return { mode: 'live', imageModel: 'image-2', videoModel: 'minimax-h3', configured: true };
  }

  async analyze({ project, assets, signal, onProgress }) {
    // 输入：参考视频、已抽取关键帧、目标时长、复刻选项。
    // 这里接视觉/视频分析，统一输出 Analysis，时长以目标时间轴为准。
    // await onProgress(40, '视频内容分析中');
    return { mode: 'live', summary: '...', scenes: [], notes: [] };
  }

  async generate({ project, assets, signal, onProgress, operation, resume, onCheckpoint, onSceneOutput }) {
    // 输入：已确认分镜、商品/人物/背景/音频引用、设置和补充说明。
    // 实际步骤可包括逐镜生图、生视频、多段拼接及音频处理。
    // 供应商异步任务的创建、查询、失败处理与取消放在适配器内部。
    return {
      sceneOutputs: { /* 按 sceneId 保存fingerprint、图片、视频、duration和mode */ },
      result: { videoUrl: '/api/...', mode: 'live', label: '生成完成', prompt: '...', completedAt: '...' },
      manifest: { /* 实际请求参数、各分镜结果与任务追踪信息，不含密钥 */ },
    };
  }
}
```

`signal` 是取消信号，模型请求、轮询和等待都必须响应它；如果供应商支持取消远程任务，应在收到取消时执行对应调用。`onProgress(progress, message)` 必须 `await`，用于持久化进度与事件。任务失败应抛出明确错误，由统一状态机转为 `failed`。

`Analysis`、`Scene`、`Result` 等返回形状以 `shared/types.ts` 为准。适配器返回的视频需被结果播放器和下载功能访问。正式接入时应先把输出持久化到受控文件/对象存储，避免使用即将过期的供应商 URL。

## 分阶段复刻与视觉分析

`POST /api/projects/:id/generate` body 为 `{phase:'images'|'videos'|'compose'|'all',sceneId?:string}`。`sceneId` 仅用于 images/videos，显式指定表示强制重生该镜；全量阶段会复用 fingerprint 匹配的产物。无阶段的空 body 保留旧默认链路，避免改变历史任务的行为。

| 阶段 | 行为与配置 |
|---|---|
| `images` | 逐镜生图，只要求图片服务；不调用视频接口 |
| `videos` | 要求每镜存在已保存且匹配当前输入的图片，只要求视频服务；不会偷偷补生图 |
| `compose` | 要求所有镜头视频均匹配；仅本地 FFmpeg 拼接，无需模型密钥、无上游调用 |
| `all` | 依次完成图片、视频和合成，需要两个生成服务 |

H3整体目标4–240秒，参考实际最长120秒，最多60个镜头。每镜至少 1/30 秒，当前单次生成镜头最长 15 秒；不足 4 秒会请求 H3 生成 4 秒，再精确裁至目标。超长单镜明确拒绝，需用户拆分。来源 `sourceStart/sourceEnd` 优先；旧分镜未提供时按源/目标时间线比例映射。参考切片按 H3 需要保留至少 2 秒上下文，最多 15 秒。

H3 输出下载后规范化为目标尺寸、30fps及统一音轨，再截取各镜目标长度并按顺序拼接。声音关闭时最终无音轨；有声片与无声片混合时为无声片补齐静音。单镜编辑仅失效对应的产物；全局生成输入修改清除相关输出。产物更新和显式重生会清除旧成片链接，标题修改保留有效产物。生成期间编辑后，过期结果只留在任务历史。

阶段 checkpoint 保存每镜任务 ID、待确认提交标记与本地产物，每镜完成即持久化增量。已确认任务 ID 后失败可以恢复原查询；提交响应未知且无 ID 的任务恢复返回 `409 AMBIGUOUS_UPSTREAM_SUBMISSION`，不会自动重提。恢复还校验阶段、执行输入与服务商身份；编辑后返回 `409 STALE_GENERATION_SNAPSHOT`，恢复原输入后才可继续。

兼容视觉分析读取 1–30 张带真实时间戳的本项目关键帧与替换图片，验证结构化结果、源/目标连续时间轴及帧归属。业务层将镜头上限设为 60，但兼容路径实际最多返回采样帧数，即最多 30 镜；编辑后的生成链路最多接收 60 镜。模型必须由 `ANALYSIS_MODEL_ID` 显式选择，已配置接口失败不静默退为示例。切点、动作及运镜仍受采样图片限制，需要核对原片。

`ASR_ENABLED=1` 且本地声音服务可用时，兼容视觉路径先由 FFmpeg 提取实际音轨，再调用 Whisper Small，将带时间戳的原文注入分镜分析。没有音轨正常分析；有音轨但转写失败则在提交视觉模型前明确失败。关闭 ASR 时对白留空待人工确认，不能把画面字幕或视觉猜测当作原声。Whisper 只转写语音，音乐、音效及声音节奏仍需人工确认。详细契约见 [原片分析服务](./gemini-analysis.md)。

`ANALYSIS_PROVIDER=gemini` 使用独立 Gemini Files 上传/处理等待/原生视频与声音分析/删除清理适配器，最多 60 镜。已有假上游协议、取消、超时与清理测试，尚未用 Gemini Key 真实调用；不能把兼容视觉的联调结果作为 Gemini 的验收结果。

密钥与上游 Base URL 只在服务端读取，配置见 `.env.example`。不能使用 `VITE_*` 配置密钥，也不能把密钥加入任务快照、日志或导出清单。`/api/providers` 仅返回模式、缺少的配置项名称与限制，不返回密钥。

分镜图片默认2K、中质量，可用 `STORYBOARD_IMAGE_RESOLUTION=1k`、`STORYBOARD_IMAGE_QUALITY=low` 降低试跑成本；此电脑已选择1K低质量。

## 本次真实接口

### Poryf 生图切换

用户于2026-10-11提供新平台。适配器支持`IMAGE_PROVIDER=poryf`、`IMAGE_API_BASE_URL=https://token.poryf.com/v1`、`IMAGE_MODEL_ID=gpt-image-2`，密钥仅服务端配置。只读`GET /v1/models`返回200且包含`gpt-image-2`；随后在新增20元测试授权内完成真实参考图编辑，实际生成1K低质量图片。

`poryf.mjs` 按[官方图片模型文档](https://docs.token.poryf.com/api/images/gpt-image-2)实现同步协议：文生图 `POST /images/generations` JSON；有参考图时 `POST /images/edits` multipart 原始图片，`size` 使用像素尺寸，质量按设置选择、`output_format=png`，默认总超时 10 分钟。收到URL立即下载；收到合法Base64则校验后保存图片。该模型不能调用用户提供的 `/chat/completions` 对话入口，也没有可恢复查询的异步图片任务 ID。

当前 9:16／2k 目标映射为 `1152x2048`，1k映射为`864x1536`；多图按顺序重复 `image` 文件字段。本轮真实提交两张参考图，成功保存864×1536 PNG，验证了该尺寸与多文件用法。首次2K请求发生响应读取失败，未自动重发，不能据此宣称2K已验收；修复响应读取上限与Base64兼容后，明确以1K低质量新请求完成联调。

为防重复收费，同步生图发出前保存待确认标记，图片本地保存后清除。网络失败、超时或结果无法保存时，若没有确认结果，不允许自动恢复重提；需核对供应商记录。所有分镜图片已保存时可复用本地图继续视频步骤。切换服务商或模型后不能用新配置恢复旧供应商任务。新配置费用按 token 与参考图计费，不沿用 ToAPIs 的单张报价。URL 结果与严格校验的 PNG/JPEG/WebP Base64 结果均可保存；JSON 响应上限30MB、解码图片上限20MB。编码图片不进入任务清单，普通创作先保存本地链接，格式或回调失败后可复用文件恢复。[通用协议](https://docs.token.poryf.com/api/images/overview)

### ToAPIs 与秘塔

ToAPIs 文生图与参考图编辑均通过 `POST /v1/images/generations`，参数 `model=gpt-image-2`、`reference_images` URL 数组、`size` 比例、`resolution=2k`、`n=1`、`response_format=url`。本地图片先经 `POST /v1/uploads/images` 上传（10 MB，上游支持 PNG/JPEG/WebP/GIF），然后 `GET /v1/images/generations/:id` 轮询。文档依据：[生成接口](https://docs.toapis.com/docs/cn/api-reference/images/gpt-image-2/generation)、[图片上传](https://docs.toapis.com/docs/en/api-reference/uploads/images)、[任务查询](https://docs.toapis.com/docs/en/api-reference/tasks/image-status)。以接口页顶层 `resolution` 为准，不混用营销页的 `metadata` 示例。

秘塔 `POST /api/minimax/v1/files/upload` 上传媒体（`purpose=video_generation_input`），优先使用响应的 `mm_file://<file_id>`；`POST /api/minimax/v2/video_generation` 创建 H3 任务，`GET /api/minimax/v2/query/video_generation/:id` 查询 `task.status`，成功从 `task.content.url` 下载 MP4。素材采用 `content` 数组及 `reference_image/reference_video/reference_audio` role。依据：[页面 API 示例](https://metaso.cn/minimax-h3)、[秘塔公开客户端](https://github.com/meta-sota/ComfyUI-MiniMaxH3-API/blob/main/api_client.py)、[MiniMax V2 内容定义](https://platform.minimax.cn/docs/api-reference/video-generation-v2-create)。输出档位与时长以秘塔当前网关页面为准，其 480p/768P 为 4–30 秒，1080p/2K 为 4–15 秒，和部分 MiniMax 官方页面的档位不同。

兼容的旧空 body 生成链路检查：目标为整数；单个参考视频实际 2–15 秒；最多 9 个分镜（每镜生图一张）；480p/768P 单次目标最长30秒，1080p/2K最长15秒。音频最多3段、单段2–15秒、总长不超过15秒；每镜原关键帧＋替换图片总数不超过14。图片正规化为PNG后≤10MB，视频H.264/AAC MP4后≤50MB，音频MP3后≤15MB。新分阶段H3链路采用上一节的4–240秒、多镜生成与合成；两套限制分别通过`limits`和`stagedLimits`返回。

真实模型结果始终下载到 `.data/outputs/`，保留原始下载文件。旧链路按目标时长截取上限，保留上游尺寸；新分阶段链路校验镜头长度并统一尺寸/帧率后裁剪和合成，短于目标的上游视频会报错。URL指向本机。提示词选项不保证像素级复刻、跨镜人物一致或严格逐秒还原，模型实际输出需人工预览确认。

收费创建只发一次，不自动重试。超时、取消、网络失败不代表远端未创建任务。公开接口未发现远端取消端点，取消仅停止本地等待，远端可能继续并计费。默认关闭 `fast_mode` 与 `context_ir_enabled`。

创建确认后先通过 `onCheckpoint` 持久化每镜图片任务 ID 和视频任务 ID，再处理进度及结果。图片结果在视频提交前保存本地 URL、提示词和时间轴。失败时「继续原任务」保留原任务 ID、执行快照和历史事件，通过两家的 `waitForTask` 查询已提交任务，不再创建同一任务；尚未提交的镜头或视频步骤仍会正常收费。取消、没有确认任务 ID、已更换素材或输出设置时不能恢复。「按原快照重试」始终创建全新的收费任务。ToAPIs 生图默认本地等待 10 分钟，秘塔视频 30 分钟；等待超时后仍可按原 ID 继续查询。

首次受限联调可设置 `SMOKE_BUDGET_PLAN` 为预算 JSON 的路径。当前护栏只允许一次 `gpt-image-2/2k/n=1` 与一次 `MiniMax-H3/768P/4秒`，发送前保存次数，网络错误不退次数，上传和查询透传。它适用于本机单进程试跑，需要预先核对报价及批准总预算；不是供应商账户的硬扣费上限。

## 模拟模式的准确行为

1. 分析读取参考视频的登记时长和关键帧引用。如果有关键帧，按关键帧数量建立分镜；否则创建 6 个分镜。分镜连续覆盖 `settings.duration`。
2. 镜头描述与替换提示词是可编辑的示例文字，**没有识别真实视频画面、对白或声音**。参考视频时长只用于提示说明。
3. 新分阶段图片复制原参考帧；视频真实裁剪原片、按目标时长调速并处理画幅/声音，合成真实保存本地MP4。每镜与结果均标记`mode:mock`，未执行AI内容识别或商品、人物、声音替换。
4. 兼容的旧空body生成链路只记录模拟步骤，结果回放原参考视频，不处理目标设置。模拟独立图片/视频工具也使用明确标记的参考素材回放，不能视作模型生成。
5. manifest包含任务快照、素材、分镜、阶段产物和来源。浏览器读取与真实抽帧、本地裁剪/调速/拼接和模拟内容分析分别标记。

浏览器端的视频读取和抽帧是真实操作；它与模拟的内容分析是两件事。后端对上传做大小、素材类别、MIME 与文件头校验，但不负责完整解码媒体，登记时长、尺寸来自客户端。

## 独立创作任务与本地工具

`/api/creative/jobs`接收`tool`、`prompt`、`assetIds`和`settings`。模型工具为image/image-plan/image-set/video/clone/director/chat/prompt；`assetRoles`仅改变本次任务用途，不改素材库kind。image-set提供九个模块及按模块项目重生。clone直接使用多模态参考，不先付费生图；参考实际总长最多120秒，目标4–60秒时按源/目标时长规划片段，全部切片与参数预检后才逐段生成。默认 H3 单次限制见下文，原生模型按所选档案执行，详见 [原生适配](./native-model-adapters.md)。中间输出标记`outputRole:segment`，只有合成成功的结果标记`final`。自动分段没有识别视觉镜头。

默认H3普通video目标支持4–240秒。480p/768P/1080p超过30秒、2K超过15秒时自动拆成独立生成的片段，全部请求预检后逐段提交并裁成目标长度，完成本地合成才有final成片；短片仍一次生成。纯文生视频也可分段。原生模型使用各自单次限制和已声明的高级模式，不把 H3 档位当作通用能力。段间画面与声音衔接需核对实际产物，自动分段不是视觉理解。

文字编导/Agent及“帮我写”通过兼容 completion 协议工作；无附件时使用文字配置，有附件时优先选择兼容视觉配置，并将真实图片、视频采样帧及本地转写送入模型。模型是否支持这些输入须按实际配置核验，采样与转写仍有局限。`tool:'prompt'` 只输出供用户手动应用的正文，创建前绑定实际接口身份，详见 [提示词辅助](./prompt-assistance.md)。创作任务提交前保存pending和上游ID；不自动重试收费POST。未知提交的新任务重试返回409；可接受的重生成会创建新的任务与收费请求，保留旧记录，并以retryOf关联。取消后迟到结果不会发布。服务重启将运行任务标为中断，不自动再创建。

独立创作任务通过 `POST /api/creative/jobs/:id/resume` 手动恢复失败或取消的原任务，返回 `202`，任务 ID 保持不变。默认 body 为 `{}`：已有 taskId 只调用 `waitForTask` 查询，已保存的图片和视频片段直接复用，全部片段齐全时仅在本地合成，不上传参考或提交模型。checkpoint 保存已确认结果地址、步骤产物 ID、输入指纹及不含原始密钥的接口身份指纹；同步 Poryf 已返回结果但本地下载失败时，也能复用结果地址。

GET 任务详情和列表的 `recovery` 字段提供 `available`、`requiresNewSubmissions`、`unsubmittedSteps`，不可恢复时另有 `code/reason`。尚未提交的后续步骤默认返回 `409 NEW_SUBMISSIONS_REQUIRED`；只有显式 body `{ "allowNewSubmissions": true }` 才会预检并提交这些新步骤，已经完成或已确认提交的步骤仍复用/查询。未知 pending 且没有 ID 返回 `409 AMBIGUOUS_UPSTREAM_SUBMISSION`，即使允许新步骤也不能重提。原输入改动、接口/模型/账号改变或缺少旧结果时，返回明确的恢复错误。模型接口已经移除但全部片段已保存时，仍可只执行本地合成；本地已存文件损坏或丢失则要求恢复文件，不通过重新收费掩盖问题。恢复与取消均保留片段，只有实际合成成功的媒体标记为 `final`。

本地 `MEDIA_TOOLS` 默认使用 `settings.processingMethod:'basic'`，不调用模型，在 live 缺密钥时仍可运行，结果标记 `mode:local` 及 `processing.method:ffmpeg-local`：

| tool | 实际处理 |
|---|---|
| `quality` | 720p/1080p/2K/4K缩放、降噪、锐化；30/60fps可选minterpolate运动插帧，不宣称模型修复 |
| `erase` | 用户矩形与固定字幕区域delogo，不进行AI内容补绘 |
| `editor` | 顺序视频clips裁剪、变速、音量与统一画幅；audioTracks支持裁剪/offset/速度/音量混轨；全局audio:false关闭全部音轨 |
| `frames` | per-second真实逐秒帧、keyframes场景切换帧，或samples/count1–60均匀候选帧；保存来源timestamp |
| `extract-audio` | 按start/end裁原音轨为48kHz双声道WAV，无声源报错，不合成或克隆声音 |
| `face-privacy` | 用户画矩形的局部模糊，不自动识别人脸 |
| `action-reference` | 真实灰度/轮廓视频，不声称提取姿态、骨架或深度 |

源视频/音频实际最长300秒，剪辑结果最长300秒。editor clips为`[{id,start?,end?,speed?,volume?}]`，音频为`settings.audioTracks:[{id,start?,end?,offset?,speed?,volume?}]`；源ID须包含在assetIds，最多16音频片段。速度0.25–4、音量0–2。音轨不会延长成片，输出统一48kHz双声道，video至少一段；纯音频不能伪造为视频导出。

`quality` 和 `erase` 另支持 `settings.processingMethod:'ai'`：分别执行 CPU ONNX Real-ESRGAN 神经超分与 LaMa 区域补绘，结果标记 `processing.method:'onnx-local'`，任务元数据保存真实模型、权重哈希、帧数及音轨状态。默认上限为 300 秒、18000 帧，具体运行上限以服务配置为准；视频全部帧实际处理，保留原帧率并按声音设置保留音轨。模型、运行时或校验失败明确报错，不自动转为基础滤镜。LaMa 固定 512×512 推理画布再合成回选区，逐帧补绘缺少时序约束，可能闪烁。RIFE 神经插帧是独立路径，也可与增强组合，其30秒/300源帧等限制单独生效，不把LaMa或普通滤镜称为时序模型。姿态、深度和自动人脸保护使用独立视觉 worker，不与表中 basic 灰度/矩形模式混淆。许可、安装与本机验证见 [本地 AI 媒体](./local-ai-media.md)、[RIFE](./neural-interpolation.md)。

角色档案支持保存图片、参考录音和可复用音色。创作页选择已保存且已授权的角色后，自动带入其图片及适用的声音参考，不改变素材库的全局类别。Qwen3-TTS 0.6B 的 Mac MLX 路径已实际生成新口播并保存 WAV；Whisper Small 已实际转写。建立音色是保存参考提示，不是训练人物或声音模型。旁白可通过本地合成加入成片，口型同步仍未实现。MiniMax 声音备用协议及 Linux CUDA 容器模板尚未进行真实服务验证，见 [声音服务说明](./voice-service.md)。

首页`POST /api/examples/:caseId/apply`只接受采集目录中的case ID，创建canvas/draft，未创建模型任务。素材来源限HTTPS固定公开host，本地cache拒绝越界路径与symlink逃逸；同源素材去重，节点ID与依赖重映射。导入失败保留完整文本和工作流、warning与待上传引用；视频海报不当作原片。

发票抬头、个人资料、素材库和画布等可编辑记录保存在`records`；账号身份、订单、积分账本与发票使用受控内部记录，generic records 不能任意写入。支付/开票桥接、签名回调、兑换与可配置任务预占/结算已有实现，未配置时不会假到账。任务计费默认关闭，需显式配置费率，不推算原站完整费率或供应商实际扣费。真实短信、邮件、支付和开票仍未验收，见 [账户业务](./commerce-adapter.md)和[身份](./identity-adapter.md)。云端角色桥接及私有原生引用边界见 [角色注册](./role-registration.md)。

## HTTP 接口

错误统一返回 `{ "error": "可读说明", "code": "错误类型" }`。

| 方法与地址 | 行为 |
|---|---|
| `GET /api/health` | 服务健康状态 |
| `GET /api/providers` | 模式、模型标识及是否接入真实服务 |
| `GET /api/assets` | 全部素材元数据 |
| `POST /api/assets` | multipart 上传：`file`、`kind`、`metadata`（JSON 文本） |
| `GET/HEAD /api/assets/:id/file` | 原媒体文件，支持单段 `Range` 和 `HEAD` |
| `GET/HEAD /api/outputs/:uuid.mp4` | 已持久化真实结果，支持 `Range`；图片支持 png/jpg/webp，`?download=1` 下载 |
| `GET /api/assets/:id/download` | 下载原素材；`file?download=1` 也可用 |
| `GET /api/projects` | 项目列表 |
| `POST /api/projects` | 新建草稿，返回 `201` |
| `GET /api/projects/:id` | 项目详情 |
| `PATCH /api/projects/:id` | 更新可编辑字段 |
| `POST /api/projects/:id/analyze` | 创建分析任务，返回 `202` |
| `POST /api/projects/:id/generate` | 校验并创建生成任务，返回 `202` |
| `GET /api/jobs`、`GET /api/jobs/:id` | 任务列表、详情与轮询进度 |
| `POST /api/jobs/:id/cancel` | 取消等待中或执行中任务 |
| `POST /api/jobs/:id/retry` | 对失败/已取消任务创建新的任务，执行原快照 |
| `POST /api/jobs/:id/resume` | 失败真实任务已有上游 ID 时保留原任务继续；尚未提交步骤仍可能收费 |
| `GET /api/jobs/:id/manifest` | 下载已完成生成任务的 JSON 清单 |
| `PATCH /api/assets/:id` | 本地重命名、库归属与归档，不覆盖稳定别名、来源或URL |
| `GET/POST /api/records/:type`、`GET/PATCH/DELETE /api/records/:type/:id` | 画布、草稿、素材库、角色、模板、提示词、对话、个人资料和发票抬头本地记录 |
| `GET/POST /api/creative/jobs`、`GET /api/creative/jobs/:id` | 模型工具或本地处理任务及状态/产物 |
| `POST /api/creative/jobs/:id/cancel`、`POST /api/creative/jobs/:id/retry` | 取消本地等待或创建新的重生成任务；未知提交返回409 |
| `POST /api/creative/jobs/:id/resume` | 保留原任务查询/复用/本地合成；未提交步骤需显式allowNewSubmissions才可收费提交 |
| `POST /api/examples/:caseId/apply` | 应用公开案例为本地画布/草稿，不创建模型任务 |

上传类型为 `reference/product/person/background/audio/frame`。参考视频支持 MP4/MOV/WebM，最多 100 MB；图片支持 JPEG/PNG/WebP/GIF/AVIF，最多 20 MB；音频支持 MP3/WAV/M4A/WebM/OGG/AAC，最多 30 MB。SVG 不作为上传素材接受。文件名仅用于显示和下载，磁盘路径只使用服务端创建的 UUID。

草稿可更新 `title/referenceId/assetIds/frameIds/instruction/settings/options/analysis`。`analysis:null`、`result:null` 可以清除相应字段；参考视频可用 `referenceId:null` 清空。更换参考视频或关键帧会自动清除分析与结果。`id/status/createdAt`、任务、结果正文等由服务端管理，客户端不能伪造任务完成状态或结果 URL。

生成前必须存在参考视频和分析分镜，素材类型/引用有效。所有分镜从 0 秒开始，顺序连续、无间隙或重叠，结束时间覆盖目标时长；每镜需填写画面描述与替换提示词。目标时长限定 4–60 秒。数值比较容许 0.005 秒浮点误差。

同一项目同时只能执行一个任务。分析期间禁止修改草稿；生成期间可修改说明、分镜、选项和设置，但不会影响已提交快照，不能更换参考视频或关键帧。取消后可以继续编辑。重试创建新的任务ID，原任务保留历史；重试不会把后续改动加入原请求。旧分析任务的来源/关键帧/目标时长，或旧生成任务的说明/分镜/选项/素材/输出设置与当前草稿不一致，会拒绝快照重试和恢复。当前输入一致才允许继续旧任务，标题不属于生成输入。增量输出和生成完成时再次比对输入，过期结果只留在历史，不覆盖新草稿。每个任务持久化自己的mode，历史不随全局模式改变。

## 验证

`pnpm test` 执行 `node:test`，使用临时数据目录、随机本地端口、假上游和真实 FFmpeg，不污染工作空间或产生云模型费用。覆盖阶段配置分离、单镜与全量生成、编辑失效、增量保存、未知提交 409、原 ID 恢复、SQLite 一次迁移与重启、队列及工作区资源/下载隔离、创作取消/恢复、records 与素材档案、实际音频 PCM 混轨、候选帧与音轨提取、公开案例引用/缓存、Range/下载、视觉与 ASR 响应校验、Gemini 假上游协议、声音任务及供应商协议。

安装本地媒体模型后，`server/ai-media.test.mjs` 还执行真实 ONNX 图片/有声视频推理、模型完整性与失败清理；未安装时相关测试明确跳过。本地 Qwen/Whisper 真正运行的记录见 [声音服务验收](./voice-service.md#真实验证记录)。`research/current/role-voice-ui-qa.json` 的页面测试使用注入的合成音频 fixture，验证交互与归属，不证明音色质量。真实推理、假上游测试、界面 fixture 和收费接口联调分别记录，不能互相代替；Docker 与 Linux GPU 仍未实际验证。

H3 240秒、单实例共享16生成名额、画布有序拼接与失败恢复的最新规则见 [长视频说明](h3-long-video.md)。原生Ark/Wan仍按其各自目录上限，不因H3扩展而放宽。
