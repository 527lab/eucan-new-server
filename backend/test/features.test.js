'use strict';

// 功能管理（發布排定）、公告，以及未打卡通知改為每天 23:30 檢查當天。
// All people are harness fixtures in a throw-away database.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Database = require('better-sqlite3');
const { startServer, inWorkdir, session } = require('../testlib/harness');

const admin = session('admin1');
const employee = session('emp1');

// ---- pure helpers -----------------------------------------------------------

test('features: release state follows readiness, the switch and the launch time; FEATURE_OVERRIDES wins', async () => {
  await inWorkdir(async ({ load }) => {
    const f = load('plugins/features.js');
    assert.equal(f.taipeiMinute(new Date('2026-11-30T16:00:00Z')), '2026-12-01 00:00');
    assert.equal(f.normalizeMinute('2026-12-01T00:00'), '2026-12-01 00:00');
    assert.equal(f.normalizeMinute(' 2026-12-01 23:30 '), '2026-12-01 23:30');
    for (const bad of ['2026-02-30 10:00', '2026-12-01 24:00', '2026-12-01', 'tomorrow', 5, null]) {
      assert.equal(f.normalizeMinute(bad), null, String(bad));
    }

    const row = (enabled, start) => ({ key: 'makeup', enabled: enabled ? 1 : 0, start_at: start, updated_by: 'a', updated_by_name: 'A', updated_at: 'x' });
    const env = {};
    // No row yet: the first-start setting is 未上線 (initialLaunchAt null), at any time.
    assert.deepEqual(f.FEATURES.map((d) => [d.key, d.initialLaunchAt]), [['makeup', null], ['missed_punch_notice', null]]);
    assert.deepEqual(f.settingOf('makeup', undefined), { enabled: false, startAt: null });
    assert.equal(f.featureActiveAt('makeup', undefined, '2026-11-30 23:59', env), false);
    assert.equal(f.featureActiveAt('missed_punch_notice', undefined, '2099-01-01 00:00', env), false);
    assert.equal(f.featureActiveAt('makeup', row(true, null), '2000-01-01 00:00', env), true);
    assert.equal(f.featureActiveAt('makeup', row(false, null), '2099-01-01 00:00', env), false);
    assert.equal(f.featureActiveAt('makeup', row(true, '2027-01-01 08:00'), '2027-01-01 07:59', env), false);
    assert.equal(f.featureActiveAt('makeup', row(true, '2027-01-01 08:00'), '2027-01-01 08:00', env), true);
    // Overrides: on/off beat the stored row; unknown keys and junk are ignored.
    assert.equal(f.featureActiveAt('makeup', row(false, null), '2000-01-01 00:00', { FEATURE_OVERRIDES: 'makeup=on' }), true);
    assert.equal(f.featureActiveAt('makeup', row(true, null), '2000-01-01 00:00', { FEATURE_OVERRIDES: 'missed_punch_notice=on, makeup = off' }), false);
    assert.equal(f.featureOverrides({ FEATURE_OVERRIDES: 'nope=on,makeup=maybe' }).size, 0);

    // Release state as managers see it; a feature still in development is never live.
    const ready = f.featureDefinition('makeup');
    const developing = { ...ready, ready: false };
    const at = '2026-12-01 00:00';
    assert.equal(f.releaseState(ready, { enabled: false, startAt: null }, at), 'off');
    assert.equal(f.releaseState(ready, { enabled: true, startAt: '2026-12-02 00:00' }, at), 'scheduled');
    assert.equal(f.releaseState(ready, { enabled: true, startAt: at }, at), 'live');
    assert.equal(f.releaseState(ready, { enabled: true, startAt: null }, at), 'live');
    assert.equal(f.releaseState(developing, { enabled: true, startAt: null }, at), 'developing');

    // Manager actions.
    assert.deepEqual(f.applyReleaseAction(ready, 'schedule', '2026-12-03T08:00', at), { ok: true, setting: { enabled: true, startAt: '2026-12-03 08:00' } });
    // 立即上線 records the actual launch minute, not null.
    assert.deepEqual(f.applyReleaseAction(ready, 'launch', null, at), { ok: true, setting: { enabled: true, startAt: at } });
    assert.deepEqual(f.applyReleaseAction(ready, 'stop', null, at), { ok: true, setting: { enabled: false, startAt: null } });
    assert.equal(f.applyReleaseAction(ready, 'schedule', at, at).status, 400); // not in the future
    assert.equal(f.applyReleaseAction(ready, 'schedule', 'soon', at).message, '上線時間不正確');
    assert.equal(f.applyReleaseAction(ready, 'explode', null, at).status, 400);
    assert.equal(f.applyReleaseAction(developing, 'schedule', '2026-12-03 08:00', at).status, 409);
    assert.equal(f.applyReleaseAction(developing, 'launch', null, at).status, 409);
    assert.equal(f.applyReleaseAction(developing, 'stop', null, at).ok, true);

    // The change log in words.
    const off = { enabled: false, startAt: null };
    const plan = (s) => ({ enabled: true, startAt: s });
    assert.equal(f.describeChange(null, plan('2026-12-01 00:00'), '2026-11-25 00:00'), '排定 2026-12-01 00:00 上線');
    assert.equal(f.describeChange(plan('2026-12-01 00:00'), plan('2026-12-03 00:00'), '2026-11-26 10:00'), '上線時間從 2026-12-01 00:00 改為 2026-12-03 00:00');
    assert.equal(f.describeChange(plan('2026-12-01 00:00'), off, '2026-11-26 10:00'), '取消排定（原定 2026-12-01 00:00 上線）');
    assert.equal(f.describeChange(plan('2026-12-01 00:00'), off, '2026-12-05 10:00'), '下架');
    assert.equal(f.describeChange(off, plan(null), '2026-12-05 10:00'), '立即上線');
    assert.equal(f.describeChange(off, plan('2026-12-05 10:00'), '2026-12-05 10:00'), '立即上線');
    // A launch with its time recorded still reads 立即上線 and is live (not scheduled).
    const launched = f.applyReleaseAction(ready, 'launch', null, '2026-12-05 10:00').setting;
    assert.equal(f.releaseState(ready, launched, '2026-12-05 10:00'), 'live');
    assert.equal(f.describeChange(null, off, '2026-12-05 10:00'), '設為未上線');
  });
});

