// 图片与附件：存在 Supabase Storage 的私有桶里，谁能读由数据库策略决定（跟随帖子可见范围）
import { esc } from './render.js';

export const MAX_FILES = 9;
export const MAX_SIZE = 20 * 1024 * 1024;
const BUCKET = 'files';
const IMG = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/;     // svg 不当图片直接显示，只能下载

let sb;
const cache = new Map();                                   // path → { url, exp }
export function initFiles(client) {
  sb = client;
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; hydrate(); });
  }).observe(document.body, { childList: true, subtree: true });
}
export const clearFileCache = () => cache.clear();

export const sizeText = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
export const isImage = f => IMG.test(f.type || '');

export function filesHtml(files) {
  if (!Array.isArray(files) || !files.length) return '';
  const imgs = files.filter(isImage), others = files.filter(f => !isImage(f));
  const dl = f => `data-act="download" data-path="${esc(f.path)}" data-name="${esc(f.name)}"`;
  return (imgs.length ? `<div class="gallery ${imgs.length === 1 ? 'one' : ''}">${imgs.map(f =>
    `<figure><img data-img="${esc(f.path)}" alt="${esc(f.name)}" data-act="zoom" data-name="${esc(f.name)}" data-path="${esc(f.path)}">
     <button class="btn sm" ${dl(f)} title="下载 ${esc(f.name)}">⬇</button></figure>`).join('')}</div>` : '')
    + others.map(f => `<div class="file-row"><span class="file-ico">📎</span><span class="grow"><b>${esc(f.name)}</b><small>${sizeText(+f.size || 0)}</small></span>
      <button class="btn sm" ${dl(f)}>下载</button></div>`).join('');
}

// 页面（或自定义内容的隔离框）里出现新的图片占位时，批量换取临时访问链接
export async function hydrate(root = document) {
  const nodes = [...root.querySelectorAll('img[data-img]:not([data-done])')];
  if (!nodes.length) return;
  nodes.forEach(n => { n.dataset.done = '1'; });
  const need = [...new Set(nodes.map(n => n.dataset.img))].filter(p => !(cache.get(p)?.exp > Date.now()));
  if (need.length) {
    const { data } = await sb.storage.from(BUCKET).createSignedUrls(need, 3600);
    (data || []).forEach(d => { if (d.signedUrl) cache.set(d.path, { url: d.signedUrl, exp: Date.now() + 3000e3 }); });
  }
  nodes.forEach(n => {
    const hit = cache.get(n.dataset.img);
    if (hit) n.src = hit.url; else n.alt = '图片无法读取：' + n.alt;
  });
}

export async function downloadFile(path, name) {
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, 60, { download: name });
  if (error) throw new Error('下载失败：' + error.message);
  const a = document.createElement('a'); a.href = data.signedUrl; a.rel = 'noopener'; document.body.append(a); a.click(); a.remove();
}

// 照片默认压缩到长边 2000px：省空间，同时去掉拍摄地点等隐藏信息
export async function prepare(file, keepOriginal) {
  if (keepOriginal || !/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  if (file.type !== 'image/jpeg' && file.size < 500 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/webp', .86));
    if (!blob || (file.type !== 'image/jpeg' && blob.size >= file.size)) return file;
    const ext = blob.type.split('/')[1];
    return new File([blob], file.name.replace(/\.\w+$/, '') + '.' + ext, { type: blob.type });
  } catch { return file; }
}

export async function uploadFile(uid, postId, file) {
  const ext = (file.name.match(/\.([A-Za-z0-9]{1,8})$/) || [])[1];
  const path = `${uid}/${postId}/${crypto.randomUUID()}${ext ? '.' + ext.toLowerCase() : ''}`;
  const { error } = await sb.storage.from(BUCKET).upload(path, file, { contentType: file.type || 'application/octet-stream' });
  if (error) throw new Error(/bucket not found/i.test(error.message) ? '还没有建立文件存储，请在 Supabase 运行最新版 schema.sql' : `「${file.name}」上传失败：${error.message}`);
  return { path, name: file.name, size: file.size, type: file.type || '' };
}

export async function removeFiles(paths) {
  if (paths.length) await sb.storage.from(BUCKET).remove(paths);
}
// 帖子删掉后清理它的文件夹
export async function removePostFiles(authorId, postId) {
  try {
    const { data } = await sb.storage.from(BUCKET).list(`${authorId}/${postId}`);
    await removeFiles((data || []).map(f => `${authorId}/${postId}/${f.name}`));
  } catch (e) { console.warn('清理附件失败', e); }
}
export async function removeUserFiles(userId) {
  try {
    const { data } = await sb.storage.from(BUCKET).list(userId, { limit: 1000 });
    for (const dir of data || []) await removePostFiles(userId, dir.name);
  } catch (e) { console.warn('清理附件失败', e); }
}
