import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import { File, Paths } from 'expo-file-system';

// Files on phones: photos from the library or the camera, any file from Files, opening an attachment through the
// share sheet, and saving or choosing a backup file. The browser version is files.web.ts.
export type Picked = { name:string; type:string; base64:string; size:number };
export type PickKind = 'photo'|'camera'|'file';
export const pickKinds:PickKind[] = ['photo', 'camera', 'file'];

const bytes = (base64:string) => Math.floor(base64.length * 3 / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
const safeName = (name:string) => name.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120) || 'file';

export async function pickAttachments(kind:PickKind):Promise<Picked[]> {
  if (kind === 'file') {
    const result = await DocumentPicker.getDocumentAsync({ multiple:true, copyToCacheDirectory:true });
    if (result.canceled) return [];
    const out:Picked[] = [];
    for (const asset of result.assets.slice(0, 10)) {
      const base64 = await new File(asset.uri).base64();
      out.push({ name:asset.name, type:asset.mimeType ?? 'application/octet-stream', base64, size:bytes(base64) });
    }
    return out;
  }
  // Photos are re-encoded as JPEG at a quality that keeps a phone photo around 300–600 KB.
  const options:ImagePicker.ImagePickerOptions = { mediaTypes:['images'], quality:0.6, base64:true, allowsMultipleSelection:kind === 'photo', selectionLimit:10, exif:false };
  if (kind === 'camera' && !(await ImagePicker.requestCameraPermissionsAsync()).granted) throw new Error('Camera permission was not given.');
  const result = kind === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled) return [];
  return result.assets.filter(a => a.base64).map((a, i) => ({ name:a.fileName ?? `photo-${Date.now()}-${i + 1}.jpg`, type:a.mimeType ?? 'image/jpeg', base64:a.base64!, size:bytes(a.base64!) }));
}
async function share(file:File, type:string) {
  if (!await Sharing.isAvailableAsync()) throw new Error('Sharing is not available on this device.');
  await Sharing.shareAsync(file.uri, { mimeType:type, dialogTitle:file.name });
}
/** Writes the file to the app's cache and opens the share sheet, where it can be viewed, saved or sent. */
export async function openFile(name:string, type:string, base64:string) {
  const file = new File(Paths.cache, safeName(name));
  if (file.exists) file.delete();
  file.create(); file.write(base64, { encoding:'base64' });
  await share(file, type);
}
export async function saveTextFile(name:string, text:string) {
  const file = new File(Paths.cache, safeName(name));
  if (file.exists) file.delete();
  file.create(); file.write(text);
  await share(file, 'application/json');
}
export async function pickTextFile():Promise<string|null> {
  const result = await DocumentPicker.getDocumentAsync({ type:['application/json', 'text/plain', '*/*'], copyToCacheDirectory:true });
  if (result.canceled || !result.assets[0]) return null;
  return new File(result.assets[0].uri).text();
}
