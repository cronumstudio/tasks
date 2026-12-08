/**
 * Tasks' schema as numbered migrations (suite/migrate.js): each one runs once,
 * in order, in its own transaction, and is recorded in schema_migrations. The
 * suite's own tables come after them (suite/schema.js, run by platform.js):
 * they bring sessions, users and the MCP tokens to the suite's shape.
 *
 * Number 1 is the schema as it had grown until then —tables created if
 * missing, columns added if missing, and the old conversions—: idempotent, so
 * an existing database passes through it untouched and a new one is created
 * whole. Every later change is a new number; one that has been applied is
 * never edited.
 */
import { ensureColumn } from './suite/migrate.js';
import { hashMcpToken, tokenPrefix, randomToken } from './crypto-utils.js';
import { entitlementsSchema, importUserPlans } from './suite/entitlements.js';

export const MIGRATIONS = [
  {
    version: 1,
    name: 'baseline',
    up(d) {
      // Groups of lists were once called categories, a name that clashed with
      // the item categories inside a list. Before the tables below, or they
      // would create an empty list_groups and leave the old groups behind.
      const hasTable = (name) => d.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name);
      if (hasTable('categories') && !hasTable('list_groups')) {
        d.exec('ALTER TABLE categories RENAME TO list_groups');
        if (d.columnsOf('lists').includes('category_id')) d.exec('ALTER TABLE lists RENAME COLUMN category_id TO group_id');
        d.exec('DROP INDEX IF EXISTS idx_lists_category');
        console.log('[db] migration: the list categories are groups now');
      }

      d.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  avatar_color  TEXT NOT NULL DEFAULT '#2564cf',
  role          TEXT NOT NULL DEFAULT 'user',
  mcp_token     TEXT NOT NULL UNIQUE,
  theme         TEXT NOT NULL DEFAULT 'system',
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Tokens of the MCP connector: one per client (Claude, ChatGPT…), each one
-- revocable on its own. Only the hash is stored: the app can never show them again.
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  prefix       TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);

-- A device subscribed to notifications. Each browser/phone has its own endpoint
-- URL; if the push service rejects it, the subscription is deleted.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  label       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  last_ok_at  TEXT,
  failures    INTEGER NOT NULL DEFAULT 0
);

-- Whether each person wants notices from a list. It is per person, not the
-- list's: in a shared list everyone decides for themselves. With no row, it
-- means yes (notices come turned on from the factory).
CREATE TABLE IF NOT EXISTS list_notifications (
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (list_id, user_id)
);

-- The MCP's own OAuth (local mode): Claude or ChatGPT connect by pasting the
-- URL and signing in with username and password, without copying tokens. See
-- oauth.js. Clients registered through DCR (RFC 7591). The CIMD ones are not
-- stored: their id is a URL and their card is read from there.
CREATE TABLE IF NOT EXISTS oauth_clients (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id     TEXT NOT NULL UNIQUE,
  secret_hash   TEXT,                    -- empty: public client (PKCE and nothing else)
  name          TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,           -- JSON
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at  TEXT
);

-- A permission granted: this user let that application in. It is what is
-- shown (and revoked) in Settings → MCP.
CREATE TABLE IF NOT EXISTS oauth_grants (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id     TEXT NOT NULL,
  client_name   TEXT NOT NULL,
  redirect_host TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at  TEXT
);

-- Access and refresh tokens of each permission, only their hash. A refresh
-- token already exchanged is marked instead of deleted: if it shows up again,
-- someone has copied it, and the whole permission is revoked.
CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id   INTEGER NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,              -- 'access' | 'refresh'
  expires_at TEXT NOT NULL,
  used_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_oauth_tokens_grant ON oauth_tokens(grant_id);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