test('missed-punch timing: checked at 23:30 Taipei the same day; start-up catches up yesterday; cards include today after 23:30', async () => {
  await inWorkdir(async ({ load }) => {
    const job = load('plugins/missed_punch.js');
    assert.equal(job.NOTICE_TIME, '23:30');
    // 2026-12-01 23:29 Taipei = 15:29 UTC.
    const before = new Date('2026-12-01T15:29:00Z');
    const after = new Date('2026-12-01T15:31:00Z');
    assert.equal(job.pastNoticeTime(before), false);
    assert.equal(job.pastNoticeTime(after), true);
    assert.equal(job.msUntilNextNoticeTime(before), 61 * 1000);
    assert.equal(job.msUntilNextNoticeTime(after), (24 * 60 - 1) * 60 * 1000 + 1000);
    // 00:10 Taipei on 2 Dec waits until 23:30 that day.
    assert.equal(job.msUntilNextNoticeTime(new Date('2026-12-01T16:10:00Z')), (23 * 60 + 20) * 60 * 1000 + 1000);

    assert.deepEqual(job.startupCheckDates(before), ['2026-11-30']);
    assert.deepEqual(job.startupCheckDates(after), ['2026-11-30', '2026-12-01']);
    assert.equal(job.makeupCardsBefore(before), '2026-12-01');
    assert.equal(job.makeupCardsBefore(after), '2026-12-02');
  });
});

