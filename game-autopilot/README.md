# 栅格寻路与覆盖规划

从跑图实验中独立出来的离线路径规划模块。给定一张可通行区域的掩码，可以求两点之间的路径，也可以按间距生成往返扫描的路线。适合在合成地图上调试寻路算法。

## 第一个例子

建议使用 Python 3.10+，在项目根目录运行

```sh
python3 -m pip install -r requirements.txt
python3 example.py
```

示例用三行四列的地图演示绕开障碍。起点为 `(0, 0)`，终点为 `(3, 2)`。关闭对角移动后，路径只能从中间一行的 `(2, 1)` 穿过。若把终点放到障碍上，`astar` 返回 `None`。

## 在自己的地图中使用

- [geometry.py](autopilot/geometry.py) 的 `FreeSpace` 接收二维数组。真值表示可通行，位置按 `(x, y)` 表示，y 轴向下。
- [planner.py](autopilot/planner.py) 中的 `astar` 在格子上搜索，默认允许对角移动，禁止从障碍角落穿过。`inflate` 控制额外预留的栅格距离。
- `coverage_segments` 用米为单位指定扫描间距。`build_route` 负责把分段连接成路线。

公开版聚焦几何计算和路径规划。没有打包第三方游戏资源、屏幕采集或真实设备输入模块。
