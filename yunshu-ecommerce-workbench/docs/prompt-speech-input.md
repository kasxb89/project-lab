# 提示词语音输入

首页、图片/视频创作、云端 Agent 共用 `SpeechPromptInput`。点击语音按钮才申请麦克风权限；再次点击停止并转写，旁边的取消按钮丢弃本次输入。停止、取消、切换草稿/会话、关闭页面都会释放麦克风轨道，取消请求；晚到结果不能补入新的草稿/会话。为留出编码填充，浏览器在约 29.5 秒自动停止，服务端限制实际音频不超过 30 秒。

录音通过已有 `POST /api/assets` 以 audio 素材上传，归属当前固定 owner，并保留在该账号素材中；随后调用 `POST /api/speech/transcriptions`，JSON 为 `{assetId,language:'zh'}`，返回 `{status:'transcribed'|'silent',text,duration,language,provider:'whisper-local'}`。空转写不会编造提示词。请求只能读取当前 owner 未归档的音频素材，不接受任意路径或远端 URL。

转写复用 `provider.speech.transcribe`，要求本地语音适配器和服务内部凭据。模型 mock 模式不会伪造转写。Node 读取非符号链接普通文件的私有快照，限制原文件 10 MB，通过 FFmpeg 探测真实时长并转为单声道 16kHz WAV，再调用本地 Whisper；不相信上传 duration，不裁剪超长输入后冒充符合上限。内部凭据、工作路径和模型服务错误正文不会返回浏览器，临时快照及转换文件在结束/取消后清理。每个 owner 同时一条转写，实例最多四条等待；关闭服务会取消转写。

独立 HTTP 回归：`node --test --test-timeout=15000 server/prompt-transcription.test.mjs`。11 项测试使用合成音频、真实 FFmpeg 与受控假 Whisper HTTP，覆盖权限、实际时长、无容器时长 WebM、媒体解码、取消/关闭、去敏、未配置和空转写；不代表已代替用户进行真实麦克风授权或真实语音识别验收。
