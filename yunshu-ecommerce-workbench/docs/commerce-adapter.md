# 账户、积分、支付与发票桥接契约

本模块提供可配置、可测试的业务流程。它没有内置微信支付、支付宝或税务开票平台的原生 SDK，也不代表这些渠道已经接通。生产桥接服务须自行完成商户配置、真实渠道下单、渠道验签及付款/开票核对，再使用本契约通知应用。未配置适配器时，支付、兑换、开票返回 `503`，不会模拟付款成功或增加积分。

账户个人信息使用身份服务的 `GET /api/auth/profile` 展示已验证的邮箱、手机号掩码及最早注册日期；“立即绑定”调用 `/api/auth/link/code` 与 `/api/auth/link/verify`，验证码通过后才显示为已绑定，登录仍归属原工作区。昵称可作为本地资料单独编辑；通用 `profile` 中填写的邮箱、电话不视为登录凭据。绑定协议见 [identity-adapter.md](identity-adapter.md)。

当前原站可见账户流程只有订阅/充值、兑换充值卡、积分明细及发票管理，没有可核实的独立制卡、佣金兑换或提现入口。页面保留已观察到的明细类型筛选，但不据此提供未经定义的资金操作或制造入账。

账本包含已付款订单入账、兑换、到期冲销，以及可选的任务报价、预占、结算和退款。任务计费**默认关闭**；费率必须由部署方明确配置，没有推断或复制原站未知价格。佣金和提现尚未实现。模型实际费用仍以服务商账单为准。

## 配置

`createCommerce({ store, config, fetchImpl })` 使用独立服务端配置：

```js
{
  payment: {
    baseUrl: "https://your-payment-bridge.example/api",
    token: "",                 // 服务端 Bearer token
    webhookSecret: "",         // 至少32字符，用于回调 HMAC
    methods: ["wechat", "alipay"],
    timeoutMs: 15000
  },
  invoice: {
    baseUrl: "https://your-invoice-bridge.example/api",
    token: "",
    webhookSecret: "",
    timeoutMs: 15000
  },
  billing: {
    enabled: false,
    prices: [],               // 显式tool/modelId?/unit/credits价目表
    webhookSecret: ""         // 独立任务结算签名密钥，至少32字符
  },
  redeemCodes: [
    // {id:"card-batch-item", codeHash:"64位小写SHA-256", credits:25, days:730,
    //  bucket:"recharge", ownerId:"可选工作区ID", expiresAt:"可选ISO日期"}
  ]
}
```

环境变量接线见 `.env.example` 和 `server/index.mjs`。`baseUrl` 须为 HTTPS；本机开发允许 localhost HTTP。没有默认外部支付地址。token、HMAC 密钥、卡密原文不会通过账户 API 返回。`paymentMethods` 仅表示配置允许交给桥接服务的渠道，不是商户开通证明。

充值卡配置存储 `SHA256(code.trim().toUpperCase())` 摘要，额度和有效期只能由服务端设置。卡密应使用充分随机的不可预测值；不要把兑换卡原文写入源码或提交到仓库。同一卡密在整个数据目录中只能被一个工作区兑换，重复请求不会再次入账。

## 私有账户 API

以下路径必须在应用验证身份并进入 `withContext({ownerId,clientSource}, ...)` 后挂载；请求不能自行指定工作区、客户端来源或余额。Web 与小程序共用同一实例和同一已验证 owner 时只有一个余额，充值和消费按可信会话来源分账；独立账号须明确绑定，不会自动合并测试库或历史身份。

| 方法与路径 | 请求或响应 |
|---|---|
| `GET /api/account/summary` | `ownerId`、可用 `balance / subscriptionCredits / rechargeCredits`、配置状态、`billingEnabled / reservedCredits / reviewCredits`；`invoice` 含 `eligibleAmount / processingAmount / issuedAmount` |
| `GET /api/account/offers` | `subscriptions / recharges / paymentMethods / paymentConfigured` |
| `GET /api/account/ledger` | 当前工作区只读账本数组，`type / bucket / delta / description / createdAt / expiresAt? / orderId?` |
| `GET /api/account/orders` | 当前工作区订单数组 |
| `GET /api/account/orders/:id` | 订单详情，跨工作区返回404 |
| `POST /api/account/orders` | `{offerId,paymentMethod,idempotencyKey}`，返回202订单 |
| `POST /api/account/redeem` | `{code}`，返回 `{redemptionId,credits,balance,duplicate}` |
| `GET /api/account/invoices` | 发票申请数组 |
| `GET /api/account/invoices/:id` | 发票详情，跨工作区返回404 |
| `POST /api/account/invoices` | `{orderIds,invoiceTitleId,idempotencyKey,amount?}`，返回202申请 |
| `GET /api/account/credit-reservations` | 当前账户的只读任务预占与结算列表 |
| `GET /api/account/credit-reservations/:id` | 按预占ID或任务ID读取；跨账户404，没有公开退款或改费用接口 |

