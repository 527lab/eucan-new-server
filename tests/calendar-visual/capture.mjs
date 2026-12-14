// 行事曆視覺驗收（eucan#13 / #15 / #15b）：以假資料渲染主管／員工行事曆，截圖並量測欄寬。
// 不進正式頁面、不連後端、不連測試站：靜態伺服 frontend/，並用 playwright 攔截 /api/calendar/*
// （bootstrap 仍由 CDN 載入，需能連外）。
//
//   node tests/calendar-visual/capture.mjs <輸出資料夾> [--check]
//
// 這也是 .ui-review.json 的 `capture`（Track B 拍照指令，契約見 agent-skills process/WORKFLOW.md §1c）：
//   calendar-<admin|employee>_d.png / .json   桌機 1280×800 首屏＋ui-review measure.js 量測（短字資料，像 David 的截圖）
//   calendar-<admin|employee>_m.png / .json   手機 390×844 首屏＋量測
//   其餘檔案（*_full.png、長名字、一般資料、捲到最右…）給人看，不參與 Track B 的尺寸檢查；
//   metrics.json 是每個畫面的量測摘要（含每欄寬度與該欄最長一行的外框寬度）。
// 輸出請放在 git 忽略的位置，不要 commit 截圖。
//
// --check：量測不符合驗收時以結束碼 1 結束：
//   V1 表格填滿容器（不需捲動時，表格寬 = 容器內寬，誤差 ≤ 2px）
//   V2 內容都短時 7 欄等寬（差 ≤ 2px）；有長內容的欄比其他欄寬
//   V3 內容超過容器時表格比容器寬、可水平捲動、不截斷
//   V4 一筆一行：white-space nowrap、無省略號、clipped = 0、multiLine = 0
//   手機 390 可捲到週六欄
// （David 2026-12-14 驗收後的規則：填滿容器、平均分欄、長內容可撐寬；取代 #15 的「欄寬貼合內容」。）
//
// Playwright 不是 repo 依賴：先找一般 resolve，再找 UI_REVIEW_PLAYWRIGHT_DIR（指到含 playwright 的 node_modules），
// 再找 `npm root -g`。measure.js 找 UI_REVIEW_DIR／WORKFLOW_UI_REVIEW_DIR／~/work/agent-skills/ui-review。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const frontend = path.join(root, 'frontend');
const args = process.argv.slice(2);
const check = args.includes('--check');
const outArg = args.find(a => !a.startsWith('--'));
if (!outArg) { console.error('用法：node tests/calendar-visual/capture.mjs <輸出資料夾> [--check]'); process.exit(2); }
const outDir = path.resolve(outArg);
fs.mkdirSync(outDir, { recursive: true });

