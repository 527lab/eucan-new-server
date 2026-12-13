// 主管行事曆頁「重新載入並寫入備查檔」按鈕行為驗收（eucan#16）。
// 不連後端、不連測試站：靜態伺服 frontend/，用 playwright 攔截 /api/calendar/* 與 POST /calendar。
//
//   node tests/archive-button/behavior.mjs
//
// 驗：F1 連點 5 次只送出 1 個寫入請求；F2 送出中按鈕 disabled＋處理中，完成後恢復，失敗有頁內錯誤；
//     F3 全程沒有任何 alert／confirm 對話框。
// Playwright 不是 repo 依賴：先找一般 resolve，再找 UI_REVIEW_PLAYWRIGHT_DIR（指到含 playwright 的 node_modules），再找 `npm root -g`。
// bootstrap 仍由 CDN 載入，需能連外。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const frontend = path.join(root, 'frontend');

function loadPlaywright() {
	const tries = [() => createRequire(path.join(root, 'noop.js'))('playwright')];
	if (process.env.UI_REVIEW_PLAYWRIGHT_DIR) {
		const dir = path.resolve(process.env.UI_REVIEW_PLAYWRIGHT_DIR);
		tries.push(() => createRequire(path.join(dir, 'noop.js'))(path.join(dir, 'playwright')));
	}
	tries.push(() => {
		const g = execFileSync('npm', ['root', '-g'], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
		return createRequire(path.join(g, 'noop.js'))(path.join(g, 'playwright'));
	});
	for (const t of tries) {
		try { const pw = t(); if (pw && pw.chromium) return pw; } catch { /* 試下一個 */ }
	}
	throw new Error('找不到 playwright：安裝後用 UI_REVIEW_PLAYWRIGHT_DIR 指到它的 node_modules 資料夾');
}
const { chromium } = loadPlaywright();

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
	const p = path.join(frontend, decodeURIComponent(new URL(req.url, 'http://x').pathname));
	if (!p.startsWith(frontend) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
	res.writeHead(200, { 'Content-Type': mime[path.extname(p)] || 'application/octet-stream' });
	fs.createReadStream(p).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const cors = { 'access-control-allow-origin': base, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' };

const YEAR = 2026, MONTH = 12;
const weeks = [[null, null, null, { day: 1, reminders: ['王小明'] }, null, null, null]];
const browser = await chromium.launch();
const results = [];

/** 開頁面；archiveReply 決定 POST /calendar 的回應（毫秒延遲＋狀態碼或 'abort'）。 */
async function scenario(name, archiveReply, fn) {
	const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
	await ctx.addCookies([{ name: 'session', value: 'fake', url: base }, { name: 'id', value: 'fake', url: base }]);
	const page = await ctx.newPage();
	const dialogs = [];
	page.on('dialog', async d => { dialogs.push(`${d.type()}: ${d.message()}`); await d.dismiss(); });
	const archiveRequests = [];
	await page.route('**/navbar.html', r => r.fulfill({ body: '', contentType: 'text/html' }));
	await page.route('**/api/calendar/years*', r => r.fulfill({ json: { years: [YEAR] }, headers: cors }));
	await page.route('**/api/calendar/view*', r => r.fulfill({ json: { weeks }, headers: cors }));
	await page.route(url => url.pathname === '/calendar' && url.port !== String(server.address().port), async route => {
		const req = route.request();
		if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
		archiveRequests.push(req.postData());
		await new Promise(r => setTimeout(r, archiveReply.delay));
		if (archiveReply.status === 'abort') return route.abort('failed');
		return route.fulfill({ status: archiveReply.status, body: '', headers: cors });
	});
	await page.goto(`${base}/admin/calendar.html`);
	await page.waitForSelector('.calendar-table');
	await page.selectOption('#year', String(YEAR));
	await page.selectOption('#month', String(MONTH));
	try {
		await fn({ page, archiveRequests, dialogs });
		results.push(`通過｜${name}`);
	} catch (e) {
		results.push(`未通過｜${name}：${e.message}`);
		process.exitCode = 1;
	} finally {
		await ctx.close();
	}
}

const btn = '#upData';
const status = '#archiveStatus';
const LABEL = '重新載入並寫入備查檔';

await scenario('F1/F2/F3 成功：1 秒內連點 5 次只送 1 個寫入請求；送出中 disabled＋處理中；完成後恢復＋頁內成功訊息；無 alert', { delay: 700, status: 200 }, async ({ page, archiveRequests, dialogs }) => {
	assert.equal((await page.textContent(btn)).trim(), LABEL, '按鈕文字要說明會寫入備查檔');
	assert.ok(await page.isEnabled(btn));
	// 5 次點擊在同一個 tick 內（即使 disabled 也強制派送事件，模擬連點／重複觸發）
	await page.evaluate(sel => { const b = document.querySelector(sel); for (let i = 0; i < 5; i++) b.click(); }, btn);
	// 再用滑鼠補幾次（按鈕已 disabled 時 force 點擊不會觸發）
	for (let i = 0; i < 4; i++) await page.click(btn, { force: true, timeout: 500 }).catch(() => {});
	assert.ok(await page.isDisabled(btn), '送出中按鈕應 disabled');
	assert.match(await page.textContent(btn), /處理中/);
	assert.equal(await page.getAttribute(btn, 'aria-busy'), 'true');
	assert.ok(await page.isVisible(status), '送出中應有頁內處理中訊息');
	assert.match(await page.textContent(status), /處理中/);
	await page.waitForFunction(sel => !document.querySelector(sel).disabled, btn);
	assert.equal((await page.textContent(btn)).trim(), LABEL, '完成後按鈕文字恢復');
	assert.equal(await page.getAttribute(btn, 'aria-busy'), 'false');
	assert.match(await page.textContent(status), /已重新載入，並將 2026 年 12 月寫入備查檔/);
	assert.ok(await page.locator(status).evaluate(el => el.classList.contains('alert-success')));
	assert.equal(archiveRequests.length, 1, `寫入請求數應為 1，實際 ${archiveRequests.length}`);
	assert.deepEqual(dialogs, [], `不應出現對話框：${dialogs}`);
});

await scenario('F2/F3 失敗（HTTP 500）：頁內錯誤訊息、按鈕恢復、可再試、無 alert', { delay: 300, status: 500 }, async ({ page, archiveRequests, dialogs }) => {
	await page.click(btn);
	assert.ok(await page.isDisabled(btn));
	await page.waitForFunction(sel => !document.querySelector(sel).disabled, btn);
	assert.match(await page.textContent(status), /備查檔寫入失敗/);
	assert.ok(await page.locator(status).evaluate(el => el.classList.contains('alert-danger') && el.getAttribute('role') === 'alert'));
	assert.equal((await page.textContent(btn)).trim(), LABEL);
	await page.click(btn); // 失敗後可再試
	await page.waitForFunction(sel => !document.querySelector(sel).disabled, btn);
	assert.equal(archiveRequests.length, 2, '失敗後再按一次應再送一次');
	assert.deepEqual(dialogs, []);
});

await scenario('F2/F3 失敗（網路中斷）：頁內錯誤訊息、按鈕恢復、無 alert', { delay: 100, status: 'abort' }, async ({ page, dialogs }) => {
	await page.click(btn);
	await page.waitForFunction(sel => !document.querySelector(sel).disabled, btn);
	assert.match(await page.textContent(status), /備查檔寫入失敗/);
	assert.ok(await page.locator(status).evaluate(el => el.classList.contains('alert-danger')));
	assert.equal((await page.textContent(btn)).trim(), LABEL);
	assert.deepEqual(dialogs, []);
});

await scenario('F3 靜態：adminCalendar.js 只剩登入逾時那一個 alert（與本動作無關）', { delay: 0, status: 200 }, async () => {
	const src = fs.readFileSync(path.join(frontend, 'js/adminCalendar.js'), 'utf8');
	const hits = src.split('\n').filter(l => /\balert\(/.test(l));
	assert.equal(hits.length, 1);
	assert.match(hits[0], /請重新登入/);
});

await browser.close();
server.close();
console.log(results.join('\n'));
