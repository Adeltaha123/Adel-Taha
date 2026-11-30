import { requireOptionalNativeModule } from 'expo';
import { liveSession, type LiveSpeech, type Recognizer } from './live-speech-session';
export type { LiveSpeech } from './live-speech-session';

// Live speech-to-text with the phone's own recognizer (Apple Speech on iOS, Google on Android): words arrive while
// the person speaks, so the text is ready the moment they stop. It needs a development or store build; Expo Go has
// no such native module, so there canListenLive() is false and the app records and uploads instead.
type Library = typeof import('expo-speech-recognition');
let disabled = false;
/** Whether live recognition can be tried on this device. */
export function canListenLive() { return !disabled && !!requireOptionalNativeModule('ExpoSpeechRecognition'); }
/** After a failure that is not about permission, stop trying for this session and record instead. */
export function stopTryingLive() { disabled = true; }

export async function startLiveSpeech(language:'en'|'ar', onText:(text:string) => void, onEnd:(error:string) => void): Promise<LiveSpeech> {
  // Imported only here: the library throws on import when its native module is missing.
  const { ExpoSpeechRecognitionModule:native } = await import('expo-speech-recognition') as Library;
  const permission = await native.requestPermissionsAsync();
  if (!permission.granted) throw Object.assign(new Error('not-allowed'), { code:'not-allowed' });
  if (!native.isRecognitionAvailable()) throw Object.assign(new Error('unavailable'), { code:'unavailable' });
  // The native module has one event stream for all runs: each run's listeners are removed when it ends, is aborted,
  // or fails to start, so a late event from an earlier run (a quick pause and continue) never reaches the next one.
  let subscriptions: { remove():void }[] = [];
  const unsubscribe = () => { subscriptions.forEach(s => s.remove()); subscriptions = []; };
  const recognizer: Recognizer = {
    start(events) {
      unsubscribe();
      subscriptions = [
        native.addListener('result', event => events.result(event.results[0]?.transcript ?? '', event.isFinal)),
        native.addListener('error', event => events.error(event.error)),
        native.addListener('end', () => { unsubscribe(); events.end(); }),
      ];
      try { native.start({ lang:language === 'ar' ? 'ar-EG' : 'en-US', interimResults:true, continuous:true, addsPunctuation:true }); }
      catch (error) { unsubscribe(); throw error; }
    },
    stop: () => native.stop(),
    abort: () => { unsubscribe(); native.abort(); },
  };
  return liveSession(recognizer, onText, onEnd);
}
