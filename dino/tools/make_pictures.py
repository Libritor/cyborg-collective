#!/usr/bin/env python3
"""Side views of each dinosaur for the flickering tiles: dino/pictures/<id>.png,
the silhouette from the field (inside voxels seen from the side), dark grey on
transparent. Run after make_fields.py.   python dino/tools/make_pictures.py"""
import json
import os

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
F = os.path.join(ROOT, "dino", "fields")
OUT = os.path.join(ROOT, "dino", "pictures")
WIDTH = 480

meta = json.load(open(os.path.join(F, "fields.json")))
nx, ny, nz = meta["dims"]
os.makedirs(OUT, exist_ok=True)
for d in meta["dinos"]:
    f = np.fromfile(os.path.join(F, d["file"]), np.int8).reshape(nz, ny, nx).astype(float) / meta["step"]
    side = (f < 0).any(axis=0)[::-1]                   # y down, x right: head on the right
    side = ndimage.zoom(side.astype(float), WIDTH / nx, order=1) > 0.5
    a = Image.fromarray((side * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.8))
    img = Image.new("RGBA", a.size, (70, 70, 70, 0))
    img.putalpha(a)
    img.save(os.path.join(OUT, d["id"] + ".png"), optimize=True)
    print(d["id"], img.size)
