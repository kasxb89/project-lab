# 验证范围与排障

## 用最少的依赖检查代码

在工作台根目录安装依赖后执行以下命令。选取的十组测试只验证界面状态和业务逻辑，不要求模型密钥、支付服务或正式数据库。

```sh
pnpm exec tsc --noEmit
node --test \
  server/agent-composer-draft.test.mjs \
  server/video-director-plan.test.mjs \
  server/creation-draft-save.test.mjs \
  server/creation-draft-lifecycle.test.mjs \
  server/processing-editor-state.test.mjs \
  server/creation-image-settings.test.mjs \
  server/canvas-workflow.test.mjs \
  server/canvas-models.test.mjs \
  server/processing-editor-regions.test.mjs \
  server/assets-route-ui.test.mjs
```

首次整理时在 macOS、Node 25.8.2 环境中通过以上 95 项测试及 TypeScript 检查。Vite 在内存生成了网页入口、脚本与样式，未写入 `dist`。这次检查没有执行完整 Docker 构建、微信真机发布、Go 全量集成测试、付费模型调用、短信或收付款。

## 接入后的检查顺序

1. 按 [安装指南](SETUP.md) 创建专用空库，启动 Node 与前端。在终端检查 `curl -fsS http://127.0.0.1:4174/api/health` 和 `curl -fsS http://127.0.0.1:4174/api/auth/status`。
2. 在工作台上传一张自己的商品图。建一份商详草稿，在画布连接文本与图片节点。刷新页面后确认草稿、图片和连线仍在。
3. 用一个短片验证 FFmpeg 读取时长与抽帧。导出剪辑后核对片长、声音、画幅和字幕。生成类功能另需模型、授权和额度。
4. 按 [后台指南](../backend/ecommerce-api/README.md) 启动管理服务。通过不同的账号核对工作区隔离、管理员权限与 Web 和小程序的账号绑定。测试钱包请用专用测试库和测试渠道，核对预占、结算、取消与退款。超时后先查原任务。
5. 小程序可先在开发者工具查看布局，再在真机核对上传域名、登录和权限。图解中的历史截图不代表当前服务已经接通。

## 全部测试需要什么

- `pnpm test` 包括依赖专用 PostgreSQL、外部二进制、可写临时目录及历史协议的集成测试。涉及临时文件的测试请为 `CODEX_TASK_SCRATCH` 指定本次使用的空目录绝对路径。涉及数据库的测试请阅读对应测试文件开头的库名、所有者和 OID 检查，始终隔离正式数据。
- `scripts/acceptance-real.mjs` 等脚本用于真实联调，可能调用收费接口。请按脚本需要提供测试素材标识，包括 `ACCEPTANCE_REFERENCE_ID`、`ACCEPTANCE_PRODUCT_ID`、由 6 个标识组成的 `ACCEPTANCE_FRAME_IDS` 和 `ACCEPTANCE_VOICE_ID`。
- `scripts/build-retail-catalog.mjs` 和 `scripts/build-model-integration-guide.mjs` 依赖渠道报价输入。公开版保留生成逻辑、模型目录和示例价格表，不附原始核价记录。使用自己的报价生成目录后，重新核对并同步后台。
- 部分历史验收脚本读写 `verification/`，案例导入脚本依赖另行准备的源素材。日常运行工作台无需这些历史报告。

[返回图文说明](../README.md)
