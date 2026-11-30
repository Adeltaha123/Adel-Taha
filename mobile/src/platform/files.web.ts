// Files in the browser: choosing photos and files to attach (photos are shrunk first), opening an attachment, and
// saving or choosing a backup file. The phone version is files.ts.
export type Picked = { name:string; type:string; base64:string; size:number };
export type PickKind = 'photo'|'camera'|'file';
/** Separate photo, camera and file buttons only on phones; the browser's one file chooser covers all three. */
export const pickKinds:PickKind[] = ['file'];

function choose(accept:string, multiple:boolean):Promise<File[]> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = accept; input.multiple = multiple; input.style.display = 'none';
    input.addEventListener('change', () => { resolve(Array.from(input.files ?? [])); input.remove(); });
    input.addEventListener('cancel', () => { resolve([]); input.remove(); });
    document.body.appendChild(input); input.click();
  });
}
const toBase64 = (blob:Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
  reader.onerror = () => reject(reader.error ?? new Error('Could not read the file.'));
  reader.readAsDataURL(blob);
});
/** Photos over 1 MB become JPEGs at most 1600 pixels across (a phone photo goes from about 4 MB to about 300 KB). */
async function shrink(file:File):Promise<Blob> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type) || file.size <= 1024 * 1024) return file;
  try {
    const bitmap = await createImageBitmap(file), scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas'); canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob|null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    return blob && blob.size < file.size ? blob : file;
  } catch { return file; } // A format the browser cannot draw is sent as it is.
}
export async function pickAttachments(_kind:PickKind):Promise<Picked[]> {
  const files = await choose('*/*', true), out:Picked[] = [];
  for (const file of files.slice(0, 10)) {
    const blob = await shrink(file), renamed = blob !== file;
    out.push({ name:renamed ? file.name.replace(/\.\w+$/, '') + '.jpg' : file.name, type:renamed ? 'image/jpeg' : file.type || 'application/octet-stream', base64:await toBase64(blob), size:blob.size });
  }
  return out;
}
const blobOf = (base64:string, type:string) => { const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0)); return new Blob([bytes], { type }); };
function download(blob:Blob, name:string) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
/** Photos and PDFs open in a new tab; other files download. */
export async function openFile(name:string, type:string, base64:string) {
  const blob = blobOf(base64, type);
  if (/^image\/|^application\/pdf$/.test(type)) {
    const url = URL.createObjectURL(blob), opened = window.open(url, '_blank', 'noopener');
    if (!opened) download(blob, name);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } else download(blob, name);
}
export async function saveTextFile(name:string, text:string) { download(new Blob([text], { type:'application/json' }), name); }
export async function pickTextFile():Promise<string|null> {
  const [file] = await choose('application/json,.json', false);
  return file ? file.text() : null;
}
