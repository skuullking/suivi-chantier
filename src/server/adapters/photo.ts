import { createJimp } from "@jimp/core";
import jpeg from "@jimp/js-jpeg";
import png from "@jimp/js-png";
import { methods as blur } from "@jimp/plugin-blur";
import { methods as cover } from "@jimp/plugin-cover";
import { methods as crop } from "@jimp/plugin-crop";
import { methods as resize } from "@jimp/plugin-resize";

export const Jimp = createJimp({ formats: [jpeg, png], plugins: [blur, cover, crop, resize] });

type Photo = Awaited<ReturnType<typeof Jimp.read>>;
type RelativeRect = { x: number; y: number; w: number; h: number };

async function resizeInside(photo: Photo, width: number, height: number, quality: number) {
  const ratio = Math.min(1, width / photo.width, height / photo.height);
  if (ratio < 1) {
    photo.resize({
      w: Math.max(1, Math.round(photo.width * ratio)),
      h: Math.max(1, Math.round(photo.height * ratio)),
    });
  }
  const buffer = await photo.getBuffer("image/jpeg", { quality });
  return { buffer, width: photo.width, height: photo.height };
}

function thumbnail(photo: Photo) {
  return photo.cover({ w: 480, h: 360 }).getBuffer("image/jpeg", { quality: 72 });
}

export async function buildPhotoPreviews(source: Buffer) {
  const photo = await Jimp.read(source);
  const display = await resizeInside(photo, 2000, 2000, 82);
  return { display, thumbnail: await thumbnail(photo) };
}

export async function buildPhotoThumbnail(source: Buffer) {
  return thumbnail(await Jimp.read(source));
}

export async function resizePhotoForPdf(source: Buffer) {
  return (await resizeInside(await Jimp.read(source), 900, 675, 75)).buffer;
}

export async function editPhotoPreviews(source: Buffer, crop: RelativeRect | null, blurs: RelativeRect[]) {
  const original = await Jimp.read(source);
  const photo = blurs.length ? original.clone() : original;
  const width = original.width;
  const height = original.height;
  const pixels = (r: RelativeRect) => {
    const x = Math.min(width - 1, Math.round(r.x * width));
    const y = Math.min(height - 1, Math.round(r.y * height));
    return {
      x,
      y,
      w: Math.max(1, Math.min(width - x, Math.round(r.w * width))),
      h: Math.max(1, Math.min(height - y, Math.round(r.h * height))),
    };
  };

  for (const blur of blurs) {
    const area = pixels(blur);
    const radius = Math.max(8, Math.round(Math.min(area.w, area.h) / 6));
    const patch = original.clone().crop(area).blur(radius);
    photo.composite(patch, area.x, area.y);
  }
  if (crop) photo.crop(pixels(crop));
  const edited = await photo.getBuffer("image/jpeg", { quality: 85 });
  return { edited, thumbnail: await thumbnail(photo) };
}
