import Database from "better-sqlite3";

/**
 * Schema migrations for loginDatabase.db.
 *
 * Every step is idempotent: it looks at the current schema first and only
 * changes what is missing, so running the whole list again (on every start-up,
 * or by hand with `npm run migrate`) is a no-op. Steps only ever add columns,
 * tables or indexes; existing rows keep their values (new columns default to
 * NULL, which means "not deleted").
 */

export type MigrationReport = { applied: string[] };

type Step = { name: string, run: (db: Database.Database) => boolean };

function hasTable(db: Database.Database, table: string): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?;`).get(table) !== undefined;
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  // `table` is always one of the fixed names below, never caller input.
  const columns = db.prepare(`PRAGMA table_info(${table});`).all() as Array<{ name: string }>;
  return columns.some((c) => c.name === column);
}

/** Features that must start 未上線 on every existing database (step 11). */
const FEATURE_KEYS_DEFAULT_OFF = ["makeup", "missed_punch_notice"];

const STEPS: Step[] = [
  {
    // Soft delete for single clock-in punches (issue #30).
    name: "clockinrecord soft-delete columns",
    run: (db) => {
      let changed = false;
      if (!hasTable(db, "clockinrecord")) {
        // Same shape as the production table; only reached on an empty database.
        db.exec(`CREATE TABLE clockinrecord (id TEXT NOT NULL,name TEXT NOT NULL,date DATETIME DEFAULT (strftime('%Y-%m-%d', 'now', '+8 hours')),num INT DEFAULT 1,clockin DATETIME,clockout DATETIME);`);
        changed = true;
      }
      for (const column of ["deleted_at", "deleted_by", "delete_reason"]) {
        if (!hasColumn(db, "clockinrecord", column)) {
          db.exec(`ALTER TABLE clockinrecord ADD COLUMN ${column} TEXT DEFAULT NULL;`);
          changed = true;
        }
      }
      return changed;
    },
  },
  {
    name: "clockin_punch_audit table",
    run: (db) => {
      if (hasTable(db, "clockin_punch_audit")) return false;
      db.exec(`
        CREATE TABLE clockin_punch_audit (
          audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
          action TEXT NOT NULL CHECK (action IN ('delete', 'restore')),
          punch_id TEXT NOT NULL,
          punch_date TEXT NOT NULL,
          punch_num INTEGER NOT NULL,
          clockin TEXT,
          clockout TEXT,
          actor_id TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          reason TEXT NOT NULL,
          acted_at TEXT NOT NULL
        );
      `);
      return true;
    },
  },
  {
    name: "clockinrecord (id, date) index",
    run: (db) => {
      const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_clockinrecord_id_date';`).get() !== undefined;
      if (exists) return false;
      // Not UNIQUE: old data is not guaranteed to be free of duplicates.
      db.exec(`CREATE INDEX idx_clockinrecord_id_date ON clockinrecord (id, date);`);
      return true;
    },
  },
  // Steps 1-3 above belong to the punch soft delete. Steps 4-7 below add the
  // missed-punch notice and the make-up (補登) request; new steps go after them.
  {
    // 4. Make-up punch requests filed by employees, reviewed by admins.
    name: "makeup_request table",
    run: (db) => {
      if (hasTable(db, "makeup_request")) return false;
      db.exec(`
        CREATE TABLE makeup_request (
          request_id INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL,
          name TEXT NOT NULL,
          department TEXT NOT NULL,
          missed_date TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('in', 'out', 'both')),
          clockin TEXT,
          clockout TEXT,
          reason TEXT NOT NULL,
          applied_at TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected')),
          reviewer_id TEXT,
          reviewer_name TEXT,
          reviewed_at TEXT,
          review_note TEXT,
          punch_num INTEGER
        );
        CREATE INDEX idx_makeup_request_id_date ON makeup_request (id, missed_date);
        CREATE INDEX idx_makeup_request_state ON makeup_request (state);
      `);
      return true;
    },
  },
  {
    // 5. Who did what to which make-up request, and why.
    name: "makeup_audit table",
    run: (db) => {
      if (hasTable(db, "makeup_audit")) return false;
      db.exec(`
        CREATE TABLE makeup_audit (
          audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
          request_id INTEGER NOT NULL,
          action TEXT NOT NULL CHECK (action IN ('submit', 'approve', 'reject')),
          actor_id TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          reason TEXT NOT NULL,
          acted_at TEXT NOT NULL
        );
        CREATE INDEX idx_makeup_audit_request ON makeup_audit (request_id);
      `);
      return true;
    },
  },
  {
    // 6. A punch created by an approved make-up request points back at it;
    //    NULL (every existing row) means an ordinary punch.
    name: "clockinrecord makeup_request_id column",
    run: (db) => {
      if (hasColumn(db, "clockinrecord", "makeup_request_id")) return false;
      db.exec(`ALTER TABLE clockinrecord ADD COLUMN makeup_request_id INTEGER DEFAULT NULL;`);
      return true;
    },
  },
  {
    // 7. One row per employee and day the missed-punch notice was handled,
    //    so a re-run never mails the same person about the same day twice.
    name: "missed_punch_notice table",
    run: (db) => {
      if (hasTable(db, "missed_punch_notice")) return false;
      db.exec(`
        CREATE TABLE missed_punch_notice (
          id TEXT NOT NULL,
          date TEXT NOT NULL,
          kind TEXT NOT NULL,
          channel TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (id, date)
        );
      `);
      return true;
    },
  },
  {
    // 8. Deleting only the 上班 or only the 下班 half of a punch: the half's
    //    time moves into deleted_clockin / deleted_clockout (so root can put
    //    it back), and the audit row says which half (NULL = the whole punch).
    name: "clockinrecord half-delete columns",
    run: (db) => {
      let changed = false;
      for (const column of ["deleted_clockin", "deleted_clockout"]) {
        if (!hasColumn(db, "clockinrecord", column)) {
          db.exec(`ALTER TABLE clockinrecord ADD COLUMN ${column} TEXT DEFAULT NULL;`);
          changed = true;
        }
      }
      if (!hasColumn(db, "clockin_punch_audit", "part")) {
        db.exec(`ALTER TABLE clockin_punch_audit ADD COLUMN part TEXT DEFAULT NULL;`);
        changed = true;
      }
      return changed;
    },
  },
  {
    // 9. 功能管理：每個功能一筆設定（沒有設定時用程式登記的預設值），
    //    每次修改寫一筆 feature_audit。
    name: "feature_flag and feature_audit tables",
    run: (db) => {
      let changed = false;
      if (!hasTable(db, "feature_flag")) {
        db.exec(`
          CREATE TABLE feature_flag (
            key TEXT PRIMARY KEY,
            enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
            start_at TEXT,
            updated_by TEXT NOT NULL,
            updated_by_name TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
        `);
        changed = true;
      }
      if (!hasTable(db, "feature_audit")) {
        db.exec(`
          CREATE TABLE feature_audit (
            audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
            key TEXT NOT NULL,
            enabled INTEGER NOT NULL,
            start_at TEXT,
            actor_id TEXT NOT NULL,
            actor_name TEXT NOT NULL,
            acted_at TEXT NOT NULL
          );
          CREATE INDEX idx_feature_audit_key ON feature_audit (key);
        `);
        changed = true;
      }
      return changed;
    },
  },
  {
    // 10. 公告：可排程發布與下架；刪除為軟刪除（deleted_at）。
    name: "announcement table",
    run: (db) => {
      if (hasTable(db, "announcement")) return false;
      db.exec(`
        CREATE TABLE announcement (
          announcement_id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          audience TEXT NOT NULL CHECK (audience IN ('all', 'employee', 'admin')),
          publish_at TEXT NOT NULL,
          expire_at TEXT,
          pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
          created_by TEXT NOT NULL,
          created_by_name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_by TEXT NOT NULL,
          updated_by_name TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT,
          deleted_by TEXT
        );
        CREATE INDEX idx_announcement_publish ON announcement (publish_at);
      `);
      return true;
    },
  },
  {
    // 11. 補打卡申請與未打卡通知信預設關閉（一次性）。
    //     更新既有資料庫時，把 makeup 與 missed_punch_notice 兩個功能旗標中
    //     已經是上線（舊的「2026-12-01 上線」系統初始設定，或已被開成立即／
    //     排定上線）的，一律改回未上線並各寫一筆 feature_audit，之後由主管在
    //     功能管理手動開啟。沒有 feature_flag 列的資料庫不用改：第一次啟動時
    //     ensureFeatureFlags 本來就只寫未上線。
    //     這是「資料」遷移，不是看 schema 就能判斷已做過，所以用 data_migration
    //     表記錄已執行；記錄之後主管再開啟的功能不會被後續啟動關掉。
    name: "feature flags default off (makeup, missed_punch_notice)",
    run: (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS data_migration (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);`);
      const stepName = "feature flags default off";
      if (db.prepare(`SELECT 1 FROM data_migration WHERE name = ?;`).get(stepName) !== undefined) return false;
      const actorId = "system";
      const actorName = "系統更新（預設關閉，請主管手動開啟）";
      for (const key of FEATURE_KEYS_DEFAULT_OFF) {
        const live = db.prepare(`SELECT 1 FROM feature_flag WHERE key = ? AND enabled = 1;`).get(key) !== undefined;
        if (!live) continue;
        db.prepare(
          `UPDATE feature_flag SET enabled = 0, start_at = NULL, updated_by = ?, updated_by_name = ?,
             updated_at = strftime('%Y-%m-%d %H:%M:%S', 'now', '+8 hours') WHERE key = ?;`
        ).run(actorId, actorName, key);
        db.prepare(
          `INSERT INTO feature_audit (key, enabled, start_at, actor_id, actor_name, acted_at)
           VALUES (?, 0, NULL, ?, ?, strftime('%Y-%m-%d %H:%M:%S', 'now', '+8 hours'));`
        ).run(key, actorId, actorName);
      }
      db.prepare(`INSERT INTO data_migration (name, applied_at) VALUES (?, strftime('%Y-%m-%d %H:%M:%S', 'now', '+8 hours'));`).run(stepName);
      return true;
    },
  },
];

/** Bring the schema up to date. Runs in one transaction: all steps or none. */
export function runMigrations(db: Database.Database): MigrationReport {
  const applied: string[] = [];
  db.transaction(() => {
    for (const step of STEPS) {
      if (step.run(db)) applied.push(step.name);
    }
  })();
  return { applied };
}
