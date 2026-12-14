# 本地 AI 清晰修复与区域擦除

本项目提供两个真正执行神经模型推理的本地路径；基础处理继续使用原 FFmpeg 路径。选择 `settings.processingMethod: "ai"` 才会运行下面的 ONNX 模型。模型缺失、校验失败、推理失败或超时均明确报错，不会改为滤镜结果或演示文件。

| 功能 | 实际模型 | 权重大小 | 模型卡声明许可 | 能力边界 |
| --- | --- | ---: | --- | --- |
| 清晰修复 | Real-ESRGAN General x4v3 FP32 | 4,866,428 字节 | BSD-3-Clause | 对图片或视频逐帧进行 4 倍神经超分，再按目标画幅输出；细节可能是模型推测。没有 AI 运动插帧。 |
| 区域擦除 | LaMa FP32 ONNX | 208,044,816 字节 | Apache-2.0 | 对用户选择的矩形区域补绘，可用于水印、字幕或遮挡。固定 512×512 推理画布，最终只合成回选中的区域。逐帧处理没有时序模型，可能闪烁。 |

这是可运行的本地 AI 基础能力。原始模糊画面不能保证还原真实细节；大范围复杂遮挡、高分辨率细字及动态场景的擦除效果需要人工查看。原站的专用修复模型与效果并未验证，因此这里不宣称达到原站的专业修复质量。

## 来源与许可

