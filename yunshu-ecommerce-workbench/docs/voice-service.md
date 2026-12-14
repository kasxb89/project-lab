# 声音克隆与本地转写服务

工作台的业务 API 通过 `LocalSpeechClient` 连接独立声音进程。开发阶段用这台 Mac 的 MLX/Metal，上线后可以切换到 Linux CUDA 或 MiniMax 云端接口。模型服务没有浏览器访问入口、公开素材下载入口或 CORS；所有请求需要内部 Bearer token。用户、角色、参考音频和生成素材的归属由业务 API 校验，浏览器不能直接指定其他用户的 worker 音色 ID。

## 本机启动

需要 Apple Silicon Mac、Python 3.10+、FFmpeg。安装和权重均位于项目目录，不修改全局 Python：

```sh
VOICE_PYTHON=/path/to/python3 sh scripts/setup-voice.sh
sh scripts/start-voice.sh
```

此项目已使用 Codex 提供的 Python 3.12 独立环境 `.venv-voice`，安装 MLX Audio 0.5.8。脚本下载约 2.51 GB Qwen 权重/声音 tokenizer、481 MB Whisper Small 权重及其 OpenAI 官方文字 tokenizer；保留至少 2 GB 可用空间。模型放在 `.models`，都在 Git 忽略列表中。依赖锁文件是 `voice-service/requirements-mac.lock.txt`；基础安装清单分别为 `requirements-mac.txt` 和 `requirements-cuda.txt`。

服务默认监听 `127.0.0.1:4191`。4190 是 Fetch 禁止使用的 Sieve 端口，不能用作工作台 worker。首次运行在 `.data/voice/service-token` 创建 0600 权限的随机 token，Node 客户端读取此文件。不要把它加入前端配置或源码。

## 开发启动器自动管理

`pnpm dev` 或双击 `启动工作台.command` 会静默读取项目 `.env`，已有进程环境变量优先，测试预算等外部配置不会被覆盖。满足以下条件时自动管理本地声音进程：

- `SPEECH_PROVIDER` 为 `local-http`（默认）、`local` 或 `qwen-local`，且 `SPEECH_API_BASE_URL` 为本机 HTTP 4191 根地址；远程地址、其他端口和 MiniMax 云端配置不自动启动本地服务。`ASR_ENABLED=1` 不会替换云端客户端。
- `.venv-voice/bin/python` 可执行，Qwen 模型、文字 tokenizer 和声音 tokenizer 已安装；开启 ASR 时还需已有 Whisper 模型。启动器检查本地文件，不执行依赖安装或权重下载。
- 4191 未被其他服务占用。已有服务只调用 `/health` 和内部授权健康检查，不触发模型加载或收费；检查失败、凭据不一致或状态不明确时不抢占端口、不终止已有进程。

新启动的声音进程复用 `scripts/start-voice.sh`，绑定回环地址，并强制 Hugging Face/Transformers 离线。使用 `DATA_DIR/voice/service-token` 作为同机默认内部凭据；若显式配置 token，应使业务 `SPEECH_API_KEY` 与 `VOICE_SERVICE_TOKEN` 一致。图片/视频密钥和业务预算环境不传给声音进程。模型或运行时未安装时只显示一条 `sh scripts/setup-voice.sh` 提示，业务工作台继续启动。

一键入口发现工作台已运行时，使用 `scripts/dev.mjs --voice-only` 只检查或补启声音，不重复启动 Node/Vite。若本窗口新启动了声音进程，请保持窗口开启；已有声音服务成功复用时，检查结束后窗口可关闭。

按 `Ctrl+C` 时启动器先等待业务 Node/Vite 关闭（让 SQLite 锁和任务清理完成），然后停止自己创建的声音进程；直接复用的服务不在其关闭范围。每个阶段默认宽限 20 秒，超时后只对本次创建的进程组升级为强制停止。`npm start`/服务器部署仍只启动业务服务，私有声音 worker 按部署编排单独启动。

启动逻辑通过 `server/dev-startup.test.mjs` 的假 fetch、假子进程和临时配置测试，覆盖环境优先级、云端/远端不自动启动、健康/auth复用、缺模型继续打开、离线环境、关闭顺序、取消和超时。此验证未启动当前业务端口，也未加载真实模型。

## 业务与声音进程配置

业务配置（由业务服务读取，不进入前端）：

