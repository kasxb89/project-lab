"""Export world-space character geometry and vertex colours without Metal."""
import argparse
from pathlib import Path
import numpy as np
import blocking


def save_pose(frame, filename, full=False):
    if not 0 <= frame < 1440:
        raise ValueError("Expected a frame in [0, 1439]")
    t = frame / 24
    xyz, triangles, paint = blocking.pose(t, detail=full)
    faces = np.asarray(triangles).reshape(-1, 3)
    if not np.isfinite(xyz).all() or not np.isfinite(paint).all():
        raise ValueError("Invalid vertex or colour")
    if faces.min() < 0 or faces.max() >= len(xyz):
        raise ValueError("Face index out of range")
    vertices = np.empty(len(xyz), dtype=[("xyz","<f4",3), ("rgb","u1",3)])
    vertices["xyz"] = xyz
    vertices["rgb"] = np.rint(np.clip(paint[:, :3], 0, 1) * 255)
    indices = np.empty(len(faces), dtype=[("count","u1"), ("face","<i4",3)])
    indices["count"] = 3
    indices["face"] = faces
    header = f"""ply
format binary_little_endian 1.0
element vertex {len(vertices)}
property float x
property float y
property float z
property uchar red
property uchar green
property uchar blue
element face {len(indices)}
property list uchar int vertex_indices
end_header
"""
    with Path(filename).open("xb") as f:
        f.write(header.encode("ascii"))
        vertices.tofile(f)
        indices.tofile(f)
    print(blocking.model(t), len(vertices), "vertices,", len(faces), "triangles")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("frame", type=int)
    parser.add_argument("output", type=Path)
    parser.add_argument("--full", action="store_true")
    opts = parser.parse_args()
    if opts.output.suffix.lower() != ".ply":
        parser.error("Choose a .ply path")
    save_pose(opts.frame, opts.output, opts.full)