Real-ESRGAN 使用 [SkillSafe 可复现转换的模型卡](https://huggingface.co/skillsafe-ai/realesr-general-x4v3/tree/042a40bc4c918349ad3e2e607a68ae509a4c27b5)，其中记录原作者发布权重、转换配方、哈希及和 PyTorch 的数值对照，并明确权重保留 [原作者 BSD-3-Clause 许可](https://github.com/xinntao/Real-ESRGAN/blob/a4abfb2979a7bbff3f69f58f58ae324608821e27/LICENSE)。原作者将 [General x4v3](https://github.com/xinntao/Real-ESRGAN/blob/master/docs/model_zoo.md) 描述为体积较小、耗时较少的通用模型。

LaMa 使用 [Carve 的固定版本模型卡](https://huggingface.co/Carve/LaMa-ONNX/tree/c3c0c9e468934d62e79c329e35d82dd09ff8c444) 所推荐的 `lama_fp32.onnx`，卡片声明 Apache-2.0，并链接 [原 LaMa 项目](https://github.com/advimman/lama) 和转换实现。LaMa [原项目许可](https://github.com/advimman/lama/blob/main/LICENSE) 为 Apache-2.0。推理输入采用发布者 [示例代码](https://huggingface.co/spaces/Carve/LaMa-Demo-ONNX/blob/main/app.py) 的 RGB/255、0/1 遮罩、RGB 0–255 输出契约。

两种声明的许可证均支持商业使用，发布服务和分发权重时保留版权、许可文本及适用 NOTICE。安装脚本将许可证和模型卡存入 `.models/media-ai/licenses/`。此处核对的是发布者声明及上游许可证；原站模型来源不能从功能名称推断。

锁定模型 SHA256：

```text
realesr-general-x4v3.onnx
a946f7a9397021b9b6b7e71df3d2821b04cc09ff244423b7ca79cb191ce4a00e

lama-fp32.onnx
1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6
```

每次任务会重新校验实际权重哈希；`aiMediaInfo()` 仅作配置和文件大小检查，不能替代健康测试。

## 安装与验证

需要 Python 3.11 或更新版本、Node.js 以及视频解码/编码用的 FFmpeg。模型完全离线推理，安装依赖和首次下载权重需要网络。该环境独立于语音运行时。

```sh
# 指定已安装的 Python；若 PATH 中 python3 已满足版本要求，可省略变量。
MEDIA_AI_PYTHON=/path/to/python3.12 sh scripts/setup-media-ai.sh

# 只下载并校验权重：
node scripts/setup-media-models.mjs

# 离线健康检查：
.venv-media/bin/python media-ai-service/worker.py --health --model-dir .models/media-ai

# 包含真实模型推理的测试（未安装时相应测试会明确 skip）：
node --test server/ai-media.test.mjs
```

依赖精确锁定在 `media-ai-service/requirements.txt`。2026-10-11 本机 M4 / 16GB 已实测 ONNXRuntime 1.31.0、NumPy 2.4.6、Pillow 12.3.0。独立环境约 144 MiB，权重与许可约 203 MiB，总新增约 347 MiB，不下载 PyTorch、CUDA 或整段视频帧目录。

## 集成契约

```js
import { aiMediaInfo, executeAiMediaTask } from './server/providers/ai-media.mjs';

const config = {
  pythonPath: '/app/.venv-media/bin/python',
  modelDir: '/app/.models/media-ai',
  ffmpegPath: '/usr/bin/ffmpeg',
  timeoutMs: 1200000,
  threads: 2,
  maxDuration: 30,
  maxFrames: 900,
  maxSourcePixels: 1920 * 1080,
  maxOutputPixels: 3840 * 2160,
};

const info = aiMediaInfo(config);
const result = await executeAiMediaTask(task, {
  store, dataDir, signal, onProgress, onOutput, config,
});
```

- `task.tool` 为 `quality` 或 `erase`，`task.assetIds` 引用一个已上传素材。素材 ID、是否归档、设置及区域格式复用现有媒体工具校验器。
- `settings.processingMethod: "ai"` 的分派由调用层处理；图片输出 PNG，视频输出 H.264/AAC MP4。视频按实际帧率完整处理，音轨按 `settings.audio` 保留或关闭。
- 单独的 ONNX 增强/补绘保留原帧率；`denoise`、`sharpen` 和 `interpolation` 是基础滤镜的独立开关，该 runner 不解释这些开关。页面另可显式选择 RIFE 神经插帧或专业组合，由独立 pipeline 先插帧再增强，限制和安装见 [RIFE](neural-interpolation.md)。
- `quality` 支持已有目标分辨率和比例；每帧先由模型超分，再进行尺寸适配。`erase` 保持原画幅，不自动改变用户所选坐标。
- 当前默认保护上限为 300 秒、18000 帧，源画面像素不超过 1920×1080，目标像素不超过 3840×2160，源文件/结果分别不超过 200 MiB；示例配置可进一步收紧。源视频时长取实际解码/容器信息，不能通过伪造素材元数据绕过。保护上限不代表每个设备都已完成满时长/满分辨率推理验收；组合 RIFE 时还需同时满足其更严格上限。
- 返回兼容现有处理任务的 `outputs`、`mode: "local"`、`executionMode: "local"`、`label`、`summary`，并增加 `metadata`：`provider: "onnx-cpu"`、`neural: true`、真实模型和哈希、帧数、画幅、时长、音轨及耗时。
- 生成素材记录 `processing.method: "onnx-local"` 与来源素材 ID。`metadata.temporalModel` 和 `neuralFrameInterpolation` 均为 `false`。
- 子进程支持取消与超时，进程组会停止解码、模型和编码工作。任务失败清理临时结果，不登记生成素材。FFmpeg 解码/编码与神经推理之间使用管道，不将全部视频帧写到磁盘。

CPU 耗时随源画面大小和帧数增长。高分辨率 30fps 视频可能需数分钟或更久，限制只是资源上限，并非完成速度保证。首次对复杂素材建议先裁剪几秒、确认效果。服务器服务需限制任务并发；目前可使用已有持久化任务队列，部署初期建议每实例一个 AI 任务。

## Docker CPU 运行时

下面的片段适用于带 Python 3.11 的 Debian bookworm 系基础镜像。镜像中需要同时放入 worker 与固定依赖，模型由宿主机下载并只读挂载。

```dockerfile
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 python3-venv ffmpeg \
    && rm -rf /var/lib/apt/lists/*
COPY media-ai-service/requirements.txt /tmp/media-ai-requirements.txt
RUN python3 -m venv /opt/media-ai \
    && /opt/media-ai/bin/pip install --no-cache-dir -r /tmp/media-ai-requirements.txt
COPY media-ai-service /app/media-ai-service
ENV MEDIA_AI_PYTHON=/opt/media-ai/bin/python \
    MEDIA_AI_MODEL_DIR=/app/.models/media-ai
```

```yaml
services:
  app:
    volumes:
      - ./.models/media-ai:/app/.models/media-ai:ro
    environment:
      MEDIA_AI_PYTHON: /opt/media-ai/bin/python
      MEDIA_AI_MODEL_DIR: /app/.models/media-ai
```

具体环境变量由项目配置层映射为上述 `config.pythonPath` 与 `config.modelDir`。若容器使用非 root 用户，宿主模型目录需允许该用户进入和读取（例如目录 755、模型和许可 644）。模型目录不含 API 密钥。不要把本机 `.venv-media` 直接拷入 Linux 容器，它包含 macOS 平台的二进制依赖。

当前本机没有 Docker，已经验证的是本机 CPU 推理及 Docker 静态配置。未执行容器构建、Linux 推理或服务器部署；上服务器时须另跑离线 health 和真实短视频测试。

## 已完成验证

`server/ai-media.test.mjs` 7 项全部通过，包含真实模型推理与真实 FFmpeg 解码：

- 120×120 合成图超分至 480×480，结果像素与 Lanczos 插值不同，原图保持。
- 合成背景上选区补绘，选区外像素完全保持；选区对原背景的平均绝对像素误差从约 131.9 降至约 0.94。这只是简单合成案例，不代表所有真实视频效果。
- 1 秒、4 帧、有声视频分别超分和擦除，输出 4 个实际帧，时长保留，音轨解码后为真实非静音波形。
- 模型缺失、权重篡改、过长视频、超过帧数、区域越界、遮罩过大均失败且无输出。
- 取消及超时停止模型进程，未完成文件与素材清理。

本机合成短片的独立试跑，超分模型推理及编码约 0.37 秒，LaMa 4 帧补绘及编码约 7.3 秒；不包含 Python 启动、权重校验及载入。实际素材的大小与背景复杂度不同，应以真实任务显示的耗时为准。
