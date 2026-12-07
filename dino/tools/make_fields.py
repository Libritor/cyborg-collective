#!/usr/bin/env python3
"""Make the dinosaur fields that dino/ blends in the browser.

Each dinosaur's print solid (scans/runs/<id>/object_print.stl) is turned so its
head points along +x, scaled to the same nose-to-tail length, stood on y = 0
(y up), and sampled on one shared grid as a signed distance: negative inside
the solid, positive outside, in voxels. Two dinosaurs blended 60/40 are then
the surface where 0.6 * d1 + 0.4 * d2 = 0.

Writes dino/fields/<id>.bin (int8, a quarter of a voxel per step, x fastest,
then y, then z) and dino/fields/fields.json (the grid and the list).

    python dino/tools/make_fields.py

Needs numpy and scipy only.
"""
import json
import os
import sys

import numpy as np
from scipy import ndimage

sys.path.insert(0, os.path.dirname(__file__))
from stl import read_stl  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "dino", "fields")

# id, name shown, scan folder, rough direction of the head in the STL's x-y plane
DINOS = [
    ("trex", "T. rex", "trex-test", (1, 1)),
    ("triceratops", "Triceratops", "triceratops-test", (0, -1)),
    ("nessie", "Nessie (a plesiosaur)", "nessie-test", (1, 1)),
    ("kentrosaurus", "Kentrosaurus", "kentrosaurus-test", (1, 1)),
]
VOXEL = 1.0 / 112      # nose to tail is 1.0
PAD = 3                # empty voxels round the box
STEP = 4               # int8 steps per voxel


def normalise(tris, head):
    """Head along +x, nose-to-tail length 1, centred on x and z, standing on y = 0, y up."""
    v = tris.reshape(-1, 3)
    xy = v[:, :2] - v[:, :2].mean(0)
    w, vec = np.linalg.eigh(np.cov(xy.T))
    axis = vec[:, np.argmax(w)]
    if axis @ np.asarray(head, float) < 0:
        axis = -axis
    side = np.array([-axis[1], axis[0]])
    x = xy @ axis
    z = -(xy @ side)                 # keeps the solid right-handed with y up
    y = v[:, 2] - v[:, 2].min()
    p = np.stack([x, y, z], 1)
    p[:, 0] -= (p[:, 0].min() + p[:, 0].max()) / 2
    p[:, 2] -= (p[:, 2].min() + p[:, 2].max()) / 2
    p /= p[:, 0].max() - p[:, 0].min()
    return p.reshape(-1, 3, 3)


def solid(tris, lo, dims):
    """Voxels inside the closed surface: the shell from dense surface points, then filled."""
    shell = np.zeros(dims[::-1], bool)  # z, y, x
    a, b, c = tris[:, 0], tris[:, 1], tris[:, 2]
    longest = np.max([np.linalg.norm(b - a, axis=1), np.linalg.norm(c - a, axis=1), np.linalg.norm(c - b, axis=1)], 0)
    n = np.clip(np.ceil(longest / (VOXEL * 0.4)).astype(int), 1, 64)
    for k in np.unique(n):
        sel = n == k
        u, v = np.meshgrid(np.arange(k + 1), np.arange(k + 1), indexing="ij")
        keep = u + v <= k
        u, v = u[keep] / k, v[keep] / k
        pts = a[sel, None] + u[None, :, None] * (b[sel, None] - a[sel, None]) + v[None, :, None] * (c[sel, None] - a[sel, None])
        idx = np.floor((pts.reshape(-1, 3) - lo) / VOXEL).astype(int)
        shell[idx[:, 2], idx[:, 1], idx[:, 0]] = True
    return ndimage.binary_fill_holes(shell)


def main():
    shapes = {}
    for did, name, folder, head in DINOS:
        tris = read_stl(os.path.join(ROOT, "scans", "runs", folder, "object_print.stl"))
        shapes[did] = normalise(tris, head)
    allp = np.concatenate([s.reshape(-1, 3) for s in shapes.values()])
    lo = allp.min(0) - PAD * VOXEL
    hi = allp.max(0) + PAD * VOXEL
    lo[1] = -PAD * VOXEL
    dims = np.ceil((hi - lo) / VOXEL).astype(int) + 1
    os.makedirs(OUT, exist_ok=True)
    listed = []
    for did, name, folder, head in DINOS:
        inside = solid(shapes[did], lo, dims)
        d = ndimage.distance_transform_edt(~inside) - ndimage.distance_transform_edt(inside) + 0.5
        d = ndimage.gaussian_filter(d, 0.6)
        q = np.clip(np.round(d * STEP), -127, 127).astype(np.int8)
        q.tofile(os.path.join(OUT, did + ".bin"))
        listed.append({"id": did, "name": name, "scan": folder, "file": did + ".bin",
                       "volume": round(float(inside.sum()) * VOXEL ** 3, 5)})
        print(did, "inside voxels", int(inside.sum()))
    meta = {"dims": [int(x) for x in dims], "origin": [round(float(x), 6) for x in lo], "voxel": VOXEL,
            "step": STEP, "order": "x fastest, then y, then z; int8; value / step = signed distance in voxels",
            "dinos": listed}
    json.dump(meta, open(os.path.join(OUT, "fields.json"), "w"), indent=1)
    print("grid", dims.tolist(), "bytes each", int(np.prod(dims)))


if __name__ == "__main__":
    main()
