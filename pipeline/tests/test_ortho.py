"""ortho.py: a tile that is not a 256 px RGB JPEG never reaches the mosaic."""

import io

import numpy as np
import pytest
from rasterio.io import MemoryFile

import ortho


def image(driver, bands, size):
    with MemoryFile() as f:
        with f.open(driver=driver, width=size, height=size, count=bands, dtype="uint8") as d:
            d.write(np.full((bands, size, size), 90, np.uint8))
        return f.read()


@pytest.mark.filterwarnings("ignore::rasterio.errors.NotGeoreferencedWarning")
def test_only_an_rgb_jpeg_of_the_tile_size_is_read(monkeypatch):
    serve = lambda data: monkeypatch.setattr(ortho.urllib.request, "urlopen", lambda *_, **__: io.BytesIO(data))
    serve(image("JPEG", 3, 256))
    assert ortho.tile("https://x/1").shape == (3, 256, 256)
    for data in (image("JPEG", 1, 256), image("JPEG", 3, 128)):
        serve(data)
        with pytest.raises(ValueError, match="is not a 256 px RGB tile"):
            ortho.tile("https://x/1")
    serve(image("GTiff", 3, 256))
    with pytest.raises(OSError):
        ortho.tile("https://x/1")
