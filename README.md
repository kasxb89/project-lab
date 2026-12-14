# 项目实验室

这里收集我在做产品、课程和动画时用到的独立工具与练习。每个目录都有自己的源码、依赖说明和可复现的例子。涉及业务的项目保留可独立使用的模块，用示例数据演示。

## 云枢 AI · 电商创作工作台

[打开完整项目与 24 张操作截图](./yunshu-ecommerce-workbench/) · [安装说明](./yunshu-ecommerce-workbench/docs/SETUP.md) · [独立电商后台](./yunshu-ecommerce-workbench/backend/ecommerce-api/) · [微信小程序](./yunshu-ecommerce-workbench/miniprogram/)

用一只陶瓷杯走完选图、商详套图、带货视频和后期剪辑。项目包含 Web、Node、Go 管理后台、微信小程序、声音与媒体服务，以及约 730 MB 静态素材。只需要一个项目时，建议使用下方的按目录下载方式。

![云枢视频工作台首页](./yunshu-ecommerce-workbench/docs/screenshots/home.png)

## 其他项目

**想先试一个？** 打开 [极简个人主页](./minimal-personal-site/) 的 `index.html`，无需安装依赖。也可以从 [剧本转分镜](./wan22-creative-nodes/) 的 `example.txt` 开始，看看一段文字怎样变成镜头清单。

## 只下载一个项目

下面以剧本解析器为例。其他目录可以把两处 `wan22-creative-nodes` 换成表格中链接指向的目录名。

```sh
git clone --filter=blob:none --sparse https://github.com/kasxb89/project-lab.git
cd project-lab
git sparse-checkout set wan22-creative-nodes
cd wan22-creative-nodes
```

进入子目录后按其中的 README 运行。各项目单独安装依赖，仓库顶层没有统一的构建命令。

## 网站与学习

| 项目 | 可以做什么 | 环境 |
| --- | --- | --- |
| [AI 实操练习包](./ai-practice-kit/) | 打开离线计分游戏，试写需求与验收记录。 | HTML |
| [极简个人主页](./minimal-personal-site/) | 替换介绍与邮箱，体验自适应排版。 | HTML · CSS |
| [聊聊](./chat-ui-demo/) | 在桌面和移动界面切换会话，附 macOS 封装。 | JavaScript · Swift |
| [电商动效看板](./ecommerce-dashboard-motion/) | 查看模拟运营数据的动效编排。 | React · Vite |
| [AI 写作练习站](./ai-learning-site/) | 一套可以替换内容的自学手册，支持检索和进度记录。 | React |
| [工具领取页](./ai-tool-landing/) | 离线预览联系卡，替换自己的公开图片。 | HTML · SVG |

## 影像、声音与三维

| 项目 | 可以做什么 | 环境 |
| --- | --- | --- |
| [空间透视实验](./perspective-illusion/) | 通过五个场景观察视角与纵深的关系。 | Three.js |
| [本地音频工作台](./yunshu-video-studio/) | 选择一段声音，沿波形定位并调整试听增益。 | Web Audio |
| [分镜素材选择器](./yunshu-video-mini/) | 练习多选、跨搜索保留选择与按对白分段。 | 微信小程序 · TypeScript |
| [剧本转分镜](./wan22-creative-nodes/) | 将中文镜头清单转成结构化 JSON。 | Python · ComfyUI |
| [山海行](./shanhai-scenes/) | 从指定帧导出角色三角网格，查看姿态和镜头。 | NumPy · Metal |
| [灯中雪](./lantern-spring/) | 观察朱门、刻度盘和冰晶的程序化转场。 | Blender · Python |
| [剪辑时间线](./openchatcut-explainer/) | 拖动播放头，对照字幕、口播停顿与多轨变化。 | Vue |

## 日常工具与开发实验

| 项目 | 可以做什么 | 环境 |
| --- | --- | --- |
| [招聘回复草稿检查](./boss-assistant/) | 在浏览器本地检查草稿，保留人工复核。 | Chrome 扩展 |
| [团队工作台账](./team-ledger/) | 用模拟成员演练填报、退回和审核。 | Vue · TypeScript |
| [离线图片定位](./desktop-automation/) | 用小图在截图中寻找控件，比较四种匹配方式。 | Python · OpenCV |
| [栅格寻路](./game-autopilot/) | 在合成地图上验证 A* 与分段覆盖。 | Python · NumPy |
| [Codex 简体中文设置](./codex-windows-tools/) | 通过本地配置接口切换 Windows 桌面端语言。 | PowerShell |
| [GitHub 资源转发](./github-relay/) | 在受控环境测试限定目标、流量和并发的下载服务。 | Go |

## 另有独立仓库

| 项目 | 方向 |
| --- | --- |
| [云际突围](https://github.com/kasxb89/cloud-breaker-minigame) | 微信小游戏与浏览器试玩 |
| [知了](https://github.com/kasxb89/zhiliao-student) | 八科互动学习实验室 |
| [从想法到作品](https://github.com/kasxb89/ai-course-intro) | 四幕 Remotion 课程动画 |
| [图片转 Word 与 PDF](https://github.com/kasxb89/fast-image-to-pdf) | 系统 OCR 与文字重排 |
| [键盘民谣](https://github.com/kasxb89/keyboard-folk) | 浏览器吉他与歌词练习 |
| [津夜](https://github.com/kasxb89/tianjin-perspective) | 天津街景与三维镜头 |
| [本机技能索引](https://github.com/kasxb89/local-skills-index) | 离线搜索与失效链接检查 |
| [云枢 PPT 制作](https://github.com/kasxb89/yunshu-ppt-fast) | 演示文稿工作流与拼图工具 |
| [云枢快速出图](https://github.com/kasxb89/yunshu-image-fast) | 图片创作任务说明与工具选择 |

## 使用说明

请在各项目目录内查看具体的平台要求、第三方署名和许可。发布代码不附带生产账号、证书、真实业务数据或预编译安装包。需要外部平台的示例，请自行配置测试环境。
