# 空间透视动画 · 五个可以改的场景

从正面看，几排街灯仿佛挤在同一平面。镜头侧转时，纵深和遮挡关系逐渐显现。这个仓库把 SimCraft 的五个 Three.js 示例整理为可预览、可按时间定位和导出的独立工程，保留原作者 Simran Sachdeva 的 [MIT 许可](LICENSE)。

## 预览

准备 Node.js 22、Python 3 和支持 WebGL 2 的浏览器。在项目根目录运行以下命令。

```sh
npm install
python3 -m http.server 4180 --bind 127.0.0.1
```

打开[场景目录](http://127.0.0.1:4180/)，选择一个场景。单击画面或按空格暂停。想逐帧观察时，从地址栏去掉 `?play`，再在浏览器控制台调用 `window.render(2500)` 跳到第 2.5 秒。

| 文件 | 循环 | 推荐观察点 |
| --- | --- | --- |
| `street.html` | 7 秒 | 长焦压平和视差 |
| `street_plus.html` | 7 秒 | 侧转时建筑的背面与细节 |
| `market.html` | 7 秒 | 货架排列与走道深度 |
| `market_real.html` | 7 秒 | 材质、照明和后处理 |
| `scramble_night.html` | 10 秒 | 人群、夜雨反光、广告屏和灯光 |

## 输出视频

需要 FFmpeg 和 libx264。三个命令分别展示基础渲染、平滑渲染与夜景快速预览，生成文件会覆盖同名输出。

```sh
npx playwright install chromium
node render.mjs street.html street.mp4
node render_smooth.mjs market_real.html market.mp4
node render_fast.mjs scramble_night.html night.mp4 --preview
```

第一次改动建议只调整视角和目标宽度，对照首帧、中间帧和循环接缝。夜景广告素材在 `cutouts/`，替换时注意透明边缘。相机参数、镜头插值和分场景导出方法见[空间搭建与渲染](空间搭建与渲染.md)。
