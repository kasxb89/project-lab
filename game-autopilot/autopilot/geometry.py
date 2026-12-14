"""纯几何工具：距离、角度、视线、重采样。坐标系一律为“米”，y 轴向下。"""

from __future__ import annotations

import math
from typing import Iterable, List, Optional, Sequence, Tuple

Point = Tuple[float, float]


def dist(a: Point, b: Point) -> float:
    return math.hypot(b[0] - a[0], b[1] - a[1])


def bearing_deg(a: Point, b: Point) -> float:
    """从 a 指向 b 的方位角，0=正右方(+x)，90=正下方(+y)，顺时针。"""
    return math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) % 360.0


def angle_diff_deg(a: float, b: float) -> float:
    """返回 a 相对 b 的最小差值，范围 (-180, 180]。正数表示需要顺时针转。"""
    return (a - b + 180.0) % 360.0 - 180.0


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else (hi if v > hi else v)


def polyline_len(path: Sequence[Point]) -> float:
    return sum(dist(path[i], path[i + 1]) for i in range(len(path) - 1))


def resample(path: Sequence[Point], step: float) -> List[Point]:
    """按固定步长重采样折线，便于按米推进。"""
    if not path:
        return []
    if step <= 0:
        return list(path)
    out: List[Point] = [tuple(path[0])]  # type: ignore[list-item]
    carry = 0.0
    for i in range(len(path) - 1):
        a, b = path[i], path[i + 1]
        seg = dist(a, b)
        if seg <= 1e-9:
            continue
        t = (step - carry) / seg
        while t <= 1.0:
            out.append((lerp(a[0], b[0], t), lerp(a[1], b[1], t)))
            t += step / seg
        carry = (carry + seg) % step
    if dist(out[-1], path[-1]) > 1e-6:
        out.append(tuple(path[-1]))  # type: ignore[arg-type]
    return out


def bresenham(a: Tuple[int, int], b: Tuple[int, int]) -> List[Tuple[int, int]]:
    x0, y0 = int(a[0]), int(a[1])
    x1, y1 = int(b[0]), int(b[1])
    dx, dy = abs(x1 - x0), -abs(y1 - y0)
    sx = 1 if x0 < x1 else -1
    sy = 1 if y0 < y1 else -1
    err = dx + dy
    cells: List[Tuple[int, int]] = []
    while True:
        cells.append((x0, y0))
        if x0 == x1 and y0 == y1:
            break
        e2 = 2 * err
        if e2 >= dy:
            err += dy
            x0 += sx
        if e2 <= dx:
            err += dx
            y0 += sy
    return cells


def los_clear(free: "FreeSpace", a: Point, b: Point, inflate: int = 0) -> bool:
    """视线通畅（无遮挡）。free 需实现 is_free(cell)。"""
    for cell in bresenham(free.to_cell(a), free.to_cell(b)):
        if not free.is_free(cell, inflate=inflate):
            return False
    return True


def simplify_los(free: "FreeSpace", path: Sequence[Point], inflate: int = 0) -> List[Point]:
    """拉绳简化：在保持视线通畅的前提下尽量删掉中间点。"""
    pts = list(path)
    if len(pts) <= 2:
        return pts
    out = [pts[0]]
    i = 0
    while i < len(pts) - 1:
        j = len(pts) - 1
        while j > i + 1 and not los_clear(free, pts[i], pts[j], inflate=inflate):
            j -= 1
        out.append(pts[j])
        i = j
    return out


def min_distance_to_path(p: Point, path: Sequence[Point]) -> float:
    if not path:
        return float("inf")
    best = float("inf")
    for i in range(len(path) - 1):
        a, b = path[i], path[i + 1]
        ax, ay = a
        bx, by = b
        vx, vy = bx - ax, by - ay
        seg2 = vx * vx + vy * vy
        if seg2 <= 1e-12:
            best = min(best, dist(p, a))
            continue
        t = clamp(((p[0] - ax) * vx + (p[1] - ay) * vy) / seg2, 0.0, 1.0)
        best = min(best, dist(p, (ax + t * vx, ay + t * vy)))
    return best


def visible_angle(facing_deg: float, target_deg: float, fov_deg: float) -> bool:
    return abs(angle_diff_deg(target_deg, facing_deg)) <= fov_deg / 2.0


def screen_x_for_bearing(error_deg: float, fov_deg: float, width: int) -> int:
    """视角误差 -> 屏幕 x 像素（目标在屏幕上的横向位置）。"""
    frac = clamp(error_deg / (fov_deg / 2.0), -1.0, 1.0)
    return int(width * (0.5 + frac * 0.5))


class FreeSpace:
    """栅格占用地图：True=可走。cell_size 单位米，origin 为地图左上角在世界中的坐标。"""

    def __init__(self, occ: "object", cell_size_m: float = 1.0, origin: Point = (0.0, 0.0)):
        import numpy as np

        self.mask = np.asarray(occ).astype(bool)
        self.cell_size_m = float(cell_size_m)
        self.origin = (float(origin[0]), float(origin[1]))
        self.h, self.w = self.mask.shape[:2]

    # 坐标换算
    def to_cell(self, p: Point) -> Tuple[int, int]:
        cx = int(round((p[0] - self.origin[0]) / self.cell_size_m))
        cy = int(round((p[1] - self.origin[1]) / self.cell_size_m))
        return (cx, cy)

    def to_world(self, cell: Tuple[int, int]) -> Point:
        return (self.origin[0] + cell[0] * self.cell_size_m,
                self.origin[1] + cell[1] * self.cell_size_m)

    def in_bounds(self, cell: Tuple[int, int]) -> bool:
        return 0 <= cell[0] < self.w and 0 <= cell[1] < self.h

    def is_free(self, cell: Tuple[int, int], inflate: int = 0) -> bool:
        x, y = int(cell[0]), int(cell[1])
        if inflate <= 0:
            return self.in_bounds((x, y)) and bool(self.mask[y, x])
        x0, x1 = max(0, x - inflate), min(self.w, x + inflate + 1)
        y0, y1 = max(0, y - inflate), min(self.h, y + inflate + 1)
        if x < 0 or y < 0 or x >= self.w or y >= self.h:
            return False
        return bool(self.mask[y0:y1, x0:x1].all())

    def nearest_free(self, cell: Tuple[int, int], radius: int = 12, inflate: int = 0) -> Optional[Tuple[int, int]]:
        if self.is_free(cell, inflate):
            return cell
        for r in range(1, radius + 1):
            best = None
            best_d = None
            for dx in range(-r, r + 1):
                for dy in (-r, r):
                    cand = (cell[0] + dx, cell[1] + dy)
                    if self.is_free(cand, inflate):
                        d = dx * dx + dy * dy
                        if best_d is None or d < best_d:
                            best, best_d = cand, d
            for dy in range(-r + 1, r):
                for dx in (-r, r):
                    cand = (cell[0] + dx, cell[1] + dy)
                    if self.is_free(cand, inflate):
                        d = dx * dx + dy * dy
                        if best_d is None or d < best_d:
                            best, best_d = cand, d
            if best is not None:
                return best
        return None

    def free_ratio(self) -> float:
        return float(self.mask.mean())
