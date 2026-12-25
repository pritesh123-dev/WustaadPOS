/**
 * Wustaad POS: daily Supabase backup to Google Drive.
 *
 * Runs inside the Google account that owns the Drive (wustaad.social@gmail.com),
 * once a day. Each run saves one file, wustaad-backup-YYYY-MM-DD.json.gz, in the
 * Drive folder "Wustaad POS Backups" and moves older backups to the Drive trash
 * so that only the newest KEEP_BACKUPS stay.
 *
 * Setup: see backup/README.md in the project.
 */

const KEEP_BACKUPS = 7;
const FOLDER_NAME = 'Wustaad POS Backups';
const FILE_PREFIX = 'wustaad-backup-';
const BACKUP_HOUR = 5;          // 5 AM India time, after the 4 AM business-day change
const PAGE_SIZE = 5000;

// Parents before children, so a restore can insert in this order.
const TABLES = [
  'settings', 'staff', 'categories', 'menu_items', 'customers', 'reward_rules',
  'orders', 'order_items', 'reward_redemptions', 'token_counters', 'invoice_counters',
];

/** The daily job. Also run it by hand to test. */
function runBackup() {
  const cfg = getConfig_();
  const startedAt = new Date();

  const backup = {
    app: 'wustaad-pos',
    format: 1,
    exported_at: startedAt.toISOString(),
    tables: {},
  };
  const counts = {};
  TABLES.forEach(function (table) {
    const rows = fetchTable_(cfg, table);
    backup.tables[table] = rows;
    counts[table] = rows.length;
  });

  // A backup without the settings row means something went wrong. Don't keep it,
  // and don't delete older good backups because of it.
  if (counts.settings !== 1) {
    throw new Error('Backup looks wrong (settings rows: ' + counts.settings + '). Old backups were kept.');
  }

  const folder = getFolder_();
  const day = Utilities.formatDate(startedAt, 'Asia/Kolkata', 'yyyy-MM-dd');
  const fileName = FILE_PREFIX + day + '.json.gz';

  // Running twice on one day replaces that day's file.
  const same = folder.getFilesByName(fileName);
  while (same.hasNext()) same.next().setTrashed(true);

  const json = Utilities.newBlob(JSON.stringify(backup), 'application/json', FILE_PREFIX + day + '.json');
  const file = folder.createFile(Utilities.gzip(json, fileName));
  file.setDescription('Rows: ' + JSON.stringify(counts));

  const removed = removeOldBackups_(folder);
  console.log('Saved ' + fileName + ' (' + Math.round(file.getSize() / 1024) + ' KB). Rows: ' +
    JSON.stringify(counts) + '. Moved to trash: ' + (removed.join(', ') || 'none'));
}

/** Run once to schedule runBackup every day at BACKUP_HOUR. Safe to run again. */
function setupDailyBackup() {
  getConfig_();  // stop early if the settings are missing
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runBackup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runBackup')
    .timeBased()
    .everyDays(1)
    .atHour(BACKUP_HOUR)
    .inTimezone('Asia/Kolkata')
    .create();
  getFolder_();
  console.log('Daily backup scheduled for about ' + BACKUP_HOUR + ' AM India time, into Drive folder "' + FOLDER_NAME + '".');
}

// ---------------------------------------------------------------------

function getConfig_() {
  const p = PropertiesService.getScriptProperties();
  const cfg = {
    url: (p.getProperty('SUPABASE_URL') || '').trim().replace(/\/+$/, ''),
    key: (p.getProperty('SUPABASE_KEY') || '').trim(),
    secret: (p.getProperty('BACKUP_SECRET') || '').trim(),
  };
  const missing = ['SUPABASE_URL', 'SUPABASE_KEY', 'BACKUP_SECRET'].filter(function (name, i) {
    return !cfg[['url', 'key', 'secret'][i]];
  });
  if (missing.length) {
    throw new Error('Missing Script Properties: ' + missing.join(', ') +
      '. Add them in Project Settings → Script Properties.');
  }
  return cfg;
}

function fetchTable_(cfg, table) {
  const rows = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = callExport_(cfg, { p_secret: cfg.secret, p_table: table, p_offset: offset, p_limit: PAGE_SIZE });
    for (let i = 0; i < page.length; i++) rows.push(page[i]);
    if (page.length < PAGE_SIZE) return rows;
  }
}

function callExport_(cfg, body) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = UrlFetchApp.fetch(cfg.url + '/rest/v1/rpc/backup_export', {
        method: 'post',
        contentType: 'application/json',
        headers: { apikey: cfg.key },
        payload: JSON.stringify(body),
        muteHttpExceptions: true,
      });
      const code = res.getResponseCode();
      if (code === 200) return JSON.parse(res.getContentText());
      lastError = new Error('Supabase answered ' + code + ' for ' + body.p_table + ': ' + res.getContentText().slice(0, 300));
      if (code < 500) break;  // wrong key/secret etc.: retrying won't help
    } catch (e) {
      lastError = e;
    }
    Utilities.sleep(5000 * attempt);
  }
  throw lastError;
}

function getFolder_() {
  const found = DriveApp.getFoldersByName(FOLDER_NAME);
  return found.hasNext() ? found.next() : DriveApp.createFolder(FOLDER_NAME);
}

/** Keeps the newest KEEP_BACKUPS backup files (by the date in the name) and trashes the rest. */
function removeOldBackups_(folder) {
  const pattern = /^wustaad-backup-(\d{4}-\d{2}-\d{2})\.json\.gz$/;
  const backups = [];
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    const m = pattern.exec(f.getName());
    if (m) backups.push({ day: m[1], file: f });
  }
  backups.sort(function (a, b) { return a.day < b.day ? 1 : a.day > b.day ? -1 : 0; });  // newest first
  return backups.slice(KEEP_BACKUPS).map(function (b) {
    b.file.setTrashed(true);
    return b.file.getName();
  });
}
