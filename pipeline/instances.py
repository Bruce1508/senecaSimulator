"""Instance records shared by trees.bin and shrubs.bin: little-endian float32 per plant in the world frame, one value for each of FIELDS; y is its base
and kind an index into the asset's list of plant names."""

import numpy as np

RECORD = np.dtype("<f4")
FIELDS = ("x", "y", "z", "height", "radius", "kind")


def write(path, *columns):
    """One column of values for each of FIELDS."""
    if len(columns) != len(FIELDS):
        raise ValueError(f"an instance record has {len(FIELDS)} fields, got {len(columns)}")
    np.stack(columns, 1).astype(RECORD).tofile(path)


def read(path):
    """The records as an (n, len(FIELDS)) float32 array."""
    return np.fromfile(path, RECORD).reshape(-1, len(FIELDS))
