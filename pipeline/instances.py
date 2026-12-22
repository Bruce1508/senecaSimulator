"""Instance records shared by trees.bin and shrubs.bin: little-endian float32 (x, y, z, height, radius) per plant in the world frame, y at its base."""

import numpy as np

RECORD = np.dtype("<f4")
FIELDS = 5


def write(path, x, y, z, height, radius):
    np.stack([x, y, z, height, radius], 1).astype(RECORD).tofile(path)


def read(path):
    """The records as an (n, 5) float32 array."""
    return np.fromfile(path, RECORD).reshape(-1, FIELDS)