金额 `amount` 为**整数分**，币种固定 `CNY`；报价同时提供 `price` 元。积分数 `credits / balance / delta` 使用正常积分单位，内部以百分之一积分整数存储。

2026-10-27 确认本地钱包 **1元=1000积分**。新套餐为基础99元/99000积分、标准399元/399000积分、高级699元/699000积分，均30天。充值现金档位保留50/75/150/225/450/882/1960/4900/9800元，到账积分为各档实付元数乘1000，有效期730天，不再沿用旧赠送或折扣积分。`offerId` 为稳定标识，名称和当次积分以服务端新报价为准。服务端锁定金额和积分，不接受客户端自报数值。

`summary` 和 `offers` 返回当前 `creditsPerCny:1000`。新人民币报价按此比例换成本地积分，人民币售价及每张/每秒加价规则保持不变；例如0.60元对应600积分。积分支持两位小数，必要时向上取到百分之一积分，避免少收。`CREDIT_BILLING_CREDITS_PER_CNY` 未填写时默认1000，显式其他值拒绝启动。

历史订单、积分流水、已确认预占和任务价格快照保留原始金额、积分及冻结比例；旧单回调、恢复和退款仍沿用原记录，不因本次规则变更重算。兑换卡和静态积分价没有人民币实付金额，不据此自动乘1000。此比例只适用于本地钱包，不能用于推断供应商 CREDIT、USD 或 token 的人民币成本。

订单、流水和任务预占提供 `clientSource:web|miniapp|unknown`；缺少可信来源的历史记录只读显示为未知，不回填。`summary.sourceTotals` 按这三种来源提供充值、兑换、扣款、退回和净扣积分；扣款含预占，积分退回不代表现金退款。

订单状态为 `creating / pending / creation_unknown / paid / cancelled / failed`。返回内容含 `id / clientRequestId / offer / amount / currency / paymentMethod / payment / createdAt / updatedAt`，以及 `invoiceEligible / invoiceRemainingAmount`。`payment.checkoutUrl` 是 HTTPS 支付页，`payment.qrCodeUrl` 是 HTTPS 二维码图像地址，不是 `weixin://` 原始支付串。只有签名回调可设为 paid。

开票状态为 `creating / pending / creation_unknown / issued / failed`。返回 `id / clientRequestId / amount / currency / orderIds / title / createdAt / updatedAt`，已开票时可含 `invoiceNumber / downloadUrl`。发票抬头来自当前工作区的 `invoice-title`，提交时复制快照；后续修改抬头不会改变已提交申请。

每个创建请求必须传至少8字符的随机 `idempotencyKey`，建议 UUID。返回的 `clientRequestId` 等于该标识，用于响应丢失后 GET 列表核对。相同工作区内重复同键同内容只返回原单；换内容返回409。首次请求会先把创建意图持久化，再调用外部渠道。超时、网络断开、异常响应都标为 `creation_unknown`，返回503并携带 `orderId/order` 或 `invoiceId/invoice`；重启和同键重试不会再次调用创建接口。请查询原单并核对渠道记录，不要自动换新键重下单。

## 支付桥接服务

应用向 `${payment.baseUrl}/orders` 发送一次 POST，使用 `Authorization: Bearer <token>`、`Content-Type: application/json`、`Idempotency-Key: <requestId>`：

```json
{"requestId":"应用内部UUID","orderId":"应用订单UUID","amount":9900,"currency":"CNY","description":"基础版（月卡）","paymentMethod":"wechat"}
```

桥接服务核对并返回 HTTP 2xx JSON，**不得在同步响应中让应用直接到账**：

