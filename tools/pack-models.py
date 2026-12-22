#!/usr/bin/env python3
"""
Gzip each binary glTF in public/assets/models next to itself (name.glb.gz).

The game fetches the .gz and unpacks it in the browser (DecompressionStream),
falling back to the .glb: a model is mostly vertex floats, which gzip to under
a third of their size, and static hosts rarely compress .glb on their own.
The bytes after unpacking are the original's exactly. Run it after changing
a model:

    python3 tools/pack-models.py
"""
import glob
import gzip
import os

root = os.path.join(os.path.dirname(__file__), "..", "public", "assets", "models")
for src in sorted(glob.glob(os.path.join(root, "*.glb"))):
    data = open(src, "rb").read()
    packed = gzip.compress(data, compresslevel=9, mtime=0)
    assert gzip.decompress(packed) == data
    with open(src + ".gz", "wb") as fh:
        fh.write(packed)
    print(f"{os.path.basename(src)}: {len(data) / 1e3:.0f} KB -> {len(packed) / 1e3:.0f} KB")
