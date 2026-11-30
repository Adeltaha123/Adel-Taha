# My PA assistant

The Expo app has five tabs: Today, Tasks, Assistant, Library, and Account. Library contains notes, habits, and offline commands.

## Server setup

Set `OPENAI_API_KEY` in the repository root `.env`, then rebuild/restart the API. Never put it in `mobile/.env`, an Expo public variable, or source control. Revoke any key previously posted in chat and use a replacement. Sign in through Account before opening Assistant.

The default conversational model is `gpt-6-luna`; recorded speech uses `gpt-transcribe`. Override with server-only `OPENAI_MODEL` and `OPENAI_TRANSCRIBE_MODEL` if your account requires another compatible model. Chat requires Responses API structured JSON output support. See the [model documentation](https://developers.openai.com/api/docs/models/gpt-6-luna) and [speech-to-text guide](https://developers.openai.com/api/docs/guides/speech-to-text). Model access, billing and a working key must be verified against your account; mocked tests do not establish them.

## Behavior and privacy

- Sending a message shares its text, recent conversation, and up to 50 tasks from the selected workspace with OpenAI. Notes and saved audio are not included in chat context. Responses use `store: false`; this does not override the provider's applicable data-retention policies.
- Task and note changes are proposals. Apply each suggestion explicitly; Undo uses the existing local undo mechanism. Completion rejects missing, completed, or renamed tasks. Actions do not directly modify the backend database.
- Voice listens only after a tap and microphone permission, for up to 120 seconds of speech. Where the phone or browser can recognize speech itself, the words appear live while you speak and are ready the moment you tap Stop: there is no upload and no transcription wait, and it uses no AI allowance. The speech is then handled by that recognizer (Apple's on iPhone, Google's on Android and in Chrome, Apple's in Safari), not by OpenAI; the app asks it for Egyptian Arabic or US English, following the app language. Mixed Arabic/English and Franco-Arabic are recognized less well than by OpenAI.
- Live recognition needs a development or store build on phones (Expo Go cannot load it) and Chrome, Edge or Safari on the web. Everywhere else, or if live recognition fails (no connection for the recognizer, or a browser such as Brave that offers it but never works), the app records instead and tap Stop uploads the recording to OpenAI (`gpt-transcribe`). Recordings are limited to 6 MB and temporary native files are removed after transcription. Review/edit the text before sending.
- Read aloud uses the device's speech engine. This is not a live OpenAI voice call. Switching away stops recording and speech. The latest 100 conversation messages, including sent transcripts, are saved in the current workspace and synchronized to SQLite. In team workspaces these records are shared with workspace members. Restored messages do not restore executable proposals; ask again to obtain a fresh proposal. Raw microphone audio remains temporary and is not uploaded to the app database.
- Offline tasks, notes, habits, and command parsing remain usable without AI. Chat and transcription require connectivity. Authentication, request validation, size limits, timeouts, and rate limits protect the API; provider failures never return credentials.

## Testing

Run `npm run check`, `npm run expo:check`, and `npm run test:expo`. The assistant API tests inject a mocked OpenAI transport. Browser tests use a simulated microphone and mocked AI responses to check transcript review, explicit application, undo, and retry behavior; live voice is tested with a scripted browser recognizer (words appearing, pause/continue, no upload) and with one that always fails (falls back to recording). Real recognition quality in Arabic must be checked by speaking to a real browser and phone. Physical iOS/Android microphone permissions, interruptions, speech playback, and live model quality still require device/account testing.
