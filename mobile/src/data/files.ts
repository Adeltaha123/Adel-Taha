import type { Attachment } from '../../../shared/domain';
import type { Picked } from '../platform/files';
import { api } from './store';

// Attachments on the server (server/files.ts): sent and read back as base64 pieces. A file once read is kept in
// memory for this session, so scrolling past a photo again does not download it again.
const MAX_FILE = 5 * 1024 * 1024;
const cache = new Map<string, Promise<string>>();

export async function uploadFile(workspace:string, file:Picked, ar:boolean):Promise<Attachment> {
  if (file.size > MAX_FILE) throw new Error(ar ? `«${file.name}» أكبر من ٥ ميجا. اختار ملف أصغر.` : `“${file.name}” is larger than 5 MB. Choose a smaller file.`);
  const start = await api<{ id:string; chunks:number; chunkSize:number }>(`/workspaces/${workspace}/files`, { name:file.name.slice(0, 200), type:/^[\w.+-]+\/[\w.+-]+$/.test(file.type) ? file.type : '', size:file.size });
  for (let n = 0; n < start.chunks; n++) await api(`/workspaces/${workspace}/files/${start.id}/chunks/${n}`, { data:file.base64.slice(n * start.chunkSize, (n + 1) * start.chunkSize) }, 60_000);
  cache.set(`${workspace}/${start.id}`, Promise.resolve(file.base64));
  return { id:start.id, name:file.name.slice(0, 200), type:file.type || 'application/octet-stream', size:file.size };
}
/** The file's contents as base64. */
export function fileData(workspace:string, file:Attachment):Promise<string> {
  const key = `${workspace}/${file.id}`;
  let found = cache.get(key);
  if (!found) {
    found = (async () => {
      const meta = await api<{ chunks:number }>(`/workspaces/${workspace}/files/${file.id}`);
      const parts:string[] = [];
      for (let n = 0; n < meta.chunks; n++) parts.push((await api<{ data:string }>(`/workspaces/${workspace}/files/${file.id}/chunks/${n}`, undefined, 60_000)).data);
      return parts.join('');
    })();
    cache.set(key, found);
    found.catch(() => cache.delete(key)); // A failed download is tried again next time.
  }
  return found;
}
/** Removes the file from the server; it is gone from the task or note already. Best effort: offline, it stays. */
export function deleteFile(workspace:string, id:string) {
  cache.delete(`${workspace}/${id}`);
  void api(`/workspaces/${workspace}/files/${id}/delete`, {}).catch(() => {});
}
export const isImage = (file:Attachment) => /^image\/(jpeg|png|gif|webp)$/.test(file.type);
export const sizeLabel = (bytes:number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
