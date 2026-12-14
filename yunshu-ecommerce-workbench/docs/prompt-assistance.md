# “帮我写”提示词辅助

使用现有私有创作接口，不直接修改用户草稿：

```json
{
  "tool":"prompt",
  "prompt":"依据参考素材写一段商品展示提示词，不虚构功效",
  "assetIds":[],
  "assetRoles":{},
  "skill":"商品展示",
  "settings":{"ratio":"16:9","resolution":"1080p","duration":25,"audio":false,"language":"中文"}
}
```

先 `POST /api/creative/quote` 报价；用户确认后将同一最终请求与 `quoteFingerprint` 提交 `POST /api/creative/jobs`。查询 `GET /api/creative/jobs/:id`；成功的 `text` 是可手动应用的正文，`metadata.promptAssistance:true`，不生成图片/视频，也不会覆盖原草稿。请求不要附生成模型的 `settings.modelId`：实际文字模型由服务端配置决定，公开在任务 `model.id`。

纯文字实际采用 TEXT 接口（兼容已有 IMAGE Key fallback）；有当前或历史附件时，优先采用 ANALYSIS 视觉接口，缺省沿现有兼容文字路由。后端按**实际选择**的 Key、地址和模型预检，不能因为“其他某个 Key 不为空”就进入收费任务。`PROVIDER_MODE=mock`、实际 Key 缺失、非法端点或把生图模型误作文字模型均拒绝，不创建假成功。视觉只支持当前 OpenAI-compatible completion 协议，Gemini 原生分析入口不在此处冒充接通。

所选图片实际解码为 JPEG 输入，视频使用带时间的采样帧；声音通过配置的本地转写得到真实文字，不以素材名称冒充观察。坏素材在文字模型 POST 前失败。目标比例、分辨率、时长、声音和语言进入模型指令，结果仍需用户人工确认后应用。

创建时服务端绑定实际文字/视觉协议、规范化地址、模型、Key、输出参数等的摘要。queued 任务重启后不能静默改用新账户/模型。首次 completion 的 checkpoint 在 POST 前持久化；响应丢失、拒绝、截断、空正文、仅有 reasoning 字段或超过 12000 字都不会自动重发，也不自动裁掉错误输出。已持久化的完整正文可从原任务 `/resume` 只读恢复，移除/更换接口凭据也不需要新 POST。

业务积分默认关闭。要开启须显式为 `tool:'prompt'` 配 `unit:'task'` 费率，可用实际 `task.model.id` 匹配具体文字模型；不猜原站费率。未提交的本地失败退还未消费预占；已经 POST 的未知或无效响应保留待核账，按独立 Commerce 签名结算接口处理。只读恢复不重复扣费。

测试：`node --test --test-timeout=15000 server/prompt-assist.test.mjs`。HTTP、计费及真实本地 FFmpeg 图片读取均执行，文字/视觉远端为受控 `.invalid` 假接口，不使用真实 Key，不产生供应商费用。