test('missed-punch notice feature: first start is 未上線; a stored setting or an override decides otherwise', async () => {
  await inWorkdir(async ({ load }) => {
    const { sql } = load('plugins/sql.js');
    const job = load('plugins/missed_punch.js');
    const f = load('plugins/features.js');
    const db = new sql();
    const saved = process.env.FEATURE_OVERRIDES;
    delete process.env.FEATURE_OVERRIDES;
    try {
      // First start wrote one row per feature, recorded as 系統初始設定.
      const initial = db.featureAudit();
      assert.deepEqual(initial.map((a) => [a.key, a.enabled, a.start_at, a.actor_name]), [
        ['makeup', 0, null, '系統初始設定'],
        ['missed_punch_notice', 0, null, '系統初始設定'],
      ]);
      // Starting again adds nothing.
      new sql().close();
      assert.equal(db.featureAudit().length, 2);

      // Nothing is live until a manager schedules or launches it, whatever the date.
      assert.equal(job.noticeFeatureOn(db, '2026-11-30'), false);
      assert.equal(job.noticeFeatureOn(db, '2026-12-01'), false);
      assert.equal(job.noticeFeatureOn(db, '2099-01-01'), false);

      const lines = [];
      const log = { logFormat: (m) => lines.push(String(m)) };
      const report = await job.runMissedPunchCheck(db, log, { date: '2026-11-30', isWorkingDay: async () => true });
      assert.equal(report.skipped, 'feature-off');
      assert.deepEqual(report.notified, []);

      db.setFeatureFlag('missed_punch_notice', false, null, { id: 'admin1', name: 'Admin One' });
      assert.equal(job.noticeFeatureOn(db, '2026-12-01'), false);
      // 立即上線 at 2026-12-05 10:00: days before it are not covered, that day and later are.
      const launch = f.applyReleaseAction(f.featureDefinition('missed_punch_notice'), 'launch', null, '2026-12-05 10:00').setting;
      db.setFeatureFlag('missed_punch_notice', launch.enabled, launch.startAt, { id: 'admin1', name: 'Admin One' });
      assert.equal(db.featureFlag('missed_punch_notice').start_at, '2026-12-05 10:00');
      assert.equal(job.noticeFeatureOn(db, '2026-12-04'), false);
      assert.equal(job.noticeFeatureOn(db, '2026-12-05'), true);
      assert.equal(job.noticeFeatureOn(db, '2026-12-06'), true);
      const lateLog = { logFormat: () => {} };
      const retro = await job.runMissedPunchCheck(db, lateLog, { date: '2026-12-04', isWorkingDay: async () => true });
      assert.equal(retro.skipped, 'feature-off');
      assert.deepEqual(retro.notified, []);
      db.setFeatureFlag('missed_punch_notice', true, '2026-12-03 00:00', { id: 'admin1', name: 'Admin One' });
      assert.equal(job.noticeFeatureOn(db, '2026-12-02'), false);
      assert.equal(job.noticeFeatureOn(db, '2026-12-03'), true);
      // The day is judged at its own 23:30: a launch at 23:00 still covers that day.
      db.setFeatureFlag('missed_punch_notice', true, '2026-12-05 23:00', { id: 'admin1', name: 'Admin One' });
      assert.equal(job.noticeFeatureOn(db, '2026-12-05'), true);

      process.env.FEATURE_OVERRIDES = 'missed_punch_notice=off';
      assert.equal(job.noticeFeatureOn(db, '2026-12-05'), false);

      const audit = db.featureAudit();
      assert.equal(audit.length, 6);
      assert.equal(audit[5].start_at, '2026-12-05 23:00'); // oldest first
    } finally {
      if (saved === undefined) delete process.env.FEATURE_OVERRIDES; else process.env.FEATURE_OVERRIDES = saved;
      db.close();
    }
  });
});

// ---- 預設關閉（eucan#4） ------------------------------------------------------

