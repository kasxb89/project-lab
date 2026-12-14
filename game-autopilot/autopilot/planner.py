r"""A* 寻路 + 全覆盖（割草机）路线规划 + 路线装配。"""

from __future__ import annotations

import heapq
import math
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Tuple

from . import geometry as geo
from .geometry import FreeSpace, Point

Cell = Tuple[int, int]

_NEIGHBORS = ((1, 0, 1.0), (-1, 0, 1.0), (0, 1, 1.0), (0, -1, 1.0),
              (1, 1, math.sqrt(2)), (1, -1, math.sqrt(2)),
              (-1, 1, math.sqrt(2)), (-1, -1, math.sqrt(2)))


def astar(free: FreeSpace, start: Cell, goal: Cell, inflate: int = 0,
          allow_diag: bool = True, max_expand: int = 400000) -> Optional[List[Cell]]:
    """栅格 A*，八邻接（禁止穿角），返回单元格路径。"""
    if not free.is_free(start, inflate) or not free.is_free(goal, inflate):
        return None
    if start == goal:
        return [start]
    gx, gy = goal
    open_heap: List[Tuple[float, Cell]] = []
    heapq.heappush(open_heap, (0.0, start))
    came: Dict[Cell, Cell] = {}
    gscore: Dict[Cell, float] = {start: 0.0}
    expanded = 0
    while open_heap:
        _, cur = heapq.heappop(open_heap)
        if cur == goal:
            path = [cur]
            while cur in came:
                cur = came[cur]
                path.append(cur)
            path.reverse()
            return path
        expanded += 1
        if expanded > max_expand:
            return None
        cx, cy = cur
        for dx, dy, w in _NEIGHBORS:
            if not allow_diag and dx and dy:
                continue
            nxt = (cx + dx, cy + dy)
            if not free.is_free(nxt, inflate):
                continue
            if dx and dy:  # 禁止贴角穿越
                if not (free.is_free((cx + dx, cy), inflate) and free.is_free((cx, cy + dy), inflate)):
                    continue
            tentative = gscore[cur] + w
            if tentative < gscore.get(nxt, float("inf")):
                gscore[nxt] = tentative
                came[nxt] = cur
                hx = abs(nxt[0] - gx)
                hy = abs(nxt[1] - gy)
                # octile 启发
                h = (hx + hy) + (math.sqrt(2) - 2) * min(hx, hy)
                heapq.heappush(open_heap, (tentative + h, nxt))
    return None


def plan_between(free: FreeSpace, a: Point, b: Point, inflate: int = 0) -> List[Point]:
    """两点之间的可走路径（世界坐标，米）。失败返回空列表。"""
    ca = free.nearest_free(free.to_cell(a), inflate=inflate) or free.to_cell(a)
    cb = free.nearest_free(free.to_cell(b), inflate=inflate) or free.to_cell(b)
    if geo.los_clear(free, a, b, inflate=inflate):
        return [tuple(a), tuple(b)]  # type: ignore[list-item]
    cells = astar(free, ca, cb, inflate=inflate)
    if not cells:
        return []
    pts = [free.to_world(c) for c in cells]
    pts[0] = tuple(a)  # type: ignore[assignment]
    pts[-1] = tuple(b)  # type: ignore[assignment]
    return geo.simplify_los(free, pts, inflate=inflate)


def coverage_segments(free: FreeSpace, spacing_m: float, inflate: int = 0) -> List[Tuple[Point, Point]]:
    """按行扫描生成割草机式的覆盖条带（世界坐标）。"""
    step = max(1, int(round(spacing_m / free.cell_size_m)))
    segs: List[Tuple[Point, Point]] = []
    for y in range(0, free.h, step):
        x = 0
        while x < free.w:
            if not free.is_free((x, y), inflate):
                x += 1
                continue
            x0 = x
            while x < free.w and free.is_free((x, y), inflate):
                x += 1
            x1 = x - 1
            if x1 - x0 >= 2:
                segs.append((free.to_world((x0, y)), free.to_world((x1, y))))
    return segs


