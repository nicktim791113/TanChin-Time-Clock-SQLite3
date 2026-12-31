'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const q = (n, d = 1) => ({ numerator: String(n), denominator: String(d), decimal: String(n / d) });
function data(year = 2027) {
    return {
        year,
        today: '2026-12-30',
        digest: `qa-${year}`,
        rows: [
            {
                employeeId: '0001',
                name: '<合成員工>',
                department: '測試',
                hireDate: '2026-06-01',
                serviceDate: '2026-06-01',
                policyLabel: '曆年制',
                basis: '依原到職日預估',
                warnings: [],
                annual: { days: q(79, 12), hours: q(158, 3) },
                allocated: { days: q(79, 12), hours: q(158, 3) },
                earned: { days: q(7), hours: q(56) },
                sources: [
                    {
                        eventKey: 'm6',
                        acquisitionDate: '2026-12-01',
                        prior: true,
                        policyLabel: '曆年制',
                        full: { days: q(3), hours: q(24) },
                        allocated: { days: q(5, 2), hours: q(20) },
                    },
                    {
                        eventKey: 'y1',
                        acquisitionDate: '2027-06-01',
                        prior: false,
                        policyLabel: '曆年制',
                        full: { days: q(7), hours: q(56) },
                        allocated: { days: q(49, 12), hours: q(98, 3) },
                    },
                ],
            },
        ],
    };
}
function ui() {
    const listeners = {},
        requests = [],
        downloads = [],
        fetches = [];
    let html = '',
        focuses = 0;
    const root = {
        set outerHTML(value) {
            html = value;
        },
        querySelector: () => ({
            setAttribute() {},
            remove() {},
            focus() {
                focuses++;
            },
        }),
        querySelectorAll: () => [],
    };
    const context = vm.createContext({
        alState: { identity: 'admin-qa', year: 2027, data: { today: '2026-12-30' } },
        state: { token: 'qa-session' },
        alToday: () => '2026-12-30',
        document: {
            addEventListener(type, fn) {
                (listeners[type] ||= []).push(fn);
            },
            getElementById: (id) => (id === 'al-report' ? root : null),
            createElement: () => {
                const a = {
                    click() {
                        downloads.push(a.download);
                    },
                };
                return a;
            },
        },
        setTimeout,
        clearTimeout,
        URLSearchParams,
        URL: { createObjectURL: () => 'blob:qa', revokeObjectURL() {} },
        window: { print() {} },
        async requestJson(url, options) {
            requests.push({ url, options });
            return { success: true, forecast: data(Number(new URLSearchParams(url.split('?')[1]).get('year'))) };
        },
        async fetch(url, options) {
            fetches.push({ url, options });
            return { ok: true, status: 200, blob: async () => ({}) };
        },
        async handleRealtimeSyncMessage() {},
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../browser-client/annual-leave-report.js'), 'utf8'), context);
    const run = (s) => vm.runInContext(s, context);
    return {
        context,
        run,
        requests,
        fetches,
        downloads,
        html: () => html,
        focuses: () => focuses,
        async open() {
            await Promise.all(
                (listeners.click || []).map((fn) =>
                    fn({
                        target: {
                            closest: (s) => (s === '[data-alf-action]' ? { dataset: { alfAction: 'open' } } : null),
                        },
                    })
                )
            );
        },
        input(year) {
            for (const fn of listeners.input || [])
                fn({ target: { matches: (s) => s === '[data-alf-year]', value: String(year) } });
        },
        async change(year) {
            await Promise.all(
                (listeners.change || []).map((fn) =>
                    fn({ target: { matches: (s) => s === '[data-alf-year]', value: String(year) } })
                )
            );
        },
        async action(action) {
            await Promise.all(
                (listeners.click || []).map((fn) =>
                    fn({
                        target: {
                            closest: (s) => (s === '[data-alf-action]' ? { dataset: { alfAction: action } } : null),
                        },
                    })
                )
            );
        },
    };
}

test('forecast is a visible separate entry; opening automatically queries only a year and does not alter official filters', async () => {
    const u = ui();
    assert.match(u.run('alReportView()'), /data-alf-action="open">全年特休預估/);
    u.run("alrState.filters={year:2025,asOf:'2025-06-30',department:'原部門',search:'原查詢',status:'active'}");
    await u.open();
    assert.equal(u.requests.length, 1);
    assert.equal(u.requests[0].url, '/api/browser/annual-leave/forecast?year=2027');
    assert.equal(u.requests[0].options.auth, true);
    assert.match(u.html(), /預估・不入帳/);
    assert.match(u.html(), /預估年度/);
    assert.doesNotMatch(u.html(), /data-alr-filter|請假截止日/);
    assert.match(u.html(), /不會入帳，也不代表目前可用餘額/);
    assert.match(u.html(), /6.58 天/);
    assert.match(u.html(), /52.67 小時/);
    assert.match(u.html(), /2026-12-01/);
    assert.match(u.html(), /前年度取得，分攤到本年/);
    assert.match(u.html(), /2027-06-01/);
    assert.match(u.html(), /完整權利/);
    assert.match(u.html(), /79\/12/);
    assert.doesNotMatch(u.html(), /<details>|98\/3/);
    assert.match(u.run('alForecastDetailContent(alfState.data.rows[0],2027)'), /98\/3/);
    assert.match(u.html(), /&lt;合成員工&gt;/);
    assert.doesNotMatch(u.html(), /<合成員工>/);
    await u.action('back');
    assert.match(u.html(), /全公司年度特休總表/);
    assert.equal(u.run('alrState.filters.department'), '原部門');
    assert.equal(u.run('alrState.filters.year'), 2025);
    assert.equal(u.requests.length, 1);
});

test('all employees keep one summary row; missing values remain unknown and exact sources remain expandable', async () => {
    const u = ui(),
        forecast = data();
    forecast.rows.push({
        employeeId: '0002',
        name: '未核對',
        warnings: ['缺年資資料'],
        annual: { days: null, hours: null },
        allocated: { days: null, hours: null },
        earned: { days: null, hours: null },
        sources: [],
    });
    u.context.requestJson = async () => ({ forecast });
    await u.open();
    assert.match(u.html(), /全員 2 人/);
    assert.equal((u.html().match(/data-label="員工"/g) || []).length, 2);
    assert.equal((u.html().match(/data-alf-row="/g) || []).length, 2);
    assert.equal((u.html().match(/aria-haspopup="dialog"/g) || []).length, 2);
    assert.doesNotMatch(u.html(), /<summary|<details/);
    const detail = u.run('alForecastDetailContent(alfState.data.rows[1],2027)');
    assert.match(detail, /缺年資資料.*沒有可列出的資格來源/s);
    assert.match(u.html(), /— 天/);
    assert.match(u.html(), /缺年資資料/);
    assert.match(detail, /本年配置原值（未進位）/);
    assert.match(detail, /本年取得完整權利（不含前年度取得）/);
});

test('switching years rejects late responses and removes old-year export data during loading', async () => {
    const u = ui(),
        pending = [];
    u.context.requestJson = (url) => new Promise((resolve) => pending.push({ url, resolve }));
    const first = u.open();
    assert.match(u.html(), /正在查詢/);
    assert.match(u.html(), /data-alf-action="xlsx" disabled/);
    u.run('alfState.year=2028');
    const second = u.run('alForecastLoad()');
    pending[1].resolve({ forecast: data(2028) });
    await second;
    pending[0].resolve({ forecast: data(2027) });
    await first;
    assert.equal(u.run('alfState.data.year'), 2028);
    assert.match(u.html(), /2028 年・全員/);
    assert.equal(u.run('alfState.loading'), false);
});

test('identity and token changes discard loaded and pending forecast data', async () => {
    const u = ui();
    let resolve;
    u.context.requestJson = () =>
        new Promise((r) => {
            resolve = r;
        });
    const pending = u.open();
    u.run("state.token='different-session'; alState.identity='different-admin'");
    resolve({ forecast: data() });
    await pending;
    const view = u.run('alReportView()');
    assert.equal(u.run('alfState.data'), null);
    assert.equal(u.run('alfState.open'), false);
    assert.doesNotMatch(view, /合成員工/);
    assert.equal(u.downloads.length, 0);
});

test('validation, empty results, request errors and real-time invalidation keep export disabled', async () => {
    const u = ui();
    await u.open();
    u.run('alfState.year=2027.5');
    await u.run('alForecastLoad()');
    assert.match(u.html(), /請填 2017 至 2100/);
    assert.equal(u.requests.length, 1);
    u.run('alfState.year=2028');
    u.context.requestJson = async () => ({ forecast: { ...data(2028), rows: [] } });
    await u.run('alForecastLoad()');
    assert.match(u.html(), /此年度沒有可列出的員工/);
    u.context.requestJson = async () => {
        throw new Error('合成連線錯誤');
    };
    await u.run('alForecastLoad()');
    assert.match(u.html(), /合成連線錯誤/);
    assert.equal(u.run('alfState.data'), null);
    assert.match(u.html(), /data-alf-action="xlsx" disabled/);
    await u.run("handleRealtimeSyncMessage({type:'employees'})");
    assert.equal(u.run('alfState.stale'), true);
    await u.run('alForecastExport()');
    assert.equal(u.fetches.length, 0);
});

test('Excel uses the selected year and digest; stale response forces a fresh query', async () => {
    const u = ui();
    await u.open();
    await u.run('alForecastExport()');
    assert.match(u.fetches[0].url, /forecast\.xlsx\?year=2027&digest=qa-2027/);
    assert.equal(u.fetches[0].options.headers.Authorization, 'Bearer qa-session');
    assert.deepEqual(u.downloads, ['全年特休預估-2027.xlsx']);
    u.context.fetch = async () => ({ ok: false, status: 409 });
    await u.run('alForecastExport()');
    assert.equal(u.run('alfState.stale'), true);
    assert.equal(u.run('alfState.data'), null);
    assert.match(u.html(), /預估資料已變更，請重新查詢後匯出/);
    assert.equal(u.downloads.length, 1);
});

test('Excel finishing after year or session changes cannot download stale personal data', async () => {
    const u = ui();
    await u.open();
    let resolve;
    u.context.fetch = async () => ({
        ok: true,
        status: 200,
        blob: () =>
            new Promise((r) => {
                resolve = r;
            }),
    });
    const exporting = u.run('alForecastExport()');
    await new Promise(setImmediate);
    u.run("state.token='new-session'");
    resolve({});
    await exporting;
    assert.equal(u.downloads.length, 0);
});

test('typing a complete year auto-queries without blur and keeps focus while partial years do not query', async () => {
    const u = ui();
    await u.open();
    let timer;
    u.context.setTimeout = (fn) => {
        timer = fn;
        return 1;
    };
    u.context.clearTimeout = () => {
        timer = null;
    };
    u.context.document.activeElement = { matches: (s) => s === '[data-alf-year]' };
    u.input('202');
    assert.equal(u.requests.length, 1);
    assert.equal(timer, undefined);
    assert.equal(u.focuses(), 0);
    assert.equal(u.run('alfState.data'), null);
    u.input('2028');
    assert.equal(typeof timer, 'function');
    assert.equal(u.requests.length, 1);
    timer();
    await new Promise(setImmediate);
    assert.equal(u.requests.length, 2);
    assert.match(u.requests[1].url, /year=2028$/);
    assert.equal(u.run('alfState.data.year'), 2028);
    assert.ok(u.focuses() >= 2);
    u.input('2029');
    await u.change('2029');
    await new Promise(setImmediate);
    assert.equal(u.requests.length, 3);
    assert.equal(timer, null, 'direction-key change cancels debounce, avoiding duplicate queries');
    assert.equal(u.run('alfState.data.year'), 2029);
});