test('default off: no row, a broken row, or an unreadable store all read as 未上線', async () => {
  await inWorkdir(async ({ load }) => {
    const f = load('plugins/features.js');
    const env = {};
    const row = (enabled, start) => ({ key: 'makeup', enabled, start_at: start, updated_by: 'a', updated_by_name: 'A', updated_at: 'x' });
    for (const key of ['makeup', 'missed_punch_notice']) {
      assert.equal(f.featureDefinition(key).initialLaunchAt, null);
      assert.deepEqual(f.settingOf(key, undefined), { enabled: false, startAt: null });
      // No code-side date ever opens a feature, however late the clock is.
      assert.equal(f.featureActiveAt(key, undefined, '2099-12-31 23:59', env), false);
    }
    // Broken rows fail closed: junk launch time, enabled other than 1.
    for (const bad of [row(1, 'soon'), row(1, '2026-02-30 10:00'), row(1, ''), row(2, null), row(null, null), row('1', null), row(0, '2026-12-01 00:00')]) {
      assert.equal(f.featureActiveAt('makeup', bad, '2099-01-01 00:00', env), false, JSON.stringify(bad));
    }
    // A well-formed row still works, and the T-form of a time is read as the same minute.
    assert.equal(f.featureActiveAt('makeup', row(1, null), '2099-01-01 00:00', env), true);
    assert.equal(f.featureActiveAt('makeup', row(1, '2026-12-01T00:00'), '2026-12-01 00:00', env), true);

    // isFeatureOn: a store that throws, or a time that is not a time, is off.
    const throwing = { featureFlag: () => { throw new Error('no such table: feature_flag'); } };
    const alwaysOn = { featureFlag: () => row(1, null) };
    const saved = process.env.FEATURE_OVERRIDES;
    delete process.env.FEATURE_OVERRIDES;
    try {
      assert.equal(f.isFeatureOn(throwing, 'makeup'), false);
      assert.equal(f.isFeatureOn(alwaysOn, 'makeup'), true);
      assert.equal(f.isFeatureOn(alwaysOn, 'makeup', 'garbage'), false);
      assert.equal(f.isFeatureOn(alwaysOn, 'makeup', new Date(NaN)), false);
    } finally {
      if (saved === undefined) delete process.env.FEATURE_OVERRIDES; else process.env.FEATURE_OVERRIDES = saved;
    }
  });
});

test('default off: the missed-punch check sends nothing (no SMTP, no outbox) while the feature is off or unreadable', async () => {
  await inWorkdir(async ({ load }) => {
    const { sql } = load('plugins/sql.js');
    const job = load('plugins/missed_punch.js');
    const db = new sql();
    const saved = process.env.FEATURE_OVERRIDES;
    delete process.env.FEATURE_OVERRIDES;
    try {
      let sent = 0;
      const sender = async () => { sent += 1; return {}; };
      const log = { logFormat: () => {} };
      const run = (store) => job.runMissedPunchCheck(store, log, {
        date: '2026-12-02', sender, isWorkingDay: async () => true,
        config: { realSend: true, link: 'https://example.invalid', outboxDir: path.join(process.cwd(), 'outbox-should-stay-empty') },
      });
      const report = await run(db);
      assert.equal(report.skipped, 'feature-off');
      assert.deepEqual([report.notified, report.failed, report.noEmail, report.alreadyNotified], [[], [], [], []]);
      // The table cannot be read: same answer, no exception.
      const unreadable = Object.create(db);
      unreadable.featureFlag = () => { throw new Error('database is locked'); };
      assert.equal((await run(unreadable)).skipped, 'feature-off');
      assert.equal(sent, 0);
      assert.equal(require('node:fs').existsSync(path.join(process.cwd(), 'outbox-should-stay-empty')), false);
    } finally {
      if (saved === undefined) delete process.env.FEATURE_OVERRIDES; else process.env.FEATURE_OVERRIDES = saved;
      db.close();
    }
  });
});

