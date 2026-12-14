from autopilot.geometry import FreeSpace
from autopilot.planner import astar, coverage_segments

grid = FreeSpace([[1, 1, 1, 1], [0, 0, 1, 0], [1, 1, 1, 1]])
path = astar(grid, (0, 0), (3, 2), allow_diag=False)
assert path == [(0, 0), (1, 0), (2, 0), (2, 1), (2, 2), (3, 2)]
assert astar(grid, (0, 0), (0, 1)) is None
print('path:', path)
print('segments:', coverage_segments(grid, spacing_m=1))
