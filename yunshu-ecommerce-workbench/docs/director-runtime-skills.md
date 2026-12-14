# 应用内置编导规则包

核对与实现日期：2026-10-27。规则包运行在应用服务端，并实际进入 `tool:'director'` 的文字/视觉模型请求；不依赖 Codex 或 Claude 本机安装技能。本次将 MIT 许可的 `zenstory-ai/drama-skills` 分镜技能原文固定到项目，并接入适合本应用的规划规则；没有执行上游脚本、启动其工作台或增加模型调用。规则包回归使用假上游，之前真实联调证据见 verification/live-mainflow-2026-10-21（本机验收资料）。部署账号的模型权限和实际效果以对应真实验收结果为准。

## 运行路径

`Creation / Agent director任务 → prepareCreativeMessages → buildDirectorSystemPrompt → 一次兼容 chat/completions 请求 → validateVideoDirectorPlan → 本地review → 用户确认 → directorPlan → 视频执行器`。

## 项目内 GitHub 技能

来源为 [zenstory-ai/drama-skills 的 short-drama-storyboard](https://github.com/zenstory-ai/drama-skills/tree/fdb7b7c58017e3eae64eca382c2a85ede368dab0/skills/short-drama-storyboard)，固定提交 `fdb7b7c58017e3eae64eca382c2a85ede368dab0`，MIT 许可。2026-10-27 核对时仓库为 3424 stars；该数字只是选型时的仓库数据，不表示编导质量已获得保证。

- `skills/vendor/short-drama-storyboard/` 保存该固定提交的上游原文、必要参考和 LICENSE，作为可审阅的来源副本，不整包注入模型。
- `skills/super-director/SKILL.md` 是当前应用的规划适配，涵盖唯一镜头职责、相对时间首次出现、动作起点与终点、可见交接、空间轴线、对白负载与真实素材引用。输出映射到现有导演稿字段，原任务的 JSON、时长、静音、UUID 和事实边界继续优先。
- `skills/super-director/source.json` 记录仓库、固定提交、目录 URL、MIT 和原始 SKILL 字节摘要。星数与核对时间是来源记录，不能改变任务权限或工具。

`director-runtime-skill.mjs` 在进程启动时仅从上述固定本地路径读取一次，去掉适配文件的 frontmatter，检查有效 UTF-8、普通文件、读取稳定性与原文 SHA-256。适配正文最多 12 KiB，适配文件最多 16 KiB；来源 JSON 最多 8 KiB，原文仅在最多 128 KiB 范围内核摘要。运行期间不接受用户文件路径、不从网络更新规则、不调用来源仓库中的工具或脚本。

本次属于应用服务端技能接入，并非安装到 Codex 全局技能目录；客户不需要重启聊天。更新技能要正常更新应用后台进程；手动部署必须携带 `skills/super-director/` 以及 `skills/vendor/short-drama-storyboard/`，包括原始 SKILL 与 LICENSE。项目 Dockerfile 的运行镜像会一并复制 `skills/`，不能仅复制 `server/` 而遗漏这些运行文件。

适配规则进入实际请求的 system 正文，因此其文字会按现有保守输入预算计算和报价，仍按模型真实 tokens 原价结算，不增加新的固定技能费。技能本身不发起第二次润色或生成请求。

图片经本地 FFmpeg 解码为 JPEG 字节发送；视频最多抽取六个带真实时间的画面，声音经本地 ASR 转写后作为带时间文字输入。视频采样不等同于逐帧观察；ASR 不识别音乐、音效或说话人身份。带音轨素材在未明确选择仅画面分析时，若 ASR 不可用会失败，不会把素材文件名当作原声理解。`creative-analysis.mjs` 负责读取同 owner 本地文件、禁止符号链接、限制大小并清理临时文件。

这是一项单次规划任务：返回严格 JSON、元数据和可人工编辑的导演稿。不会自动进行第二次“润色”、自动改写失败响应、自动生成图片或视频。格式错误、截断、拒绝或连接中断不触发重新提交；未知提交保留原任务供核账。用户明确重试才创建新的任务及可能的新费用。

## 三种结构与现有入口

`director-skills.mjs` 根据现有 `task.skill` 的受控导航 ID 或名称选择规则，不从用户自由文本推断新增工具。没有命中现有方向时默认商品广告，用户文字仍作为创作方向数据。

| 内置 ID | 现有选择 | 结构 |
|---|---|---|
| `product-ad` | 电商带货、品牌广告；未指定方向 | 开场钩子 → 展示价值 → 行动邀请 |
| `store-visit` | 门店发现、到店实录、招牌体验、同城团购 | 发现 → 具体到店动作与体验 → 收尾邀请 |
| `story-short` | 对话/反转/悬念/情绪短片、剧情产品植入 | 建立场景 → 人物目标与阻力 → 动作后果或解决 |

规则要求区分可观察事实、用户明确提供的事实和新创作内容。人物、商品包装、门头与空间布局保持固定身份；持物、站位、视线和情绪变化通过每镜动作承接。未知价格、地址、疗效、销量或顾客证言不得作为事实编造。广告结构是创作指导，不保证转化效果；故事短片不强制广告 CTA。

规则包 `2026-10-27.1` 的版本和静态摘要由服务端生成，保存在任务的 `directorSkill` 与结果 `metadata.directorSkill`。摘要包含当前方向的原规则、实际适配正文 SHA-256、来源技能 ID、GitHub 固定提交、来源 URL、MIT 与原文 SHA-256；`source` 同时保留可核验的静态来源信息。浏览器自报的同名字段不作为执行依据。摘要不含 Key、接口地址或用户内容。

## 导演稿字段与兼容

保留现有必需字段、真实素材 UUID、完整连续时间线、稳定主体与每镜对白。新增字段全部可选，因此旧导演稿仍可校验与应用：

- 镜头：`beat`、`purpose`、`continuityIn`、`continuityOut`。`beat` 限于 `hook/value/cta/discovery/experience/invitation/setup/goal/obstacle/consequence/resolution`，其它三个字段各不超过 1500 字。
- 顶层：`audience`、`storyGoal`、`cta`，各不超过 1000 字。

`title/summary/description/camera` 等审核内容用简洁中文；新规则要求 `scene.prompt` 使用英文技术执行描述，台词和招牌等确认原文保持原语言。服务端不会额外调用翻译模型，也不把旧中文 `prompt` 宣称为英文输出。实际模型能否严格遵守语言与画面要求仍需审核。

本地 `reviewDirectorPlan` 只给出可解释提示：缺少镜头目的、未写入/出镜状态、未明确 CTA/邀请、重复动作、未指明说话人，以及粗略语速可能超时。语速是汉字数量与其它语言词数的启发式估计，不是实测配音时长，不负责判断艺术质量或核实广告功效。结果位于 `metadata.directorReview`，标记 `method:'local-heuristic-review'`、`automaticRewrite:false`；提示会加入导演稿 notes，台词、时间点和素材绑定不被自动修改。

## H3 参考模式编译

`compileVideoDirectorPrompt` 使用实际上传参考表，为当前执行片段编译 H3 的六段结构：

1. `subject_definitions`
2. `summary`
3. `retention_analysis`
4. `detailed_description`
5. `overall_soundscape`
6. `non_diegetic_music`

`Picture/Video/Audio` 编号由实际输入表统一分配；`Subject` 与说话人 `(S1)/(S2)` 在整片稳定，分段不重排身份。`summary` 只约束当前区间，不重放全片剧情。对白保持已确认原文字句及语言标签，声场/配乐摘要不重复完整台词；静音编译去掉对白、声音引用和配乐。镜头时间换算为片段内时间，完整导演稿仍覆盖原目标时间线。普通视频执行器继续按镜头边界分段及真实产物本地合成；独立片段不代表连续长镜头已经原生直出。

官方 H3 指南建议英文的技术描述。此次保留兼容旧稿的中文审核及指令说明，补齐结构并让新生成的每镜 `prompt` 使用英文；没有把它宣称为逐字复制官方示例或保证模型输出。

Agent 的结构化导演稿传递由 `agent-workflow.mjs` 负责：不能仅把上游 JSON 作为普通聊天文字拼接后声称已执行导演稿。应只从同 owner、成功的单一直接导演步骤取 `metadata.director`，按最终视频素材和时长再次校验；多个或不匹配的导演稿须明确拒绝，不能默默选一份。此模块不执行 Agent 的任意工具或外部脚本。

## 配置、绑定与恢复

live 编导任务在报价/创建前要求可用格式的文字/视觉配置，缺少 Key 返回 503 `NOT_CONFIGURED`。实际视觉请求优先 `ANALYSIS_API_KEY/BASE_URL/MODEL_ID`，其次使用现有 TEXT/图片配置兼容回退；存在图像 Key 不代表相应账号一定有文字或视觉模型权限。图像生成模型名不能冒充文字模型；接口实际是否授权必须由部署方真实验收确认。显式 `PROVIDER_MODE=mock` 仍只返回标识清楚的演示说明，没有实际编导稿或媒体。

创建 live director 时服务端绑定实际文字/视觉接口、模型、Key 摘要和规则包摘要。排队、重启或预提交持久化期间发生漂移，在新模型请求前拒绝，防止将已批准任务发往另一接口/账号。明文凭据不写入任务，绑定摘要不出公共任务 API。

新增适配规则后，旧版本尚未提交的编导任务不能直接按新规则发送，必须重新报价确认；不能用更新身份的方式给原任务补签批准。只有已经保存完整文字正文的旧任务可继续走原纯本地收尾，不重新规划、不重新 ASR 或提交模型，也不重复计费。

同步文字响应一旦持久保存，后续本地解析/保存失败可以只使用原响应恢复；即便配置已清空也不会再规划或扣第二笔请求。旧未发送编导任务缺少身份绑定时要求重新确认创建，不自动提交。未知 POST 结果没有可查询上游 ID 时不能安全恢复为新请求。

## 可核验参考

- [MiniMaxAI 官方 H3 Full-Reference Guide](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md)：参考标签、六段结构、声音复用/音色参考区别、稳定说话人和当前镜头顺序。
- [MiniMaxAI 官方 H3 Base Guide](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md)：基础多镜头、时间标记和对白格式。
- [TikTok for Business Creative Codes](https://ads.tiktok.com/business/en-US/creative-codes)：广告 Hook/Body/Close 的结构参考。没有把其统计结论当作本应用效果承诺。
- [Google Cloud 视频提示指南](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/video/video-gen-prompt-guide)：景别、机位、运镜、光线与动作表达；用于通用镜头语言，不据此声称 H3 具有 Veo 专用参数。
- [0xhughs/director-skills：shotlist-and-visual-breakdown](https://github.com/0xhughs/director-skills/blob/main/skills/shotlist-and-visual-breakdown/SKILL.md) 与[连续性参考](https://github.com/0xhughs/director-skills/blob/main/skills/character-location-prop-bible/references/continuity_system.md)：作者的一手开源结构参考，仓库 [MIT License](https://github.com/0xhughs/director-skills/blob/main/LICENSE)，Copyright (c) 2026 0xhughs。只阅读并参考其镜头目的和固定/可变状态划分，未安装整包或执行代码；服务端实现与中文规则为本项目独立代码。
- [62656456/ai-film-skills director-agent](https://github.com/62656456/ai-film-skills/blob/main/skills/director-agent/SKILL.md)：已只读调研，仓库标注 Apache-2.0。其完整多模块工作台不在此次接入范围，没有声称已安装或运行。

第三方技能仓库的模型能力断言不覆盖供应商官方协议。应用运行时仅使用仓库内受控规则，不从网络动态加载 Markdown、代码或任意工具列表。

## 回归与实际验收

```sh
node --test server/director-runtime-skill.test.mjs server/director-runtime-integration.test.mjs server/director-skills.test.mjs server/video-director-plan.test.mjs server/multimodal-billing-tools.test.mjs server/multimodal-billing-http.test.mjs server/agent-director-propagation.test.mjs
```

专项覆盖三种方向映射、版本/摘要、实际运行时 prompt、固定技能正文/来源变更导致新身份、frontmatter 与本地读取边界、真实 FFmpeg 图片输入、单次兼容 JSON 请求、完整报价正文与发送逐字节一致、配置 gate、旧合法批准身份及跨重启凭据/接口/模型漂移拒绝、已保存旧 JSON 的纯本地恢复，以及旧稿兼容、可选字段、H3 六段、对白原文与时间线。所有模型 HTTP 均为受控假上游，不使用 `.env` 或实际 Key。

真实验收建议使用本地自造参考图，仅创建一个 director 任务，检查实际文字响应、同源素材 UUID、时间线、各镜功能/动作与对白、metadata 的真实视觉输入/规则包标识。先确认导演稿，再由用户决定是否创建独立生图或视频任务；不能把单次导演稿验收描述为视频生成效果已验证。
