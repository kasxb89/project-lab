# 原生视频适配器

核对日期：2026-10-21。已实现官方异步 HTTP 协议与受控回归，未进行真实计费调用。账号能否开通模型、实际模型 ID 与地域配置须由部署方确认；代码没有默认模型 ID，也没有将原站名称改写成 H3。

## 官方资料

- Ark：[创建任务](https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh)、[查询任务](https://docs.volcengine.com/docs/ark/get-video-generation-task-api?lang=zh)、[Seedance 2.5](https://docs.volcengine.com/docs/ark/seedance-2-5?lang=zh)、[Seedance 2.0](https://docs.volcengine.com/docs/ark/seedance-2-0?lang=zh)。当前官方资料明确列出 2.5/2.0/Fast/Mini；没有据此声称 LC 有公开 API。
- Wan：[Wan3.0 原生生成协议](https://help.aliyun.com/en/model-studio/wan3-video-generation-api-reference)。使用与账号地域一致的实际工作空间地址。
- 上传：[Ark Files API](https://docs.volcengine.com/docs/ark/file-api?lang=zh)、[Ark 私域素材流程](https://docs.volcengine.com/docs/ark/private-virtual-avatar-library-guide-preview?lang=zh)、[Ark 查询素材](https://docs.volcengine.com/docs/ark/get-asset-api?lang=zh)、[DashScope 临时上传 HTTP](https://help.aliyun.com/en/model-studio/get-temporary-file-url)。

## 调用契约

`ArkVideoClient`、`DashScopeVideoClient` 均导出 `validateGeneration(input)`、`generate(input)`、`waitForTask({taskId,signal,onProgress})`。`generate` 只创建一次，取得合法 ID 后先调用并等待 `onSubmitted(id)`，随后查询。调用方须在回调中持久化 ID。恢复只能调用 `waitForTask`；取消仅停止本地等待。

构造参数都需要 `baseUrl`、`apiKey`、`model`；可选 `fetchImpl`、`pollMs`、`timeoutMs`。Ark 还须显式提供 `profile`，Base URL 路径为 `/api/v3`；DashScope 路径为 `/api/v1`，当前仅接受官方文档中的 `wan3.0-video` / `wan3.0-video-prime`。没有默认 Base URL。

```js
const client = new ArkVideoClient({
  baseUrl: ARK_BASE_URL, apiKey: ARK_API_KEY,
  model: VERIFIED_MODEL_OR_ENDPOINT_ID, profile: 'seedance-2.0',
});
await client.generate({
  content: [
    { type: 'text', text: '商品动作与声音要求' },
    { type: 'image_url', image_url: { url: IMAGE_DATA_URL }, role: 'reference_image' },
    { type: 'video_url', video_url: { url: SIGNED_PUBLIC_VIDEO_URL }, role: 'reference_video', duration: 4 },
  ],
  ratio: '16:9', resolution: '720p', duration: 8, audio: true,
  onSubmitted: persistTaskId,
});
```

`content` 形状共用上例；音频项为 `audio_url` / `reference_audio`。音视频项的 `duration` 是调用方通过服务端媒体探测取得的真实秒数，仅用于本地校验，发送时删除。未提供时返回 `REFERENCE_METADATA_REQUIRED`。不要把浏览器填写的任意数字当作探测结果。

结果为 `{taskId,videoUrl,videoModel,videoProvider,nativeMetadata?}`。`nativeMetadata` 仅包含校验后的时长、创建时间、Draft 标记、格式、实际种子、末帧地址或用量字段；未知字段和提供商自由文本不进入结果。调用方应及时下载、验证并保存成片；客户端不会把提供商 Bearer Key 发给成片 URL。Ark 读取 `status` 和 `content.video_url`；Wan 读取 `output.task_status` 和 `output.video_url`。失败、取消、过期、未知状态均停止查询，不重新创建任务。错误只使用固定说明。

## 已实现能力与边界

| 档案 | 输出档位 | 定长生成 | 图片/视频/音频数量 | 每类音视频参考总秒数 |
|---|---|---|---|---|
| seedance-2.5 | 480p / 720p / 1080p | 4–30 整数秒 | 30 / 10 / 10 | 30 |
| seedance-2.0 | 480p / 720p / 1080p / 4k | 4–15 整数秒 | 9 / 3 / 3 | 15 |
| seedance-2.0-fast / mini | 480p / 720p | 4–15 整数秒 | 9 / 3 / 3 | 15 |
| Wan3.0 | 480p / 720p / 1080p | 2–30 整数秒 | 10 / 5 / 5 | 15 |

Ark 能力来自上述模型教程，`arkVideoCapabilities(profile)` 返回独立副本。Wan 能力来自其原生协议，`dashscopeVideoCapabilities()` 返回副本；有参考视频时，输入视频秒数加输出秒数不得超过 30。比例支持常见六档及 `adaptive`。Fast/Mini 不冒称支持 1080p。接口层面的数量不代表 UI 已接线。

支持首帧/首尾帧角色；不允许把它们与多模态参考混用。2.5 首帧模式要求 `adaptive`。2.0 音频参考须搭配图片或视频；2.5 与 Wan 可仅提供音频。媒体格式、分辨率、帧率与编码在调用前由本地处理器检查；音视频时长使用实际文件探测，不能通过浏览器填写时长绕过限制。

## 原生高级控制

高级选项是供应商能力契约，不代表原站普通设置曾出现相同开关。普通视频入口仍使用比例、清晰度、声音和目标时长。以下实现依据上述官方创建/查询文档，以及可直接阅读的[官方控制台创建文档](https://console.volcengine.com/ark/region:cn-beijing/docs/create-video-generation-task-api)和[查询文档](https://console.volcengine.com/ark/region:cn-beijing/docs/get-video-generation-task-api)。

| 控制 | Ark 2.5 | Ark 2.0 / Fast / Mini | Wan3.0 |
|---|---|---|---|
| 自动时长 `duration=-1` | 支持，最多 30 秒 | 支持，最多 15 秒 | 支持，最多 30 秒 |
| 显式任务类型 | reference / auto / edit / extend | reference | reference；没有伪造 edit/extend 字段 |
| Draft 与草稿升级 | 480p Draft → 1080p 正片 | 不支持 | 不支持 |
| 末帧、联网搜索工具 | 支持 | 支持 | 不支持 |
| 水印 | 支持 | 支持 | 支持 |
| 种子、提示词扩写 | 不发送无依据字段 | 不发送无依据字段 | seed、prompt_extend |
| 优先级、执行有效期 | 0–9、3600–259200 秒 | 0–9、3600–259200 秒 | 不支持 |
| 输出容器 | SDK 支持 mp4/mov；应用仅 mp4 | 应用 mp4 | 应用 mp4 |

Ark edit/extend 必须有真实视频参考，比例为 `adaptive`；edit 固定发送 `duration=-1`，参考视频需 4–30 秒。edit 成片实际时长须与某段源视频相符，extend 不得短于所请求延长时长。Wan 的编辑或延长意图只能作为用户提示词和视频参考传入，没有将其包装成官方任务类型。当前 Ark 2.* 文档支持表未列 `camera_fixed`、输入 `seed` 或 `frames`，所以不发送这些字段。

应用请求采用 `settings.native`，只允许当前模型 `capabilities.advanced` 宣告的字段：

```js
{
  durationMode: 'fixed' | 'auto',
  taskType: 'reference' | 'auto' | 'edit' | 'extend',
  draft: true,
  draftSourceTaskId: '同一工作区已成功 Draft 的本地任务 UUID',
  outputFormat: 'mp4',
  promptExtend: true, seed: -1,
  returnLastFrame: true, watermark: false, webSearch: true,
  priority: 0, executionExpiresAfter: 3600,
}
```

这些字段均为可选，示例不能不加区分地整包发送给不同模型。未知字段、类型错误、超限值或当前模型不支持的选项会在创建计费任务前拒绝。高级模式只执行一次原生请求，不与导演镜头分段、复刻分段混用；普通 4–60 秒生成仍沿用下文的分段方案。

草稿升级必须引用同 owner、同模型且模型映射未变的已成功本地 Draft；服务端还核实真实上游 `draft=true`、成功产物、任务 ID 以及官方创建时间在七天内。浏览器不能直接传入任意上游 Draft ID。升级是一项独立任务，可独立收费；其上游正文只有 `draft_task` 引用、1080p 和官方允许重设的末帧/格式/水印/优先级/有效期，不重发提示词、素材、比例、时长、音轨、任务类型或种子。应用从源任务继承提示词、比例和音轨用于展示；普通表单默认值不会成为上游覆盖项。

自动时长、编辑、延长和草稿升级在首次预占前写入服务端 `nativeBillingRequired`；`settings.duration` 保留所选模型单次上限，用于报价与批准，不在执行后改写。成片下载后使用真实 FFmpeg/ffprobe 探测并保留完整长度，自动时长不会把 `-1` 或上限当作裁剪指令。成功任务写入受控 `metadata.nativeBilling={rule:'ceil_actual',actualDuration,reservedDuration}`；启用按秒计费时，按 `min(预占上限,ceil(真实秒数))` 结算并退回差额，固定任务/图片费用不变。缺少可信测量或测量超出上限时进入待核对状态，不按上限假装最终结算。退款沿原积分批次处理，不恢复已过期额度。

应用仅提供兼容 MP4 输出；SDK 的 MOV 字段已按协议验证，但应用未提供原始 MOV 导出，因此目录不会向 UI 宣告 MOV。末帧请求成功后下载真实末帧并保存为独立图片资产，不用本地随意截帧代替提供商返回值。文件/网页参考、供应商公开回调仍未实现；Wan 文件/网页参考需遵守其独立文档约束，不能从已有普通素材字段推断已接通。

## 私有本地素材上传

图片可使用 Base64。Ark 音频还可使用 `data:audio/wav` / `data:audio/mp3`；Ark 视频不接受 Base64。Ark 支持真实 `asset://`，Wan 支持真实 `oss://`；后者创建任务时自动添加 `X-DashScope-OssResourceResolve: enable`。所有公网地址使用 HTTPS；不接受本地 `/api/assets/...`、Cookie URL、IP 地址或伪造的 `mm_file://`。

Ark Files 上传得到的 `file-...` 用于内容理解，当前生成结构没有 `file_id` 字段，不能改前缀伪装成 `asset://`。CreateAsset 使用 AK/SK、资产组及已可访问的素材 URL，并有异步预处理；它不是现有 Bearer Key 的本地字节上传接口。

DashScope 的临时上传文档公开了获取签名策略、OSS 表单上传及 48 小时 `oss://` 用法，同时明确临时空间用于开发测试，生产部署建议使用对象存储。当前适配器消费已上传的正式地址；没有实现或虚构通用 `/upload`。

生产调用方需配置实际对象存储上传器或签名上传桥接，上传本地文件并取得模型服务可读取的限时 HTTPS 地址，再创建任务；也可使用已建立且已就绪的提供商素材。未配置上传能力时必须在收费请求前拒绝视频（以及 Wan 音频）参考。保存地址须按当前 owner 隔离；不要让浏览器任意填写远端地址绕过本地素材权限。

应用已接入 `MODEL_ROUTES` 的 `ark-videos` / `dashscope-videos`；Ark 路由的 `profile` 必须与所选模型 ID 一致，`model` 仍填写实际已开通的上游 ID。应用按原生档案限制每种素材数量，另有合计 40 项的本地上限；例如 2.5 可选择 30 图加 10 视频，不能选择 31 图。目标时长为 4–60 秒，超出原生单次上限时分段生成后本地合成；独立片段不代表 60 秒原生连续直出。未配置时仍显示原生能力预览，但维持 `mapping-required` / `unavailable`，提交被拒绝。

项目的 `reference-upload.mjs` 实现了自有素材桥接客户端，配置项为 `MODEL_REFERENCE_UPLOAD_URL`、`MODEL_REFERENCE_UPLOAD_KEY`、`MODEL_REFERENCE_UPLOAD_TIMEOUT_MS`。它不是云厂商官方上传 API。请求向配置的完整 URL 发送 multipart：`assetId`、`modelId`、`protocol`、`kind`、`sha256`、`file`，使用独立 Bearer Key 和确定性 `Idempotency-Key`；桥接应真实保存传入文件、校验摘要，返回 JSON `{ "url": "已上传且模型可读取的地址" }`。响应不包含 URL 或地址类型无效时任务失败；未配置时返回 `REFERENCE_UPLOAD_REQUIRED`，不会创建生成任务。生成模型的 Key 不传给桥接。

每个复刻片段先由本地原生媒体转换器产生真实切片，再将切片字节上传；原生媒体不套用 H3 的 15 秒限制，2.5 的 20–30 秒参考会保留完整实际长度。现有 `referenceUrls` 服务端静态映射仅适合原素材，不可拿整段源视频地址冒充新切片。应用全部片段完成素材与参数预检后才开始上传和生成。桥接响应地址不会写入公开任务历史或资产记录。

角色注册桥接可以为本地角色图片返回真实且已就绪的 Ark `asset://` 引用。只有服务端内部注册记录、同 owner 授权、输入未变化且状态 ready 时，生成执行器才用该引用替换对应图片；引用还绑定已配置的目标 modelId、接口/模型/账号摘要和注册桥接身份，切换 Key 或接口后不会沿用另一账号的角色。桥接可依据不含凭据的 `generationTargets` 明确返回目标 modelId，多个同协议模型存在时不能自行猜测。不会把 opaque 角色 ID 拼进提示词冒充原生角色。没有匹配原生引用的角色只作为普通图片参考。公共角色/任务视图不暴露供应商资产 URI。

Creation、Canvas 与 Agent 均传递用户明确选择的 `roleIds`，不能从任意图片自动猜测角色。Canvas 保存角色图槽快照并纳入节点输入签名；只有这些图像实际进入下游输入时才传递角色，生成的新图片不会自动继承私有角色。Agent 保存用户角色和素材快照，规划器只能从该列表为包含完整角色图像的步骤选择角色；角色变化会在批准或新提交前拒绝，已知任务仍可只查询恢复。执行器不会根据角色 ID 自动追加未选择的原始视频或录音。分享及跨工作区复制剥离角色、注册、音色和草稿源 ID，仅保留已分享的普通素材引用。

## 验证

`node --test server/providers/native-video.test.mjs`

16 项 fake HTTP 回归覆盖原生字段、480p/1080p、混合参考、任务 ID 回调顺序、仅 GET 恢复、OSS 解析头、能力边界、无效本地地址、提交不重试、静态错误与本地取消/超时，以及高级编辑/延长/自动时长、Draft 最小升级正文、控制字段拒绝和查询元数据去敏。不会调用真实服务；成功通过不代表部署账号已经开通模型。

`node --test server/native-model-routing.test.mjs`

14 项应用 HTTP 回归另覆盖五个视频模型、目标时长及导演镜头边界分段、未配置预览、30 图/40 项边界、私有本地素材、Ark 音频 Base64、Wan 音视频桥接、长复刻切片、后段探测或上传失败零生成提交、桥接地址失配、敏感字段隔离和配置漂移后的恢复拒绝。媒体处理器与上传服务均为受控替身。

`node --test server/native-advanced-routing.test.mjs`

10 项应用回归覆盖五个模型自动时长、单次限制、真实源时长校验、成功 Draft 升级与越权拒绝、未知提交不重发、已知 ID 重启恢复、末帧、角色注册引用及真实本地 FFmpeg 转换。计费 HTTP 用真实 5.54 秒媒体验证 30 秒预占后按 6 秒结算和退差；另一项真实媒体回归验证 20 秒原生视频/音频及切片不会被 H3 的 15 秒限制截短。Canvas/Agent 的本地 HTTP 回归验证持久节点及实际文字规划响应把用户角色传到原生 `asset://` 请求，未选审计视频不自动进入生成。模型服务与角色/上传桥接始终是假上游，不使用真实 Key，不产生外部费用。

`node --test server/role-flow-propagation.test.mjs server/canvas-sharing.test.mjs` 另验证角色 allowlist、部分素材不绑定、角色变化阻断、纯查询恢复，以及分享后不残留私有角色/音色 ID。
