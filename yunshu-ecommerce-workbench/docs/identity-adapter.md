# 云枢视频后台身份接入

身份模块提供短信与邮箱验证码登录协议。它通过部署方自有的 HTTP 桥接服务发送验证码，**尚未内置或接通任何特定短信、邮件供应商**。未配置桥接时，验证码请求返回 `503 OTP_NOT_CONFIGURED`，不会返回模拟验证码。默认本地工作区继续可用；是否强制登录由应用层的 `AUTH_REQUIRED=1` 决定。

## 服务端配置与挂载

```js
const identity = createIdentity({
  store,
  config: {
    secret: process.env.AUTH_SECRET, // 至少 32 字符，跨重启保持稳定
    otpBridge: {
      url: process.env.AUTH_OTP_BRIDGE_URL,
      apiKey: process.env.AUTH_OTP_BRIDGE_KEY,
    },
    secureCookie: true, // HTTPS 部署必须启用；本机 HTTP 调试为 false
    sessionTtlSeconds: 7 * 86400,
  },
  fetchImpl,
});
```

公开身份接口应在工作区鉴权之前挂载，并沿用应用的 Origin 校验、JSON 请求体上限和错误响应处理。匹配接口时调用 `identity.handle(request, response, path, method, { readJson, json })`。工作区鉴权可先用同步的 `identity.authenticate(request)` 获取 `ownerId`，然后进入现有 `withOwner(ownerId, ...)` 上下文。同域素材请求会自动携带 HttpOnly Cookie。应用应确保已登录身份与现有受控工作区凭证之间的优先级一致；不应在不同用户之间复用本地工作区数据。

模块不会自行开启强制登录。微信小程序登录与验证码登录共用同一套内部账号、会话和工作区权限；微信配置见下文。

## 验证码桥接契约

桥接地址必须为 HTTPS；本机 `localhost`、`127.0.0.1`、`[::1]` 可使用 HTTP 进行开发。地址不得包含用户名、密码、查询参数或片段。

模块发送一次 POST，不自动重试：

```http
Authorization: Bearer <AUTH_OTP_BRIDGE_KEY>
Content-Type: application/json
```

```json
{
  "channel": "phone",
  "destination": "+8613800000000",
  "code": "123456",
  "expiresIn": 300,
  "purpose": "sign-in"
}
```

邮箱使用 `channel: "email"`，`destination` 为规范化的小写邮箱地址。中国大陆 11 位手机号自动加 `+86`，其它号码必须为国际区号格式。

桥接服务须把验证码交给真实发送渠道，仅在发送渠道确认接收后返回 2xx JSON：

```json
{"ok": true}
```

响应上限为 16 KiB，超时 10 秒。桥接失败、无确认、超时、非法响应或服务重启留下的 `sending` 状态均不可用于登录。桥接应避免记录完整验证码、收件人和授权头，且应独立设置供应商用量限制。真实验证码仅在服务端生成并发送给此配置的桥接，不返回给浏览器。

## 公开接口

| 接口 | 请求 / 响应 |
|---|---|
| `GET /api/auth/status` | `{configured, authenticated, channels, ownerId?, expiresAt?}`；不会返回手机号、邮箱或他人的身份信息 |
| `POST /api/auth/code` | 请求 `{channel:"phone"|"email", destination}`；成功 `{challengeId, expiresIn:300, retryAfter:60}` |
| `POST /api/auth/verify` | 请求 `{challengeId, code, agreementAccepted:true}`；成功 `{authenticated:true, ownerId, expiresAt}` 并写 Cookie |
| `POST /api/auth/logout` | 撤销当前服务端会话及 Cookie，返回 `{authenticated:false}` |
| `GET /api/auth/profile` | 当前会话的昵称、注册时间及已验证联系方式掩码；无会话返回 `{authenticated:false,configured,contacts:{}}` |
| `POST /api/auth/link/code` | 已登录后请求 `{channel:"email"\|"phone",destination}`；返回验证码挑战，不改变登录身份 |
| `POST /api/auth/link/verify` | 已登录后请求 `{challengeId,code}`；成功绑定到当前 owner 并返回 profile，不创建新会话或合并其他账号 |

统一失败响应由应用错误处理器输出 `{error, code}`。相同收件人 60 秒内不能再次发送，同来源每小时最多 20 次请求；限流返回 HTTP 429 和 `Retry-After`。验证码五分钟有效，最多核对五次；再次发送会使旧验证码失效，成功核对只能使用一次。

## 存储与会话

内部记录类型为 `identity-challenge`、`identity-account`、`identity-session`，不加入通用 records CRUD 白名单。通过存储层的内部 Map 写入，不能经用户可编辑的资料接口创建或修改。