test('migration: makeup and missed_punch_notice are turned off once on an existing database, and a manager can turn them on again', async () => {
  await inWorkdir(async ({ cwd, load }) => {
    const file = path.join(cwd, 'databases', 'loginDatabase.db');
    const MIGRATION = 'feature flags default off (makeup, missed_punch_notice)';
    const { sql } = load('plugins/sql.js');
    const { runMigrations } = load('plugins/migrations.js');
    const f = load('plugins/features.js');
    const saved = process.env.FEATURE_OVERRIDES;
    delete process.env.FEATURE_OVERRIDES;
    try {
      // A brand-new database: both off, recorded by 系統初始設定, and the migration changed nothing.
      new sql().close();
      const peek = (q) => { const raw = new Database(file, { readonly: true }); try { return raw.prepare(q).all(); } finally { raw.close(); } };
      assert.deepEqual(peek('SELECT key, enabled, start_at, updated_by_name FROM feature_flag ORDER BY key'), [
        { key: 'makeup', enabled: 0, start_at: null, updated_by_name: '系統初始設定' },
        { key: 'missed_punch_notice', enabled: 0, start_at: null, updated_by_name: '系統初始設定' },
      ]);
      assert.equal(peek('SELECT COUNT(*) AS n FROM feature_audit')[0].n, 2);

      // Simulate a database updated from the old build: the 12/1 seed for notice, a manager's immediate launch
      // for makeup, a feature of someone else's key left alone, and the one-time marker not yet written.
      const raw = new Database(file);
      try {
        raw.exec(`
          DELETE FROM data_migration;
          UPDATE feature_flag SET enabled = 1, start_at = '2026-12-01 00:00', updated_by = 'system', updated_by_name = '系統初始設定' WHERE key = 'missed_punch_notice';
          UPDATE feature_flag SET enabled = 1, start_at = '2026-12-05 10:00', updated_by = 'admin1', updated_by_name = 'Admin One' WHERE key = 'makeup';
        `);
      } finally {
        raw.close();
      }
      const db = new sql(); // start-up runs the migration
      try {
        assert.deepEqual(db.featureFlag('makeup') && [db.featureFlag('makeup').enabled, db.featureFlag('makeup').start_at], [0, null]);
        assert.deepEqual([db.featureFlag('missed_punch_notice').enabled, db.featureFlag('missed_punch_notice').start_at], [0, null]);
        assert.equal(f.isFeatureOn(db, 'makeup', '2099-01-01 00:00'), false);
        assert.equal(f.isFeatureOn(db, 'missed_punch_notice', '2099-01-01 00:00'), false);
        // Each one got an audit row by the system, readable as a sentence.
        const audit = db.featureAudit().filter((a) => a.actor_name.startsWith('系統更新'));
        assert.deepEqual(audit.map((a) => [a.key, a.enabled, a.start_at, a.actor_id]).sort(), [
          ['makeup', 0, null, 'system'], ['missed_punch_notice', 0, null, 'system'],
        ]);
        assert.equal(f.describeChange({ enabled: true, startAt: '2026-12-05 10:00' }, { enabled: false, startAt: null }, '2026-12-06 10:00'), '下架');

        // A manager turns them on by hand: they are live.
        db.setFeatureFlag('makeup', true, '2026-12-07 08:00', { id: 'admin1', name: 'Admin One' });
        db.setFeatureFlag('missed_punch_notice', true, null, { id: 'admin1', name: 'Admin One' });
        assert.equal(f.isFeatureOn(db, 'makeup', '2026-12-07 08:00'), true);
        assert.equal(f.isFeatureOn(db, 'makeup', '2026-12-07 07:59'), false);
        assert.equal(f.isFeatureOn(db, 'missed_punch_notice', '2026-12-07 08:00'), true);
      } finally {
        db.close();
      }

      // Restarting (and running the migration list again) never turns a manager's launch off again.
      const again = new sql();
      try {
        assert.equal(again.featureFlag('makeup').enabled, 1);
        assert.equal(again.featureFlag('missed_punch_notice').enabled, 1);
      } finally {
        again.close();
      }
      const check = new Database(file);
      try {
        assert.deepEqual(runMigrations(check).applied, []);
        assert.equal(check.prepare(`SELECT COUNT(*) AS n FROM data_migration WHERE name = 'feature flags default off'`).get().n, 1);
      } finally {
        check.close();
      }

      // A database with no feature tables at all (production today): the tables are created,
      // the migration is recorded without touching anything, and the first start writes both rows off.
      const legacy = path.join(cwd, 'databases', 'legacy.db');
      const l = new Database(legacy);
      try {
        l.exec(`CREATE TABLE clockinrecord (id TEXT NOT NULL,name TEXT NOT NULL,date DATETIME,num INT DEFAULT 1,clockin DATETIME,clockout DATETIME);`);
        const applied = runMigrations(l).applied;
        assert.ok(applied.includes(MIGRATION), applied.join('; '));
        assert.equal(l.prepare('SELECT COUNT(*) AS n FROM feature_flag').get().n, 0);
        assert.equal(l.prepare('SELECT COUNT(*) AS n FROM feature_audit').get().n, 0);
        assert.deepEqual(runMigrations(l).applied, []);
      } finally {
        l.close();
      }
    } finally {
      if (saved === undefined) delete process.env.FEATURE_OVERRIDES; else process.env.FEATURE_OVERRIDES = saved;
    }
  });
});

