/** Browsers: nothing to ask first. Opening the recorder asks for the microphone itself, and its error says exactly why
 * it failed (refused, missing, or in use by another app). Asking separately first turned every one of those into
 * "allow microphone access", even when access was allowed and the microphone was only busy. */
export async function microphoneAllowed() { return true; }