```dotenv
SPEECH_PROVIDER=local-http
SPEECH_API_BASE_URL=http://127.0.0.1:4191
# 同机部署默认从 DATA_DIR/voice/service-token 读取内部 token。
# 分机/容器部署用 SPEECH_API_KEY，与 VOICE_SERVICE_TOKEN 相同。
# 可选 SPEECH_TIMEOUT_MS，毫秒；本地默认600000，云端默认180000。
# ASR_ENABLED=1 为兼容视觉开启原片Whisper转写；默认0，Gemini不需要它。
```

声音进程配置从 shell 或容器环境读取。`server/index.mjs` 只读取业务侧 `SPEECH_*` 与 `ASR_ENABLED`，不会将项目 `.env` 中的 `VOICE_*` 自动传给另一个进程；同机自定义 worker 配置时需先 `export`，容器使用 `.env.voice-server`。声音进程配置：

| 变量 | 默认/说明 |
| --- | --- |
| `VOICE_BACKEND` | Mac 为 `mlx`，Linux 为 `cuda` |
| `VOICE_HOST` / `VOICE_PORT` | `127.0.0.1` / `4191` |
| `VOICE_DATA_DIR` | 项目 `.data/voice` |
| `VOICE_MODEL` | Mac `.models/qwen3-tts-0.6b`；CUDA 可设本地 Qwen 原始权重目录 |
| `VOICE_ASR_MODEL` | Mac `.models/whisper-small` |
| `VOICE_MODEL_LABEL` / `VOICE_ASR_MODEL_LABEL` | 可选显示名称，默认 Qwen 0.6B / Whisper small；不改变加载路径 |
| `VOICE_SERVICE_TOKEN` | 分机部署时从 secret 注入，至少 24 字符 |
| `VOICE_SERVICE_TOKEN_FILE` | 同机随机 token 文件；不传时位于声音数据目录 |
| `VOICE_FFMPEG_PATH` | 可选 FFmpeg 可执行文件路径 |
| `VOICE_MAX_QUEUE` | 8 个等待任务，外加 1 个正在执行的任务 |

## 功能与接口

所有端点均要求 `Authorization: Bearer <内部token>`。声音服务只处理模型任务，业务素材归属仍由 Node 服务校验。

| 端点 | 功能 |
| --- | --- |
| `GET /health` | tts/asr 模型是否安装、是否已加载、最近加载错误、活动及排队数量；不会触发收费请求 |
| `POST /v1/voices` | `{name,reference:{data,mime,name},referenceText,language,authorizationConfirmed}`；`data` 为 base64。保存规范化 WAV、逐字稿与随机音色 ID |
| `GET /v1/voices/:id` | 公共音色元数据，不返回参考录音或逐字稿 |
| `DELETE /v1/voices/:id` | 删除本地参考录音、音色元数据及模型内存缓存 |
| `POST /v1/speech` | `{voiceId,text,language}` → WAV base64 与实际采样率、时长、推理耗时；Node 自动解码为 bytes 并保存为业务素材 |
| `POST /v1/transcriptions` | `{audio:{data,mime,name},language:'zh'}` → `{text,segments:[{start,end,text}],duration}`；Mac Whisper Small，识别对白，不分析音乐和音效 |

输入参考录音：3–30 秒、20 MB 以内，推荐清晰单人 10–15 秒。逐字稿必须和实际录音一致，不能用目标口播代替。口播一次最多 1,000 字；自动生成过长时应由业务层分段并按分镜确认时长。转写最多 120 秒、20 MB。上传的 WAV/MP3/M4A/WebM/OGG/FLAC 使用 FFmpeg 解码规范化，拒绝静音、无有效音轨、超时长或解码失败的文件。

创建音色是保存可复用参考提示，并非训练新模型。MLX 模型在进程内缓存参考代码；服务重启后仍能从持久 WAV＋逐字稿重建提示。CUDA 使用官方 `create_voice_clone_prompt`，进程内最多缓存 8 份提示。删除音色会清理缓存。没有密钥、服务断开或模型加载失败时会返回明确错误，不回退成假配音。

所有模型推理在同一个线程串行执行，超过队列限制返回 429。业务请求取消时，GPU 已开始的任务可能继续运行，所以客户端不会自动重试。超时也不会自动重新付费调用。

## 迁移到 Linux GPU

独立 CUDA 容器模板是 `voice-service/Dockerfile.cuda`。它使用 Qwen 官方 PyTorch 实现和 SDPA，不强制安装 Flash Attention。以同一内部 API 返回 WAV，因此业务页面不用变化。