test('docker-compose-dev.yml keeps real mail off by default (MAIL_TEST_MODE or MAIL_DISABLED)', () => {
  const compose = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'docker-compose-dev.yml'), 'utf8');
  assert.match(compose, /^\s+(MAIL_TEST_MODE|MAIL_DISABLED):\s*"?1"?\s*$/m);
});

test('announcements: validation of the admin form', async () => {
  await inWorkdir(async ({ load }) => {
    const { validateAnnouncement, audiencesFor } = load('plugins/announcements.js');
    const good = { title: ' 12/1 起啟用未打卡通知 ', body: '第一行\r\n第二行', audience: 'employee', publishAt: '2026-11-26T09:00', expireAt: '', pinned: true };
    const ok = validateAnnouncement(good);
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.value, { title: '12/1 起啟用未打卡通知', body: '第一行\n第二行', audience: 'employee', publishAt: '2026-11-26 09:00', expireAt: null, pinned: true });
    assert.equal(validateAnnouncement({ ...good, audience: undefined }).value.audience, 'all');

    const bad = (patch) => validateAnnouncement({ ...good, ...patch });
    assert.equal(bad({ title: '  ' }).message, '請填寫標題');
    assert.equal(bad({ title: 'x'.repeat(101) }).ok, false);
    assert.equal(bad({ body: '' }).message, '請填寫內容');
    assert.equal(bad({ body: 'x'.repeat(2001) }).ok, false);
    assert.equal(bad({ audience: 'root' }).message, '公告對象不正確');
    assert.equal(bad({ publishAt: 'soon' }).message, '發布時間不正確');
    assert.equal(bad({ expireAt: '2026-11-26 09:00' }).message, '下架時間必須晚於發布時間');
    assert.equal(bad({ expireAt: 'never' }).message, '下架時間不正確');

    assert.deepEqual(audiencesFor('employee'), ['all', 'employee']);
    assert.deepEqual(audiencesFor('admin'), ['all', 'admin']);
  });
});

// ---- endpoints --------------------------------------------------------------

async function withServer(fn) {
  // FEATURE_OVERRIDES cleared: these tests exercise the stored settings themselves.
  const server = await startServer({ env: { MISSED_PUNCH_CHECK: '0', FEATURE_OVERRIDES: '' } });
  try {
    await fn(server);
    assert.equal(await server.alive(), true, server.output());
  } finally {
    await server.stop();
  }
}

const release = (server, who, key, action, launchAt) =>
  server.post('/api/features/release', { ...who, key, action, launchAt });

