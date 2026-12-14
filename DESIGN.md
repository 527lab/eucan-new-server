# DESIGN.md — 祐肯請假／打卡系統（eucan-new-server）

> 由 agent-skills 的 `ui-review/templates/DESIGN.template.md` 建立，放在專案根目錄。
> 優先順序：**本檔 > ui-review profile > ui-review core > 審查者個人品味**。
> 值一律取自 `frontend/css/theme.css`（`--eu-*`）與 `frontend/css/calendar.css` 的現況；不知道的值寫 `TBD`，不猜。
> 機器可讀的審查設定在 [`.ui-review.json`](.ui-review.json)（哪些檔案算前端、Track B 的拍照指令）。

- 版本：v1（2026-12-10）
- 維護者：前端負責人
- 測試站：CT105（受 Cloudflare Access 保護，網址 TBD）；假帳號：TBD（帳密不寫在這裡；審查一律用 `tests/calendar-visual/capture.mjs` 的假資料在本機渲染，不連測試站、不碰正式站）

## 1. Profile 對應

專案類型是**後台**（員工請假、打卡、補打卡、主管審核、行事曆），登入後使用。

| 路徑／畫面 | Profile | 備註 |
|---|---|---|
| `frontend/admin/**`（主管／管理者頁，含 `calendar.html`、`record.html`） | app | 登入後；列表、表單、審核流 |
| `frontend/employee/**`（員工頁，含 `calendar.html`、`checkIn.html`、`leave.html`） | app | 登入後 |
| `frontend/index.html`（登入頁） | app | 單一表單頁 |
| 以上全部在 ≤480px（量測用 390×844） | ＋mobile | 疊加 `mobile` profile；不另做手機專屬版面（見 §5 的行事曆例外） |

畫面由 JS 組成（`frontend/js/**` 產生表格與卡片），所以 `.ui-review.json` 的 `frontendGlobs` 是 `frontend/**`（含 css、html、js）加 `tests/calendar-visual/**`（拍照工具一改也觸發 B 線）；它是在 workflow 預設範圍之上「加入」，不比預設小。

## 2. Token

### 間距（4px 基準，`theme.css`）

| Token | 值 |
|---|---|
| `--eu-space-1` | 4px（0.25rem） |
| `--eu-space-2` | 8px |
| `--eu-space-3` | 12px |
| `--eu-space-4` | 16px |
| `--eu-space-5` | 24px |
| `--eu-space-6` | 32px |

頁面寬度：`--eu-page-max` 1200px、`--eu-form-max` 1000px、`--eu-gutter` clamp(1rem, 3vw, 2rem)；卡片內距 `--eu-card-pad`＝24px；控件高度 `--eu-control-h`＝40px。

### 字級與字重

| Token | 大小／行高／字重 | 用途 |
|---|---|---|
| `--eu-fs-sm` | 14px / 1.6 / 400–600 | 表格、工具列、輔助說明 |
| `--eu-fs-base` | 15px / 1.6 / 400 | 內文、輸入框（手機輸入框用 16px 避免 iOS 放大） |
| （區塊標題） | 17px / 1.6 / 700 | `.eu-section-title` |
| `--eu-fs-title` | 24px / 1.25 / 700 | 頁面標題 `.eu-page-title` |
| （行事曆紀錄） | 12.8px（0.8rem）/ 1.25 / 400 | `.cal-line`，見 §5 |

- 字型家族：`--eu-font`＝系統字型堆疊（system-ui、Segoe UI、Noto Sans TC、PingFang TC、Microsoft JhengHei、Heiti TC）；沒有等寬字型需求。
- 數字（時間、日期、時數）用 `font-variant-numeric: tabular-nums`。

### 顏色

| Token | 值 | 角色（只能用在這些地方） | 白底對比 |
|---|---|---|---|
| `--eu-ink` | #1f2937 | 主要文字、標題、實心主按鈕底色 | 14.68:1 |
| `--eu-text` | #374151 | 內文 | 10.31:1 |
| `--eu-muted` | #6b7280 | 次要文字（灰底 `--eu-surface-alt` 上 4.63:1） | 4.83:1 |
| `--eu-border` | #e5e7eb | 卡片、表格分隔線 | 1.24:1 |
| `--eu-border-strong` | #d1d5db | 輸入框邊框 | 1.47:1（低於 3:1，見下方備註） |
| `--eu-bg` | #f4f5f7 | 頁面底 | — |
| `--eu-surface` | #ffffff | 卡片、頁首 | — |
| `--eu-surface-alt` | #f9fafb | 表頭、統計方塊、行事曆空白格 | — |
| `--eu-brand` | #c8102e | 祐肯 logo 紅：logo、頁面標題左側色條、焦點框、行事曆紀錄左緣 | 5.88:1 |
| `--eu-brand-dark` | #9e0c24 | 連結 | 8.29:1 |
| `--eu-brand-soft` | #fdecef | 品牌淡底（行事曆紀錄底色、選取底） | — |
| `--eu-success` | #15803d | 成功狀態徽章 | 5.02:1 |
| `--eu-warning` | #b45309 | 警告狀態徽章 | 5.02:1 |
| `--eu-danger` | #dc2626 | 錯誤、破壞性動作 | 4.83:1 |

