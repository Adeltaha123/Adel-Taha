// Sends account emails (verification and password reset) through Brevo's transactional email API. Brevo can send
// from one verified address (EMAIL_FROM) without owning a domain. Without BREVO_API_KEY the API keeps these features
// off, except that EMAIL_OUTBOX (a file path, Node only, for tests and local development) collects the emails there.

export type Email = { to:string; subject:string; text:string; html:string };
export interface EmailOptions { apiKey?:string; from?:string; fromName?:string; appUrl?:string; fetch?:typeof fetch; outbox?:(email:Email) => void | Promise<void> }
export type Mailer = { enabled:boolean; appUrl:string; send(email:Email):Promise<void> };

export function mailer(options:EmailOptions = {}):Mailer {
  const apiKey = options.apiKey ?? process.env.BREVO_API_KEY, from = options.from ?? process.env.EMAIL_FROM;
  const appUrl = (options.appUrl ?? process.env.APP_URL ?? 'https://mypa-api.mohamed-tamer.workers.dev').replace(/\/$/, '');
  const outbox = options.outbox ?? outboxFile(process.env.EMAIL_OUTBOX);
  if (outbox) return { enabled:true, appUrl, send:async email => { await outbox(email); } };
  if (!apiKey || !from) return { enabled:false, appUrl, send:async () => { throw new Error('Email is not set up.'); } };
  const transport = options.fetch ?? fetch;
  return { enabled:true, appUrl, async send(email) {
    const response = await transport('https://api.brevo.com/v3/smtp/email', { method:'POST', signal:AbortSignal.timeout(15_000),
      headers:{ 'api-key':apiKey, 'Content-Type':'application/json', Accept:'application/json' },
      body:JSON.stringify({ sender:{ email:from, name:options.fromName ?? process.env.EMAIL_FROM_NAME ?? 'My PA' }, to:[{ email:email.to }], subject:email.subject, textContent:email.text, htmlContent:email.html }) });
    if (!response.ok) throw new Error(`Brevo answered ${response.status}`);
  } };
}
/** EMAIL_OUTBOX: emails appended to a file as JSON lines instead of sent (Node only). */
function outboxFile(path:string|undefined) {
  if (!path || typeof process === 'undefined' || !process.versions?.node) return undefined;
  return async (email:Email) => { const { appendFile } = await import('node:fs/promises'); await appendFile(path, `${JSON.stringify(email)}\n`); };
}

const escape = (s:string) => s.replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]!);
/** One short email with a button: Arabic right to left, English left to right. */
export function accountEmail(to:string, language:'en'|'ar', subject:string, lines:string[], button:string, link:string, footer:string):Email {
  const rtl = language === 'ar';
  const html = `<!doctype html><html lang="${language}" dir="${rtl ? 'rtl' : 'ltr'}"><body style="margin:0;background:#F3F5F2;font-family:system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;color:#14201C">
<div style="max-width:480px;margin:0 auto;padding:32px 20px;text-align:${rtl ? 'right' : 'left'}">
<div style="font-weight:800;font-size:20px;color:#126B5A;margin-bottom:20px">My PA</div>
${lines.map(l => `<p style="font-size:16px;line-height:1.6;margin:0 0 14px">${escape(l)}</p>`).join('')}
<p style="margin:24px 0"><a href="${escape(link)}" style="display:inline-block;background:#126B5A;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:12px">${escape(button)}</a></p>
<p style="font-size:13px;color:#5B6B66;line-height:1.6;margin:0">${escape(footer)}</p>
<p style="font-size:12px;color:#8A9792;word-break:break-all;margin-top:16px">${escape(link)}</p></div></body></html>`;
  return { to, subject, text:`${lines.join('\n\n')}\n\n${button}: ${link}\n\n${footer}`, html };
}