function loadPlaywright() {
	const tries = [() => createRequire(path.join(root, 'noop.js'))('playwright'), () => createRequire(path.resolve('noop.js'))('playwright')];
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

function loadMeasureSource() {
	const dirs = [process.env.UI_REVIEW_DIR, process.env.WORKFLOW_UI_REVIEW_DIR, path.join(os.homedir(), 'work/agent-skills/ui-review'), path.join(root, 'ui-review')].filter(Boolean);
	for (const d of dirs) {
		const f = path.join(path.resolve(d), 'tools', 'measure.js');
		if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
	}
	throw new Error('找不到 ui-review/tools/measure.js（設 UI_REVIEW_DIR 指到 ui-review 資料夾）');
}

const { chromium } = loadPlaywright();
const measureSrc = loadMeasureSource();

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

// dataset:
//   short  只有短字（像 David 2026-12-07 在測試站看到的）：填滿容器，有較長內容的欄稍寬
//   normal 一般資料
//   tiny   每筆都只有人名（內容全都很短）：7 欄應等寬
//   long   長名字＋長假別＋長時段：仍單行、無省略號、超過容器時整張表捲動
function buildWeeks(kind) {
	const first = new Date(YEAR, MONTH - 1, 1).getDay();
	const days = new Date(YEAR, MONTH, 0).getDate();
	const short = { 3: ['黃婉婷(病)08:30~12:00'], 9: ['謝偉志13:30~17:30', '黃婉婷'], 10: ['黃婉婷'], 16: ['謝偉志(事)09:00~12:00'], 17: ['林志明(特N)'], 24: ['黃婉婷'], 25: ['行憲紀念日'] };
	const cells = Array(first).fill(null);
	for (let d = 1; d <= days; d++) {
		let reminders = [];
		if (kind === 'short') {
			reminders = short[d] || [];
		} else if (kind === 'tiny') {
			if (d % 4 === 0) reminders = ['黃婉婷'];
			if (d % 9 === 0) reminders.push('林志明');
		} else if (kind === 'normal') {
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

const VP = {
	d: { width: 1280, height: 800 },
	m: { width: 390, height: 844 },
};

// 行事曆 fetch 用 credentials: include，跨來源（:3000）回應必須明確允許
const cors = { 'access-control-allow-origin': base, 'access-control-allow-credentials': 'true' };
const browser = await chromium.launch();

async function openCalendar(role, kind, vp, mobile) {
	const ctx = await browser.newContext({
		viewport: vp, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile,
		locale: 'zh-TW', timezoneId: 'Asia/Taipei', colorScheme: 'light', reducedMotion: 'reduce',
	});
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
	await page.evaluate(() => document.fonts.ready);
	return { ctx, page };
}

// 每欄寬度與該欄最長一行的外框寬度（border-box；.cal-line 是 block，所以暫時改成 max-content 量它自己需要的寬度）
function measureColumns() {
	const shell = document.querySelector('.calendar-shell');
	const table = document.querySelector('.calendar-table');
	const heads = [...table.querySelectorAll('thead th')];
	const columns = heads.map((th, i) => {
		const lines = [...table.querySelectorAll('tbody tr')].map(tr => tr.cells[i]).filter(Boolean)
			.flatMap(td => [...td.querySelectorAll('.cal-line')]);
		let longest = 0;
		for (const l of lines) {
			const prev = l.style.width;
			l.style.width = 'max-content';
			longest = Math.max(longest, l.getBoundingClientRect().width);
			l.style.width = prev;
		}
		const colWidth = th.getBoundingClientRect().width;
		return {
			col: th.textContent.trim(),
			width: Math.round(colWidth),
			lines: lines.length,
			longestLine: lines.length ? Math.round(longest) : null,
			slack: lines.length ? Math.round(colWidth - longest) : null,
		};
	});
	const lines = [...document.querySelectorAll('.cal-line')];
	const cs = getComputedStyle(lines[0]);
	const lastTh = heads[heads.length - 1].getBoundingClientRect();
	const sr = shell.getBoundingClientRect();
	const scs = getComputedStyle(shell);
	const containerInner = shell.clientWidth - parseFloat(scs.paddingLeft) - parseFloat(scs.paddingRight);
	const widths = columns.map(c => c.width);
	return {
		columns,
		containerInner: Math.round(containerInner * 10) / 10,
		tableWidthExact: Math.round(table.getBoundingClientRect().width * 10) / 10,
		colSpread: Math.max(...widths) - Math.min(...widths),
		lines: lines.length,
		whiteSpace: cs.whiteSpace, overflow: cs.overflow, textOverflow: cs.textOverflow,
		clipped: lines.filter(l => l.scrollWidth > l.clientWidth).length,
		multiLine: lines.filter(l => l.getBoundingClientRect().height > parseFloat(cs.lineHeight) + 8).length,
		tableWidth: Math.round(table.getBoundingClientRect().width),
		shellClientWidth: shell.clientWidth, shellScrollWidth: shell.scrollWidth,
		scrollable: shell.scrollWidth > shell.clientWidth,
		// 週六欄目前是否完整落在可視範圍內（手機捲到最右時要為 true）
		lastColVisible: lastTh.right <= sr.right + 1 && lastTh.left >= sr.left - 1,
	};
}

const shots = [];
for (const role of ['admin', 'employee']) {
	const plan = [
		// Track B 的主要畫面：短字資料，1280×800 與 390×844，同名量測 JSON
		{ kind: 'short', size: 'd', name: `calendar-${role}`, measure: true },
		{ kind: 'short', size: 'm', name: `calendar-${role}`, measure: true },
		// 其餘情境給人看（不輸出量測 JSON）
		{ kind: 'short', vp: { width: 1920, height: 1080 }, name: `${role}-short-1920` },
		{ kind: 'tiny', size: 'd', name: `${role}-tiny-desktop` },
		{ kind: 'tiny', vp: { width: 1920, height: 1080 }, name: `${role}-tiny-1920` },
		{ kind: 'long', vp: { width: 1920, height: 1080 }, name: `${role}-long-1920` },
		{ kind: 'long', size: 'd', name: `${role}-long-desktop` },
		{ kind: 'long', vp: { width: 1024, height: 800 }, name: `${role}-long-1024` },
		{ kind: 'long', vp: { width: 1600, height: 800 }, name: `${role}-long-wide` },
		{ kind: 'normal', vp: { width: 1366, height: 900 }, name: `${role}-normal-desktop` },
		{ kind: 'long', size: 'm', name: `${role}-long-mobile` },
		{ kind: 'normal', size: 'm', name: `${role}-normal-mobile` },
	];
	for (const p of plan) {
		const size = p.size || 'x';
		const vp = p.vp || VP[size];
		const mobile = size === 'm';
		const { ctx, page } = await openCalendar(role, p.kind, vp, mobile);
		const m = await page.evaluate(measureColumns);
		const suffix = p.measure ? `_${size}` : '';
		await page.screenshot({ path: path.join(outDir, `${p.name}${suffix}.png`) });
		await page.screenshot({ path: path.join(outDir, `${p.name}${suffix}_full.png`), fullPage: true });
		if (p.measure) {
			const report = await page.evaluate(`${measureSrc};uiReviewMeasure.run()`);
			fs.writeFileSync(path.join(outDir, `${p.name}${suffix}.json`), JSON.stringify(report, null, 1));
		}
		let scrolledEnd = null;
		if (mobile) {
			// 手機：捲到最右，證明可左右滑動看到最右欄（E3）
			await page.evaluate(() => { const s = document.querySelector('.calendar-shell'); s.scrollLeft = s.scrollWidth; });
			await page.screenshot({ path: path.join(outDir, `${p.name}-scrolled-end.png`) });
			scrolledEnd = await page.evaluate(measureColumns);
		}
		shots.push({ role, name: p.name, kind: p.kind, viewport: `${vp.width}x${vp.height}`, ...m, ...(scrolledEnd ? { scrolledEnd: { lastColVisible: scrolledEnd.lastColVisible, lines: scrolledEnd.lines, multiLine: scrolledEnd.multiLine, clipped: scrolledEnd.clipped } } : {}) });
		await ctx.close();
	}
}
await browser.close();
server.close();

// ---- 驗收判定 ----
const TOL = 2;
const failures = [];
for (const s of shots) {
	const tag = `${s.role}/${s.name}`;
	// V4 一筆一行、不換行、無省略號
	if (s.clipped || s.multiLine) failures.push(`${tag}：clipped=${s.clipped} multiLine=${s.multiLine}（要為 0）`);
	if (s.textOverflow === 'ellipsis') failures.push(`${tag}：出現省略號（text-overflow: ellipsis）`);
	if (s.whiteSpace !== 'nowrap') failures.push(`${tag}：white-space=${s.whiteSpace}（要 nowrap）`);
	if (!s.scrollable) {
		// V1 不需捲動時表格填滿容器
		if (Math.abs(s.tableWidthExact - s.containerInner) > TOL) failures.push(`${tag}：表格寬 ${s.tableWidthExact}px ≠ 容器內寬 ${s.containerInner}px（V1，誤差 ≤ ${TOL}px）`);
	} else if (s.tableWidthExact <= s.containerInner) {
		// V3 需要捲動時表格要比容器寬
		failures.push(`${tag}：可捲動但表格寬 ${s.tableWidthExact}px ≤ 容器內寬 ${s.containerInner}px（V3）`);
	}
	// V2 內容都短時 7 欄等寬
	if (s.kind === 'tiny' && !s.scrollable && s.colSpread > TOL) failures.push(`${tag}：內容都短但各欄寬差 ${s.colSpread}px > ${TOL}（V2）`);
	// V2 有較長內容的欄比其他欄寬
	if (s.kind === 'short' && !s.scrollable) {
		const empty = s.columns.filter(c => !c.lines).map(c => c.width);
		for (const c of s.columns.filter(c => c.lines && c.width < c.longestLine)) failures.push(`${tag}：週${c.col}欄寬 ${c.width}px < 最長一行 ${c.longestLine}px`);
		if (empty.length && Math.max(...s.columns.map(c => c.width)) <= Math.min(...empty)) failures.push(`${tag}：沒有任何欄因較長內容而比空欄寬（V2）`);
	}
	if (s.viewport === '390x844') {
		if (!s.scrollable) failures.push(`${tag}：手機表格不能左右捲動`);
		if (!s.scrolledEnd || !s.scrolledEnd.lastColVisible) failures.push(`${tag}：手機捲到最右仍看不到週六欄`);
	}
}

for (const s of shots.filter(x => ['short', 'tiny'].includes(x.kind) && ['1280x800', '1920x1080'].includes(x.viewport))) {
	console.log(`\n${s.role}/${s.name} ${s.kind} ${s.viewport} 表格寬 ${s.tableWidthExact}px／容器內寬 ${s.containerInner}px／欄寬差 ${s.colSpread}px`);
	console.table(s.columns);
}
console.table(shots.map(({ columns, scrolledEnd, ...r }) => ({ ...r, endVisible: scrolledEnd ? scrolledEnd.lastColVisible : '' })));
fs.writeFileSync(path.join(outDir, 'metrics.json'), JSON.stringify({ tolerancePx: TOL, failures, shots }, null, 2));
if (failures.length) {
	console.error(`\n驗收未過（${failures.length}）：\n- ${failures.join('\n- ')}`);
	if (check) process.exit(1);
} else {
	console.log('\n驗收全過：V1 填滿容器、V2 平均分欄且長內容可撐寬、V3 過長時可捲動、V4 一筆一行。');
}
