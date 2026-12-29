/* 画像の縮小・保存と、本文中での表示 */
import { getImage, newId, putImage } from './storage.js';

const MAX_SIDE = 1600;
const urls = new Map(); // 画像の id → 表示用 URL

function hasTransparency(context, width, height) {
  const { data } = context.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
  return false;
}

/* 長辺を 1600px までに縮めて保存し、本文に入れる値を返す */
export async function storeImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  // 透明部分のある画像だけ PNG、それ以外は軽い JPEG（どちらも Word に入れられる形式）
  const keepPng = file.type !== 'image/jpeg' && hasTransparency(context, width, height);
  const blob = await new Promise((resolve) => {
    canvas.toBlob(resolve, keepPng ? 'image/png' : 'image/jpeg', 0.88);
  });
  if (!blob) throw new Error('画像を変換できませんでした');

  const id = newId();
  await putImage({ id, blob, width, height, createdAt: Date.now() });
  urls.set(id, URL.createObjectURL(blob));
  return { id, width, height };
}

async function show(node, id) {
  try {
    if (!urls.has(id)) {
      const image = await getImage(id);
      if (!image) throw new Error('not found');
      if (!urls.has(id)) urls.set(id, URL.createObjectURL(image.blob));
    }
    node.src = urls.get(id);
  } catch {
    node.alt = '画像を読み込めませんでした';
  }
}

const BlockEmbed = Quill.import('blots/block/embed');
class Photo extends BlockEmbed {
  static blotName = 'image';
  static tagName = 'IMG';

  static create(value) {
    const node = super.create();
    node.dataset.id = value.id;
    node.width = value.width;
    node.height = value.height;
    node.alt = '';
    node.draggable = false;
    show(node, value.id);
    return node;
  }

  // よそのページから貼り付けた画像は id がないので取り込まない
  static value(node) {
    const { id } = node.dataset;
    if (!id) return undefined;
    return { id, width: Number(node.getAttribute('width')), height: Number(node.getAttribute('height')) };
  }
}
Quill.register({ 'formats/image': Photo }, true);
