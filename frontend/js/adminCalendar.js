$(function () {
    const sessionKey = readCookie("session");
    const userId = readCookie("id");

    if (!sessionKey || !userId) {
        alert("請重新登入！");
        window.location.href = window.location.origin;
        return;
    }

    $("#navbar-container").load("../admin/navbar.html");

    const apiBase = EUCAN_API_BASE;
    const weekLabels = ["日", "一", "二", "三", "四", "五", "六"];

    async function fetchAvailableYears() {
        const url = `${apiBase}/api/calendar/years?account=${encodeURIComponent(userId)}&cookie=${encodeURIComponent(sessionKey)}`;
        try {
            const resp = await fetch(url, { method: "GET", credentials: "include" });
            if (!resp.ok) {
                console.warn("Failed to fetch calendar years", resp.status);
                return [];
            }
            const data = await resp.json();
            return Array.isArray(data?.years) ? data.years.map((year) => parseInt(year, 10)).filter((year) => !Number.isNaN(year)) : [];
        } catch (error) {
            console.error(error);
            return [];
        }
    }

    function populateYearOptions(years) {
        const select = $("#year");
        const uniqueYears = Array.from(new Set(years)).sort((a, b) => a - b);
        const nowYear = new Date().getFullYear();
        const fallbackYear = uniqueYears.includes(nowYear) ? nowYear : (uniqueYears[uniqueYears.length - 1] || nowYear);

        select.empty();
        uniqueYears.forEach((year) => {
            select.append($("<option>").val(String(year)).text(`${year}年`));
        });

        if (uniqueYears.length === 0) {
            select.append($("<option>").val(String(fallbackYear)).text(`${fallbackYear}年`));
        }

        select.val(String(fallbackYear));
    }

    function setCurrentMonth(monthSelect) {
        const currentMonth = String(new Date().getMonth() + 1);
        monthSelect.val(currentMonth);
        if (monthSelect.val() !== currentMonth) {
            monthSelect.find(`option[value="${currentMonth}"]`).prop("selected", true);
        }
    }

    function escapeHtml(text) {
        return String(text)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    async function fetchCalendar(year, month) {
        const url = `${apiBase}/api/calendar/view?account=${encodeURIComponent(userId)}&cookie=${encodeURIComponent(sessionKey)}&year=${year}&month=${month}`;
        try {
            const resp = await fetch(url, { method: "GET", credentials: "include" });
            if (!resp.ok) {
                console.warn("Failed to fetch calendar", resp.status);
                return null;
            }
            return await resp.json();
        } catch (e) {
            console.error(e);
            return null;
        }
    }

    function renderCalendar(data) {
        if (!data || !data.weeks) {
            $("#calendarGrid").html('<div class="calendar-empty">無法取得行事曆資料。</div>');
            return;
        }

        let html = '<table class="calendar-table"><thead><tr>';
        for (const label of weekLabels) {
            html += `<th>${label}</th>`;
        }
        html += "</tr></thead><tbody>";

        for (const week of data.weeks) {
            html += "<tr>";
            for (const cell of week) {
                if (cell == null) {
                    html += "<td></td>";
                    continue;
                }
                const reminders = Array.isArray(cell.reminders) ? cell.reminders : [];
                const eventsHtml = reminders.length
                    ? reminders.map(item => `<div class="cal-line" title="${escapeHtml(item)}">${escapeHtml(item)}</div>`).join("")
                    : '';
                html += `<td><div class="cal-day-label">${cell.day}日</div>${eventsHtml}</td>`;
            }
            html += "</tr>";
        }

        html += "</tbody></table>";
        $("#calendarGrid").html(html);
    }

    async function updateCalendar() {
        const monthIndex = parseInt($("#month").val(), 10);
        const yearIndex = parseInt($("#year").val(), 10);
        $("#calendarGrid").html('<div class="calendar-empty">載入中...</div>');
        const data = await fetchCalendar(yearIndex, monthIndex);
        renderCalendar(data);
    }

    async function writeArchive(year, month) {
        try {
            const resp = await fetch(`${apiBase}/calendar`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify({
                    account: userId,
                    cookie: sessionKey,
                    year: year,
                    month: month,
                }),
            });
            return resp.status === 200;
        } catch (e) {
            console.error(e);
            return false;
        }
    }

    const reloadButton = $("#upData");
    const reloadLabel = reloadButton.text();
    const archiveStatus = $("#archiveStatus");
    let archiveBusy = false;

    // Inline, non-blocking feedback for the archive action (success or failure).
    function showArchiveStatus(kind, message) {
        archiveStatus
            .removeClass("d-none alert-info alert-success alert-danger")
            .addClass(`alert-${kind}`)
            .attr("role", kind === "danger" ? "alert" : "status")
            .text(message);
    }

    function setArchiveBusy(busy) {
        archiveBusy = busy;
        reloadButton.prop("disabled", busy).attr("aria-busy", busy ? "true" : "false");
        if (busy) {
            reloadButton.empty()
                .append($('<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>'))
                .append(document.createTextNode("處理中…"));
        } else {
            reloadButton.text(reloadLabel);
        }
    }

    async function reloadAndWriteArchive() {
        if (archiveBusy) {
            return;
        }
        const monthIndex = parseInt($("#month").val(), 10);
        const yearIndex = parseInt($("#year").val(), 10);
        setArchiveBusy(true);
        showArchiveStatus("info", `處理中：重新載入 ${yearIndex} 年 ${monthIndex} 月並寫入備查檔…`);
        try {
            const writePromise = writeArchive(yearIndex, monthIndex);
            await updateCalendar();
            const wrote = await writePromise;
            if (wrote) {
                showArchiveStatus("success", `已重新載入，並將 ${yearIndex} 年 ${monthIndex} 月寫入備查檔。`);
            } else {
                showArchiveStatus("danger", `備查檔寫入失敗（${yearIndex} 年 ${monthIndex} 月），請稍後再試。`);
            }
        } catch (e) {
            console.error(e);
            showArchiveStatus("danger", `重新載入或寫入備查檔失敗（${yearIndex} 年 ${monthIndex} 月），請稍後再試。`);
        } finally {
            setArchiveBusy(false);
        }
    }

    async function initializeCalendar() {
        const years = await fetchAvailableYears();
        populateYearOptions(years);

        setCurrentMonth($("#month"));

        await updateCalendar();
    }

    $("#upData").on("click", reloadAndWriteArchive);
    $("#month, #year").on("change", updateCalendar);
    initializeCalendar();
});
