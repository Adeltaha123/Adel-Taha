/** verified: whether the account's owner has proved the email is theirs; hasRecovery: whether it has a recovery code
 * for "forgot password" (both sent with the signed-in user). */
export interface User { id: string; email: string; name: string; verified?: boolean; hasRecovery?: boolean }
export interface Workspace { id: string; name: string; ownerId: string; personal: boolean }
export interface Member extends User { role: import('./plans.js').Role }
export interface CloudRecord { id: string; version: number; deleted: boolean; data: Record<string, unknown> | null }
export interface Mutation { id: string; expectedVersion: number; data: Record<string, unknown> | null }
/** `invalid`: records the server could not accept (too large, malformed, assignee left the team). They were not
 * saved; the app keeps its own copy and resends it once edited. Older servers omit it and fail the request instead. */
export interface SyncResult { records: CloudRecord[]; conflicts: string[]; rejected?: string[]; invalid?: { id: string; error: string }[] }
