// 行事曆格子完整顯示（eucan#13）的視覺驗收：以假資料渲染主管／員工行事曆並截圖。
// 不進正式頁面、不連後端：靜態伺服 frontend/，並用 playwright 攔截 /api/calendar/*（bootstrap 仍由 CDN 載入，需能連外）。
//
// 用法（playwright 不是 repo 依賴，請在 repo 外安裝）：
//   cd <某個空資料夾> && npm i playwright && npx playwright install chromium
//   node <repo>/tests/calendar-visual/capture.mjs <輸出資料夾>
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, '../../frontend');
const outDir = path.resolve(process.argv[2] || 'calendar-shots');
fs.mkdirSync(outDir, { recursive: true });
const { chromium } = createRequire(path.resolve('package.json'))('playwright');

const YEAR = 2026, MONTH = 12;
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
	const p = path.join(frontend, decodeURIComponent(new URL(req.url, 'http://x').pathname));
	if (!p.startsWith(frontend) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
	res.writeHead(200, { 'Content-Type': mime[path.extname(p)] || 'application/octet-stream' });
	fs.createReadStream(p).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// dataset: 'normal' 一般資料 / 'long' 長名字＋長假別＋長時段
function buildWeeks(kind) {
	const first = new Date(YEAR, MONTH - 1, 1).getDay();
	const days = new Date(YEAR, MONTH, 0).getDate();
	const cells = Array(first).fill(null);
	for (let d = 1; d <= days; d++) {
		let reminders = [];
		if (kind === 'normal') {
			if (d % 3 === 0) reminders = ['王小明 事假 09:00-12:00', '林美玲 特休 全天'];
			if (d % 7 === 0) reminders.push('陳大文 病假 13:00-18:00');
		} else {
			if (d === 3) reminders = ['歐陽欣怡（行政部）特別休假（延長補休）2026/12/03 08:30 ～ 2026/12/05 17:30'];
			if (d === 8) reminders = ['Alexandria Montgomery-Richardson 家庭照顧假 08:00-17:00', '王小明 事假 09:00-12:00'];
			if (d === 15) reminders = ['司馬懿德 喪假（祖父母）2026/12/15 全天 ～ 2026/12/21 全天', '林美玲 特休 全天', '陳大文 病假 13:00-18:00'];
			if (d === 24) reminders = ['張三 公假（外出拜訪客戶並參加產業研討會）10:00-16:30'];
		}
		cells.push({ day: d, reminders });
	}
	while (cells.length % 7) cells.push(null);
	const weeks = [];
	for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
	return { weeks };
}

// 行事曆 fetch 用 credentials: include，跨來源（:3000）回應必須明確允許
const cors = { 'access-control-allow-origin': base, 'access-control-allow-credentials': 'true' };
const browser = await chromium.launch();
const shots = [];
for (const role of ['admin', 'employee']) {
	for (const [kind, vp, name] of [
		['long', { width: 1024, height: 800 }, 'long-desktop'],
		['long', { width: 1600, height: 800 }, 'long-wide'],
		['normal', { width: 1366, height: 900 }, 'normal-desktop'],
		['long', { width: 390, height: 844 }, 'long-mobile'],
		['normal', { width: 390, height: 844 }, 'normal-mobile'],
	]) {
		const ctx = await browser.newContext({ viewport: vp });
		await ctx.addCookies([
			{ name: 'session', value: 'fake', url: base },
			{ name: 'id', value: 'fake', url: base },
		]);
		const page = await ctx.newPage();
		const data = buildWeeks(kind);
		await page.route('**/navbar.html', r => r.fulfill({ body: '', contentType: 'text/html' })); // 導覽列會呼叫登入檢查，與本驗收無關
		await page.route('**/api/calendar/years*', r => r.fulfill({ json: { years: [YEAR] }, headers: cors }));
		await page.route('**/api/calendar/view*', r => r.fulfill({ json: data, headers: cors }));
		await page.addInitScript(() => { window.alert = () => {}; });
		await page.goto(`${base}/${role}/calendar.html`);
		await page.waitForSelector('.calendar-table');

		const m = await page.evaluate(() => {
			const lines = [...document.querySelectorAll('.cal-line')];
			const shell = document.querySelector('.calendar-shell');
			const table = document.querySelector('.calendar-table');
			const cs = getComputedStyle(lines[0]);
			return {
				lines: lines.length,
				whiteSpace: cs.whiteSpace, overflow: cs.overflow, textOverflow: cs.textOverflow,
				clipped: lines.filter(l => l.scrollWidth > l.clientWidth).length,
				multiLine: lines.filter(l => l.getBoundingClientRect().height > parseFloat(cs.lineHeight) + 8).length,
				tableWidth: Math.round(table.getBoundingClientRect().width),
				shellClientWidth: shell.clientWidth, shellScrollWidth: shell.scrollWidth,
				scrollable: shell.scrollWidth > shell.clientWidth,
			};
		});
		const file = path.join(outDir, `${role}-${name}.png`);
		await page.screenshot({ path: file, fullPage: true });
		shots.push({ role, name, file: path.basename(file), ...m });
		await ctx.close();
	}
}
// 手機：把表格捲到最右再補一張，證明可左右滑動看到最右欄
{
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
	await ctx.addCookies([{ name: 'session', value: 'fake', url: base }, { name: 'id', value: 'fake', url: base }]);
	for (const role of ['admin', 'employee']) {
		const page = await ctx.newPage();
		const data = buildWeeks('long');
		await page.route('**/navbar.html', r => r.fulfill({ body: '', contentType: 'text/html' })); // 導覽列會呼叫登入檢查，與本驗收無關
		await page.route('**/api/calendar/years*', r => r.fulfill({ json: { years: [YEAR] }, headers: cors }));
		await page.route('**/api/calendar/view*', r => r.fulfill({ json: data, headers: cors }));
		await page.addInitScript(() => { window.alert = () => {}; });
		await page.goto(`${base}/${role}/calendar.html`);
		await page.waitForSelector('.calendar-table');
		await page.evaluate(() => { const s = document.querySelector('.calendar-shell'); s.scrollLeft = s.scrollWidth * 0.45; });
		await page.screenshot({ path: path.join(outDir, `${role}-long-mobile-scrolled.png`) });
		await page.evaluate(() => { const s = document.querySelector('.calendar-shell'); s.scrollLeft = s.scrollWidth; });
		await page.screenshot({ path: path.join(outDir, `${role}-long-mobile-scrolled-end.png`) });
	}
	await ctx.close();
}
await browser.close();
server.close();
console.table(shots);
fs.writeFileSync(path.join(outDir, 'metrics.json'), JSON.stringify(shots, null, 2));
