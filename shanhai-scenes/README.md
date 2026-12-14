# 山海行 · 程序化角色与镜头

同一秒钟的场景，既可以导出一只白狐的彩色三角网格，也可以从原镜头方向渲染一张带山谷、水面和光影的画面。角色由 Python 和 NumPy 计算姿态，公开源码使用全片 24 fps 的时间线，共 1440 帧。

## 导出一个角色

建议使用 Python 3.11 或 3.12。从项目目录启动，无需安装 Blender。

```sh
python3 -m pip install -r requirements.txt
python3 export_pose.py 48 fox.ply
python3 export_pose.py 744 bird.ply --full
```

在支持 PLY 顶点色的三维软件中打开结果。默认导出简化网格，`--full` 增加毛发、羽毛等细节。文件以米为单位，Z 轴向上，保留角色在场景中的位置。输出文件必须是新路径。

| 帧号示例 | 角色 | 几何入口 |
| --- | --- | --- |
| 48 | 白狐 | `fox3d.py` |
| 144、264 | 猫、鹿 | `hooves3d.py` |
| 744、984 | 鸟、飞鱼 | `wings3d.py` |

选择 0–1439 的整数帧，程序按 `blocking.py` 里的镜头表选择角色。调整造型后，先检查相邻两帧的点数与面数，再将同一角色、同一细节设置的姿态用作形态键。

## 预览带场景的画面

下列入口使用 macOS 的 Metal 框架，面向 Apple Silicon。其他平台可以使用上面的网格导出功能。

```sh
python3 -m pip install opencv-python
python3 cinema.py 48 valley.png
```

默认尺寸为 540 × 960，追加 `--full` 可输出 1080 × 1920。角色姿态、地形、粒子分别来自 `blocking.py`、`gorge.py` 和 `tide3d.py`。光照、阴影与水面反射可在 `stage.metal` 调整。

公开版用程序渐变代替原片天空图。需要自定义天空时，在项目根目录提供自己的 `skyblue.png` 和 `skyfire.png`。项目不附带原片、旁白、录屏、音乐或 Blender 工程。
