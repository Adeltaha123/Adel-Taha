import type { Db, Statement } from './db.js';
import { workspaceFileStatements } from './files.js';

// Deleting an account (POST /api/auth/delete in app.ts). Everything that belongs only to the person goes: the account,
// its sessions, settings, devices, sign-in links, codes, its personal workspace with all its tasks and notes, and teams
// nobody else is in. A team other people are in is not taken away from them: it goes to the next person in charge
// (an admin first, then a member, then a viewer, longest-standing first), and the tasks the person made there stay
// with the team, editable by its members like tasks from before team roles. The anonymous AI usage log (token counts,
// no content) stays for the monthly cost totals.

/** Removes the account in one atomic batch. Returns the teams handed to someone else, to tell them. */
export async function deleteAccount(db: Db, userId: string) {
  const owned = await db.all<{ id: string; name: string; personal: number }>('SELECT id,name,personal FROM workspaces WHERE owner_id=?', userId);
  const statements: Statement[] = [], handedOver: { workspace: string; name: string; to: string }[] = [];
  for (const w of owned) {
    const next = w.personal ? undefined : await db.get<{ user_id: string }>(
      "SELECT user_id FROM members WHERE workspace_id=? AND user_id<>? ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, rowid LIMIT 1", w.id, userId);
    if (next) {
      handedOver.push({ workspace: w.id, name: w.name, to: next.user_id });
      statements.push(['UPDATE workspaces SET owner_id=? WHERE id=?', next.user_id, w.id], ["UPDATE members SET role='owner' WHERE workspace_id=? AND user_id=?", w.id, next.user_id]);
    } else {
      statements.push(...workspaceFileStatements(w.id), ['DELETE FROM records WHERE workspace_id=?', w.id], ['DELETE FROM invitations WHERE workspace_id=?', w.id], ['DELETE FROM members WHERE workspace_id=?', w.id], ['DELETE FROM workspaces WHERE id=?', w.id]);
    }
  }
  const email = (await db.get<{ email: string }>('SELECT email FROM users WHERE id=?', userId))?.email ?? '';
  statements.push(
    ['UPDATE records SET created_by=NULL WHERE created_by=?', userId],
    ['DELETE FROM members WHERE user_id=?', userId],
    ['DELETE FROM sessions WHERE user_id=?', userId],
    ['DELETE FROM preferences WHERE user_id=?', userId],
    ['DELETE FROM ai_usage WHERE user_id=?', userId],
    ['DELETE FROM push_subscriptions WHERE user_id=?', userId],
    ['DELETE FROM briefings_sent WHERE user_id=?', userId],
    ['DELETE FROM reviews_sent WHERE user_id=?', userId],
    ['DELETE FROM email_tokens WHERE user_id=?', userId],
    ['DELETE FROM oauth_identities WHERE user_id=?', userId],
    ['DELETE FROM oauth_flows WHERE user_id=? OR link_user=?', userId, userId],
    ['DELETE FROM login_failures WHERE email=?', email],
    ['DELETE FROM users WHERE id=?', userId],
  );
  await db.batch(statements);
  return handedOver;
}

/** Social accounts are stored with a random hash that no password matches ("pbkdf2$1$<hex>", without a salt field). */
export const hasPassword = (stored: string) => stored.split('$').length === 4 || stored.includes(':');
