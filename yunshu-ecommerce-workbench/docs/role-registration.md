# 云端角色注册桥接

本模块提供真实服务可配置的角色注册生命周期；未配置 URL 或 Key 时返回 `configured:false`，创建返回 503。普通模型 mock 模式也不会伪造云端角色 ready。原站截图的 5.00 积分 / 原价 10.00 仅作为参考文案，**不是本服务默认费率**。

## 浏览器 API

所有接口都要求当前工作区身份，只能操作自己的角色、素材与注册记录。

| 方法、路径 | 含义 |
| --- | --- |
| `GET /api/role-registration/config` | 是否配置、公开服务名称、桥接协议、媒体保护上限、是否开启业务计费、参考价格 |
| `POST /api/roles/:id/registration/quote` | 按已保存且通过归属/授权校验的角色报价；返回标准 Commerce quote |
| `POST /api/roles/:id/registration` | `{clientRequestId,quoteFingerprint?}`；持久化注册意图与预占后返回 202 |
| `GET /api/roles/:id/registration` | 查询这个角色最新的本地注册状态 |
| `GET /api/role-registrations` | 自己的全部注册记录；可用 `clientRequestId` 核对创建响应丢失的请求 |
| `POST /api/roles/:id/registration/cancel` | 只停止本地等待，不声称删除已提交的远端角色 |
| `POST /api/roles/:id/registration/resume` | 仅查询原上游 ID，或用原固定 requestId 查单；不再次创建、不重复预占 |

先通过 `POST /api/records/role` 保存本地角色。名称可省略，默认首图文件名或“未命名角色”。`data` 使用现有字段：`creationMethod:'image'|'video'|'camera'`、最多六槽的 `imageIds`（空槽可为 null/空字符串）、可选 `audioId`、视频/录制来源 `sourceVideoId`、严格布尔 `authorized:true`。图片方式至少一张图；视频方式必须有来源视频。授权勾选是本应用的用户声明，不代替供应商要求的真人活体/H5验证。

返回的 RegistrationView：

```json
{
  "id": "本地注册UUID",
  "roleId": "本地角色UUID",
  "clientRequestId": "浏览器创建前保存的稳定UUID",
  "status": "processing",
  "waiting": true,
  "canResume": false,
  "provider": "部署者设置的公开名称",
  "createdAt": "ISO时间",
  "updatedAt": "ISO时间",
  "generationBinding": "images-only",
  "supportedProtocols": []
}
```

`status` 为 `registering | processing | ready | failed | submission_unknown`。`waiting:false` 的 processing/unknown 可 resume。可有固定、安全的 `error` 与 Commerce `billing` 摘要；不会返回桥接 URL、Key、配置摘要、上游 ID、`providerRoleId` 或生成用的私有引用。角色的 `data.registration` 是服务端托管的同义摘要，generic records 不能伪造或覆盖它。绑定期间禁止替换素材/授权字段，名称仍可修改。内部 `role-registration` 类型不开放 generic records。

同一个 owner 的同一 `clientRequestId` 永远指向原注册；另一个角色复用它会 409。不同 key 也不能越过进行中、ready、已提交失败或 unknown 的原注册。unknown 必须人工核对原请求，不能“换个 key 重试”。明确未提交的失败可以用新 key 建新任务。

## 部署配置

```dotenv
ROLE_REGISTRATION_BRIDGE_URL=https://YOUR_BRIDGE.example/role-service
ROLE_REGISTRATION_BRIDGE_KEY=YOUR_SERVER_ONLY_TOKEN
ROLE_REGISTRATION_PROVIDER=云端角色服务
ROLE_REGISTRATION_MODEL=role-service
ROLE_REGISTRATION_POLL_MS=2000
ROLE_REGISTRATION_TIMEOUT_MS=120000
ROLE_REGISTRATION_MAX_WAIT_MS=1800000
```

URL 必须 HTTPS；开发本机 HTTP 仅允许 localhost/127.0.0.1/::1。无 URL 默认值，不复用模型 API Key。配置变化会阻止旧注册继续 POST/GET 到新账户；恢复原配置后可继续核对。桥接身份只存 SHA-256 摘要，不持久化明文 token。

这是 **本项目自有的部署侧 HTTP 桥接协议 `http-role-bridge-v1`**，不是已接通某家供应商的声明。部署方须自行完成真实服务授权、素材上传、签名、账户归属、计费核实和状态翻译。

### 创建

`POST {baseUrl}/registrations`，请求头 `Authorization: Bearer <bridge key>`、`Idempotency-Key: <requestId>`。multipart 包含 `request` JSON 和二进制媒体字段：

```json
{
  "requestId": "服务端生成、永不改变的UUID",
  "registrationId": "本地注册UUID",
  "roleId": "本地角色UUID",
  "name": "可自动推导的名称",
  "model": "role-service",
  "creationMethod": "image",
  "authorizationConfirmed": true,
  "media": [
    {"field":"image_0","assetId":"本地图片UUID","kind":"image","slot":0,"mime":"image/png","sha256":"实际发送字节SHA256"}
  ]
}
```

占用图片槽字段为 `image_0`…`image_5`；可选 `audio`、`source_video`；音视频 manifest 还有服务端实际探测的 `duration`。桥接应使用 **requestId 幂等持久化**，并提供固定查单，不把浏览器的 key 当供应商身份。

本地先检查所有素材归属、授权、实际文件与解码，再进行任何创建 POST。图片转 PNG（每张最多 10MB），音频转单声道 24kHz WAV（实际 1–30 秒、最多 15MB），视频转 MP4（实际 2–60 秒、最多 80MB）；合计最多 100MB。这些是本应用桥接的保护边界，供应商有更严格限制时桥接应明确拒绝，不能谎称原站/供应商支持本地边界的全部输入。读取普通文件的私有快照解码，不能信浏览器声明的 MIME/时长。

