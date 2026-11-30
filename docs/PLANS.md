# Plans and team roles

Plans, prices, limits, and role rules are defined once in `shared/plans.ts`. The API enforces them; the Account screen shows them.

## Plans

| Plan | Price | Includes |
|---|---|---|
| Free | 0 | Tasks, notes, habits, reminders, the app lock, and sync. 60 AI and voice requests per calendar month (UTC), changeable in the super admin panel. Super admins have no limit. |
| Personal | 149 EGP / month | Everything in Free with unlimited AI chat and voice transcription. |
| Team | 499 EGP / month | Personal, plus teams with roles and task assignment for up to 10 people in total, the owner included. The owner may split them into several teams (each team holds at most 10); someone in two of the owner's teams counts once. Every member of a team whose owner has an active Team plan has unlimited AI. |

An AI or voice request is taken from the allowance just before it is sent to OpenAI, in one step, so requests sent at the same moment cannot go past the limit together. It is given back when OpenAI never handled it (unreachable, busy, or a request the API rejected first). Once OpenAI may have done the work, it counts even if the answer cannot be used (cut off, unreadable, not understood, no speech found, or the 45-second limit ran out), because OpenAI charges for it. Requests made while AI was unlimited (a paid plan, a paid team, super admin) are counted for the admin's totals but never against the free allowance, so a plan that ends mid-month leaves the full free allowance. When a free account reaches its limit, the API answers `402` with `code: "ai_limit"` and the app explains how to upgrade.

Creating a team and inviting or joining people need an active Team plan for the team's owner. A join that would make the plan cover more than 10 people is refused with `code: "plan_seats"`; the invitation stays usable for when someone leaves. If the plan lapses, the team and its tasks keep working, but no one new can join and members lose the plan's unlimited AI. Teams created before plans existed keep working the same way; existing members are never removed by these limits.

## Activating a subscription

Payments are not connected yet. After someone pays, run on the PC that holds the database:

```sh
npm run plan                                  # list accounts and plans
npm run plan -- someone@mail.com personal 1   # Personal for 1 month
npm run plan -- someone@mail.com team 3       # Team for 3 months
npm run plan -- someone@mail.com free         # back to Free
```

A month is 30 days. Activating the same plan again extends the current period. Set `SUBSCRIBE_CONTACT` in `.env` (for example `WhatsApp 01xxxxxxxxx`) to tell people on the Account screen whom to contact; restart the server after changing it.

Connecting real payments later: phone apps must sell subscriptions through Apple and Google in-app purchases (RevenueCat can handle both); the website can use a card provider such as Paymob. Each provider's confirmation should call the same `setPlan` used by `npm run plan`.

## Team roles

| Role | Can do |
|---|---|
| Owner | Everything: the plan, all members and roles, all tasks. One per team; cannot leave or be removed. |
| Admin | Invite people as Member or Viewer, change and remove members and viewers, edit and assign any task. Only the owner makes or removes admins. |
| Member | Add tasks and notes, edit or delete what they created or what is assigned to them, and assign tasks only to themselves. |
| Viewer | See the team's tasks; cannot change anything. |

Every member except the owner can leave a team. A removed member's tasks stay with the team.

The server records who created each team record. Records from before roles existed have no creator, and any member may edit them. A change the role does not allow is returned in the sync response's `rejected` list; the app puts back the team's version and explains why, so the change is not retried forever. A viewer sees a notice at the top of the app.

## Super admin panel

Accounts marked as super admin (`users.is_admin`, currently mohamedtamer203@gmail.com) see **Super admin panel** on the Account screen:

- **Overview:** accounts, activity, plan counts, and this month's OpenAI requests, tokens, audio minutes and estimated cost.
- **Users:** search; each account's plan, promo code, AI usage and cost, join date and last activity. Set a plan and months, reset the month's AI count, set a new password (signs the account out everywhere), make or remove super admin, disable or enable. Passwords are one-way hashes and can only be replaced, never shown. A super admin cannot disable or demote themselves.
- **Promo codes:** a percentage off one plan or any plan, with an optional use limit and expiry. Users enter codes on the Account screen and see the discounted price; the admin sees the code next to the user when activating the plan.
- **Settings:** the free AI allowance, plan prices, who to contact to subscribe, and the OpenAI prices used to estimate cost.

Token counts and costs are recorded from each successful request since this was added; earlier requests only have monthly counts. Join dates and "last active" are recorded from now on as well. The same admin API accepts `ADMIN_TOKEN`, which `npm run plan` uses.