test('feature endpoints: managers schedule, launch, cancel and take down releases; the log reads as sentences; the makeup pages follow', async () => {
  await withServer(async (server) => {
    // Employees can read what is live, but cannot manage.
    const flags = await server.get('/api/features', employee);
    assert.equal(flags.status, 200, flags.text);
    assert.deepEqual(Object.keys(flags.json.features).sort(), ['makeup', 'missed_punch_notice']);
    assert.equal((await server.get('/api/features', {})).status, 400);
    assert.equal((await server.get('/api/features', { account: 'emp1', cookie: 'wrong' })).status, 403);
    assert.equal((await server.get('/api/features/manage', employee)).status, 403);
    assert.equal((await release(server, employee, 'makeup', 'launch')).status, 403);

    // First start: both 未上線, recorded as 系統初始設定.
    const fresh = await server.get('/api/features/manage', admin);
    assert.equal(fresh.status, 200, fresh.text);
    const first = fresh.json.features.find((f) => f.key === 'makeup');
    assert.equal(first.ready, true);
    assert.equal(first.forced, null);
    assert.equal(first.updatedByName, '系統初始設定');
    assert.equal(first.state, 'off');
    assert.equal(first.launchAt, null);
    assert.equal(first.live, false);
    assert.deepEqual(fresh.json.history.map((h) => [h.name, h.actorName]), [
      ['未打卡通知信', '系統初始設定'],
      ['補打卡申請／補登審核', '系統初始設定'],
    ]);
    assert.ok(fresh.json.history.every((h) => h.text === '設為未上線'), JSON.stringify(fresh.json.history));

    // Take down: the navbar flag is false and the employee endpoints refuse.
    let res = await release(server, admin, 'makeup', 'stop');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.feature.state, 'off');
    assert.equal((await server.get('/api/features', employee)).json.features.makeup, false);
    const closed = await server.get('/api/makeup/mine', employee);
    assert.equal(closed.status, 403);
    assert.equal(closed.json.message, '補打卡功能尚未開放');
    const apply = await server.post('/api/makeup/apply', { ...employee, date: '2026-01-05', kind: 'in', time: '08:40', reason: '忘記打卡' });
    assert.equal(apply.status, 403);

    // Schedule in the future, then move it: not live yet.
    res = await release(server, admin, 'makeup', 'schedule', '2099-01-01T08:00');
    assert.equal(res.json.feature.state, 'scheduled');
    assert.equal(res.json.feature.launchAt, '2099-01-01 08:00');
    res = await release(server, admin, 'makeup', 'schedule', '2099-01-03 08:00');
    assert.equal(res.json.feature.launchAt, '2099-01-03 08:00');
    assert.equal((await server.get('/api/features', employee)).json.features.makeup, false);

    // A launch time that has passed is refused; launching now works.
    res = await release(server, admin, 'makeup', 'schedule', '2020-01-01 00:00');
    assert.equal(res.status, 400);
    assert.match(res.json.message, /立即上線/);
    res = await release(server, admin, 'makeup', 'launch');
    assert.equal(res.json.feature.state, 'live');
    // 立即上線 records the launch time (Taipei, to the minute) in the stored setting.
    assert.match(res.json.feature.launchAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.equal((await server.get('/api/features', employee)).json.features.makeup, true);
    assert.equal((await server.get('/api/makeup/mine', employee)).status, 200);

    // Bad input.
    assert.equal((await release(server, admin, 'nope', 'launch')).status, 400);
    assert.equal((await release(server, admin, 'makeup', 'explode')).status, 400);
    assert.equal((await release(server, admin, 'makeup', 'schedule', '2099-13-01 00:00')).json.message, '上線時間不正確');

    const manage = await server.get('/api/features/manage', admin);
    const makeup = manage.json.features.find((f) => f.key === 'makeup');
    assert.equal(makeup.updatedByName, 'Admin One');
    const ours = manage.json.history.filter((h) => h.actorName === 'Admin One').map((h) => h.text);
    assert.equal(ours.length, 4);
    assert.equal(ours[0], '立即上線'); // newest first
    assert.equal(ours[1], '上線時間從 2099-01-01 08:00 改為 2099-01-03 08:00');
    assert.equal(ours[2], '排定 2099-01-01 08:00 上線');
    assert.equal(ours[3], '設為未上線'); // stop on a feature that was never launched
    assert.equal(manage.json.history[0].name, '補打卡申請／補登審核');
  });
});

test('default off over HTTP: a fresh server refuses every make-up endpoint until a manager launches it', async () => {
  await withServer(async (server) => {
    const flags = await server.get('/api/features', employee);
    assert.deepEqual(flags.json.features, { makeup: false, missed_punch_notice: false });
    const manage = await server.get('/api/features/manage', admin);
    assert.ok(manage.json.features.every((f) => f.state === 'off' && f.live === false), manage.text);

    const closed = (res) => { assert.equal(res.status, 403, res.text); assert.equal(res.json.message, '補打卡功能尚未開放'); };
    closed(await server.get('/api/makeup/mine', employee));
    closed(await server.post('/api/makeup/apply', { ...employee, date: '2026-01-05', kind: 'in', time: '08:40', reason: '忘記打卡' }));
    closed(await server.get('/api/makeup/requests', { ...admin, state: 'all' }));
    closed(await server.get('/api/makeup/audit', { ...admin, requestId: 1 }));
    closed(await server.post('/api/makeup/review', { ...admin, requestId: 1, decision: 'approve' }));
    // Still nothing filed behind the closed door.
    assert.equal((await release(server, admin, 'makeup', 'launch')).status, 200);
    const open = await server.get('/api/makeup/requests', { ...admin, state: 'all' });
    assert.equal(open.status, 200, open.text);
    assert.deepEqual(open.json.requests, []);
    assert.equal((await server.get('/api/makeup/mine', employee)).status, 200);
    // The notice feature is a separate switch and stayed off.
    assert.equal((await server.get('/api/features', employee)).json.features.missed_punch_notice, false);
  });
});

