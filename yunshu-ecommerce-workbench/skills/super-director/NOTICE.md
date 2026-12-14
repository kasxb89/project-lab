# 来源与适配

本目录的 `SKILL.md` 是云枢视频服务端的单次 JSON 编导适配，依据 zenstory-ai/drama-skills 的 short-drama-storyboard 及其镜头、调度参考文档编写。

- 上游仓库：https://github.com/zenstory-ai/drama-skills
- 固定提交：`fdb7b7c58017e3eae64eca382c2a85ede368dab0`
- 上游技能：`skills/short-drama-storyboard/SKILL.md`
- 许可：MIT；版权与许可全文见本目录及 `../vendor/short-drama-storyboard/LICENSE`。
- 原始文档完整保留在 `../vendor/short-drama-storyboard/`；来源及原文摘要见 `source.json`。

适配部分将镜头职责、可见起止状态、空间与持物连续性、对白负载和相对时间约束映射到本应用现有导演稿字段。上游的 Markdown 剧集目录、阶段调度和供应商参数不是本应用执行协议。运行时只加载本目录经适配的正文；不执行上游脚本、不动态联网加载技能、不新增收费调用或自动生成媒体。
