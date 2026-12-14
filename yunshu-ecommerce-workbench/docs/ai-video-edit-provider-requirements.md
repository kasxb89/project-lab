# AI 视频编辑接口接入要求

**当前用户决策：AI 编辑暂缓。** 缺少 `ready/live` 且支持原视频编辑的模型时，界面显示“没有符合的模型”，本轮不再等待用户补 Key 或接口。本文保留作以后接入说明；本轮提前完成协议和合同测试，不代表供应商真实出片已经验证。

核对日期：2026-10-21。本文区分“修改原视频”和“以视频为参考生成新视频”；不以界面模型名称或参考视频输入能力代替原视频编辑能力。本次仅查阅官方文档与本地代码，没有提交收费生成任务。

## 可以提供哪家接口

| 选择 | 本项目模型 ID / 协议 | 上游真实模型 ID | 当前接入范围 |
| --- | --- | --- | --- |
| **阿里云百炼 Wan3.0，优先与原站匹配** | `wan-3.0` / `dashscope-videos` | `wan3.0-video` 或 `wan3.0-video-prime` | 原生适配器已有；显式编辑现映射为 `reference_video` + 编辑意图 + `adaptive/-1`，保留并校验源片时长；需要本账号开通与实际接口凭据 |
| 火山方舟 Seedance2.5 | `seedance-2.5` / `ark-videos`，profile 同模型 ID | `doubao-seedance-2-5-260628`，以账户实际开通 ID 为准 | 已实现显式 `omni_reference_task_type:edit`，要求 `adaptive/-1`；需要模型凭据与参考素材上传 |
| 已配 MiniMax H3 | `minimax-h3` / `metaso-h3` | 现有 H3 路由 | 真实参考生成已接；当前适配器不提供原视频编辑任务，不能替代以上编辑协议 |