创建和查询响应：

```json
{
  "requestId": "原requestId，必须一致",
  "id": "真实且持久的上游注册ID",
  "status": "processing"
}
```

状态只接受 `processing | ready | failed`；ready 还必须提供 `providerRoleId`（真实就绪角色 ID）。ID 仅允许 1–200 字符的字母、数字、下划线与连字符。响应正文不直接向浏览器透传。

仅当 400/401/403/404/413/422/429 明确返回 `{requestId,accepted:false,status:'rejected'}` 且不含上游 ID，才视为确认未提交并退还未消费预占。网络断开、超时、含糊 5xx、错误身份、无效响应一律 unknown，不能据此自动重发或假退款。桥接实现必须保证这一拒绝声明是可靠事实。

### 查询与重启

`GET {baseUrl}/registrations/:id` 返回原 ID 的状态。原 ID 在首次轮询前落盘。GET 不应开始新注册，也不应额外计费。

`GET {baseUrl}/registrations/by-request/:requestId` 用于 POST 响应丢失后的核对。找到则返回上述相同响应；未找到可 404 `{requestId,status:'not_found'}`。**404 只代表尚未找到，不证明未接收，不允许自动重发**。桥接须保留足够久的 requestId→供应商 ID 关系。

进程重启会自动继续本来正在等待且已有 ID 的注册查询；曾跨过 POST 边界、没有确认 ID 的请求变 unknown，等待显式 resume 核对。完全未提交的 queued 意图仅在原配置和原有效预占下可继续。取消停止本地轮询；无法保证取消远端供应商作业，仍需最终费用核对。

### 生成时的真实角色引用

只有 opaque `providerRoleId` 的 ready 显示 `generationBinding:'images-only'`，生成继续使用原本获授权的本地图片，不能声称角色一致性 ID 已传给模型。

桥接可在 ready 时另外返回 `generationReferences`，每条必须绑定原提交素材的 `assetId`，且协议和 URI 必须匹配：

```json
{
  "requestId":"原requestId",
  "id":"真实注册ID",
  "status":"ready",
  "providerRoleId":"真实就绪角色ID",
  "generationReferences":[
    {"protocol":"ark-videos","modelId":"seedance-2.5","assetId":"原提交图片UUID","url":"asset://真实已Active的供应商资产ID"}
  ]
}
```

目前接受 Ark `ark-videos` 的 `asset://ID`、DashScope `dashscope-videos` 的 `oss://bucket/key`。不接受浏览器/generic records 写入这些引用，也不把 opaque ID 拼进 prompt。创建 manifest 的 `generationTargets:[{modelId,protocol}]` 只给出当前已配置的原生目标，不含凭据。桥接须确认真实供应商资产属于该目标账户，再在引用中返回对应 `modelId`；仅当前同协议唯一配置时可省略 modelId，存在多个配置时不猜测绑定，保留 images-only。服务端接收就绪引用时保存该目标的 catalog 身份摘要，后续换模型、账号、接口或桥接配置都会拒用旧引用。

当存在当前可消费引用时公开摘要为 `native-reference`，并列 `supportedProtocols`；实际 URI 仅供 `resolveRegisteredRoleReferences(store,roleId,protocol,{modelId,modelFingerprint})` 在当前 owner 服务端上下文读取。resolver 检查 ready、授权、原素材快照、素材可用性、原注册桥接身份与目标模型指纹；不匹配直接拒绝。旧的未绑定引用不会被静默迁移到新账户。只有协议匹配的原生生成链消费这些引用，Legacy H3 不使用 Ark asset URI。

## 积分

共享应用唯一 Commerce 实例。默认 `CREDIT_BILLING_ENABLED=0`；要开启必须明确配置，例如**仅用于部署示例，并非原站费率**：

```dotenv
CREDIT_BILLING_ENABLED=1
CREDIT_PRICES=[{"tool":"role-registration","modelId":"role-service","unit":"task","credits":YOUR_VERIFIED_CREDITS}]
```

角色仅支持 `task` 单位；不猜图片数/秒数对应收费。缺费率时 503，余额不足 402。注册意图、创作任务及预占在同一 Commerce 串行事务内保存；回滚不会留下未收费 queued。POST 之前先落盘 unknown，确认 ID 后改 submitted。预检/明确拒绝失败退回未消费预占，ready 结算原报价；unknown、已接受失败/取消保留待核对，通过独立签名 billing webhook 或部署侧 `settleTask` 按真实最终费用结算。恢复只 GET、不重复扣款。媒体和服务边界保存失败不会被当作已经免费接通。

## 官方协议核验

Ark 普通 API Key 不是云端角色注册凭据。官方[虚拟形象素材库](https://docs.volcengine.com/docs/ark/private-virtual-avatar-library-guide-preview?lang=zh)使用 AK/SK/IAM，CreateAssetGroup → CreateAsset → GetAsset，资产 Active 后可用 asset://；它是素材组接口，不是六张图整角色训练协议。[真人形象库](https://docs.volcengine.com/docs/ark/guide-preview?lang=zh)还涉及 AK/SK 权限与 H5 活体/授权、BytedToken 和授权结果。[GetAsset](https://docs.volcengine.com/docs/ark/get-asset-api?lang=zh)要求相应 AccessKey 身份。桥接部署方可按这些官方流程实现；本服务不伪造 Bearer register endpoint，也不能用上传文件 ID 冒充 Active 资产。

本地回归：`node --test --test-timeout=15000 server/role-registration.test.mjs`，全部远端由受控 `.invalid` 假服务替代，不产生真实供应商费用。
