# 原片分析服务

工作台有两条真实分析路径。模型请求失败、超时、取消或配置缺失均不自动回退模拟，也不自动重试收费 POST。演示分析由上层显式选择，与真实结果分开标记。

## 兼容视觉模型＋本地音轨转写

`VisionAnalysisClient` 读取本项目本地关键帧与替换图片，以 OpenAI 兼容 `image_url` 消息提交视觉模型。每张原片关键帧带真实采样秒数。原片切点、动作只根据采样图推断，结果提示用户核对原片。

注入 `ReferenceAudioTranscriptionClient` 后，流程为 FFmpeg 检查原片 → 有音轨则抽取 16kHz 单声道 WAV → `LocalSpeechClient.transcribe` → 将时间戳转写连同图片提交视觉模型。无音轨视频正常分析；有音轨但服务失败则明确中止，用户需要启动服务重试或主动选择仅画面分析。音乐及音效不通过 Whisper 转写恢复。

```js
import { VisionAnalysisClient } from '../server/providers/analysis.mjs';
import { ReferenceAudioTranscriptionClient } from '../server/providers/audio-transcription.mjs';
import { LocalSpeechClient } from '../server/providers/speech.mjs';

const speechClient = new LocalSpeechClient({
  baseUrl: 'http://127.0.0.1:4191',
  tokenFile: `${dataDir}/voice/service-token`,
});
const transcriptClient = new ReferenceAudioTranscriptionClient({ dataDir, speechClient, ffmpegPath });
const analysis = new VisionAnalysisClient({
  dataDir, baseUrl, apiKey, model: 'kimi-k2.6', transcriptClient,
  maxScenes: 60, maxOutputTokens: 16384, timeoutMs: 240000,
});
await analysis.analyze({ project, assets, signal, onProgress });
```

`analyze` 也接受人工确认或其他 ASR 生成的 `transcript:[{start,end,text}]`，显式提供时不再调用本地 ASR。分段必须顺序排列、不重叠并位于原片时长内；对白按分段中点分配至镜头，使用原文，不接受视觉模型猜测的口播。

兼容路径当前最多 30 张原片采样图，返回镜头数最多为 `min(maxScenes, 实际帧数)`。`maxScenes` 可设 1–60，默认 9；图片单张 10 MB、合计 40 MB。每镜必须绑定位于其原片时间范围内的本项目真实帧，两条时间轴均须连续覆盖源与目标时长。

`kimi-k2.6` 按官方协议发送 `thinking:{type:'disabled'}`，省略固定的 temperature/top_p 参数；其他模型不发送这个扩展。`maxOutputTokens` 对应兼容协议的 `max_tokens`，可设 256–32768。响应严格接受完整 JSON，拒绝代码围栏、截断、拒绝响应和未调用的工具结果。返回上游真实 `usage`，只保留 token 数值字段。

官方资料：

