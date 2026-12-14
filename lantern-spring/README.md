# 灯中雪 · Blender 转场练习

把《灯中雪》中几个镜头前的转场抽成独立场景。纸片几何、发光材质和关键帧全部由脚本生成。可以单独观察两扇朱门在镜头前合拢，也可以把带透明通道的画面叠到自己的素材上。

## 先看朱门

以 Blender 5.3 为目标环境。以下命令中的 `blender` 指向 Blender 可执行文件，脚本使用 Blender 自带的 Python。打开独立的新实例后，从相机视角预览，播放头默认停在 337 帧。

```sh
blender --factory-startup --python preview.py -- --shot transits
```

| 入口 | 帧范围 | 可观察的动作 |
| --- | --- | --- |
| `transits` | 1–600 | 79 帧火焰、133 帧彗星、337 帧朱门、427 帧光带与 511 帧棱镜 |
| `clock` | 175–212 | 193 帧处刻度盘和齿轮对位 |
| `crystal` | 170–255 | 229 帧附近冰晶与光晕交叠 |

转场之间特意保留了透明区间。播放到空白处时，跳到表中的帧号查看。

## 导出一帧透明 PNG

```sh
blender --factory-startup --background --python-exit-code 1 --python preview.py -- --shot clock --frame 193 --png dial.png
blender --factory-startup --background --python-exit-code 1 --python preview.py -- --shot crystal --frame 229 --png snow.png
```

默认尺寸为 1920 × 1080，时间基准为 24 fps。输出需要未占用的文件名。连续导出时，在交互模式中指定渲染目录并设置起止帧，选择 PNG 和 RGBA。

`paper.py` 提供切片、上色和关键帧函数，`transits.py`、`clock_wipe.py` 与 `crystal.py` 分别生成三个场景。公开版仅含转场模块，无原片工程、录屏、内嵌倒影或音乐。
