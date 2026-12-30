'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { forecastWorkbook } = require('../annual-leave-forecast-workbook');
const { forecast } = require('../annual-leave-forecast');

function roster(rows) {
    return forecast(
        {
            getAnnualLeave: () => ({
                forecastInputs: () => ({
                    employees: rows,
                    today: '2026-12-30',
                    policies: [
                        {
                            id: 'test',
                            name: '曆月',
                            period: 'calendar_year',
                            prorationBasis: 'calendar_month',
                            effectiveFrom: '2026-11-01',
                            reason: 'PRIVATE',
                        },
                    ],
                }),
            }),
        },
        { year: 2027 }
    );
}
test('spreadsheet explicit whitelist, formulas, exact cells, dates, empty and unknown rows', () => {
    const rows = [
        { id: '0001', name: '=1+1', department: '+TEST', hire_date: '2026-07-01', card: 'PRIVATE' },
        { id: '0002', name: '持續任職', hire_date: '2026-06-01' },
        { id: '0003', name: '待核' },
        { id: '0004', name: '未達資格', hire_date: '2027-11-01' },
    ];
    const result = roster(rows);
    const book = XLSX.read(forecastWorkbook(result), { type: 'buffer' });
    assert.deepEqual(book.SheetNames, ['全年特休預估', '逐人取得日期明細']);
    const [main, detail] = book.SheetNames.map((k) => book.Sheets[k]);
    assert.equal(main.A4.v, '0001');
    assert.equal(main.A4.t, 's');
    assert.equal(main.B4.t, 's');
    assert.equal(main.B4.v, '=1+1');
    assert.equal(main.C4.t, 's');
    assert.equal(main.D4.v, 6.5);
    assert.equal(main.E4.v, 52);
    assert.equal(main.F4.v, '2027-01-01、2027-07-01');
    assert.equal(main.G4.v, 10);
    assert.equal(main.H4.v, 80);
    assert.equal(main.E5.v, 158 / 3);
    assert.equal(main.E5.c[0].t, '158/3');
    assert.equal(main.D6, undefined);
    assert.match(main.P6.v, /缺少/);
    assert.equal(main.D7.v, 0);
    assert.equal(main.D7.t, 'n');
    assert.equal(detail.D4.v, '2027-01-01');
    assert.equal(detail.E4.v, '滿半年');
    assert.equal(detail.H5.v, 56);
    assert.equal(detail.J5.v, 28);
    assert.equal(main.Q5.v, '2026-12-01');
    assert.equal(detail.D6.v, '2026-12-01');
    assert.match(detail.F6.v, /前期/);
    assert.equal(detail.J6.v, 20);
    assert.equal(detail.J7.c[0].t, '98/3');
    for (const sheet of [main, detail]) {
        assert.equal(
            Object.values(sheet).some((c) => c.f),
            false
        );
        assert.doesNotMatch(JSON.stringify(sheet), /PRIVATE/);
    }
    const empty = XLSX.read(forecastWorkbook(roster([])), { type: 'buffer' });
    assert.equal(empty.Sheets[empty.SheetNames[0]]['!autofilter'].ref, 'A3:Q3');
});

test('normal browser roles, no cut-off, no database mutation, digest protects crossed and changed downloads', async (t) => {
    const { startFixture } = require('./fixtures/browser-server');
    const f = await startFixture();
    t.after(() => f.close());
    f.db.setSetting('browserSecuritySettings', { deviceBindingEnabled: false, gpsRequiredOnPunch: false });
    const root = f.url + '/api/browser';
    const send = (route, token, body) =>
        fetch(root + route, {
            method: body ? 'POST' : 'GET',
            headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
        });
    async function post(route, body, token) {
        const response = await send(route, token, body);
        assert.equal(response.status, 200, route);
        return response.json();
    }
    async function manager(employeeId) {
        const user = await post('/login', { employeeId, secret: employeeId + '-test-password', role: 'account' });
        return (await post('/workspace', { role: 'admin' }, user.token)).token;
    }
    const viewer = await manager('A001'),
        limited = await manager('A002');
    const employee = (await post('/login', { employeeId: 'E001', secret: 'employee-card', role: 'account' })).token;
    const db = f.db,
        store = db.getAnnualLeave(),
        path = '/annual-leave/forecast';
    db.saveEmployees(db.loadEmployees().map((e) => ({ ...e, hire_date: '2026-07-01' })));
    store.savePolicy(
        {
            revision: store.revision(),
            name: '隔離',
            leaveTypeId: 'annual',
            period: 'calendar_year',
            prorationBasis: 'calendar_month',
            rounding: 'raw',
            effectiveFrom: '2026-11-01',
            agreementReference: 'PRIVATE',
            confirmAnnualLeave: true,
            reason: 'PRIVATE',
            confirm: true,
        },
        (entry) => ({ actor_id: 'demo', role: 'system_admin', ...entry })
    );
    const before = store.revision(),
        initial = store.automation.status();
    for (const suffix of ['?year=2027', '.xlsx?year=2027']) {
        assert.equal((await send(path + suffix)).status, 401);
        for (const token of [employee, limited]) assert.equal((await send(path + suffix, token)).status, 403);
    }
    for (const suffix of ['', '?year=2016', '?year=2101', '?year=2027&year=2028', '?year=2027.1', '.xlsx?year=2027'])
        assert.equal((await send(path + suffix, viewer)).status, 400, suffix);
    const load = async (year) => {
        const res = await send(path + '?year=' + year + '&asOf=2026-12-30&employeeId=E001&department=OTHER', viewer);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('cache-control'), /no-store/);
        return (await res.json()).forecast;
    };
    const data = await load(2027);
    assert.equal(data.rows.length, db.loadEmployees().length);
    assert.equal(data.rows[0].annual.hours.numerator, '52');
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE|password|credential|card|sessionKey|agreementReference/i);
    const excel = (year, digest) => send(path + '.xlsx?year=' + year + '&digest=' + digest, viewer);
    assert.equal((await excel(2028, data.digest)).status, 409);
    await load(2028);
    assert.deepEqual(await load(2027), data);
    for (let i = 0; i < 2; i++) {
        const res = await excel(2027, data.digest);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-disposition'), /annual-forecast-2027.xlsx/);
        const book = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
        assert.equal(book.Sheets['全年特休預估'].E4.v, 52);
    }
    assert.equal(store.revision(), before);
    assert.deepEqual(store.automation.status(), initial);
    db.saveEmployees(db.loadEmployees().map((e) => (e.id === 'E001' ? { ...e, hire_date: '2026-06-01' } : e)));
    assert.equal((await excel(2027, data.digest)).status, 409);
    assert.notEqual((await load(2027)).digest, data.digest);
});
