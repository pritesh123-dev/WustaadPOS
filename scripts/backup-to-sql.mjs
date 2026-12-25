#!/usr/bin/env node
// Turns a Google Drive backup (wustaad-backup-YYYY-MM-DD.json.gz) into a SQL file
// that puts all the data back into a Supabase project.
//
//   node scripts/backup-to-sql.mjs ~/Downloads/wustaad-backup-2026-12-24.json.gz
//
// Writes restore-YYYY-MM-DD.sql next to the backup. See backup/README.md before running it:
// the SQL REPLACES everything currently in the shop tables.

import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { basename, dirname, join } from 'node:path';

const input = process.argv[2];
if (!input) {
  console.error('Usage: node scripts/backup-to-sql.mjs <wustaad-backup-YYYY-MM-DD.json.gz>');
  process.exit(1);
}

let raw = readFileSync(input);
if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
const backup = JSON.parse(raw.toString('utf8'));
if (backup.app !== 'wustaad-pos' || !backup.tables) {
  console.error('This is not a Wustaad POS backup file.');
  process.exit(1);
}
const t = backup.tables;

// Inserts in this order so every row's parent already exists.
const ORDER = [
  'settings', 'categories', 'menu_items', 'customers', 'reward_rules', 'staff',
  'orders', 'order_items', 'reward_redemptions', 'token_counters', 'invoice_counters',
];
const IDENTITY = ['categories', 'menu_items', 'reward_rules', 'order_items', 'reward_redemptions'];

// Dollar-quoted JSON literal with a tag that can't appear in the data.
let tag = 'wbk';
const allJson = JSON.stringify(t);
while (allJson.includes('$' + tag + '$')) tag += 'x';
const lit = (rows) => `$${tag}$${JSON.stringify(rows ?? [])}$${tag}$::jsonb`;

const out = [];
out.push(`-- Wustaad POS restore from backup taken ${backup.exported_at}`);
out.push('-- REPLACES all shop data (bills, menu, customers, rewards, settings) with the backup.');
out.push('begin;');
out.push('');
out.push(`truncate ${ORDER.map((n) => 'public.' + n).join(', ')} restart identity cascade;`);
out.push('');

for (const name of ORDER) {
  const rows = t[name] ?? [];
  out.push(`-- ${name}: ${rows.length} rows`);
  if (!rows.length) { out.push(''); continue; }

  if (name === 'staff') {
    // Staff rows only come back for logins that exist in this project (Authentication → Users).
    out.push(`insert into public.staff
select r.* from jsonb_populate_recordset(null::public.staff, ${lit(rows)}) r
where exists (select 1 from auth.users u where u.id = r.user_id);`);
  } else if (name === 'orders') {
    // created_by is cleared when that login doesn't exist in this project.
    out.push(`insert into public.orders
select (jsonb_populate_record(null::public.orders,
          case when exists (select 1 from auth.users u where u.id::text = r->>'created_by')
               then r else r || '{"created_by": null}'::jsonb end)).*
from jsonb_array_elements(${lit(rows)}) r;`);
  } else {
    out.push(`insert into public.${name}
select * from jsonb_populate_recordset(null::public.${name}, ${lit(rows)});`);
  }
  out.push('');
}

out.push('-- New rows continue numbering after the restored ones.');
for (const name of IDENTITY) {
  out.push(`select setval(pg_get_serial_sequence('public.${name}', 'id'), coalesce((select max(id) from public.${name}), 0) + 1, false);`);
}
out.push('');
out.push('commit;');
out.push('');

const day = (backup.exported_at || '').slice(0, 10) || 'backup';
const outFile = join(dirname(input), `restore-${day}.sql`);
writeFileSync(outFile, out.join('\n'));

console.log(`Wrote ${outFile}`);
for (const name of ORDER) console.log(`  ${name.padEnd(20)} ${(t[name] ?? []).length}`);
const staff = t.staff ?? [];
if (staff.length) {
  console.log('\nStaff logins in this backup (create any missing ones in Supabase → Authentication → Users first,');
  console.log('then add them again in Admin → Staff, because a new project gives logins new ids):');
  for (const s of staff) console.log(`  ${s.email ?? '(no email)'}  ${s.name}  ${s.role}`);
}
console.log(`\nInput: ${basename(input)}`);
