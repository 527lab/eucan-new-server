'use strict';

// POST /calendar writes the monthly archive file. A double click (or a retry)
// must not write it twice:
//  - concurrent requests for one month share a single write;
//  - after a successful write, the same month is not written again inside the
//    dedupe window (CALENDAR_DEDUPE_WINDOW_MS, default 5000 ms);
//  - a different month is written independently;
//  - a failed write is not remembered, so a retry writes again.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, session } = require('../testlib/harness');

const YEAR = new Date().getFullYear();
const WRITTEN = /Excel file "calendar\.xlsx" has been created\./g;
const countWrites = (server) => (server.output().match(WRITTEN) || []).length;

/**
 * Start a server that writes archives into its own temp dir and never launches
 * the headless-browser scraper. The server also writes today's archive once at
 * start-up; wait for that, so the returned `writes()` counts only what the test
 * itself causes.
 */
async function startArchiveServer(env = {}) {
  const server = await startServer({
    env: { CALENDAR_DOWNLOAD_DISABLED: '1', CALENDAR_OUTPUT_DIR: './calendars', ...env },
  });
  try {
    await server.waitForOutput(/Daily archive generated \S*calendar\.xlsx|Failed to generate daily calendar/);
  } catch (e) {
    await server.stop();
    throw e;
  }
  const base = countWrites(server);
  return { server, writes: () => countWrites(server) - base };
}

test('POST /calendar: 5 rapid clicks within a second write the archive once', async () => {
  const { server, writes } = await startArchiveServer({ CALENDAR_DEDUPE_WINDOW_MS: '60000' });
  try {
    const body = { ...session('admin1'), year: YEAR, month: 3 };
    // Five requests fired together: they all succeed but share one write.
    const burst = await Promise.all([1, 2, 3, 4, 5].map(() => server.post('/calendar', body)));
    assert.deepEqual(burst.map((r) => r.status), [200, 200, 200, 200, 200]);
    assert.equal(writes(), 1, 'one write for the burst');
    assert.ok(fs.existsSync(path.join(server.cwd, 'calendars', `${YEAR}-3calendar.xlsx`)));

    // Five more, one after another, still inside the window: no new write.
    for (let i = 0; i < 5; i++) {
      assert.equal((await server.post('/calendar', body)).status, 200);
    }
    assert.equal(writes(), 1, 'still one write inside the window');
  } finally {
    await server.stop();
  }
});

test('POST /calendar: a different month is written on its own', async () => {
  const { server, writes } = await startArchiveServer({ CALENDAR_DEDUPE_WINDOW_MS: '60000' });
  try {
    const mar = { ...session('admin1'), year: YEAR, month: 3 };
    const apr = { ...session('admin1'), year: YEAR, month: 4 };
    assert.equal((await server.post('/calendar', mar)).status, 200);
    assert.equal((await server.post('/calendar', apr)).status, 200);
    assert.equal((await server.post('/calendar', mar)).status, 200);
    assert.equal(writes(), 2, 'March once, April once');
  } finally {
    await server.stop();
  }
});

test('POST /calendar: with the window off, a later request writes again (only concurrent ones merge)', async () => {
  const { server, writes } = await startArchiveServer({ CALENDAR_DEDUPE_WINDOW_MS: '0' });
  try {
    const body = { ...session('admin1'), year: YEAR, month: 3 };
    assert.equal((await server.post('/calendar', body)).status, 200);
    assert.equal((await server.post('/calendar', body)).status, 200);
    assert.equal(writes(), 2, 'a sequential reload outside the window is a real reload');
  } finally {
    await server.stop();
  }
});

test('POST /calendar: a failed write is not remembered and the retry writes again', async () => {
  // Point the output at a directory that does not exist so the write fails.
  const { server, writes } = await startArchiveServer({ CALENDAR_OUTPUT_DIR: './no-such-dir', CALENDAR_DEDUPE_WINDOW_MS: '60000' });
  try {
    const body = { ...session('admin1'), year: YEAR, month: 3 };
    assert.equal((await server.post('/calendar', body)).status, 500);
    // Create the directory: the retry must really write, not be skipped as "recent".
    fs.mkdirSync(path.join(server.cwd, 'no-such-dir'));
    assert.equal((await server.post('/calendar', body)).status, 200);
    assert.equal(writes(), 1);
    assert.ok(await server.alive());
  } finally {
    await server.stop();
  }
});

test('POST /calendar: employees and bad sessions are rejected and cause no write', async () => {
  const { server, writes } = await startArchiveServer({ CALENDAR_DEDUPE_WINDOW_MS: '60000' });
  try {
    assert.equal((await server.post('/calendar', { ...session('emp1'), year: YEAR, month: 3 })).status, 403);
    assert.equal((await server.post('/calendar', { account: 'emp1', cookie: 'bad', year: YEAR, month: 3 })).status, 403);
    assert.equal(writes(), 0);
    assert.equal((await server.post('/calendar', { ...session('admin1'), year: YEAR, month: 3 })).status, 200);
    assert.equal(writes(), 1);
  } finally {
    await server.stop();
  }
});