```json
{"orderId":"原应用订单UUID","providerOrderId":"渠道原始订单号","amount":9900,"currency":"CNY","status":"pending","checkoutUrl":"https://checkout.example/order","qrCodeUrl":"https://checkout.example/code.png"}
```

响应必须逐项匹配原订单和报价。同步 pending 只建立支付入口，不增加余额。桥接服务也必须以 `requestId` 幂等创建，以应对网络层重复投递。

## 发票桥接服务

应用向 `${invoice.baseUrl}/invoices` 发送一次 POST，认证和幂等请求头同上：

```json
{"requestId":"应用内部UUID","invoiceId":"应用申请UUID","amount":5000,"currency":"CNY","allocations":[{"orderId":"已确认付款的原订单UUID","amount":5000}],"title":{"customerType":"company","invoiceType":"normal","name":"公司名称","taxId":"18位税号","email":"billing@example.test"}}
```

响应为 `{"invoiceId":"原申请UUID","providerInvoiceId":"渠道申请号","amount":5000,"currency":"CNY","status":"pending"}`。只有真实付款并已登记付款流水的订单可开票。creating、pending、creation_unknown 均预占额度，issued 计为已开票，failed 释放额度；同订单所有申请的总额不能超过实付金额。迟到的 issued 回调也重新校验额度，不能突破其他申请已占用的上限。

## 公开签名回调

`POST /api/commerce/webhook` 与下述独立任务结算路径可在用户登录验证之前挂载。它们不接受客户端自报身份作为权限依据：验证签名后，模块根据**服务端原单据**取得 ownerId，再进入该工作区。回调中的 ownerId、积分数等字段不能改变归属或到账额度。

请求须使用 JSON，且携带：

```text
x-commerce-timestamp: Unix秒时间戳
x-commerce-signature: HMAC-SHA256(secret, timestamp + "." + 原始请求体字节) 的64位hex
```

payment 事件使用 `payment.webhookSecret`，invoice 使用 `invoice.webhookSecret`。接受服务器当前时间前后300秒。必须对实际发送的原始 JSON 字节签名，不能签名后再改格式。eventId 应在此部署所有渠道中保持唯一；完全相同的事件重放返回200 `{received:true,duplicate:true}`，相同 eventId 改内容返回409。

真实支付确认示例：

```json
{"eventId":"唯一事件ID","kind":"payment","orderId":"原应用订单UUID","providerOrderId":"原渠道订单号","providerPaymentId":"唯一真实付款流水号","status":"paid","amount":9900,"currency":"CNY"}
```

桥接服务须先验证并核对实际渠道付款，才能发出 paid。应用检查金额、币种、渠道原订单、付款流水唯一性后才一次性入账。cancelled 或 failed 不入账；paid 不会被迟到 failed 降级。未知创建结果可通过原单的真实签名 paid 回调确认。不同应用订单不能复用同一渠道付款流水。

开票确认示例：

```json
{"eventId":"另一唯一事件ID","kind":"invoice","invoiceId":"原应用申请UUID","providerInvoiceId":"原渠道申请号","status":"issued","amount":5000,"currency":"CNY","invoiceNumber":"实际发票号码","downloadUrl":"https://invoice.example/document.pdf"}
```

开票失败使用 `status:"failed"`，不提供虚构发票号码。同步创建响应不能标记 issued。回调成功仅在状态、账本和事件收据全部持久化后确认；暂时失败可用相同 eventId 和内容、刷新时间戳重新签名投递。

## 可配置任务计费

环境变量 `CREDIT_BILLING_ENABLED=0`、`CREDIT_PRICES=[]` 默认关闭计费。启用须明确填写价格数组，`credits` 为正常积分、最多两位小数；`unit` 只接受 `task / image / second`。每项绑定 `tool`，可再绑定精确 `modelId`，或省略/使用 `*`。同单位优先精确模型；不同单位的配置项会相加，例如工作台 all 同时按出图数量与目标视频秒数计价。未声明的计价分量不收费，应按部署方业务政策完整配置；同工具同模型同单位不得重复。

```text
CREDIT_BILLING_ENABLED=0
CREDIT_PRICES=[]
CREDIT_BILLING_WEBHOOK_SECRET=
```

此处不提供猜测费率。启用后，真实生成缺少匹配价格会返回 `503 CREDIT_PRICE_NOT_CONFIGURED`；余额不足返回 `402 INSUFFICIENT_CREDITS`。零价格必须显式配置。客户端传入 credits、余额、折扣或 billing 对象均不能改变价格。