-- Settings of the installation itself, not of anyone in particular. Today it
-- only holds the secret that signs the sessions when it does not come from an
-- environment variable, which is what lets the application start by itself on
-- a new installation without handing out a known secret written in the code.
CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Groups of lists in the sidebar (Home, Work…). They belong to the user. Not to
-- be confused with item_categories, which are the product sections inside a
-- list (bakery, cleaning…).
CREATE TABLE IF NOT EXISTS list_groups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT '#2564cf',
  icon       TEXT NOT NULL DEFAULT '📁',
  sort_order INTEGER NOT NULL DEFAULT 0,
  sort_mode  TEXT NOT NULL DEFAULT 'manual',  -- manual | alpha
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS lists (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id   INTEGER REFERENCES list_groups(id) ON DELETE SET NULL,
  owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT '#2564cf',
  icon       TEXT NOT NULL DEFAULT '📋',
  sort_order INTEGER NOT NULL DEFAULT 0,
  settings   TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS list_shares (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id    INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL DEFAULT 'edit',
  -- A shared list is offered; it is not imposed. Until it is accepted, whoever
  -- receives it does not see it and gets no notices from it. It is born as 1 on
  -- purpose: the ones that were already shared when this was added are taken
  -- as accepted, because asking permission for something that has been in use
  -- for weeks makes no sense.
  accepted   INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (list_id, user_id)
);

CREATE TABLE IF NOT EXISTS tasks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id      INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  done         INTEGER NOT NULL DEFAULT 0,
  notes        TEXT,
  due_date     TEXT,
  priority     TEXT NOT NULL DEFAULT 'none',
  sort_order   INTEGER NOT NULL DEFAULT 0,
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  completed_at TEXT,
  -- Trash: deleting does not destroy, it sets aside. While this has a date, the
  -- task is not seen anywhere except in the trash.
  deleted_at   TEXT,
  deleted_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS subtasks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  done       INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- Product categories inside a list (bakery, cleaning, bathroom…). They belong
-- to the list, not to the user: that way whoever shares the list sees the same.
CREATE TABLE IF NOT EXISTS item_categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id    INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT '#5a6270',
  icon       TEXT NOT NULL DEFAULT '🏷️',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Photos and documents attached to a task. The file lives on disk, under
-- /data/uploads; only its record is here. Who can see it does NOT come from
-- this table: it comes from the permissions of the list of its task. The
-- folder per user is tidiness for browsing it from File Station, not a wall.
CREATE TABLE IF NOT EXISTS task_files (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  -- Who uploaded it. If that person is deleted, the attachment stays: in a
  -- shared list it documents the task, not whoever photographed it.
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  path       TEXT NOT NULL UNIQUE,   -- relative to /data/uploads
  name       TEXT NOT NULL,          -- the original name, for the download
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Memory of what has been added to each list before, to suggest it.
CREATE TABLE IF NOT EXISTS item_history (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id          INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  item_key         TEXT NOT NULL,
  title            TEXT NOT NULL,
  item_category_id INTEGER REFERENCES item_categories(id) ON DELETE SET NULL,
  uses             INTEGER NOT NULL DEFAULT 1,
  last_used        TEXT NOT NULL DEFAULT (datetime('now')),
  -- What was last bought of this, so it does not have to be typed again.
  quantity         REAL,
  unit             TEXT,
  UNIQUE (list_id, item_key)
);

CREATE INDEX IF NOT EXISTS idx_lists_owner    ON lists(owner_id);
CREATE INDEX IF NOT EXISTS idx_lists_group    ON lists(group_id);
CREATE INDEX IF NOT EXISTS idx_tasks_list     ON tasks(list_id);
CREATE INDEX IF NOT EXISTS idx_tasks_due      ON tasks(due_date);
CREATE INDEX IF NOT EXISTS idx_subtasks_task  ON subtasks(task_id);
CREATE INDEX IF NOT EXISTS idx_shares_user    ON list_shares(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user  ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_push_user      ON push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_itemcats_list  ON item_categories(list_id);
CREATE INDEX IF NOT EXISTS idx_history_list   ON item_history(list_id, uses DESC);
CREATE INDEX IF NOT EXISTS idx_files_task     ON task_files(task_id);
`);

      ensureColumn(d, 'tasks', 'important', 'important INTEGER NOT NULL DEFAULT 0');
      ensureColumn(d, 'tasks', 'item_category_id',
        'item_category_id INTEGER REFERENCES item_categories(id) ON DELETE SET NULL');
      // Day it was added to "My Day": when the date changes, the list empties by itself.
      ensureColumn(d, 'tasks', 'my_day_date', 'my_day_date TEXT');
      // The user's preferences (JSON): default list, visible views…
      ensureColumn(d, 'users', 'prefs', "prefs TEXT NOT NULL DEFAULT '{}'");
      // The avatar colour every list and share shows. As a module of a host (suite-core
      // host.js) the suite creates `users` first, so CREATE TABLE IF NOT EXISTS users above
      // adds nothing and the column comes from here. On every existing Tasks database it is
      // already there and this migration never runs again: on its own nothing changes.
      ensureColumn(d, 'users', 'avatar_color', "avatar_color TEXT NOT NULL DEFAULT '#2564cf'");
      // Who touched the task last (useful in shared lists).
      ensureColumn(d, 'tasks', 'updated_by', 'updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
      // Quantity and unit of each entry: 3 pcs of eggplants, 200 g of ham.
      ensureColumn(d, 'tasks', 'quantity', 'quantity REAL');
      ensureColumn(d, 'tasks', 'unit', 'unit TEXT');
      // How the lists inside a group are ordered: by hand (dragging) or by name.
      // It is born as "manual" so as not to disturb what was already ordered.
      ensureColumn(d, 'list_groups', 'sort_mode', "sort_mode TEXT NOT NULL DEFAULT 'manual'");
      // Accepted invitation. 1 by default: what was already shared stays as it was.
      ensureColumn(d, 'list_shares', 'accepted', 'accepted INTEGER NOT NULL DEFAULT 1');
      // Trash: a deleted task stops being seen but is still there, with who threw
      // it away and when, until it is emptied or the days of grace go by.
      ensureColumn(d, 'tasks', 'deleted_at', 'deleted_at TEXT');
      ensureColumn(d, 'tasks', 'deleted_by', 'deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
      // This index goes here and not above with the others: it mentions `deleted_at`,
      // and in a database that already existed that column does not appear until the
      // line before. Created in the initial block, the server would not even start.
      d.exec('CREATE INDEX IF NOT EXISTS idx_tasks_vivas ON tasks(list_id) WHERE deleted_at IS NULL');
      // How much was bought last time. A shopping product comes back, and with it
      // comes back its usual amount: two loaves of bread, a kilo and a half of potatoes.
      ensureColumn(d, 'item_history', 'quantity', 'quantity REAL');
      ensureColumn(d, 'item_history', 'unit', 'unit TEXT');

      /**
       * Numbers to be able to quote things: "fix #7".
       *
       * Two counters, not one: `tasks.list_number` counts inside its list and
       * `subtasks.task_number` inside its task. They are different scopes, so #3
       * of a list and #3 of a task do not clash.
       *
       * What makes a number good for quoting is that it **never changes**. It is
       * not a position: reordering, checking off or deleting does not touch it.
       * And it is not recycled, for which the next number is stored apart instead
       * of being computed with a MAX — if it were computed, deleting the last one
       * would hand its number out again and a conversation from a month ago would
       * start pointing at something else.
       */
      // Attachments also go to the trash instead of being destroyed. Having photos
      // hidden was a way of losing them without noticing; having thirty days to
      // recover them is not.
      ensureColumn(d, 'task_files', 'deleted_at', 'deleted_at TEXT');
      ensureColumn(d, 'task_files', 'deleted_by', 'deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL');

      // WorkOS accounts: who each one is there and with which email. Without WorkOS
      // they stay empty and nothing changes.
      ensureColumn(d, 'users', 'email', 'email TEXT');
      ensureColumn(d, 'users', 'workos_user_id', 'workos_user_id TEXT');
      d.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_workos ON users(workos_user_id) WHERE workos_user_id IS NOT NULL');
      d.exec('CREATE INDEX IF NOT EXISTS idx_users_email ON users(email COLLATE NOCASE) WHERE email IS NOT NULL');
      // The AuthKit session each session here came from, to close both at once.
      ensureColumn(d, 'sessions', 'workos_sid', 'workos_sid TEXT');
      // Plan of each account (see plans.js). Empty is the default one; with a date,
      // it expires and goes back to it by itself.
      ensureColumn(d, 'users', 'plan', 'plan TEXT');
      ensureColumn(d, 'users', 'plan_expires_at', 'plan_expires_at TEXT');

      ensureColumn(d, 'tasks', 'list_number', 'list_number INTEGER');
      ensureColumn(d, 'lists', 'next_task_number', 'next_task_number INTEGER NOT NULL DEFAULT 1');
      ensureColumn(d, 'subtasks', 'task_number', 'task_number INTEGER');
      ensureColumn(d, 'tasks', 'next_subtask_number', 'next_subtask_number INTEGER NOT NULL DEFAULT 1');

      // The list "type" (simple | complex) went away: it only forced four
      // settings off. Before dropping the column, what it decided is written
      // into the settings of each simple list, so none wakes up changed.
      if (d.columnsOf('lists').includes('type')) {
        for (const list of d.all("SELECT id, settings FROM lists WHERE type = 'simple'")) {
          let settings = {};
          try { settings = JSON.parse(list.settings) || {}; } catch { settings = {}; }
          d.run('UPDATE lists SET settings = ? WHERE id = ?', JSON.stringify({
            ...settings, show_due_dates: false, show_notes: false, show_subtasks: false, show_priority: false,
          }), list.id);
        }
        d.exec('ALTER TABLE lists DROP COLUMN type');
      }

      d.exec('CREATE INDEX IF NOT EXISTS idx_tasks_important ON tasks(important) WHERE important = 1');
      d.exec('CREATE INDEX IF NOT EXISTS idx_tasks_myday ON tasks(my_day_date) WHERE my_day_date IS NOT NULL');

      // Each user's single MCP token of the first versions goes to the table of
      // named tokens, as its hash: the connector that used it keeps working.
      if (d.columnsOf('users').includes('mcp_token')) {
        for (const user of d.all("SELECT id, mcp_token FROM users WHERE mcp_token LIKE 'mcp_%'")) {
          if (!d.get('SELECT id FROM mcp_tokens WHERE token_hash = ?', hashMcpToken(user.mcp_token))) {
            d.run('INSERT INTO mcp_tokens (user_id, name, token_hash, prefix) VALUES (?, ?, ?, ?)',
              user.id, 'Principal', hashMcpToken(user.mcp_token), tokenPrefix(user.mcp_token));
          }
          d.run('UPDATE users SET mcp_token = ? WHERE id = ?', `migrado_${randomToken(8)}`, user.id);
        }
      }
    },
  },
  {
    version: 2,
    name: 'plans-to-grants',
    up(d) {
      // The plan each account had in users.plan (and its end, plan_expires_at)
      // becomes a grant from the admin, which is what the suite's plans read.
      // The columns stay, unused. On a database from before the suite its
      // table doesn't exist yet (the suite's migrations run after the app's).
      entitlementsSchema(d);
      importUserPlans(d);
    },
  },
  {
    version: 3,
    name: 'rekey-history-keys',
    up(d) {
      // item_history.item_key is the normalised title (itemKey() in text-utils.js).
      // Two of its rules changed in this release, so the keys written before no longer
      // match what the app computes now (suggestions, forgetting, the remembered section,
      // typing the same product again):
      //  - norm() dropped the letters that are not a base letter plus an accent
      //    ("Süßigkeiten" → "su igkeiten", "Œufs" → "ufs"); it now spells œ, æ and ß out
      //    as oe, ae and ss.
      //  - the amount at the start of a title ("2 cans tomatoes") grew from the Spanish
      //    units to those of four languages, with the "of"/"d" connector: it was keyed
      //    "cans tomatoes" and is now "tomatoes".
      // A rule change can only reach the rows whose title has one of those letters or
      // starts with a digit, so those are the ones whose key is recomputed (and only if
      // it comes out different). Every other row is left alone, except when one of these
      // merges into it (below).
      //
      // The key rules are copied here as they are in this release, on purpose: a
      // migration must not depend on code that may change later.
      const norm = (text) => String(text ?? '')
        .toLowerCase()
        .replace(/œ/g, 'oe')
        .replace(/æ/g, 'ae')
        .replace(/ß/g, 'ss')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const LEADING_QUANTITY = new RegExp(
        '^(\\d+([.,]\\d+)?\\s*('
        + [
          'kg', 'g', 'gr', 'l', 'ml', 'cl', 'oz', 'lb', 'lbs', 'ud', 'uds', 'pc', 'pcs', 'stk',
          'unidades', 'paquetes?', 'botes?', 'cajas?', 'docenas?',
          'units?', 'pieces?', 'packs?', 'packages?', 'cans?', 'jars?', 'bottles?', 'boxes', 'box', 'dozen',
          'unites?', 'paquets?', 'boites?', 'bouteilles?', 'conserves?', 'douzaines?',
          'stuck', 'packung(?:en)?', 'pck', 'dosen?', 'glas', 'glaser', 'flaschen?', 'kisten?', 'karton', 'dutzend',
        ].join('|')
        + ')?\\s+(?:(?:of|d)\\s+)?)',
      );
      const keyOf = (title) => norm(title).replace(LEADING_QUANTITY, '').trim() || norm(title);

      const stale = d.all(
        `SELECT * FROM item_history
         WHERE ltrim(title) GLOB '[0-9]*'
            OR instr(title, 'œ') > 0 OR instr(title, 'æ') > 0 OR instr(title, 'ß') > 0
            OR instr(title, 'Œ') > 0 OR instr(title, 'Æ') > 0 OR instr(title, 'ẞ') > 0
         ORDER BY id`,
      ).map((row) => ({ ...row, key: keyOf(row.title) })).filter((row) => row.key && row.key !== row.item_key);
      if (!stale.length) return;

      // First every row to move steps aside under a key no real one can have (real keys
      // are [a-z0-9 ] only), so the new keys only meet rows that stay where they are.
      for (const row of stale) d.run('UPDATE item_history SET item_key = ? WHERE id = ?', `~rekey~${row.id}`, row.id);

      let merged = 0;
      for (const row of stale) {
        const there = d.get('SELECT * FROM item_history WHERE list_id = ? AND item_key = ?', row.list_id, row.key);
        if (!there) {
          d.run('UPDATE item_history SET item_key = ? WHERE id = ?', row.key, row.id);
          continue;
        }
        // The same product was already remembered under the new key ("Oeufs" typed
        // without the ligature, "tomatoes" without the amount, or the catalog's): one row stays (UNIQUE on list and
        // key), with the uses of both. What was used last gives the title, the amount
        // (quantity and unit go together) and the section; the other one fills the gaps.
        const [last, first] = String(row.last_used) > String(there.last_used) ? [row, there] : [there, row];
        const amount = last.quantity != null ? last : first;
        d.run(
          `UPDATE item_history
           SET uses = ?, last_used = ?, title = ?, item_category_id = ?, quantity = ?, unit = ?
           WHERE id = ?`,
          there.uses + row.uses, last.last_used, last.title,
          last.item_category_id ?? first.item_category_id, amount.quantity, amount.unit, there.id,
        );
        d.run('DELETE FROM item_history WHERE id = ?', row.id);
        merged += 1;
      }
      console.log(`[db] migration: ${stale.length} remembered products re-keyed (ligatures, ß, leading amounts), ${merged} merged into an existing one`);
    },
  },
  {
    version: 4,
    name: 'task-reminders',
    up(d) {
      // Reminders at a given time: the instant to remind (ISO, UTC) and when
      // the notice went out, so that it goes once. A new time clears the second.
      const columns = d.columnsOf('tasks');
      if (!columns.includes('remind_at')) d.exec('ALTER TABLE tasks ADD COLUMN remind_at TEXT');
      if (!columns.includes('reminded_at')) d.exec('ALTER TABLE tasks ADD COLUMN reminded_at TEXT');
      // The sweep only ever looks at the ones still to send.
      d.exec(`CREATE INDEX IF NOT EXISTS idx_tasks_reminders_due ON tasks(remind_at)
              WHERE remind_at IS NOT NULL AND reminded_at IS NULL`);
    },
  },
  {
    version: 5,
    name: 'task-assignees',
    up(d) {
      // Assigning a task to someone who has the list. Whoever is deleted
      // leaves their tasks unassigned, not gone.
      ensureColumn(d, 'tasks', 'assigned_to', 'assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL');
      d.exec(`CREATE INDEX IF NOT EXISTS idx_tasks_assigned ON tasks(assigned_to)
              WHERE assigned_to IS NOT NULL`);
    },
  },
  {
    version: 6,
    name: 'indexes-for-deletes-and-order',
    up(d) {
      // A row deleted on one side of a foreign key makes SQLite look for what points
      // at it on the other. Without an index on that column it reads the whole table,
      // everyone's, while the server waits: deleting a list with a thousand sections
      // took 40 s. These are the columns that are looked through on every delete
      // of a section, a list or an account.
      d.exec(`
        CREATE INDEX IF NOT EXISTS idx_tasks_itemcat   ON tasks(item_category_id)        WHERE item_category_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_history_itemcat ON item_history(item_category_id) WHERE item_category_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_tasks_created_by ON tasks(created_by) WHERE created_by IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_tasks_updated_by ON tasks(updated_by) WHERE updated_by IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_tasks_deleted_by ON tasks(deleted_by) WHERE deleted_by IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_files_user       ON task_files(user_id) WHERE user_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_files_deleted_by ON task_files(deleted_by) WHERE deleted_by IS NOT NULL;
      `);
      // Where a new task goes (the end or the top of its list) is one step down this
      // index, instead of reading every task of the list for each one added.
      d.exec('CREATE INDEX IF NOT EXISTS idx_tasks_list_sort ON tasks(list_id, sort_order)');
    },
  },
  {
    version: 7,
    name: 'task-client-ref',
    up(d) {
      // The name the device gives a task it creates, so that the same creation
      // sent twice —it timed out, or went to the queue, and had in fact arrived—
      // is one task, not two. Per list: a copy imported elsewhere gets new lists.
      ensureColumn(d, 'tasks', 'client_ref', 'client_ref TEXT');
      d.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_client_ref ON tasks(list_id, client_ref)
              WHERE client_ref IS NOT NULL`);
    },
  },
  {
    version: 8,
    name: 'plan-free-id',
    up(d) {
      // Plan ids are English in every app of the suite: the free plan "gratis" is "free".
      // A grant the admin gave under the old id would count as a plan that left the catalog,
      // so it follows; the suite stops the start if PLANS or DEFAULT_PLAN still say "gratis".
      // users.plan is unused since migration 2, renamed anyway so the old id is nowhere.
      // The table exists: migration 2 created it.
      const grants = d.run("UPDATE entitlement_grants SET plan = 'free' WHERE plan = 'gratis'").changes
        + d.run("UPDATE entitlement_grants SET plan = 'tasks.free' WHERE plan = 'tasks.gratis'").changes;
      const users = d.columnsOf('users').includes('plan')
        ? d.run("UPDATE users SET plan = 'free' WHERE plan = 'gratis'").changes
        : 0;
      if (grants || users) console.log(`[db] migration: plan "gratis" is "free" now (${grants} grants, ${users} users)`);
    },
  },
  {
    version: 9,
    name: 'tasks-own-tables',
    up(d) {
      // In Cronum Work every module shares one database, where Projects has
      // tables called tasks and task_files too, and each module's first
      // migration creates its tables under those names before its last
      // renames them: Tasks' go by their own names, so that the modules can be
      // set up in any order. SQLite renames them with their indexes and moves
      // every reference to them along (steps, files).
      d.exec('ALTER TABLE tasks RENAME TO tasks_tasks');
      d.exec('ALTER TABLE task_files RENAME TO tasks_task_files');
    },
  },
  {
    version: 10,
    name: 'category-templates',
    up(d) {
      // A person's own category templates, saved from a list's categories
      // to start other lists from them (templates.js). The categories are a
      // JSON array of { name, icon, color }, in their order: they are only ever
      // read and written whole. A template has no icon of its own: it is used
      // once, when a list starts. They go with the account.
      d.exec(`
CREATE TABLE IF NOT EXISTS tasks_category_templates (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  categories  TEXT NOT NULL DEFAULT '[]',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_category_templates_user ON tasks_category_templates(user_id);
      `);
    },
  },
  {
    version: 11,
    name: 'share-log',
    up(d) {
      // The brake on invitations (share-brake.js): the offers each person made
      // in the last hour and the pushes already sent for a sender and a
      // recipient in the last 24, which must outlive unsharing and sharing
      // again. It trims itself and goes with the account.
      d.exec(`
CREATE TABLE IF NOT EXISTS tasks_share_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,
  sender_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id  INTEGER REFERENCES users(id) ON DELETE CASCADE,
  at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_share_log ON tasks_share_log(kind, sender_id, at);
      `);
    },
  },
  {
    version: 12,
    name: 'task-via',
    up(d) {
      // The assistant through which someone created or last changed a task
      // («Claude Code», «ChatGPT»: suite-core's principal.via), next to who did
      // it. Null when they did it themselves, and for everything before.
      ensureColumn(d, 'tasks_tasks', 'created_via', 'created_via TEXT');
      ensureColumn(d, 'tasks_tasks', 'updated_via', 'updated_via TEXT');
    },
  },
  {
    version: 13,
    name: 'address-offers',
    up(d) {
      // A list offered by email waits under the address it went to (list-sharing.js), whether an
      // account has it or not: its owner sees the same pending row either way, and whoever signs
      // up with that address later finds the invitation. Until then an offer to an address
      // nobody had left nothing behind, so the owner's list told which addresses have an account.
      // The offers to accounts still waiting are written here too, so they all look alike.
      d.exec(`
CREATE TABLE IF NOT EXISTS tasks_address_offers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id    INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  email      TEXT NOT NULL COLLATE NOCASE,
  permission TEXT NOT NULL DEFAULT 'edit',
  created_at TEXT NOT NULL,
  UNIQUE (list_id, email)
);
CREATE INDEX IF NOT EXISTS idx_address_offers_email ON tasks_address_offers(email);
INSERT OR IGNORE INTO tasks_address_offers (list_id, email, permission, created_at)
  SELECT s.list_id, lower(u.email), s.permission, strftime('%Y-%m-%dT%H:%M:%fZ', s.created_at)
  FROM list_shares s JOIN users u ON u.id = s.user_id
  WHERE s.accepted = 0 AND u.email IS NOT NULL AND u.email <> '';
      `);
    },
  },
  {
    version: 14,
    name: 'public-link',
    up(d) {
      // A list's public page (public-page.js): whoever has the link sees it, read only, without an
      // account. The token is the link; NULL is no page. Turned off and on again, it is a new one.
      ensureColumn(d, 'lists', 'public_token', 'public_token TEXT');
      ensureColumn(d, 'lists', 'public_since', 'public_since TEXT');
      d.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_lists_public ON lists(public_token) WHERE public_token IS NOT NULL');
    },
  },
  {
    version: 15,
    name: 'lists-in-the-trash',
    up(d) {
      // Deleting a list or a group stops being final (store.js, trash): it keeps its row with when
      // it was thrown away, and its tasks the same date, so restoring it brings back exactly those.
      ensureColumn(d, 'lists', 'deleted_at', 'deleted_at TEXT');
      ensureColumn(d, 'lists', 'deleted_by', 'deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
      ensureColumn(d, 'list_groups', 'deleted_at', 'deleted_at TEXT');
      d.exec(`
CREATE INDEX IF NOT EXISTS idx_lists_trash ON lists(owner_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_list_groups_trash ON list_groups(user_id, deleted_at) WHERE deleted_at IS NOT NULL;
`);
    },
  },
  {
    version: 16,
    name: 'repeating-tasks',
    up(d) {
      // Tasks that repeat (public/js/repeat.js): the rule as JSON, NULL for a task that doesn't,
      // and, on one already completed, the task its completion made, so that ticking it again
      // as pending takes that one back while nobody has touched it (store.js updateTask).
      ensureColumn(d, 'tasks_tasks', 'repeat_rule', 'repeat_rule TEXT');
      ensureColumn(d, 'tasks_tasks', 'repeated_as', 'repeated_as INTEGER');
    },
  },
  {
    version: 17,
    name: 'completed-by',
    up(d) {
      // Who completed a task (store.js updateTask), for the evening's summary (day.js), which read
      // who touched it last: a note added later moved the task to whoever added it. The tasks
      // done before take that, the best there is; indexed as the other columns that name someone,
      // for when an account goes. And the index on list_id alone goes: the one on
      // (list_id, sort_order) of migration 6 starts with it and serves the same lookups.
      ensureColumn(d, 'tasks_tasks', 'completed_by', 'completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
      d.exec(`
UPDATE tasks_tasks SET completed_by = updated_by WHERE done = 1 AND completed_by IS NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_completed_by ON tasks_tasks(completed_by) WHERE completed_by IS NOT NULL;
DROP INDEX IF EXISTS idx_tasks_list;
      `);
    },
  },
  {
    version: 18,
    name: 'per-person-indexes',
    up(d) {
      // Index names are the whole database's in Cronum Work,
      // where every module shares one: these carry Tasks' prefix and its tables' names, so another
      // module's `idx_tasks_…` (Projects has its own) never makes `IF NOT EXISTS` skip one.
      //
      // The reminders still to send: the sweep (reminders.js, every 30 s) and the phone's list only
      // want those of tasks neither done nor in the trash. The old index also held the ones done or
      // thrown away before their time, which stay unsent for good and were read and dropped on every
      // sweep, more of them every day. This one holds only what can still ring.
      //
      // Each person's groups and notice switches, read on every bootstrap (and checked by every
      // account deleted), had no index of their own: every row of every account was scanned.
      //
      // Each list's counts (how many, how many done) and the summary's (pending, overdue, due
      // today) read from the index alone, not from every task's row: it takes over idx_tasks_vivas
      // (list_id of the tasks out of the trash), which it holds as its first two columns.
      d.exec(`
CREATE INDEX IF NOT EXISTS idx_tasks_tasks_reminders_live ON tasks_tasks(remind_at)
  WHERE remind_at IS NOT NULL AND reminded_at IS NULL AND done = 0 AND deleted_at IS NULL;
DROP INDEX IF EXISTS idx_tasks_reminders_due;
CREATE INDEX IF NOT EXISTS idx_tasks_list_groups_user ON list_groups(user_id);
CREATE INDEX IF NOT EXISTS idx_tasks_list_notifications_user ON list_notifications(user_id);
CREATE INDEX IF NOT EXISTS idx_tasks_lists_deleted_by ON lists(deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_tasks_live_counts ON tasks_tasks(list_id, deleted_at, done, due_date);
DROP INDEX IF EXISTS idx_tasks_vivas;
      `);
    },
  },
  {
    version: 19,
    name: 'owners-and-offers',
    up(d) {
      // Since when a list is its owner's, and a task its
      // list owner's, when it changed hands (a list inherited, a task given into someone else's
      // list). The sweep counts what the owner's plan keeps for a while from then, as Notes does
      // (owner_since): what an heir on a smaller plan gets isn't lost at once. NULL: always theirs.
      ensureColumn(d, 'lists', 'owner_since', 'owner_since TEXT');
      ensureColumn(d, 'tasks_tasks', 'owner_since', 'owner_since TEXT');
      // Who made each offer by address: whoever inherits the list sees those
      // addresses masked, and NULL once that account is gone. Until now only the owner made them.
      ensureColumn(d, 'tasks_address_offers', 'invited_by', 'invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
      // An offer picked by id (a chip), not typed as an address (suite-core
      // sharing.js `byId`). Before, an invitation still waiting with no offer under its account's
      // address can only have been picked; everything else was typed, or is accepted.
      ensureColumn(d, 'list_shares', 'by_id', 'by_id INTEGER NOT NULL DEFAULT 0');
      d.exec(`
UPDATE tasks_address_offers SET invited_by = (SELECT l.owner_id FROM lists l WHERE l.id = tasks_address_offers.list_id)
  WHERE invited_by IS NULL;
UPDATE list_shares SET by_id = 1 WHERE accepted = 0 AND NOT EXISTS (
  SELECT 1 FROM users u JOIN tasks_address_offers o ON o.list_id = list_shares.list_id AND o.email = u.email COLLATE NOCASE
  WHERE u.id = list_shares.user_id);
CREATE INDEX IF NOT EXISTS idx_tasks_address_offers_invited_by ON tasks_address_offers(invited_by) WHERE invited_by IS NOT NULL;
      `);
    },
  },
  {
    version: 20,
    name: 'rekey-history-any-alphabet',
    up(d) {
      // item_history.item_key is itemKey() in text-utils.js, and its norm() became the suite's
      // nameKey in 1.157.0: the letters of every alphabet, digits such as ½ or ², and emoji stay
      // in the key now, where the fold before turned them into spaces. A product remembered before
      // that, with one of them in its title, is no longer found by its own title ("Leche 🥛" was
      // keyed "leche", "Smørrebrød" "sm rrebr d", "1º de ESO" "de eso"): its section is not
      // remembered, it is suggested next to the row that typing it again makes, and forgetting it
      // removes that other row. A title of printable ASCII alone keys the same either way, so only
      // the others are looked at. Each gets the key of its title, merging as in migration 3 when
      // the list already has a row under it (one typed since).
      //
      // The key rules are copied here as they are in this release, on purpose: a migration must
      // not depend on code that may change later.
      const norm = (text) => String(text ?? '')
        .toLowerCase()
        .replace(/œ/g, 'oe')
        .replace(/æ/g, 'ae')
        .replace(/ß/g, 'ss')
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^\p{L}\p{N}\p{Extended_Pictographic}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const LEADING_QUANTITY = new RegExp(
        '^(\\d+([.,]\\d+)?\\s*('
        + [
          'kg', 'g', 'gr', 'l', 'ml', 'cl', 'oz', 'lb', 'lbs', 'ud', 'uds', 'pc', 'pcs', 'stk',
          'unidades', 'paquetes?', 'botes?', 'cajas?', 'docenas?',
          'units?', 'pieces?', 'packs?', 'packages?', 'cans?', 'jars?', 'bottles?', 'boxes', 'box', 'dozen',
          'unites?', 'paquets?', 'boites?', 'bouteilles?', 'conserves?', 'douzaines?',
          'stuck', 'packung(?:en)?', 'pck', 'dosen?', 'glas', 'glaser', 'flaschen?', 'kisten?', 'karton', 'dutzend',
        ].join('|')
        + ')?\\s+(?:(?:of|d)\\s+)?)',
      );
      const keyOf = (title) => norm(title).replace(LEADING_QUANTITY, '').trim() || norm(title);

      const stale = d.all("SELECT * FROM item_history WHERE title GLOB '*[^ -~]*' ORDER BY id")
        .map((row) => ({ ...row, key: keyOf(row.title) })).filter((row) => row.key && row.key !== row.item_key);
      if (!stale.length) return;

      // First every row to move steps aside under a key of its own (a key the app makes has no
      // "~"; one a copy brought might, so a taken one is skipped), so the new keys only meet rows
      // that stay where they are.
      const taken = (row, key) => d.get('SELECT 1 AS one FROM item_history WHERE list_id = ? AND item_key = ?', row.list_id, key);
      for (const row of stale) {
        let aside = `~rekey~${row.id}`;
        for (let n = 1; taken(row, aside); n += 1) aside = `~rekey~${row.id}~${n}`;
        d.run('UPDATE item_history SET item_key = ? WHERE id = ?', aside, row.id);
      }

      let merged = 0;
      for (const row of stale) {
        const there = d.get('SELECT * FROM item_history WHERE list_id = ? AND item_key = ?', row.list_id, row.key);
        if (!there) {
          d.run('UPDATE item_history SET item_key = ? WHERE id = ?', row.key, row.id);
          continue;
        }
        // The same product typed again since, under the new key: one row stays (UNIQUE on list and
        // key), with the uses of both. What was used last gives the title, the amount (quantity and
        // unit go together) and the section; the other one fills the gaps.
        const [last, first] = String(row.last_used) > String(there.last_used) ? [row, there] : [there, row];
        const amount = last.quantity != null ? last : first;
        d.run(
          `UPDATE item_history
           SET uses = ?, last_used = ?, title = ?, item_category_id = ?, quantity = ?, unit = ?
           WHERE id = ?`,
          there.uses + row.uses, last.last_used, last.title,
          last.item_category_id ?? first.item_category_id, amount.quantity, amount.unit, there.id,
        );
        d.run('DELETE FROM item_history WHERE id = ?', row.id);
        merged += 1;
      }
      console.log(`[db] migration: ${stale.length} remembered products re-keyed (letters, digits and emoji of any script), ${merged} merged into an existing one`);
    },
  },
  {
    version: 21,
    name: 'import-refs',
    up(d) {
      // What an import from another app brought in (import.js, Microsoft To Do first), by its id
      // there (`ref`): a list seen again takes the new tasks into the one it made, and a task seen
      // again is not made twice, even from the trash. One row per thing brought in: its task, its
      // list, or, under ref ":group", the group a source's lists go in. Each goes with what it
      // points at, so a task purged from the trash comes in again with the next import. The
      // references are indexed for those deletions, which look the rows up by them.
      d.exec(`
CREATE TABLE IF NOT EXISTS tasks_import_refs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source     TEXT NOT NULL,
  ref        TEXT NOT NULL,
  group_id   INTEGER REFERENCES list_groups(id) ON DELETE CASCADE,
  list_id    INTEGER REFERENCES lists(id) ON DELETE CASCADE,
  task_id    INTEGER REFERENCES tasks_tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (user_id, source, ref)
);
CREATE INDEX IF NOT EXISTS idx_tasks_import_refs_group ON tasks_import_refs(group_id) WHERE group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_import_refs_list ON tasks_import_refs(list_id) WHERE list_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_import_refs_task ON tasks_import_refs(task_id) WHERE task_id IS NOT NULL;
      `);
    },
  },
];