def order_segments(segs: Sequence[Tuple[Point, Point]], start: Point,
                   pois: Sequence[Point] = ()) -> List[Tuple[Point, Point]]:
    """贪心最近邻排序条带/兴趣点，减少空跑。pois 会被插入到最接近的条带之前。"""
    remaining = list(segs)
    ordered: List[Tuple[Point, Point]] = []
    cur = start
    poi_list = list(pois)
    while remaining:
        best_i, best_d, best_flip = -1, float("inf"), False
        for i, (a, b) in enumerate(remaining):
            da, db = geo.dist(cur, a), geo.dist(cur, b)
            if da < best_d:
                best_i, best_d, best_flip = i, da, False
            if db < best_d:
                best_i, best_d, best_flip = i, db, True
        a, b = remaining.pop(best_i)
        if best_flip:
            a, b = b, a
        # 把距离该条带起点最近的兴趣点插进来
        for poi in sorted(poi_list, key=lambda p: geo.dist(cur, p))[:1]:
            if geo.dist(cur, poi) < geo.dist(cur, a) * 0.9:
                ordered.append((cur, poi))
                cur = poi
                poi_list.remove(poi)
        ordered.append((a, b))
        cur = b
    # 剩余兴趣点收尾
    for poi in sorted(poi_list, key=lambda p: geo.dist(cur, p)):
        ordered.append((cur, poi))
        cur = poi
    return ordered


@dataclass
class RoutePlan:
    name: str
    map_name: str
    mode: str = "waypoints"
    waypoints: List[Point] = field(default_factory=list)
    pois: List[Point] = field(default_factory=list)
    exit_point: Optional[Point] = None
    start_point: Optional[Point] = None
    loadout: Optional[str] = None
    spacing_m: float = 12.0
    max_minutes: float = 0.0
    raw: Dict = field(default_factory=dict)

    def total_length_m(self) -> float:
        return geo.polyline_len([self.start_point] + self.waypoints) if self.start_point else geo.polyline_len(self.waypoints)

    def full_path(self) -> List[Point]:
        pts: List[Point] = []
        if self.start_point:
            pts.append(self.start_point)
        pts.extend(self.waypoints)
        return pts


def build_route(route_cfg: Dict, free: FreeSpace, start: Optional[Point] = None,
                inflate: int = 1) -> RoutePlan:
    """把 routes.json 里的一条路线定义展开成实际航点序列。

    注意：
      * coverage 模式逐段简化（不跨走廊抄近路），否则“全覆盖”会被视线简化吃掉。
      * inflate 让路线与墙保持距离，避免贴墙卡住（按角色半径/格宽估）。
    """
    mode = str(route_cfg.get("mode", "waypoints")).lower()
    start_pt = tuple(route_cfg.get("start_m", start or (0.0, 0.0)))  # type: ignore[assignment]
    pois = [tuple(p) for p in route_cfg.get("pois", [])]  # type: ignore[misc]
    exit_pt = tuple(route_cfg["exit_m"]) if route_cfg.get("exit_m") else None  # type: ignore[assignment]

    path: List[Point] = [start_pt]
    cur = start_pt

    def leg_to(target: Point) -> bool:
        nonlocal cur
        leg = plan_between(free, cur, target, inflate=inflate)
        if not leg or len(leg) < 2:
            return False
        path.extend(leg[1:])
        cur = target
        return True

    if mode == "coverage":
        spacing = float(route_cfg.get("spacing_m", 12.0))
        for a, b in order_segments(coverage_segments(free, spacing, inflate), start_pt, pois):
            leg_to(a)
            leg_to(b)
        if exit_pt:
            leg_to(exit_pt)
    else:
        for wp in route_cfg.get("waypoints_m", []):
            leg_to(tuple(wp))  # type: ignore[arg-type]
        if exit_pt:
            leg_to(exit_pt)
        path = geo.simplify_los(free, path, inflate=inflate)

    return RoutePlan(
        name=str(route_cfg.get("name", "route")),
        map_name=str(route_cfg.get("map", "default")),
        mode=mode,
        waypoints=path[1:],
        pois=pois,
        exit_point=exit_pt,
        start_point=start_pt,
        loadout=route_cfg.get("loadout"),
        spacing_m=float(route_cfg.get("spacing_m", 12.0)),
        max_minutes=float(route_cfg.get("max_minutes", 0.0)),
        raw=route_cfg,
    )


def load_map(free_cfg: Dict, maps_dir) -> FreeSpace:
    """从 PNG 加载占用图：白色=可走，黑色=障碍。"""
    import numpy as np
    from pathlib import Path
    from PIL import Image

    p = Path(free_cfg["mask"])
    if not p.is_absolute():
        p = maps_dir / p
    img = Image.open(p).convert("L")
    arr = np.asarray(img)
    occ = arr > 127
    return FreeSpace(occ, float(free_cfg.get("cell_size_m", 1.0)), tuple(free_cfg.get("origin_m", [0.0, 0.0])))
