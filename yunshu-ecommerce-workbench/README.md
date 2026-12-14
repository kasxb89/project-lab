# 云枢 AI · 电商创作工作台

从一张商品图开始，制作详情页套图、带货短片和配音成片。运营人员可以在独立后台查看模型、任务、产物和积分账本。Web 和微信小程序共用创作服务。

[安装与配置](docs/SETUP.md) · [管理后台](backend/ecommerce-api/README.md) · [微信小程序](miniprogram/README.md) · [功能参考](docs/FEATURES.md) · [测试与排障](docs/CHECKS.md)

![云枢视频首页，中央是 Agent 输入框，下方是画布、剪辑台、画质增强、图片精修和 AI 角色等入口](docs/screenshots/home.png)

> 本文使用项目在 2026 年 10 月留存的 24 张界面验收截图。页面中的“云枢视频”和后台的“云枢影擎”是当时的界面名称。部分页面使用测试数据，按钮、模型和价格以当前配置为准。点击图片可以放大。

[做商详图](#product) · [拍带货视频](#video) · [画布与后期](#edit) · [小程序](#mini) · [管理与计费](#admin) · [本机运行](#start) · [源码导航](#source)

<a id="product"></a>
## 01　给白色陶瓷杯做一套商详图

### 选素材，确定商品外观

在 **资产** 里上传原图，或在创作框里点添加素材。用文件名搜索，按图片、视频或音频筛选。先选能看清杯身、杯口和把手的主图，再补侧面和使用场景。角色参考可以在 **AI 角色** 里单独管理。

| 从资产库选择商品图 | 创建有授权的角色档案 |
| --- | --- |
| ![素材选择器中的陶瓷杯主图和视频](docs/screenshots/assets.png) | ![角色创建窗口，包含正面、左右侧面、补充图片和授权确认](docs/screenshots/roles.png) |

### 先做单图，再检查细节

进入 **AI 图片 → 图片创作**，添加商品图，选择支持参考图的模型，设定比例和清晰度。可以从下面这句描述开始。

> 保持白色釉面、直筒杯身和右侧杯把。杯子放在浅灰绿色背景前，左侧柔光，桌面保留自然阴影，画面上方留出标题空间。

![白色陶瓷杯的图片生成结果，右侧为任务队列](docs/screenshots/product.png)

打开结果大图，切换缩略图对比杯口、把手和颜色。背景有杂物时，用 **局部编辑** 涂出要修改的区域，描述希望替换的内容。确认后把满意的结果用作下一次创作的参考素材。

| 放大比较不同版本 | 只涂抹需要修改的背景 |
| --- | --- |
| ![Agent 图片结果大图与底部的版本缩略图](docs/screenshots/gallery.png) | ![局部编辑中蓝色笔刷标记了杯子上方的背景](docs/screenshots/retouch.png) |

### 生成套图前先审方案

在首页打开 **商详套图**，选主图并补充商品信息，点击 **先分析商品并制定方案**。下图左侧可以修正商品名称、外观、卖点和目标人群，右侧列出各张图的用途。

![商详套图方案确认窗口，左侧编辑商品事实，右侧查看首图、场景、卖点和细节等模块](docs/screenshots/detail.png)

选好要做的主视觉、场景图、细节图等模块，检查每类张数。容量、材质和耐温等参数须以商品资料为准。遇到“待确认”，先核实，再确认方案和报价。生成后按任务队列逐张检查。

<a id="video"></a>
## 02　把同一只杯子做成带货短片

**选创作方向。** 打开 **AI 视频 → 电商带货**。想让人讲解商品，可以选口播带货。想拍使用过程，可以选场景种草。添加商品图，按需要补人物参考和有权使用的声音。下图顶部的黄色条来自隔离验收环境。

![口播带货技能页，左侧选择方向，中间添加商品、人物与声音，右侧预览示例](docs/screenshots/spoken.png)

**让智能编导出分镜。** 可以输入“做一条竖屏晨间咖啡短片，开场展示杯身，中景拍倒入咖啡，最后推近杯把”。检查每一镜绑定的商品、人物、时长、动作与对白，再把编导稿应用到视频创作。下图中间的长文本是已应用的脚本。

![促销转化页面中白色陶瓷杯的编导稿和素材对应关系](docs/screenshots/director.png)

**确认并检查成片。** 选择模型、比例和时长，查看费用后再提交。到 **生成结果** 播放视频，检查杯子的形状是否跨镜头一致。可以下载，也能继续作为参考素材。

![AI 视频结果区播放竖屏陶瓷杯视频，底部可下载或作为参考素材](docs/screenshots/video.png)

**手头有原片时**，从 **深度复刻** 进入，导入已获授权的视频，选关键帧，标出需要保留的镜头节奏，再替换商品、角色或声音。逐镜核对脚本和素材。某一镜效果不合适时可单独重做，最后重新合成。分镜页面见下方小程序图解。

<a id="edit"></a>
## 03　用画布串联素材，在剪辑台交片

**无限画布** 适合同时比较几个创意。点击左侧加号放入文本、图片、视频或音频节点，从上游右侧端口连到下游左侧端口。右上角打开对话，选素材分析、视频拆解或视频脚本。先写一张创意卡，再把商品图和文字接给下游节点。

![无限画布中的文本节点、左右连接点与右侧画布对话](docs/screenshots/canvas.png)

**剪辑台** 左边选素材，中间看预览，下方排时间线，右侧调片段参数。先裁掉停顿，再放入配音或音乐，调原声音量和播放速度，试听后导出。涉及视频处理时需要 FFmpeg 和 ffprobe。

![剪辑台使用色块测试片，包含素材库、预览、音量设置与多轨时间线](docs/screenshots/editor.png)

<details>
<summary>展开查看画质增强与本地推理</summary>

在 **画质增强** 选择视频，按素材质量选择处理版本，先用短片检查纹理、边缘和运动效果。部分方法需要额外安装运行时与权重，参见 [本地媒体处理](docs/local-ai-media.md) 和 [神经插帧](docs/neural-interpolation.md)。

![测试视频的画质增强版本选择和任务队列](docs/screenshots/quality.png)

</details>

<a id="mini"></a>
## 04　在微信小程序继续创作

下面是小程序页面的布局验收图，示例素材、任务进度与服务状态均为测试数据。开发者工具配置和真机地址见 [接入指南](docs/SETUP.md) 与 [小程序源码](miniprogram/)。

| 创作 | 商详套图 | 智能编导 |
| --- | --- | --- |
| ![小程序创作页](docs/screenshots/mini-create.jpg) | ![小程序商详套图模块选择](docs/screenshots/mini-detail.jpg) | ![小程序智能编导页](docs/screenshots/mini-director.jpg) |
| 填画面描述，添加参考图，选模型和比例 | 填商品事实，分配主视觉、场景等图片数量 | 添加商品与素材用途，设置全片方向 |

| 深度复刻 | 分镜工作台 | 声音与配音 | 任务中心 |
| --- | --- | --- | --- |
| ![选择原片与替换素材](docs/screenshots/mini-clone.jpg) | ![分镜工作台关键帧与项目资料](docs/screenshots/mini-workbench.jpg) | ![配音页提示需要启用服务并授权使用参考录音](docs/screenshots/mini-speech.jpg) | ![任务中心筛选和进度](docs/screenshots/mini-tasks.jpg) |
| 选择原片与新商品 | 保存项目，提取或选择关键帧 | 选授权录音并填逐字稿 | 筛选进度并查看已完成的结果 |

**配音需要单独接入声音服务。** 选择已授权的清晰单人录音，逐字核对录音文本，建立音色后再输入新的口播文案。先试听，确认发音、停顿和画面节奏，再将配音加入对应分镜。详见 [声音服务](docs/voice-service.md)。

<a id="admin"></a>
## 05　后台怎样查账和排查任务

独立电商 API 包含 Go 服务和管理前端。管理员进入 **经营财务 → 经营概览**，按 Web 和小程序查看充值、已结算消费、预占和退回。下图来自空账本验收环境。

![管理后台按客户端区分充值、消费、待核对和退回的经营概览](docs/screenshots/admin-stats.png)

| 登录管理后台 | 按时间排查 | 查看归档产物 |
| --- | --- | --- |
| ![独立管理后台的登录入口](docs/screenshots/admin-login.png) | ![通用日志自定义日期与时间范围](docs/screenshots/admin-dates.png) | ![产物库中已归档的校验图片](docs/screenshots/admin-archive.png) |
| 使用独立管理员账号 | 先选任务发生的时间段，再查看任务和用量 | 配置对象存储后，按类型或状态查找文件 |

排查一笔异常消费时，先找原任务，再比对预占、结算和退回记录。任务超时先查状态，避免重复提交。接入方式见 [电商后台构建、权限和钱包](backend/ecommerce-api/README.md) 与 [账户及支付接口](docs/commerce-adapter.md)。

<a id="start"></a>
## 06　本机运行

准备 Node.js 24、pnpm 和一个专用 PostgreSQL 空库。先按 [安装指南第一节](docs/SETUP.md) 创建数据库与本地 `.env`，填好 `DATABASE_URL`。首次预览可以不启用模型、支付与管理后台。

### 只下载电商工作台

```sh
git clone --filter=blob:none --sparse https://github.com/kasxb89/project-lab.git
cd project-lab
git sparse-checkout set yunshu-ecommerce-workbench
cd yunshu-ecommerce-workbench
```

### 安装与启动

以下命令都从 `yunshu-ecommerce-workbench` 目录执行。请先完成数据库与 `.env` 配置。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开 [工作台首页](http://127.0.0.1:5173/)，在另一个终端运行 `curl -fsS http://127.0.0.1:4174/api/health` 检查 API。当后台已接入时，可单独访问 [管理入口](http://127.0.0.1:4181/)。

| 你要使用的能力 | 还需要什么 |
| --- | --- |
| 图片、视频、Agent、原片分析 | 配置对应模型地址、密钥和额度。服务使用 `live` 模式，关闭积分扣费后，上游仍可能收费 |
| 剪辑、抽帧、媒体修复 | FFmpeg、ffprobe，部分增强功能另需 Python、模型权重或 GPU |
| 声音、转写 | 本地声音服务或兼容接口、已授权的声音样本 |
| 独立管理与计费 | Go、Bun、另一套 PostgreSQL 库。先核对渠道、价格、钱包与身份映射 |
| 小程序 | 微信开发者工具、自有 AppID 和真机可达的 HTTPS 域名 |

完整步骤包括 [配置模板](.env.example)、[模型参数与报价](docs/模型接入与价格参数说明-2026-10-30.md)、[部署与常见故障](docs/SETUP.md) 和 [离线测试](docs/CHECKS.md)。

<a id="source"></a>
## 07　源码导航与发布范围

| 目录 | 从哪里读起 |
| --- | --- |
| [src](src/) | [首页入口](src/HomeWorkspace.tsx)、[图像和视频创作](src/CreationWorkspace.tsx)、[智能编导](src/DirectorComposer.tsx)、[画布](src/CanvasWorkspace.tsx)、[后期处理](src/ProcessingWorkspace.tsx) |
| [server](server/) · [shared](shared/) | Node 路由、任务与持久化、模型适配、计费规则、前后端共享协议 |
| [backend/ecommerce-api](backend/ecommerce-api/) | 独立 Go 后台、管理前端、模型目录、账本、运营内容和产物归档 |
| [miniprogram](miniprogram/) | 微信小程序页面和客户端接口 |
| [media-ai-service](media-ai-service/) · [voice-service](voice-service/) | 图像视频处理、语音合成、声音转换与转写 |
| [public](public/) · [skills](skills/) | 案例素材、角色预设和编导规则 |
| [scripts](scripts/) · [docs](docs/) | 启动器、环境准备、测试、接口文档与部署说明 |

**公开版配置。** 源码包含 38 个创作案例及本地静态资源。部分案例或教程还会引用外部素材，缺失的原片需自行补充。采购成本和渠道使用示例数据，微信 AppID 与存储域名使用占位值。服务密钥、支付证书、账号、数据库、用户上传、私有模型权重、运行日志和本机部署记录不随源码分发。

**来源与许可。** 电商 API 基于 [QuantumNous/new-api](https://github.com/QuantumNous/new-api) 修改，保留其 AGPL-3.0 [许可](backend/ecommerce-api/LICENSE)、[署名](backend/ecommerce-api/NOTICE) 和 [第三方声明](backend/ecommerce-api/THIRD-PARTY-LICENSES.md)。Frontend design and development by New API contributors. 工作台扩展了电商创作、跨端账本、运营内容与产物管理。示例图片、字体、声音和视频沿用各自来源和使用条件，正式使用请换成已获授权的素材。
