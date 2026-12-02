/** The picked image cropped to a centered square and scaled to 256×256: WebP where the browser can encode it, else PNG. */
export async function squareImage(file: File, px = 256): Promise<Blob> {
  const src = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = px;
    const g = canvas.getContext('2d');
    if (!side || !g) throw new Error('Unreadable image');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, px, px);
    const encode = (type: string, quality?: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    // Browsers that cannot encode WebP hand back a PNG instead.
    const webp = await encode('image/webp', 0.9);
    const out = webp?.type === 'image/webp' ? webp : await encode('image/png');
    if (!out) throw new Error('Could not encode the image');
    return out;
  } finally {
    URL.revokeObjectURL(src);
  }
}
