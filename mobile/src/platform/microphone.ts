import { AudioModule } from 'expo-audio';

/** Phones: asks for the microphone before recording; false when it is refused. The browser version is microphone.web.ts. */
export async function microphoneAllowed() {
  return (await AudioModule.requestRecordingPermissionsAsync()).granted;
}
