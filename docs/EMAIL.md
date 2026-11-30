# Getting back into an account: recovery codes and emails

## Recovery codes (always on)

Every new account gets a one-time recovery code such as `K7QM-2XRP-9TDA` (12 characters without look-alikes such as 0/O or 1/I/L), shown once in a "Save your recovery code" window. "Forgot password?" on the sign-in screen asks for the email, the code and a new password: that signs the person in, ends every other session, lifts a wrong-password lock, and shows a new code (each code works once). Case, spaces and dashes do not matter when typing it. Codes are stored only as a keyed hash (with `PASSWORD_PEPPER`), and wrong codes count toward the same 10-attempt lock as wrong passwords; an unknown email and a wrong code get the same answer. Account → Recovery code makes a new one (the old one stops working), and accounts made before codes existed see a reminder to make one. Someone with no code can sign in with Google/Apple if they used it, or the admin sets a new password from the Admin panel.

# Account emails: verification and "forgot password" by email (off until an email service is connected)

`server/recovery.ts` sends two emails, in the person's language (`server/email.ts` builds and sends them):

- **Confirm your email**: sent after registering, and again from the reminder ("Send again", at most 3 an hour). The link works for 48 hours. Accounts made with Google, Apple or Meta count as confirmed, since those check the email.
- **Reset your password**: from "Forgot password?" on the sign-in screen (at most 3 an hour per account). The link opens the website at `/#reset=…`, works once for one hour, and choosing a new password signs the person in, ends every other session, lifts a wrong-password lock, and confirms the email. The answer on the sign-in screen is the same whether or not the email has an account.

Unconfirmed accounts can do everything; a reminder with "Send again" stays at the top until the email is confirmed. Confirming matters because the real owner of an email can always take the account back: with "Forgot password?", or by signing in with Google/Apple, which takes over an unconfirmed account with that email (its password and sessions end). A confirmed account is never taken over; there the owner signs in with the password and links the provider from Account.

## Setting up Brevo (no domain needed)

1. Create a free account at brevo.com (300 emails a day).
2. Senders, domains & dedicated IPs → Senders → Add a sender: your name ("My PA") and an address you own (for example your Gmail). Brevo emails it a confirmation link; open it.
3. SMTP & API → API keys → Generate a new API key.
4. Put both in the root `.env`: `BREVO_API_KEY=…` and `EMAIL_FROM=the address from step 2`, and tell Claude, or run `npx wrangler secret put BREVO_API_KEY` and set `EMAIL_FROM` in `wrangler.toml` `[vars]`, then `npm run deploy`.

Until then the API reports email as off (`GET /api/auth/recovery`), and the app hides "Email me a link instead" and the confirm-your-email reminder. "Forgot password?" still works with the recovery code, and the admin can still set a new password from the Admin panel.

Emails sent from a Gmail address through a service can land in spam, because Gmail did not send them. Ask people to check spam, or later move to your own domain (Brevo or Resend, with the DNS records they give you) for reliable delivery.

For tests and local development, `EMAIL_OUTBOX=path` writes the emails to that file as JSON lines instead of sending them; the browser tests read the links from it.