Wan3.0 有公开官方证据，不能因原站显示此名称就否定其存在。官方说明其以媒体类型与提示词意图选择任务，编辑原视频时使用 `reference_video`，指令需明确“编辑、去掉、替换、改成”等编辑意图，并推荐 `ratio:adaptive`、`duration:-1`。本项目的 `taskType:edit` 是应用内部参数，不会向 Wan 发送虚构的 `task_type`。参见[官方使用指南](https://help.aliyun.com/zh/model-studio/wan3-video-generation-guide)。

Seedance2.5 官方提供独立编辑子任务字段；具体约束和模型 ID 见[官方教程](https://docs.volcengine.com/docs/ark/seedance-2-5?lang=zh)与[创建任务 API](https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh)。本项目其他 Seedance 档案目前未声明显式 edit；不要仅因官方模型具有相关能力就把它们当作已完成本项目接入。Wan2.7 未加入本项目模型路由，不是现成可选项。

## Wan3.0 请求与结果合同

官方北京 Base URL 为 `https://<WorkspaceId>.cn-beijing.maas.aliyuncs.com/api/v1`。业务空间、地域、模型权限与 API Key 必须匹配；使用其他地域时请提供控制台给出的完整地址，不拼猜域名。[官方 API 文档](https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference)

创建：`POST /services/aigc/video-generation/video-synthesis`。

请求头：`Authorization: Bearer <API_KEY>`、`Content-Type: application/json`、`X-DashScope-Async: enable`。使用服务商 OSS 临时引用时，适配器另外设置 `X-DashScope-OssResourceResolve: enable`。

下面是本项目适配器实际发送的结构示例，域名、URL和内容均为占位示例：

```json
{
  "model": "wan3.0-video",
  "input": {
    "prompt": "编辑视频：把视频1的杯子改成图1的样式，保留其他画面和镜头运动",
    "media": [
      { "type": "reference_video", "url": "https://media.example.com/source.mp4" },
      { "type": "reference_image", "url": "https://media.example.com/product.png" }
    ]
  },
  "parameters": {
    "ratio": "adaptive",
    "resolution": "720P",
    "duration": -1,
    "audio": true,
    "prompt_extend": false,
    "watermark": false
  }
}
```

本项目读取创建响应中的 `output.task_id`；轮询 `GET /tasks/<task_id>`，同一 Bearer 鉴权。读取 `output.task_status`，成功时读取 `output.video_url` 与 `usage.output_video_duration`。官方状态包括 `PENDING`、`RUNNING`、`SUCCEEDED`、`FAILED`、`CANCELED`、`UNKNOWN`；建议15秒间隔查询，结果链接和任务查询有24小时有效期。[官方异步结果合同](https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference)

当前应用支持输出480P/720P/1080P和音频开关；编辑时比例跟随源视频、时长使用-1。参考视频最多5个且总时长≤15秒，官方输入每段1–15秒、MP4/MOV、帧率至少16、单边240–4096像素。参考图最多10张。新接口还应提供实际输入尺寸、大小限制与样例，以便核对账户或网关是否收紧能力。[官方输入/输出约束](https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference)

## Seedance2.5 备选合同

Base URL：`https://ark.cn-beijing.volces.com/api/v3`；Bearer 鉴权。创建 `POST /contents/generations/tasks`，响应取 `id`；查询 `GET /contents/generations/tasks/<id>`，成功状态 `succeeded` 时读取 `content.video_url`。[官方创建接口](https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh)、[官方查询接口](https://docs.volcengine.com/docs/ark/get-video-generation-task-api?lang=zh)

本项目发送以下字段结构：

```json
{
  "model": "doubao-seedance-2-5-260628",
  "content": [
    { "type": "text", "text": "把视频1中的杯子替换为图片1，保留其他内容" },
    { "type": "video_url", "video_url": { "url": "https://media.example.com/source.mp4" }, "role": "reference_video" },
    { "type": "image_url", "image_url": { "url": "https://media.example.com/product.png" }, "role": "reference_image" }
  ],
  "omni_reference_task_type": "edit",
  "ratio": "adaptive",
  "duration": -1,
  "resolution": "720p",
  "generate_audio": true,
  "watermark": false
}
```

编辑参考视频每段4–30秒，总时长≤30秒；本项目输出开放480p/720p/1080p并保留实际时长。源片尺寸和人物肖像等服务商限制仍以[官方输入要求](https://docs.volcengine.com/docs/ark/seedance-2-5?lang=zh)及账户权限为准。项目最终统一保存为MP4，不能声称已保留官方MOV/HDR全部规格。

## 本地素材如何交给服务商

本地 `/api/assets/<id>/file`、`127.0.0.1`、局域网IP、需要浏览器Cookie的URL不能作为服务商可拉取的素材地址。本项目现有边界如下，属于本地实现约束，可能比官方更严格：

- 通用素材URL须为公网HTTPS域名；不接受IP地址、用户密码、URL片段。应允许模型服务直接读取，且在排队期间持续有效。
- Ark视频支持公网HTTPS或已注册 `asset://<id>`，不支持视频Base64；图片支持HTTPS、素材ID和Base64。
- Wan视频支持公网HTTPS或服务商有效 `oss://...` 临时引用；图片还可Base64。本项目未开放文件/网页输入。
- 本地转换后视频≤50MB，图片≤20MB，音频≤15MB，单请求JSON≤64MB；应用合计参考素材≤40项。不要按官方较高文件上限直接承诺本地兼容。
- 原视频选区必须先裁剪成真实素材再发送；将 `start/end` 塞进普通视频生成请求不会完成选区编辑。成功结果还需替换回剪辑时间线。

任意用户上传的本地视频，需要一个可返回上面有效URL的上传接口。项目已有的是**私有上传桥合同**，不是把阿里云或Ark生成地址当上传地址：

`POST <MODEL_REFERENCE_UPLOAD_URL>`，Bearer 使用独立 `MODEL_REFERENCE_UPLOAD_KEY`，multipart字段为 `assetId`、`modelId`、`protocol`、`kind`、`sha256`、`file`，另外带 `Idempotency-Key` 请求头；响应 `{ "url": "https://.../source.mp4" }`，也可返回当前协议支持的服务商素材引用。

如果提供的是官方上传API而非上述桥，需要同时提供上传文档与一次上传响应，用来实现桥接。现成 `route.referenceUrls` 仅适合逐个本地素材ID绑定预先上传的URL，不能代替任意新素材的上传流程。

## 最小服务端配置

Key只放本地 `.env`，不要写进前端或提交到仓库。以下占位值必须替换为真实配置；`MODEL_ROUTES` 是一行JSON，不能依赖JSON内环境变量插值。

```dotenv
PROVIDER_MODE=live
MODEL_ROUTES={"wan-3.0":{"protocol":"dashscope-videos","baseUrl":"https://<WorkspaceId>.cn-beijing.maas.aliyuncs.com/api/v1","model":"wan3.0-video","apiKey":"<本地填写>"}}
MODEL_REFERENCE_UPLOAD_URL=https://<上传桥域名>/<上传路径>
MODEL_REFERENCE_UPLOAD_KEY=<独立上传桥凭据>
```

选择Prime仅替换上游model为 `wan3.0-video-prime`。选择Ark时改为以下映射，上传桥字段仍需提供：

```json
{"seedance-2.5":{"protocol":"ark-videos","profile":"seedance-2.5","baseUrl":"https://ark.cn-beijing.volces.com/api/v3","model":"doubao-seedance-2-5-260628","apiKey":"<本地填写>"}}
```

两种选择可同时存在同一个 `MODEL_ROUTES` 中。仅H3的 `VIDEO_API_*` 配置不会自动给Wan/Seedance授权。`GET /api/models` 需要同时满足 `configured:true`、`executionMode:live`、正确protocol及 `capabilities.advanced.taskTypes` 含edit，才可启用对应编辑模型；这仍不等于上传桥与真实生成已实测通过。

## 请提供这一份材料

1. 服务商名称、官方或网关文档链接；实际模型ID；业务空间与地域；完整Base URL。确认账户已开通**编辑已有视频**能力。
2. 一份已知可用的**原视频编辑创建请求**：URL、方法、鉴权头名称、JSON字段，用可公开示例视频和图片URL，密钥脱敏。不要用纯文生视频/参考动作生成样例替代。
3. 同一次请求的创建响应、轮询请求、成功响应，以及一份失败响应；保留字段名、状态值、task ID格式和结果结构，签名URL可以脱敏。
4. 本地文件上传的请求/响应样例：文件字段名、URL返回字段、上传鉴权、URL有效期。若接口直接接文件或Base64视频，说明文档及大小上限；现有适配器不能假定支持。
5. 编辑输入视频的时长/分辨率/FPS/大小限制，输出时长是否保持原片，参考图约束，以及该模型的价格或可用测试额度。真实Key直接填本地 `.env`。

收齐后先以合同测试核对映射与参数，再用一次明确预算的真实编辑任务验证。已有任务ID只轮询恢复；提交结果不明确时保留原任务核对，不自动重发生成。
