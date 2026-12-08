"""Decode bounded raster input and retain only normalized private JPEG pixels."""

import io
import warnings

from PIL import Image, ImageOps, UnidentifiedImageError

from .errors import AccessError

MAX_UPLOAD_BYTES = 2 * 1024 * 1024
MAX_REQUEST_BYTES = 3 * 1024 * 1024
MAX_SIDE = 4096
MAX_PIXELS = 8_000_000
MAX_PHOTO_BYTES = 128 * 1024


def normalize_photo(content):
    if not isinstance(content, bytes) or not content:
        raise AccessError("validation_error", 400, "Selecciona una imagen JPEG o PNG válida.")
    if len(content) > MAX_UPLOAD_BYTES:
        raise AccessError("validation_error", 413, "La imagen supera 2 MiB.")
    try:
        with warnings.catch_warnings():
            # Corrupt EXIF/text warnings are input errors, not diagnostic payloads to log.
            warnings.simplefilter("error", UserWarning)
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(content), formats=["JPEG", "PNG"]) as source:
                width, height = source.size
                if (
                    width <= 0
                    or height <= 0
                    or max(width, height) > MAX_SIDE
                    or width * height > MAX_PIXELS
                    or getattr(source, "n_frames", 1) != 1
                ):
                    raise AccessError(
                        "validation_error", 400, "Dimensiones o animación no admitidas."
                    )
                source.verify()
            # verify does not decode pixels; reopen and load rejects truncated streams.
            with Image.open(io.BytesIO(content), formats=["JPEG", "PNG"]) as source:
                source.load()
                oriented = ImageOps.exif_transpose(source)
                side = min(oriented.size)
                left, top = (oriented.width - side) // 2, (oriented.height - side) // 2
                cropped = oriented.crop((left, top, left + side, top + side))
                cropped.thumbnail((256, 256), Image.Resampling.LANCZOS)
                # Fresh pixels prevent metadata attached to Pillow images from being copied.
                clean = Image.new("RGB", cropped.size, "white")
                if "A" in cropped.getbands():
                    rgba = cropped.convert("RGBA")
                    clean.paste(rgba, mask=rgba.getchannel("A"))
                else:
                    clean.paste(cropped.convert("RGB"))
                output = io.BytesIO()
                clean.save(output, format="JPEG", quality=85, optimize=True)
                normalized = output.getvalue()
    except (
        UnidentifiedImageError,
        OSError,
        ValueError,
        SyntaxError,
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
        UserWarning,
    ):
        raise AccessError("validation_error", 400, "Selecciona una imagen JPEG o PNG válida.")
    if len(normalized) > MAX_PHOTO_BYTES:
        raise AccessError("validation_error", 400, "No se pudo normalizar la imagen.")
    return normalized