准备 Qwen 原始权重（MLX 转换权重不能给 PyTorch 加载），挂载到 `/models/qwen3-tts-cuda`；挂载持久数据目录到 `/data`，通过部署 secret 给 worker 与 Node 服务相同的内部 token。只加入业务服务所在的私有容器网络，**不要为 worker 发布宿主公网端口**。客户端支持 `http://voice-worker:4191`、`.internal` 主机名及 RFC1918 私网 IP，也支持 HTTPS。

```sh
docker build -f voice-service/Dockerfile.cuda -t reframe-voice:cuda .
# 在部署编排中设置 GPU、模型/数据卷、内部 token 和私网网络。
```

CUDA 模板仅提供 Qwen 声音生成；本地 MLX Whisper 不在 Linux 容器运行，需要配备独立 ASR 服务或直接使用 Gemini 原生视频分析。当前 Mac MLX 推理已实际测试；Linux CUDA 模板需要在目标 GPU 上验证性能，不能把本机结果当作服务器吞吐量。

## MiniMax 云端备用

`MiniMaxSpeechClient` 实现官方 `files/upload` → `voice_clone` → `t2a_v2`，并实现官方 `delete_voice`。请求和响应有格式、大小和 WAV 内容校验，不自动重试。业务 UUID 与供应商音色 ID 的映射保存到 `DATA_DIR/speech-minimax`，客户端返回 WAV bytes，和本地服务一致。

配置 `SPEECH_PROVIDER=minimax`、`SPEECH_API_BASE_URL=https://api.minimax.cn`、独立 `SPEECH_API_KEY` 和可选 `SPEECH_MODEL=speech-2.8-hd`。没有密钥时明确不可用。云端供应商允许克隆录音 **10 秒–5 分钟**，当前业务页面统一限制为 10–30 秒；本地服务为 3–30 秒。MiniMax 还要求账户认证。创建音色时不会附带额外试听文本，避免悄悄多生成一次；正式 TTS 按供应商计费。新音色如果 7 天未正式调用，会被供应商删除。健康检查只报告配置状态 `verified:false`，不会把未联调的接口标为可用。

云端仅做协议测试，未发送任何真实收费声音请求。官方文档：[克隆](https://platform.minimaxi.com/docs/api-reference/voice-cloning-clone)、[合成](https://platform.minimaxi.com/docs/api-reference/speech-t2a-http)、[删除](https://platform.minimaxi.com/docs/api-reference/voice-management-delete)。

## 音频和视频

旁白配音可由 FFmpeg 合成进视频。人物镜头要同步嘴型时，需使用确实支持音频驱动口型的视频模型/接口；替换音轨不能产生正确口型。本模块不宣称已经提供口型同步。

Qwen 代码及权重采用 Apache-2.0，MLX Audio 代码采用 MIT；部署时保留各自许可与说明。参考音色和客户素材需要使用者有权使用。独立 token 仅是模型服务鉴权，不替代业务端的用户权限校验。

## 真实验证记录

样例使用 [Qwen 官方示例](https://github.com/QwenLM/Qwen3-TTS/blob/main/examples/test_model_12hz_base.py) 中 `clone_1.wav`，**不是用户本人声音**。参考逐字稿是“甚至出现交易几乎停滞的情况。”，实际时长 4.204 秒。生成样例及精确时间、模型峰值内存和实测转写由 `scripts/smoke-voice.mjs` 写入 `.data/voice/demo-report.json`，样例 WAV 在 `.data/voice/demo-clone.wav`。

M4 / 16 GB 的首次生成实测：目标“欢迎来到视频创作工作台。选择你的商品，确认分镜，就能制作新的宣传视频。”；输出 **9.44 秒、24 kHz、453,164 字节**，端到端 **18.302 秒**，模型进程记录 18.279 秒。MLX 统计的峰值 Metal 内存 6,814.3 MB，包含已加载 ASR 的进程统计，不能当作模型单独内存或系统 RSS。此结果不代表并发吞吐量或目标 Linux GPU 的性能。

```sh
# 服务运行且模型安装后；只请求本地4191，不调用云接口
node scripts/smoke-voice.mjs
node --test server/speech.test.mjs server/speech-routes.test.mjs
.venv-voice/bin/python -m unittest discover -s voice-service -p 'test_*.py'
```

转写默认按实际音频时间裁剪，拒绝重叠分段、低置信度、明显不可能的中文语速片段及录音实际能量证明的静音片段。首次测试发现 Whisper 在尾部静音幻觉生成无关句子，因此此处增加真实波形能量过滤，保留有依据的正文。Whisper 仍可能误识别专有名词或价格，自动对白应在分镜编辑器确认后使用。
