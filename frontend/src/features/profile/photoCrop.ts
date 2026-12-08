export type PhotoCrop = { zoom: number; x: number; y: number };
export const defaultPhotoCrop: PhotoCrop = { zoom: 1, x: 50, y: 50 };
export function cropRectangle(width: number, height: number, crop: PhotoCrop) {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 1 ||
    height < 1 ||
    width > 4096 ||
    height > 4096 ||
    width * height > 8_000_000
  )
    throw new Error("La foto admite hasta 4096 px por lado y 8 megapíxeles.");
  const zoom = Math.max(
    1,
    Math.min(3, Number.isFinite(crop.zoom) ? crop.zoom : 1),
  );
  const size = Math.min(width, height) / zoom;
  const position = (value: number) =>
    Math.max(0, Math.min(100, Number.isFinite(value) ? value : 50)) / 100;
  return {
    x: (width - size) * position(crop.x),
    y: (height - size) * position(crop.y),
    size,
  };
}
export async function cropPhoto(file: File, crop: PhotoCrop): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const rect = cropRectangle(image.naturalWidth, image.naturalHeight, crop);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    const context = canvas.getContext("2d");
    if (!context)
      throw new Error("No se pudo preparar el recorte en este navegador.");
    context.drawImage(
      image,
      rect.x,
      rect.y,
      rect.size,
      rect.size,
      0,
      0,
      512,
      512,
    );
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (value) =>
          value
            ? resolve(value)
            : reject(new Error("No se pudo preparar la imagen.")),
        "image/png",
      ),
    );
    return new File([blob], "foto-perfil.png", { type: "image/png" });
  } finally {
    URL.revokeObjectURL(url);
  }
}
