import AsyncStorage from '@react-native-async-storage/async-storage';

/** Saves the app's data under `key`. `produce` gets what another writer stored meanwhile, to merge it in; on a phone
 * the app is the only writer, so it always gets null. The website version (saved-store.web.ts) has tabs to share with. */
export function writeSaved(key:string, produce:(stored:string|null) => string):Promise<void> {
  return AsyncStorage.setItem(key, produce(null));
}