- 收件人及验证码保存 HMAC，另保存展示用掩码，不保存完整明文手机号、邮箱或验证码。`AUTH_SECRET` 需作为持久部署密钥管理；更换它会改变身份 HMAC，须先设计账号迁移。
- 同一规范化身份在重复登录和重启后获得稳定的 `ownerId`。未绑定的短信与邮箱是独立身份。登录后可验证并绑定另一渠道，绑定后两种方式登录同一 owner；已有其他 owner 的身份不可绑定，不自动合并工作区。
- 绑定挑战与登录挑战隔离用途，并绑定当前会话与 owner。退出、过期、切换账号或旧页面 owner 失配后不能核销。每类渠道只允许一个身份，不能通过绑定接口替换已验证的手机号或邮箱。
- 会话使用 32 字节安全随机 token，仅保存 SHA-256；Cookie 为 `yunshu_identity`，设置 `HttpOnly; SameSite=Strict; Path=/`，HTTPS 时另有 `Secure`。
- 默认会话有效期七天，配置范围为一小时至三十天。退出会立即撤销服务端会话。过期验证码和会话会在后续发送时清理。
- 当前是单实例持久存储底座；分布式部署需要把限流、核销与会话写入改为共享事务存储。

Web 的 `SignInDialog` 提供短信/邮箱 tabs、验证码倒计时、协议勾选和登录/注册。微信登录由原生小程序页面调用；组件本身不替用户勾选协议、不缓存验证码、不伪造发送成功。

绑定验证码向同一部署方桥接发送 `purpose:"link-account"`，桥接必须像 `sign-in` 一样使用真实发送渠道。绑定流程沿用五分钟有效期、60 秒冷却、五次核对及来源限流。个人信息仅展示 `/api/auth/profile` 的已验证掩码，普通资料 CRUD 中的 email/phone 不是登录凭据。旧记录没有掩码时显示“已绑定”，不会从 HMAC 还原完整地址。

验证码测试覆盖绑定后同工作区登录、用途/会话隔离、重复绑定、跨账号冲突、持久化失败及掩码；发送渠道使用受控假桥接，未真实投递短信或邮件。

## 微信小程序登录

小程序与现有 Web 统一使用云枢视频后台 `/api`。后端已实现微信凭证交换与自有 bearer 会话；小程序AppID已按用户在开发管理中确认的值配置，AppSecret尚待本机填写。当前验证使用受控微信响应，不代表真实微信登录已经联调。

### 申请和部署配置