- `image` 按1张、`image-set` 按已验证九模块的实际输出数量计算，逐张编辑或重做仅1张；风格参考不冒充额外输出。
- `video / clone` 的 second 单位按已验证的目标时长，task 单位按一次任务；分段上游请求数不会暗中改用另一费率。
- 工作台使用 `workbench-analysis / workbench-generation`。分析建议 task 单位；生成可用 task，或 image 与 second 组合。`imageCount` 与 `settings.duration` 由服务端快照和待执行计划计算，纯合成不收费。
- 声音生成统一 `speech` 工具，支持 task；项目配音还可按需要实际生成对白的镜头窗口总秒数使用 second，单角色文字配音不从客户端猜输出时长，须用 task。云端 MiniMax 必须配置价格；本地 Qwen 默认免费，只有明确匹配 speech 价格才计费。全部命中有效缓存不收费。
- 云端音色创建使用 `voice-clone / task` 独立价格；本地克隆默认免费，明确配置该工具价格后才收费。换音色使用 `voice-convert / task`，云声音服务须匹配价格，本地默认免费。
- mock 始终不扣积分。纯本地处理默认免费，显式配置该本地工具价格后可计价。

`POST /api/creative/quote` 接受与最终生成相同的输入，执行同一验证，只读报价且不调用生成模型。响应含 `enabled / chargeable / credits / availableCredits / sufficientBalance / components / tool / modelId / fingerprint / reason?`；components 每项含 `unit / quantity / unitPrice / credits`。创建任务可携带顶层 `quoteFingerprint`，服务端重新报价，变化时返回 `409 CREDIT_QUOTE_CHANGED`。它是价格一致性检查，不是客户端设置费用的凭证。单次进程的配置不可通过账户 API 改写。

`POST /api/creative/jobs/:id/quote` 接受 `{action:"retry"|"resume"}`。retry 为新任务全价；resume 若仅 GET 查询或本地合成则为0、`reason:"query_only"`。剩余未提交步骤需要明确允许 `allowNewSubmissions:true`，并按原报价尚未支付部分重新预占。已有预占不重复扣；retry 新任务独立收费。声音可使用 `POST /api/roles/:id/speech/quote`、`/voice/quote` 与 `/api/projects/:id/speech/quote`，请求与对应生成端点一致。

预占会立即产生 `consume` 负账本项，减少可用余额；成功最终结算原预占，不再重复扣款。确定尚未调用上游的失败或排队取消，产生 `refund` 正账本项。存在 pending、上游ID、返回结果、部分产物或已开始且无法证明未提交的请求时，状态为 `review`，保留预占并等待核对；客户端不能用 submission=none 绕过已有提交证据。未知提交不自动重复请求。

原生视频的自动时长、编辑或草稿转正式等单次生成可使用服务端实测结算：任务在创建及预占前设置 `nativeBillingRequired:true`，真实下载并通过媒体探测后才写入 `metadata.nativeBilling={rule:"ceil_actual",actualDuration, reservedDuration}`。`reservedDuration` 必须等于已确认的 `settings.duration` 上限；只有 `ark-videos / dashscope-videos` 的真实 video/clone 任务可用。second 分量按真实成片秒数向上取整，task/image 分量沿用原报价；不超过原预占，最多容忍1/30秒封装误差而不扩大已确认上限。差额退回原积分批次，过期规则不变。缺少必需测量、测量越界或配置不一致时为 `review / native_duration_unverified`，不会把预占直接称为实际消费。客户端不能自报此标记、实测元数据或最终积分。

新工作台任务另有仅服务端维护的真实收费 POST 跟踪：请求发出前先持久化 unknown。跟踪仍为 none 时，只有本地 pending 标记或复用已有镜头不算新提交，预检失败可退款；已确认的上游任务ID仍优先保留核对。旧版及普通创作 checkpoint 继续采用原来的保守判据。

预占只读视图：`id / reservationId / taskId / status / tool / modelId / quotedCredits / reservedCredits / actualCredits? / createdAt / updatedAt / reason?`，状态为 `reserved / review / settled / refunded`。账户的 reservedCredits 包含 reviewCredits；balance 已扣预占，是可用余额。账本 consume/refund 可附 `taskId / reservationId / status`。

