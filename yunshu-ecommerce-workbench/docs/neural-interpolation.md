# RIFE 神经插帧

插帧使用 [nihui/rife-ncnn-vulkan 官方实现](https://github.com/nihui/rife-ncnn-vulkan) 的 RIFE v4.6 权重，预测原始画面之间的中间帧。没有使用 FFmpeg `minterpolate` 充当神经模型；FFmpeg 仅负责解码、编码和恢复原音轨。

macOS 安装：`node scripts/install-interpolation.mjs`。程序从官方 20221029 release 下载可移植包，只保留运行程序和 v4.6 模型。权重与程序的 SHA256 清单保存在 `.models/interpolation/install.json`，每次运行都会验证文件。Apple Silicon 本机推理是否可用以实际测试为准。

服务契约：`executeNeuralInterpolation(task, context)`。任务可以是 `quality` 或 `interpolate`，只接受一个视频素材。`settings.fps` 为目标 30 / 60 帧或省略时的两倍原帧率；目标必须高于原帧率。`settings.audio=false` 可静音，其他情况保留原音轨。输出返回素材列表和模型、原/目标帧率、帧数、时长、音轨、耗时元数据。

默认本机限制为 30 秒、300 源帧、1280×720 像素以内，临时空间估算不超过 1 GiB，且运行后需留出 512 MiB 可用空间。达到其中任一限制需裁剪或缩小视频。这样避免在长片上先占满磁盘再失败。模型处理和编码支持取消，成功或失败都会清理临时帧。

Linux 服务器使用同一官方 release 的 Linux 包，按安装清单格式配置运行程序及模型；`binaryPath/modelDir/manifestPath/ffmpegPath/gpu` 均可显式传入 runner。生产服务器的模型、Vulkan 设备、处理上限和并发需要另行实测，macOS 推理通过不能代替 Linux 验收。

运行程序许可与 ncnn 许可保存在模型目录。参考 [RIFE 实现许可](https://github.com/nihui/rife-ncnn-vulkan/blob/master/LICENSE) 和 [ncnn 许可](https://github.com/Tencent/ncnn/blob/master/LICENSE.txt)。