test('feature endpoints: FEATURE_OVERRIDES is reported and beats the stored setting', async () => {
  const server = await startServer({ env: { MISSED_PUNCH_CHECK: '0', FEATURE_OVERRIDES: 'makeup=off' } });
  try {
    assert.equal((await release(server, admin, 'makeup', 'launch')).status, 200);
    assert.equal((await server.get('/api/features', employee)).json.features.makeup, false);
    const makeup = (await server.get('/api/features/manage', admin)).json.features.find((f) => f.key === 'makeup');
    assert.equal(makeup.forced, false);
    assert.equal(makeup.state, 'live'); // the stored setting, shown as saved
    assert.equal(makeup.live, false);
  } finally {
    await server.stop();
  }
});

test('announcement endpoints: admins publish, schedule, edit and delete; each side sees its own audience', async () => {
  await withServer(async (server) => {
    const save = (who, form) => server.post('/api/announcements/save', { ...who, ...form });
    const base = { body: '內容', publishAt: '2020-01-01 09:00', expireAt: null, pinned: false };

    assert.equal((await save(employee, { ...base, title: 'x', audience: 'all' })).status, 403);
    assert.equal((await server.get('/api/announcements/manage', employee)).status, 403);
    assert.equal((await save(admin, { ...base, title: '', audience: 'all' })).json.message, '請填寫標題');

    const created = {};
    for (const [name, form] of Object.entries({
      all: { ...base, title: '全體公告', audience: 'all' },
      pinned: { ...base, title: '置頂公告', audience: 'all', publishAt: '2019-01-01 09:00', pinned: true },
      emp: { ...base, title: '員工公告', audience: 'employee' },
      adm: { ...base, title: '主管公告', audience: 'admin' },
      later: { ...base, title: '排程公告', audience: 'all', publishAt: '2099-01-01 00:00' },
      gone: { ...base, title: '已下架公告', audience: 'all', expireAt: '2020-06-01 00:00' },
    })) {
      const res = await save(admin, form);
      assert.equal(res.status, 200, res.text);
      created[name] = res.json.announcement;
    }
    assert.equal(created.later.status, 'scheduled');
    assert.equal(created.gone.status, 'expired');
    assert.equal(created.all.status, 'published');

    const titles = async (who) => (await server.get('/api/announcements', who)).json.announcements.map((a) => a.title);
    // Pinned first, then newest publish time (same time: newest first); never
    // the scheduled or expired one, never the other side's.
    assert.deepEqual(await titles(employee), ['置頂公告', '員工公告', '全體公告']);
    assert.deepEqual(await titles(admin), ['置頂公告', '主管公告', '全體公告']);

    // Edit: moving the employee notice to admins only.
    const edited = await save(admin, { ...base, id: created.emp.id, title: '員工公告（改）', audience: 'admin' });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.json.announcement.updatedByName, 'Admin One');
    assert.ok(!(await titles(employee)).includes('員工公告（改）'));
    assert.ok((await titles(admin)).includes('員工公告（改）'));
    assert.equal((await save(admin, { ...base, id: 999999, title: 'x', audience: 'all' })).status, 404);

    // Delete hides it everywhere; deleting again is a 404.
    assert.equal((await server.post('/api/announcements/delete', { ...admin, id: created.all.id })).status, 200);
    assert.ok(!(await titles(employee)).includes('全體公告'));
    assert.equal((await server.post('/api/announcements/delete', { ...admin, id: created.all.id })).status, 404);
    assert.equal((await server.post('/api/announcements/delete', { ...employee, id: created.pinned.id })).status, 403);

    const manage = await server.get('/api/announcements/manage', admin);
    assert.equal(manage.status, 200);
    assert.deepEqual(manage.json.announcements.map((a) => a.title).sort(), ['主管公告', '員工公告（改）', '已下架公告', '排程公告', '置頂公告'].sort());
  });
});
