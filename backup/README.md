# Daily backup to Google Drive

Every morning at about 5 AM (India time), a small script in the shop's Google account downloads all the shop data from Supabase and saves it to Google Drive:

```
My Drive / Wustaad POS Backups /
    wustaad-backup-2026-12-18.json.gz
    ...
    wustaad-backup-2026-12-24.json.gz   ← newest
```

Only the **7 newest** backups are kept. Each new one moves the oldest to the Drive trash (Google empties it after 30 days).

What's in a backup: settings, staff (with login emails), menu and categories, customers, reward rules, every bill and bill item, reward redemptions, and the token and bill-number counters.

What's not in it: passwords. Staff logins are re-created by hand after a restore into a new project.

It runs on Google's servers (Google Apps Script), so no computer needs to stay on, and it's free.

---

## Setup (once, about 10 minutes)

### 1. Supabase: create the backup function
1. Supabase → **SQL Editor → New query**. Paste all of [`supabase/backup.sql`](../supabase/backup.sql) and click **Run**.
2. The result shows one row, **backup_secret**, a long string of letters and numbers. Copy it. You need it in step 3.
   (To see it again later, run `select secret from private.backup_config;`.)

### 2. Google: create the script
1. Sign in to Google as **wustaad.social@gmail.com**. The backups go into the Drive of whichever account runs the script.
2. Open **https://script.google.com** and click **New project**.
3. At the top, rename it from *Untitled project* to **Wustaad POS Backup**.
4. Delete everything in `Code.gs`, paste all of [`backup/Code.gs`](Code.gs), and press **⌘S** (Ctrl+S on Windows) to save.

### 3. Google: add the three settings
In the script, click **⚙ Project Settings** (left side), scroll to **Script Properties**, choose **Add script property**, and add:

| Property | Value |
|---|---|
| `SUPABASE_URL` | Same as `VITE_SUPABASE_URL`, e.g. `https://abcdxyz.supabase.co` |
| `SUPABASE_KEY` | Same as `VITE_SUPABASE_ANON_KEY` (the `sb_publishable_…` key) |
| `BACKUP_SECRET` | The backup_secret from step 1 |

Click **Save script properties**.

### 4. Run the first backup by hand
1. Go back to **Editor** (the `< >` icon). In the toolbar's function menu, pick **runBackup** and click **▶ Run**.
2. Google asks for permission the first time: **Review permissions** → choose wustaad.social@gmail.com → **Advanced** → **Go to Wustaad POS Backup (unsafe)** → **Allow**.
   It says "unsafe" only because you wrote the script yourself and Google hasn't reviewed it. The script can reach the shop's Drive and call Supabase, nothing else.
3. The log at the bottom should say `Saved wustaad-backup-….json.gz`. Check Google Drive for the **Wustaad POS Backups** folder.

### 5. Turn on the daily schedule
In the function menu, pick **setupDailyBackup** and click **▶ Run**. That's it. It now runs every day.

### 6. Get an email if a backup fails
Click **⏰ Triggers** (left side). Open the `runBackup` trigger's **⋮ → Edit**, set **Failure notification settings** to **Notify me immediately**, and save. Google will email wustaad.social@gmail.com if a backup fails.

---

## Checking that it works
- Open the **Wustaad POS Backups** folder in Drive. There should be one file per day, at most 7.
- Each file's **Details → Description** shows how many rows of each table it saved.
- **Executions** (left side of the script) lists every run and any errors.

If a backup fails, nothing old is deleted, so you always keep the last 7 good backups.

---

## Restoring from a backup

Use this only when data is really lost, for example after the Supabase project was deleted or broke. **A restore replaces all the shop data in the project with the backup.**

1. Download the backup you want from Drive, e.g. `wustaad-backup-2026-12-24.json.gz`.
2. On your Mac, in this project folder, run:
   ```bash
   node scripts/backup-to-sql.mjs ~/Downloads/wustaad-backup-2026-12-24.json.gz
   ```
   This writes `restore-2026-12-24.sql` next to the backup and lists the staff logins in it.
3. **If you're restoring into a new Supabase project:** run `supabase/schema.sql` there first (not `seed.sql`), then `backup.sql`. Create the logins again under **Authentication → Users**.
4. Run the restore SQL:
   - **Small shop data (file under about 1 MB):** open the `.sql` file, copy everything into **SQL Editor**, and click **Run**.
   - **Bigger file:** use `psql` with the connection string from Supabase → **Connect**:
     `psql "postgresql://postgres....:PASSWORD@....pooler.supabase.com:5432/postgres" -f restore-2026-12-24.sql`
5. **New project only:** in **SQL Editor**, make yourself admin again (step 2 of "The owner (admin) login" in the main README), then add the cashiers back in **Admin → Staff**. Old bills keep their numbers, totals and customers. On bills made by a login that no longer exists, "made by" is left empty.

The restore runs as one transaction: if anything fails, nothing changes.

---

## Good to know
- **Keep the backup secret private.** Together with the publishable key, it lets someone download all the shop data, including customer phone numbers. To change it, run `update private.backup_config set secret = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');` in Supabase, then run `select secret from private.backup_config;` and paste the new value into the script's `BACKUP_SECRET`.
- **Change how many backups are kept** by editing `KEEP_BACKUPS = 7` at the top of the script. Change the time with `BACKUP_HOUR`, then run `setupDailyBackup` again.
- **Size:** files are compressed. A year of a busy outlet's bills is a few MB per backup, well within the free 15 GB of Drive.
- **Supabase's own backups:** the free Supabase plan has none, so this Drive backup is your only copy. Supabase Pro adds daily backups that Supabase keeps for you.
