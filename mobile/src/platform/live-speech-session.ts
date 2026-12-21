// Shared by the phone (live-speech.ts) and browser (live-speech.web.ts) recognizers: one listening session that may
// span several recognizer runs. Browsers and phones end a run on their own after a pause in speech, so a run that
// ends while the person is still recording is restarted, and everything heard so far is kept.

/** One recognizer run. `result` gets the run's text so far; `end` comes once, after the run stops for any reason. */
export type Recognizer = {
  start(events:{ result(text:string, isFinal:boolean):void; error(code:string):void; end():void }):void;
  stop():void;
  abort():void;
};
export type LiveSpeech = {
  /** Stops listening and resolves with everything heard, normally within a fraction of a second. */
  stop():Promise<string>;
  /** Stops listening and discards the result. */
  abort():void;
};
// Silence and our own stop are part of normal use; anything else ends the session (permission, no network for the
// recognizer, unsupported language, the microphone taken by a call).
const HARMLESS = new Set(['no-speech', 'aborted', 'nomatch']);
const join = (...parts:string[]) => parts.map(p => p.trim()).filter(Boolean).join(' ');

/**
 * cumulative: each result carries the whole run's text (browsers). Otherwise each final result is one more piece
 * and interim results replace the piece being spoken (phones).
 * onEnd: called when the session ends without stop() — the code says why; stop() still returns what was heard.
 */
export function liveSession(recognizer:Recognizer, onText:(text:string) => void, onEnd:(code:string) => void, cumulative = false): LiveSpeech {
  let heard = '', finals = '', interim = '', stopping = false, done = false, fatal = '', emptyRuns = 0, quickRuns = 0, runHeard = false, runStarted = 0;
  let finish:((text:string) => void) | null = null;
  const text = () => join(heard, finals, interim);
  const giveUp = (code:string) => { complete(); setTimeout(() => onEnd(code), 0); };
  function complete() { if (done) return; done = true; heard = text(); finals = interim = ''; finish?.(heard); }
  function run() {
    finals = interim = ''; runHeard = false; runStarted = Date.now();
    try {
      recognizer.start({
        result(value, isFinal) {
          if (done) return;
          if (cumulative) interim = value;
          else if (isFinal) { finals = join(finals, value); interim = ''; }
          else interim = value;
          if (value.trim()) runHeard = true;
          onText(text());
        },
        error(code) { if (!HARMLESS.has(code)) fatal = code; },
        end() {
          if (done) return;
          heard = text(); finals = interim = '';
          if (stopping) return complete();
          if (fatal) return giveUp(fatal);
          // A recognizer that keeps ending at once without hearing anything is broken, not hearing silence: say so,
          // so the caller records instead. Runs that waited for speech and heard none are silence.
          const quick = Date.now() - runStarted < 1500;
          emptyRuns = runHeard ? 0 : emptyRuns + 1;
          quickRuns = runHeard || !quick ? 0 : quickRuns + 1;
          if (quickRuns >= 3 && !text()) return giveUp('failed');
          if (emptyRuns >= 5) return giveUp('no-speech');
          run();
        },
      });
    } catch { giveUp('failed'); }
  }
  run();
  return {
    stop() {
      if (done) return Promise.resolve(heard);
      stopping = true;
      return new Promise(resolve => {
        finish = resolve;
        try { recognizer.stop(); } catch { complete(); }
        // The final words normally arrive within a few hundred milliseconds; never wait longer than this.
        setTimeout(() => { if (!done) { complete(); try { recognizer.abort(); } catch {} } }, 1500);
      });
    },
    abort() { stopping = true; done = true; try { recognizer.abort(); } catch {} },
  };
}
