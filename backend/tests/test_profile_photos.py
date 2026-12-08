"""Raster and multipart boundary negatives without database or external services."""

import io

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import RequestFactory, SimpleTestCase
from django.test.client import BOUNDARY, MULTIPART_CONTENT, encode_multipart
from PIL import Image

from access.errors import AccessError
from access.photo_uploads import parse_photo_upload
from access.profile_photos import MAX_PHOTO_BYTES, MAX_UPLOAD_BYTES, normalize_photo


def raster_bytes(size=(640, 400), format="PNG", **save_options):
    image = Image.new("RGB", size, "#4682b4")
    output = io.BytesIO()
    image.save(output, format=format, **save_options)
    return output.getvalue()


class ProfilePhotoValidationTests(SimpleTestCase):
    def test_pixels_are_normalized_and_metadata_removed(self):
        exif = Image.Exif()
        exif[274] = 6
        exif[315] = "Synthetic private metadata"
        content = raster_bytes(format="JPEG", exif=exif, icc_profile=b"synthetic-icc")
        normalized = normalize_photo(content)
        with Image.open(io.BytesIO(normalized)) as image:
            self.assertEqual(image.format, "JPEG")
            self.assertEqual(image.size, (256, 256))
            self.assertEqual(image.mode, "RGB")
            self.assertFalse(image.getexif())
            self.assertNotIn("icc_profile", image.info)
            self.assertNotIn("xmp", image.info)
        self.assertLessEqual(len(normalized), MAX_PHOTO_BYTES)
        self.assertNotIn(b"Synthetic private metadata", normalized)

    def test_small_raster_is_not_enlarged(self):
        with Image.open(io.BytesIO(normalize_photo(raster_bytes((24, 16))))) as image:
            self.assertEqual(image.size, (16, 16))

    def test_invalid_formats_and_truncated_pixels_are_rejected(self):
        for content in (
            b"",
            b"<svg xmlns='http://www.w3.org/2000/svg'/>",
            b"<html/>",
            raster_bytes(format="GIF"),
            raster_bytes(format="JPEG")[:-30],
            raster_bytes()[:40],
            b"\xff\xd8fake",
        ):
            with self.subTest(size=len(content)), self.assertRaises(AccessError) as rejected:
                normalize_photo(content)
            self.assertEqual(rejected.exception.status, 400)

    def test_encoded_limit_is_checked_before_decode(self):
        with self.assertRaises(AccessError) as rejected:
            normalize_photo(b"x" * (MAX_UPLOAD_BYTES + 1))
        self.assertEqual(rejected.exception.status, 413)

    def test_dimension_and_pixel_limits(self):
        for size in ((4097, 1), (1, 4097), (2900, 2900)):
            with self.subTest(size=size), self.assertRaises(AccessError):
                normalize_photo(raster_bytes(size))

    def test_animated_png_is_rejected(self):
        first = Image.new("RGB", (8, 8), "red")
        second = Image.new("RGB", (8, 8), "blue")
        output = io.BytesIO()
        first.save(output, format="PNG", save_all=True, append_images=[second], duration=100)
        with self.assertRaises(AccessError):
            normalize_photo(output.getvalue())

    def upload_request(self, fields):
        return RequestFactory().put(
            "/api/v1/profile/photo",
            encode_multipart(BOUNDARY, fields),
            content_type=MULTIPART_CONTENT,
        )

    def test_multipart_put_parses_pixels_without_trusting_name_or_mime(self):
        content = raster_bytes((8, 8))
        request = self.upload_request(
            {"photo": SimpleUploadedFile("untrusted.html", content, content_type="text/html")}
        )
        self.assertEqual(parse_photo_upload(request), {"content": content})

    def test_duplicate_unknown_fields_and_files_are_rejected(self):
        def photo():
            return SimpleUploadedFile("synthetic.png", raster_bytes((8, 8)))

        for fields in (
            {"photo": [photo(), photo()]},
            {"photo": photo(), "email": "x@tfm.test"},
            {"photo": photo(), "extra": photo()},
            {"photo": [photo(), "text"]},
            {},
        ):
            with self.subTest(fields=tuple(fields)), self.assertRaises(AccessError):
                parse_photo_upload(self.upload_request(fields))

    def test_multipart_size_and_media_type_are_bounded(self):
        request = self.upload_request(
            {"photo": SimpleUploadedFile("oversize.png", b"x" * (MAX_UPLOAD_BYTES + 1))}
        )
        with self.assertRaises(AccessError) as rejected:
            parse_photo_upload(request)
        self.assertEqual(rejected.exception.status, 413)
        with self.assertRaises(AccessError):
            parse_photo_upload(RequestFactory().put("/", b"{}", content_type="application/json"))
