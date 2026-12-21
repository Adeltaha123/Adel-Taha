import { liveSession, type LiveSpeech, type Recognizer } from './live-speech-session';
export type { LiveSpeech } from './live-speech-session';

// Live speech-to-text with the browser's own recognizer (Chrome, Edge, Safari): words arrive while the person
// speaks, so the text is ready the moment they stop. Firefox has none, so it records and uploads instead.
type BrowserResult = { isFinal:boolean; 0:{ transcript:string } };
interface BrowserRecognition {
  lang:string; continuous:boolean; interimResults:boolean;
  onresult:((event:{ resultIndex:number; results:ArrayLike<BrowserResult> }) => void) | null;
  onerror:((event:{ error:string }) => void) | null;
  onend:(() => void) | null;
  start():void; stop():void; abort():void;
}
type Constructor = new () => BrowserRecognition;
const browser = () => (window as unknown as { SpeechRecognition?:Constructor; webkitSpeechRecognition?:Constructor });
let disabled = false;
// Phone and tablet browsers record and send the audio instead. Their recognizers are not dependable: iPhone Safari
// refuses to listen again after a pause without a new tap, and not at all in the home-screen app; Chrome on Android
// stops and restarts by itself; and when one gives up it can keep the microphone, so recording cannot start either.
// Recording, then transcription on the server, works on all of them.
const phone = () => typeof navigator !== 'undefined' && (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
/** Whether live recognition can be tried in this browser. */
export function canListenLive() { return !disabled && typeof window !== 'undefined' && !phone() && !!(browser().SpeechRecognition ?? browser().webkitSpeechRecognition); }
/** After a failure that is not about permission (Brave, for example, has the API but always fails), record instead. */
export function stopTryingLive() { disabled = true; }

export async function startLiveSpeech(language:'en'|'ar', onText:(text:string) => void, onEnd:(error:string) => void): Promise<LiveSpeech> {
  const Recognition = browser().SpeechRecognition ?? browser().webkitSpeechRecognition;
  if (!Recognition) throw Object.assign(new Error('unavailable'), { code:'unavailable' });
  let current: BrowserRecognition | null = null;
  const recognizer: Recognizer = {
    start(events) {
      const recognition = current = new Recognition();
      recognition.lang = language === 'ar' ? 'ar-EG' : 'en-US';
      recognition.continuous = true; recognition.interimResults = true;
      // The browser lists every result of this run; a run's text is all of them joined. Chrome on Android repeats
      // the earlier words in later results, so a result that extends (or repeats) the previous one replaces it.
      recognition.onresult = event => {
        const results = Array.from(event.results), parts:string[] = [];
        for (const r of results) {
          const text = r[0].transcript.trim(), last = parts[parts.length - 1];
          if (!text) continue;
          if (last !== undefined && text.startsWith(last)) parts[parts.length - 1] = text;
          else if (last === undefined || !last.endsWith(text)) parts.push(text);
        }
        events.result(parts.join(' '), results.every(r => r.isFinal));
      };
      recognition.onerror = event => events.error(event.error);
      recognition.onend = () => events.end();
      recognition.start();
    },
    stop: () => current?.stop(),
    abort: () => current?.abort(),
  };
  return liveSession(recognizer, onText, onEnd, true);
}
