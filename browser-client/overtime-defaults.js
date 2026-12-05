'use strict';

function overtimeDefaultTimes(date) {
    const day = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) return null;
    return day.getUTCDay() === 6 ? { startTime: '08:20', endTime: '17:00' } : { startTime: '17:30', endTime: '19:30' };
}

function overtimeTimeShortcuts(field) {
    const values = field === 'startTime' ? ['08:20', '17:30'] : field === 'endTime' ? ['17:00', '19:30', '22:30'] : [];
    return `<span class="ot-time-shortcuts" role="group" aria-label="${field === 'startTime' ? '開始' : '結束'}時間快捷選擇">${values.map(value => `<button type="button" aria-label="${field === 'startTime' ? '開始' : '結束'}時間設為 ${value}" data-ot-time-field="${field}" data-ot-time-value="${value}">${value}</button>`).join('')}</span>`;
}

function applyOvertimeDateDefaults(form, target) {
    if (!form || !target || form.dataset.correctionRequestId) return;
    const start = form.elements.namedItem?.('startDate') || form.elements.startDate;
    if (target !== start) return;
    const times = overtimeDefaultTimes(start.value);
    if (times) for (const [name, value] of Object.entries(times)) (form.elements.namedItem?.(name) || form.elements[name]).value = value;
}

if (typeof document !== 'undefined') document.addEventListener('click', event => {
    const button = event.target.closest?.('[data-ot-time-field]');
    if (!button || button.disabled) return;
    const form = button.closest('form');
    const field = button.dataset.otTimeField, value = button.dataset.otTimeValue;
    if (!form || !['startTime', 'endTime'].includes(field) || !['08:20', '17:30', '17:00', '19:30', '22:30'].includes(value)) return;
    const input = form.elements.namedItem(field) || form.querySelector(`[data-er-field="${field}"]`);
    if (!input || input.disabled || input.readOnly) return;
    event.preventDefault();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
});

function overtimeDefaultBreakMinutes(startDate, startTime, endDate, endTime) {
    const day = 86400000;
    const taipeiOffset = 8 * 3600000;
    const parse = (date, time) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN;
        const timestamp = Date.parse(`${date}T${time}:00Z`);
        return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date
            ? timestamp - taipeiOffset : NaN;
    };
    const start = parse(startDate, startTime), end = parse(endDate, endTime);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
    const firstLunch = Math.ceil((start + taipeiOffset - (12 * 60 + 20) * 60000) / day);
    const lastLunch = Math.floor((end + taipeiOffset - 13 * 3600000) / day);
    return Math.max(0, lastLunch - firstLunch + 1) * 40;
}

function captureOvertimeTiming(form) {
    if (!form) return null;
    return {
        manual: form.dataset.overtimeBreakManual === 'true',
        values: Object.fromEntries(['startDate', 'startTime', 'endDate', 'endTime', 'breakMinutes']
            .map((name) => [name, form.elements.namedItem(name).value]))
    };
}

function overtimeBreakProvenance(manual, minutes) {
    if (manual) return 'manual';
    return Number(minutes) > 0 ? 'automatic_lunch' : null;
}

function restoreOvertimeTiming(form, draft) {
    if (!form || !draft) return;
    form.dataset.overtimeBreakManual = String(draft.manual);
    for (const [name, value] of Object.entries(draft.values)) form.elements.namedItem(name).value = value;
}
