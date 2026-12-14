# 电商 API · 黑金动效看板

一个可以实际操作的运营总览原型。WebGL 给黑金光环增加缓慢移动的光线，指标和明细表保持静止。使用本地样例数据，可独立体验用量筛选与详情交互。

## 本地预览

建议使用 Node.js 22.12+ 和 npm。

```sh
npm ci
npm run dev
```

打开终端打印的本地地址。在「最近用量」点「待核对」，检查列表是否只留下待核对任务。进入「用量记录」搜索模型、类型或状态，再点击模型名查看详情。

- [App.jsx](src/App.jsx) 包含样例指标、用量记录、筛选与详情弹窗。导航中的业务占位页只用于预览布局。
- [RingScene.jsx](src/RingScene.jsx) 在原始光环贴图上实时调整照明。页面进入后台时暂停绘制，系统开启减少动态效果时优先使用静态展示。
- [TrendChart.jsx](src/TrendChart.jsx) 负责趋势图。[styles.css](src/styles.css) 覆盖桌面与手机布局。
- [worker/index.js](worker/index.js) 提供可选的静态资源路由。部署到支持该接口的环境时需要配置 `ASSETS` 绑定。

## 检查与构建

```sh
npm test
npm run build
npm run preview
```

测试覆盖资源命中、前端路由回退，以及缺失 API 或写请求的响应行为。构建输出位于 `dist/client/`，可以直接用于静态托管。发布时需将站点根目录映射到该目录，确保 `/assets/` 下的资源可访问。

本项目保留 [New API · QuantumNous](https://github.com/QuantumNous/new-api) 的来源署名。当前仓库仅包含前端预览和静态路由，使用示例标志和系统字体，未接入真实用户、账务、接口或数据库。