每笔预占分配到具体有效入账批次，优先使用即将到期的积分。到期只冲销该批次尚未消费且未预占的余量；退款保持原批次有效期，已过期退款立即失效，既不复活积分，也不因整笔重复过期造成负余额。

### 内部任务钩子

整个应用必须复用同一 `commerce` 实例，不能为每个入口新建独立序列器。内部函数仅接受经过业务模块验证的任务，不直接暴露给 HTTP 客户端：

```js
await commerce.quoteTask(validatedTask, {billable: true});
await commerce.reserveTask(task, {
  collection: "creativeJobs", // 工作台用jobs，同一次事务保存任务与预占
  billable: true,
  expectedQuoteFingerprint: input.quoteFingerprint,
  // 可选同步persistTask与rollbackTask，用于同事务保存/恢复项目状态
});
await commerce.assertReservedTask(task, {billable: true});
await commerce.finishTask(task, {outcome: task.status, submission: "none"});
await commerce.settleTask({reservationId, taskId, actualCredits, idempotencyKey});
```

开启计费后，旧 queued 任务没有预占时，`assertReservedTask` 只拒绝，不静默首次扣款。纯查询恢复不要求旧任务首次预占。已退款任务获准提交剩余步骤时使用 `allowReopen:true`，产生新的 reservationId，累计最终消费不超过原已确认报价。

### 独立任务结算回调

仅 `POST /api/commerce/billing-webhook` 使用 `billing.webhookSecret`，与支付/发票签名密钥隔离。请求头和时间窗口沿用 timestamp.raw 的 HMAC 方案，原始 JSON 为：

```json
{"eventId":"唯一事件ID","reservationId":"当前预占UUID","taskId":"可选但必须匹配的任务UUID","actualCredits":0,"idempotencyKey":"至少8字符的稳定结算标识"}
```

部署方须根据真实上游账单核对最终已消费积分，签名后才能发送；不能把上例0当作默认实际费用。应用使用预占记录的 ownerId，忽略回调自报 owner。最终费用只能在0至本次预占之间；超额须重新取得用户确认，不自动透支。差额退回原积分批次；相同事件与结算标识幂等，最终结算不能再改成另一费用。旧回调不能结算新的 reservationId。也可由可信部署代码调用上述 `settleTask`；没有公开客户端退款接口。

## 持久化与边界

订单、账本、回调收据、兑换记录和发票使用 Store 内部的 `commerce-*` 记录类型，通用 records API 不能创建或修改这些类型。所有业务写入串行处理，回调收据与到账记录在同一 Store 快照事务中保存，重复投递不会重复入账；持久化失败回滚内存状态并拒绝成功响应。

该实现继承当前 SQLite Store 的单进程、单实例约束，不提供多实例分布式账本。没有可公开增加余额、修改账本或把订单设为 paid 的接口。

验证：`node --test server/commerce.test.mjs server/credit-billing-safety.test.mjs server/speech-billing.test.mjs`。测试使用临时 SQLite 与受控桥接 HTTP 响应，不进行真实付款、发消息、开票或模型消费。

## 本地自动扣积分验收（2026-10-27）

用户授权后，本机 `.env` 的 `CREDIT_BILLING_ENABLED` 已设为1，比例仍为1000。Web、小程序 live 和局域网 Web 读取同一份计费策略；本地模拟不调用真实模型、不扣积分。4183的身份和数据仍隔离，不继承支付、发票或兑换卡配置，也不合并两套历史库。

真实外调先在单一账本事务中预占积分；余额不足返回402，未核实价格、零价或组合任务漏价返回503，均不得开始新的生成。并发预占不能透支，同一任务重复确认不重复扣分。明确未提交的失败退回原批次；上游已受理或提交结果不明的任务保留预占核对，不能盲目全退或重发。历史已接收任务的纯查询不新增扣分。

运行 `node scripts/acceptance-auto-billing.mjs` 可重新验收。脚本不读取 `.env` 或真实凭据，使用临时SQLite、受控身份与模型替身，给已绑定的Web／小程序测试账号同一钱包发放1800测试积分，执行600积分任务、明确拒绝退回、跨端余额竞争、余额不足拦截、重启和另一账号隔离。结果写入 `docs/backend/auto-billing-2026-10-27/http-acceptance.json`，退出删除临时库；不向已有账号注入测试分，不调用真实收费上游或支付接口。
