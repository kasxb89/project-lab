# 原生视频的本地素材上传

`ark-videos` 与 `dashscope-videos` 使用各自原生 JSON 协议，模型与地址必须显式配置。适配器的官方文档和限制见 [原生适配器说明](native-model-adapters.md)。模型目录保留应用支持的 4–60 秒目标时长，按照所选原生模型单次限制分段，最后用本地媒体工具合成。

Ark 可直接接收本地图片、音频 Base64；Wan 可接收本地图片 Base64。Ark 的视频以及 Wan 的视频/音频需要服务商能读取的素材地址。私有 `/api/assets/:id/file` 需要本地账户认证，不能当作公网素材地址。Ark 的视频理解 Files API 返回的 `file-*` 也不能假装是生成接口接受的 `asset://`。

可采用两种显式配置：

- 每条 `MODEL_ROUTES` 中的私有 `referenceUrls` 对象，将本地素材 UUID 映射到运营已上传的公网 HTTPS、Ark `asset://` 或 Wan `oss://` 地址。地址只留在服务端，不进入模型目录。映射必须对应相同内容；改变映射会使旧任务配置校验失败。
- `MODEL_REFERENCE_UPLOAD_URL` 与 `MODEL_REFERENCE_UPLOAD_KEY` 配置对象存储上传桥接。**下面是本项目自己的桥接契约，不是已接通的 Ark、阿里云或其他官方上传 API。** 部署方负责实现并连接自己的对象存储、服务商素材管理和访问期限。

没有可用映射或桥接时，任务会以 `REFERENCE_UPLOAD_REQUIRED` 失败，且不会发起付费生成。长期复刻需要真实切片；整条源视频的静态 URL 不能代替切片 URL，切片需要配置桥接。

## 私有桥接契约

服务端在所有片段和素材完成本地参数校验后，向配置的完整 URL 发起一次 `POST multipart/form-data`：

```text
Authorization: Bearer <MODEL_REFERENCE_UPLOAD_KEY>
Idempotency-Key: <SHA256 of model/protocol/asset/content>

assetId   本地素材 UUID
modelId   本项目的模型目录 ID
protocol  ark-videos 或 dashscope-videos
kind      image、video 或 audio
sha256    实际上传字节的 SHA256
file      转换或切片后的二进制文件，带 MIME 与文件名
```

响应为最多 16 KiB 的成功 JSON：

```json
{"url":"https://media.example/owned/object.mp4"}
```

Ark 也可返回 `asset://ASSET_ID`，Wan 也可返回 `oss://BUCKET/OBJECT`。返回值必须通过该原生适配器的引用地址校验。桥接必须保证幂等键重复请求返回同一素材；若响应丢失，服务端不自动重发。用户重新创建任务时，相同内容使用同一幂等键。生成接口密钥不会转交桥接，桥接凭据也不会转交生成接口。

桥接 URL 只能为 HTTPS，或明确配置的 localhost HTTP 测试端点；禁止 URL 内用户信息、查询参数、重定向。桥接负责确保存储地址只读、内容一致且访问期覆盖任务生成与人工恢复。此协议不提供公开素材下载服务，也不会在未配置时假装上传成功。

## 任务恢复

任务创建时绑定模型、协议、原生档案、接口地址、凭据、能力、静态素材映射及桥接配置的摘要。排队任务重启后如果配置变化，会拒绝提交。提交前先持久化 pending；拿到原生任务 ID 后先持久化再轮询。未知提交不自动重新创建。已有任务仅 GET 查询、读取已有片段并本地合成；尚未提交的剩余片段需要用户明确确认。

所有回归使用受控 HTTP，不代表账户、模型权限、对象存储或真实付费调用已配置成功。