- [Kimi K2.6 视觉、视频及非思考参数](https://platform.kimi.ai/docs/guide/kimi-k2-6-quickstart)
- [Kimi 视觉输入格式与限制](https://platform.kimi.ai/docs/guide/use-kimi-vision-model)

## Gemini 原生视频分析

`GeminiVideoAnalysisClient` 直接上传本项目原始 MP4/MOV/WebM，不抽离原有声音，也不额外调用 ASR。使用原生 Gemini REST API，兼容视觉网关地址不能直接充当该地址。

```js
import { GeminiVideoAnalysisClient } from '../server/providers/gemini-analysis.mjs';

const analysis = new GeminiVideoAnalysisClient({
  dataDir, apiKey, model: 'gemini-3.8-flash',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  ffmpegPath, fps: 1, maxScenes: 60, maxDuration: 120,
  timeoutMs: 240000, pollMs: 2000,
});
await analysis.analyze({ project, assets, signal, onProgress });
```

请求流程：

1. 本地校验 UUID、文件字节、MIME 与 FFmpeg 检测的实际时长；读取替换图片。
2. `POST /upload/v1beta/files` 创建 resumable 上传，再上传原片字节；上传地址只允许同源 `/upload/` 路径。
3. `GET /v1beta/files/{id}` 等待 `ACTIVE`；`FAILED` 不提交模型。
4. 单次 `POST /v1beta/models/{model}:generateContent`，内容包含 `fileData`、`videoMetadata.fps` 和替换图，要求结构化 JSON。
5. 校验原片连续时间轴，按源与目标时长比例计算目标分镜时间。仅绑定落在该镜原片区间内的已有采样帧；遗漏采样帧的镜头不挪用相邻镜头图片。
6. 成功、失败、取消或超时均使用独立清理信号尝试 `DELETE /v1beta/files/{id}`；未确认删除时写明提示，不声称已清理成功。

默认原片最长 120 秒、200 MB，最多 60 镜，FPS 为 1（可设 0.25–5）。默认输出预算 16384 token。提高 FPS 或延长原片会增加 token 消耗。原生模型对白使用 `recognized/silent/uncertain`，无对白或听不清时留空；结果仍需用户试听。模型识别不等于独立 ASR 的准确率保证。

返回现有分镜格式，并附可选元数据：`analysisProvider`、`analysisMethod`、`audioAnalyzed`、`audioTranscribed`、`videoFps`、`usage`。上层项目验证与持久化应保留这些字段；密钥、上游原始报错正文与临时文件地址不暴露给前端。

业务服务读取 `ANALYSIS_PROVIDER=gemini|openai-compatible`、`ANALYSIS_API_BASE_URL`、`ANALYSIS_API_KEY`、`ANALYSIS_MODEL_ID`。服务器输出预算 `ANALYSIS_MAX_OUTPUT_TOKENS` 默认 **4096**，范围 256–32768；上面直接实例化适配器的编程默认值是 16384。模型和画面复杂度需要更多输出时，可显式提高服务器预算，实际用量会随之变化。

可选 `ANALYSIS_VIDEO_FPS` 对应 Gemini 的 `fps`（默认1，范围0.25–5）；`ANALYSIS_TIMEOUT_MS` 为分析超时（留空兼容视觉默认120000、Gemini默认240000毫秒）；`ANALYSIS_POLL_MS` 为 Gemini Files 状态查询间隔（默认2000毫秒）。兼容视觉不使用 FPS 或 Files 轮询选项。服务器分镜上限固定60、原生原片时长上限120秒，`maxScenes`、`maxDuration` 是直接编程构造器选项，当前没有同名环境变量。

兼容视觉的原片转写通过 `ASR_ENABLED=1` 开启，并需启动已安装 Whisper 的本地声音进程；`SPEECH_*` 配置连接该进程。`ASR_ENABLED=0` 使用纯关键帧分析。Gemini 原生路径直接提交视频音轨，不依赖本地 ASR 开关。完整服务变量见项目 `.env.example`。

官方资料：

- [原生视频与音轨理解](https://ai.google.dev/gemini-api/docs/video-understanding)
- [Files 上传、处理状态与删除](https://ai.google.dev/api/files)
- [generateContent 与 videoMetadata](https://ai.google.dev/api/generate-content)
- [结构化输出](https://ai.google.dev/gemini-api/docs/structured-output)

## 已验证与待验证

本地测试覆盖真实 FFmpeg 音轨提取、无音轨、转写时间段校验、真实文件读取、结构化分镜、假上游上传与轮询、取消/超时清理、HTTP/JSON 失败、凭据保护与不重复提交。Gemini 未调用付费上游，仍需有效 Gemini Key 进行端到端验证。兼容视觉已通过现有 Poryf 的 `kimi-k2.6` 实际图片输入联调，两次返回结构化分镜与实际用量；有声片已由本地 Whisper 转写并带入分镜。海蓝被转写成同音的海岚，说明对白仍须校对。相关记录见 [公开版验证范围](CHECKS.md) 和 `research/acceptance/real-audio-analysis.json`。其他平台的模型菜单名称不能证明已开放视觉字段。