1. 在[微信公众平台](https://mp.weixin.qq.com/)申请小程序账号，取得该小程序的 AppID 和 AppSecret，将开发者加入小程序成员。AppID 可进入小程序工程；AppSecret 只保存在服务器私有配置。
2. 准备可访问的 HTTPS 后台域名与有效证书，在小程序后台配置 request 合法域名；后续素材功能再配置 uploadFile/downloadFile 合法域名。小程序请求云枢视频后台，后台访问微信官方接口。
3. `miniprogram/config.ts` 已准备天津云枢未来智能科技有限公司的当前账号版本协议、隐私说明和版本，联系入口为微信原生意见反馈。运营方在发布前核对；开放创作素材与模型服务时同步补充其实际说明。不替用户默认同意。
4. 服务器配置以下环境变量，然后在计划的独立联调实例中启动。不要为测试重用现有生产数据目录，也不要因添加这些变量直接切换正在处理任务的实例。

```dotenv
AUTH_REQUIRED=1
AUTH_SECRET=<部署时生成并持久保存的至少32字符随机秘密>
WECHAT_MINIPROGRAM_APP_ID=<小程序AppID>
WECHAT_MINIPROGRAM_APP_SECRET=<仅服务器保存的AppSecret>
WORKSPACE_SECURE_COOKIE=1
ALLOWED_ORIGINS=https://<现有Web域名>
```

`AUTH_SECRET` 可用 `openssl rand -hex 32` 在服务器生成，勿提交到源码或放入小程序/VITE配置。更换它会改变身份HMAC，需要先设计账号迁移。仅配置微信时也可启用 `AUTH_REQUIRED=1`，不要求同时购买短信或邮件服务；已有账号通过验证码登录、绑定微信时才需要真实 OTP 桥接。

### 接口

| 接口 | 契约 |
| --- | --- |
| `GET /api/auth/status` | 保持原 `configured` 的验证码渠道含义；显式提供微信配置时附 `wechat:{configured}`，微信就绪时 `channels` 增加 `wechat`。有效会话返回 ownerId/expiresAt |
| `POST /api/auth/wechat/login` | `{code,agreementAccepted:true}`；成功返回 `{authenticated:true,ownerId,expiresAt,token,tokenType:"Bearer"}`，不设置登录 Cookie |
| `POST /api/auth/wechat/link` | 当前有效身份会话＋`{code,agreementAccepted:true}`；将当前微信绑定至已登录的原有账号，返回 profile，保持当前会话 |
| `POST /api/auth/verify` | 小程序原有账号登录可额外提供 `sessionType:"bearer"`；成功返回同样的自有 token。省略时保持原 Web Cookie 行为 |
| `GET /api/auth/profile` | 支持自有 bearer，展示当前用户和 `contacts.wechat.bound`，不返回 openid/session_key |
| `POST /api/auth/logout` | 支持自有 bearer，立即撤销当前会话；其他设备的会话不受影响 |

小程序先取得新的 `wx.login` code，再提交登录或绑定接口。后台固定调用官方 `https://api.weixin.qq.com/sns/jscode2session`，不接受客户端提供的 openid、ownerId、AppSecret 或交换地址。每次凭证只交换一次，不自动重试；HTTP/解析/网络错误统一净化，未完成时让用户重新获取 code。

后续业务请求使用：

```http
Authorization: Bearer <后台签发的ysmp_会话token>
X-Workspace-Owner: <登录返回的ownerId>
```

token 不能放进 URL、日志或共享的全用户配置。自有 bearer 与 Web Cookie 不可互换；过期、伪造、撤销的自有 bearer 返回 `401 AUTH_SESSION_INVALID`，不会降级到匿名 local 工作区。Web 原有 Cookie 和受控 WORKSPACE_TOKENS 保持兼容，旧 owner 请求返回 `409 WORKSPACE_CHANGED`。

### 账号关联与安全边界

- 同一小程序内按 AppID＋openid 的服务端HMAC查找账号，重登及服务重启后保持相同owner；不保存明文openid、code、AppSecret或session_key。UnionID不用于自动合并账号。
- 已有 Web 账号的用户应先选“使用原有账号”，通过现有短信/邮箱登录，再绑定微信。随后两种方式都进入原有工作区；不自动将本机匿名数据归到微信账号。
- 微信已属于另一账号时返回 `409 AUTH_LINK_CONFLICT`；当前账号已有另一微信时拒绝替换。绑定期间退出、过期或切换身份，迟到响应不能完成绑定。
- 账号和会话持久化成功后才签发token；失败只回滚本次新建记录。微信code以HMAC短期记录防重放，保留10分钟；同来源每分钟最多30次请求，默认来源取真实socket地址，不信任客户端随意填写的转发头。
- 微信交换超时10秒、响应上限16KiB，禁止重定向。当前工作区依然是单实例SQLite，不应通过多个实例共用数据目录扩容。

常见错误：`503 WECHAT_NOT_CONFIGURED`（配置未就绪）、`400 WECHAT_CODE_INVALID`（微信凭证无效）、`400 WECHAT_CODE_USED`（本实例已使用）、`429 WECHAT_RATE_LIMIT`、`502 WECHAT_LOGIN_FAILED`（交换未确认）。不会把上游errmsg或含AppSecret的请求地址返回给客户端。

使用HTTPS反向代理时，在服务器配置 `AUTH_TRUSTED_PROXY_IPS` 为最后一跳代理的精确IP（逗号分隔，例如本机Nginx的 `127.0.0.1,::1`），代理必须覆盖 `X-Real-IP` 为实际客户端地址，且禁止外部绕过代理直连Node端口。只有socket来源命中明确配置的代理，且该头是单个有效IP时才采用它；不读取任意 `X-Forwarded-For` 链。多层代理/组合入口须保持由受信入口生成的地址，防止所有用户共用一个代理限流桶。未配置时按直连来源限流。

### 验证方式

```sh
node --test server/identity.test.mjs server/identity-http.test.mjs server/wechat-login.test.mjs
```

测试使用临时SQLite和受控上游，覆盖微信登录、重启、私有素材隔离、OTP bearer原账号绑定、撤销、过期、重放、绑定冲突、迟到响应与持久化失败。真实验收还需有效AppID/AppSecret、匹配该AppID的 `wx.login` code、HTTPS域名和微信真机。

## 用户名密码登录

主服务入口默认启用账号密码登录（`AUTH_PASSWORD_LOGIN=0`可关闭），要求既有AUTH_SECRET至少32字符。createIdentity的直接调用方通过config.passwordLogin=true显式启用，原验证码/微信会话接口保持兼容。

| 接口 | 用途 |
| --- | --- |
| GET /api/auth/password/status | 返回{configured} |
| POST /api/auth/password/register | {username,password,agreementAccepted:true}，创建独立普通用户并签发原HttpOnly会话 |
| POST /api/auth/password/login | {username,password}，验证已有账号并签发原会话 |
| POST /api/auth/password/bind | 已登录用户{username,password}，首次设置账号密码，保持原owner及钱包 |

用户名为3–32位字母、数字或下划线，统一转为小写。密码10–128位，不进行trim或文本归一化；控制字符拒绝。密码以每账号随机盐和scrypt保存（N=32768,r=8,p=1,64字节输出），不保存明文，不经profile或通用记录接口返回。用户资料仅在已绑定时增加username展示字段。

注册/绑定唯一性检查和持久化串行处理；绑定仅可使用当前会话身份，不能提交owner或替换现有登录凭据。密码核验同时最多2个；同用户名15分钟内5个失败/待确认请求、同来源每小时30个密码请求后限流。限流记录保存HMAC，不存密码或明文来源地址。当前部署仍是单实例Store；身份和钱包复用原有隔离边界。
