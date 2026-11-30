# Attachments, comments, board, calendar, backups and the weekly review

## Attachments (photos and files)

Tasks (in the task editor) and notes (on each note in Library → Notes) can have up to 20 photos or files each. They need an account, because the files are kept in the account's workspace on the server, where every member of a team can open them; viewers cannot add or remove them.

- **Sending:** the app encodes a file as base64 and sends it in pieces of 512 KB (`mobile/src/data/files.ts`), which the API stores in the D1 database (`server/files.ts`, tables `files` and `file_chunks`). Doing the encoding on the device keeps every request inside the Worker's free-plan CPU and body limits.
- **Limits:** 5 MB per file and 25 MB per workspace. Change the workspace limit with `FILES_QUOTA_MB` in `wrangler.toml` `[vars]`. Photos are shrunk before sending: on the website, those over 1 MB become 1600-pixel JPEGs; on phones, the photo picker saves at 60% quality. A phone photo ends up around 300–600 KB.
- **Room:** Cloudflare's free D1 database holds 500 MB in all, which is about 20 full workspaces. Watch it in the Cloudflare dashboard (D1 → mypa → Metrics). For more room, enable R2 in the Cloudflare dashboard: it is free up to 10 GB but asks for a payment card. Then the `file_chunks` reads and writes in `server/files.ts` move to an R2 bucket; the app needs no change.
- **Removing:** removing an attachment (with a confirmation) deletes it from the server when the task is saved. Deleting a task or note deletes its files too. Uploads left unfinished for a day are cleared, and deleting an account deletes the files of every workspace deleted with it.
- **On phones:** "Add photo" (library), "Take photo" (camera) and "Add file" (Files). Opening an attachment goes through the share sheet. The website has a single "Attach file or photo"; photos and PDFs open in a new tab and other files download.

## Comments

Each comment is its own synced record (`kind: 'comment'`, with `taskId`), so people commenting on the same task at the same moment never cause a conflict. The API accepts a comment only in the name of whoever sends it. A new comment notifies the task's assignee and its creator by push, never the commenter. People can delete their own comments; a team's owner and admins can delete anyone's. Deleting a task deletes its comments in the same change, so one Undo brings both back.

## Board and calendar

On the Tasks screen, next to Matrix and List:

- **Board:** To do, Doing and Done columns, with buttons on each card (Start, Done, Back to To do, Reopen). Doing is the task's `status`. Moving a repeating task to Done adds its next one, as completing it does. A team role that does not allow a change undoes it, as for any edit. The cards show the assignee, the number of comments (💬) and attachments (📎).
- **Calendar:** a month grid (weeks start on Sunday in Arabic and Monday in English) or a week list. The chosen day's tasks appear below, with "+ Add task" for that day. Repeating tasks also show, faded, on their coming dates (`shared/calendar.ts`), drawn from the latest open task of each series.

## Backups

Account → Backup → "Download backup" saves the workspace on screen as `my-pa-backup-YYYY-MM-DD.json`. That workspace is the device's own data when signed out. The file holds the tasks, notes, habits, voice notes' text, assistant chats and comments; attachments stay in the account. "Restore from backup" adds what is missing and replaces an item only with a newer copy, never deleting anything (`shared/backup.ts`). Device security settings (PIN, phone unlock) are never in the file.

## Weekly review

Every Sunday, at the morning briefing time, people with push on get a weekly review written by the AI: what got done last week, what slipped (with one suggestion), what the coming week holds, and which task to start with. If the AI is unavailable or the free allowance is used up, they get the fixed summary from `shared/review.ts`. It is one AI request a week from the person's allowance. Today has a "Your week" card, open on Sundays. Turn it on or off in Account → Morning briefing → weekly review.