> 品牌色是紅色，與 `--eu-danger` 同色系：品牌紅只出現在上表標明的位置；錯誤與危險狀態必須另有文字或圖示，不得只靠紅色。
> 備註（現況，不在 eucan#15 處理）：輸入框邊框 1.47:1、行事曆紀錄用品牌紅色系、狀態徽章對比等落差見 eucan#15 留言「基準美學審查」，另案處理。

### 表面與形狀

- 圓角：控件／小元件 6px（`--eu-radius-sm`）、卡片 10px（`--eu-radius`）、膠囊 999px。
- 卡片：1px 邊框＋小陰影（`--eu-shadow`），兩者並用，審查不因此扣分。
- 表格列高：由內容決定；行事曆表格格高下限 110px、表頭 38px（見 §5）。

## 3. 狀態對照（全系統一套）

目前系統用 Bootstrap badge／文字顏色表示請假、補打卡狀態，沒有集中成一張對照表。**TBD**：待另案盤點後補上；補上之前，新增畫面一律用 `--eu-success`／`--eu-warning`／`--eu-danger`／`--eu-muted` 四種色調，並且一定附文字（不只靠顏色）。

## 4. 格式慣例

- 日期 `YYYY-MM-DD`；時間 24 小時制 `HH:mm`；區間用 `~`（行事曆紀錄為 `08:30~12:00`）。
- 語系 zh-TW，時區 Asia/Taipei。
- 其餘（空值寫法、千分位）TBD，沿用各頁現況，不在單一 PR 內統一。

## 5. 例外清單（審查時不扣分）

| 條目 | 例外內容 | 理由 | 核准日期 |
|---|---|---|---|
| 行事曆：一筆紀錄一行 | `.cal-line` 一人一筆紀錄只佔一行，`white-space: nowrap`，**不換行、不用省略號截斷**（也不得用 `text-overflow: ellipsis`）。 | 請假人員、假別、時段缺一不可；被截掉會看不到時段（eucan#13）。 | 見 eucan#13（PR #14） |
| 行事曆：太寬時橫向捲動 | 紀錄太長、表格比畫面寬時，由外層 `.calendar-shell` 左右捲動（`overflow-x: auto`）；手機（390px）維持七欄表格並橫向捲動，**不改成卡片列表**，不因 MOB-02／MOB-03 扣到 0。 | David 已決定「太寬可以橫向捲動」；七欄月曆是使用者的心智模型。 | 2026-12-07（David，eucan#15） |
| 行事曆：填滿容器、平均分欄、長內容可撐寬 | `.calendar-table` 用 `width: 100%; table-layout: auto`，`th, td` 各佔 `14.2857%`（7 欄平均分配多出來的寬度），每欄最小寬 7.5rem；內容短時 7 欄等寬、表格右緣貼齊外框；某欄有較長內容（`.cal-line` 為 `nowrap`）時該欄可撐寬；內容總寬超過容器時整張表變寬，由外層 `.calendar-shell` 水平捲動。**文字仍不換行、不加省略號、同一人一筆一行。** | David 驗收 eucan#15 第一版（`width: max-content`、欄寬貼合內容）時看到表格只佔外框左邊約 3/4、右邊大片空白，決定改成填滿容器、平均分欄。**取代** 2026-12-07 的「欄寬貼合內容」寫法。 | 2026-12-14（David，eucan#15 驗收） |
| 行事曆：同欄一起變寬 | `auto` 表格的欄寬是「同一欄整個月份所有格子取最大」，某個星期幾只要有一筆較長紀錄，整欄（4–5 格）都會比其他欄寬。 | `auto` 表格的本質，也是「長內容可撐寬、不截斷」的代價；改成各格獨立寬度會破壞月曆對齊。 | 2026-12-10 |
| 行事曆：欄寬量測的容許值 | 驗收量測（`capture.mjs --check`）：不需捲動時表格寬 ＝ 容器內寬（誤差 ≤ 2px）；內容都短時 7 欄寬差 ≤ 2px；內容超過容器時表格比容器寬並可捲動。容器內寬受 `--eu-page-max`（1200px）限制，1920px 視窗下表格仍與外框同寬。 | 把「填滿」「平均」寫成可量測的數字。 | 2026-12-14 |

行事曆視覺驗收：`node tests/calendar-visual/capture.mjs <輸出資料夾> [--check]`，用假資料（短字、一般、長名字）在 1280×800 與 390×844 渲染主管頁與員工頁，輸出截圖、`measure.js` 量測 JSON、每欄寬度表與表格／容器寬度。截圖不 commit。

## 6. 一處大膽

本專案的記憶點是**頁面標題左側的祐肯紅色條**（`.eu-page-title` 的 4px 品牌紅 border-left）。其他地方保持克制：主按鈕用深灰 `--eu-ink`，不用品牌紅。
