// Account email links open the website (links.web.ts); the phone app has none to read.
export const takeResetToken = ():string|null => null;
export const takeVerifiedResult = ():'ok'|'failed'|null => null;
export const watchResetLinks = (_found:(token:string) => void) => () => {};
