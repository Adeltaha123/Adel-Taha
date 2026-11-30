// Links from account emails open the website: "/#reset=<token>" to choose a new password, and "/?verified=1|0" after
// confirming an email. Each is read once at start and removed from the address bar (and history).
function clean(keep:(url:URL) => void) { const url = new URL(window.location.href); keep(url); window.history.replaceState(null, '', url.pathname + url.search + url.hash); }
export function takeResetToken():string|null {
  const match = /^#reset=([A-Za-z0-9_-]{43})$/.exec(window.location.hash);
  if (!match) return null;
  clean(url => { url.hash = ''; });
  return match[1]!;
}
/** A reset link opened in a tab already showing My PA changes only the #fragment, without reloading: catch that too. */
export function watchResetLinks(found:(token:string) => void) {
  const check = () => { const token = takeResetToken(); if (token) found(token); };
  window.addEventListener('hashchange', check);
  return () => window.removeEventListener('hashchange', check);
}
export function takeVerifiedResult():'ok'|'failed'|null {
  const value = new URLSearchParams(window.location.search).get('verified');
  if (value === null) return null;
  clean(url => { url.searchParams.delete('verified'); });
  return value === '1' ? 'ok' : 'failed';
}
