/**
 * Screenshot preparation, done in the browser before upload (from LabTrack): decode, scale the
 * longest side down to 1600 px and re-encode as JPEG until it is a few hundred KB. Phones upload
 * quickly and the server stores small files.
 */
export const IMAGE_ACCEPT = '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp';
const TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_INPUT_BYTES = 25 * 1024 * 1024;
const TARGET_BYTES = 400 * 1024;

export const isImage = (f: File) => TYPES.includes(f.type) || (!f.type && /\.(png|jpe?g|webp)$/i.test(f.name));

function encode(img: ImageBitmap, maxSide: number, quality: number): Promise<Blob> {
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff'; // flatten transparency before JPEG encoding
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not compress the image'))), 'image/jpeg', quality));
}

export async function compressImage(file: File): Promise<File> {
  if (!isImage(file)) throw new Error(`“${file.name}” isn’t a PNG, JPG or WebP image.`);
  if (file.size > MAX_INPUT_BYTES) throw new Error(`“${file.name}” is larger than 25 MB.`);
  let img: ImageBitmap;
  try {
    img = await createImageBitmap(file);
  } catch {
    throw new Error(`“${file.name}” couldn’t be read as an image.`);
  }
  try {
    let blob: Blob | null = null;
    for (const [side, q] of [[1600, 0.82], [1600, 0.7], [1280, 0.66], [1080, 0.6], [900, 0.55]] as const) {
      blob = await encode(img, side, q);
      if (blob.size <= TARGET_BYTES) break;
    }
    const base = (file.name || 'screenshot').replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '-').slice(0, 60) || 'screenshot';
    return new File([blob!], `${base}.jpg`, { type: 'image/jpeg' });
  } finally {
    img.close();
  }
}
