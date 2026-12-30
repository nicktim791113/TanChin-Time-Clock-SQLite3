'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { report, workbook } = require('../annual-leave-report');
const c = require('../annual-leave-calculator');
const q = c.rational;
function fixture(extra = {}) {
    const service = {
        employeeId: '0001',
        hireDate: '2024-07-01',
        serviceDate: '2024-07-01',
        cutoverDate: '2025-01-01',
        dayHours: '8',
        employmentType: 'full_time',
        entitlementFactor: '1',
        excludedPeriods: [],
        edgeDateConfirmed: true,
    };
    const policy = {
        id: 'p',
        effectiveFrom: '2025-01-01',
        period: 'calendar_year',
        prorationBasis: 'calendar_month',
        rounding: 'raw',
    };
    const state = {
        today: '2025-06-01',
        employees: [
            { id: '0001', name: '測試人員', department: '射出', hire_date: '2024-07-01', leave_date: null },
            { id: '0002', name: '未建帳', hire_date: '2025-01-01' },
        ],
        services: [service],
        policies: [policy],
        accounts: [],
        allocations: [],
        lots: [],
        ledger: [],
        closures: [],
        balances: [],
        ...extra,
    };
    return {
        getAnnualLeave: () => ({ state: () => state, chargeSnapshots: () => extra.snapshots || [] }),
        queryLeaveRequests: (opts) => {
            assert.equal(opts.limit, false);
            return extra.requests || [];
        },
        getLeaveEntitlements: () => ({ charges: (id) => (extra.charges || {})[id] || [] }),
    };
}
test('unmanaged is unknown, not zero; exact half-year and annual projection remain separate', () => {
    const r = report(fixture(), { year: 2025, asOf: '2025-06-01' });
    const a = r.rows[0];
    assert.equal(a.metrics.available.hours, null);
    assert.equal(c.compare(a.metrics.acquired.days, '3'), 0);
    assert.equal(c.compare(a.metrics.projected.days, '6.5'), 0);
    assert.equal(r.rows[1].metrics.acquired.hours, null);
    assert.equal(r.rows[1].employeeId, '0002');
});
test('true daily charges split cross year and cutoff without request-start attribution', () => {
    const a = {
        id: 'a',
        employeeId: '0001',
        leaveTypeId: 'annual',
        employeeEpoch: 0,
        cutoverDate: '2025-01-01',
        dayHours: '8',
    };
    const allocation = {
        id: 'x',
        employeeId: '0001',
        periodStart: '2025-01-01',
        periodEndExclusive: '2026-01-01',
        kind: 'grant',
        dayHours: q('8'),
        hours: q('80'),
        availableHours: q('69'),
        adjustedHours: q('0'),
        closedHours: q('0'),
    };
    const requests = [
        {
            id: 'cross',
            employee_id: '0001',
            leave_type_id: 'annual',
            created_at: 1,
            status: 'approved',
            start_at: Date.parse('2024-12-31T09:00:00+08:00'),
            end_at: Date.parse('2025-01-02T18:00:00+08:00'),
        },
        {
            id: 'future',
            employee_id: '0001',
            leave_type_id: 'annual',
            created_at: 2,
            status: 'approved',
            start_at: Date.parse('2025-08-01T09:00:00+08:00'),
            end_at: Date.parse('2025-08-01T18:00:00+08:00'),
        },
    ];
    const r = report(
        fixture({
            accounts: [a],
            allocations: [allocation],
            requests,
            charges: {
                cross: [
                    { date: '2024-12-31', hours: 8 },
                    { date: '2025-01-02', hours: 3 },
                ],
                future: [{ date: '2025-08-01', hours: 8 }],
            },
        }),
        { year: 2025, asOf: '2025-06-01' }
    ).rows[0];
    assert.equal(c.compare(r.metrics.approved.hours, '3'), 0);
    assert.equal(c.compare(r.metrics.future.hours, '8'), 0);
    assert.equal(r.details.requests[0].daily.length, 1);
    assert.equal(c.compare(r.metrics.available.hours, '69'), 0);
});
test('exact source mappings and employment archives stay isolated', () => {
    const a = { id: 'a', employeeId: '0001', leaveTypeId: 'annual', cutoverDate: '2025-01-01', dayHours: '8' };
    const req = {
        id: 'r',
        employee_id: '0001',
        leave_type_id: 'annual',
        created_at: 1,
        status: 'approved',
        start_at: 1,
        end_at: 2,
    };
    const r = report(
        fixture({
            accounts: [a],
            requests: [req],
            snapshots: [
                {
                    employeeId: '0001',
                    requestRows: [
                        { requestId: 'r', rows: [{ date: '2025-02-01', amount: q('1/3'), allocationId: 'x' }] },
                    ],
                },
            ],
            employmentHistory: [
                { id: 'old', employeeId: '0001', hireDate: '2020-01-01', leaveDate: '2023-01-01', accounts: [] },
            ],
        }),
        { year: 2025, asOf: '2025-06-01' }
    ).rows[0];
    assert.equal(c.compare(r.metrics.approved.hours, '1/3'), 0);
    assert.equal(r.details.history.length, 1);
});
test('anniversary prior-year source intersects report year', () => {
    const db = fixture();
    const store = db.getAnnualLeave();
    const s = store.state();
    s.policies[0].period = 'anniversary';
    db.getAnnualLeave = () => ({ state: () => s });
    const r = report(db, { year: 2026, asOf: '2026-02-01' }).rows[0];
    assert.ok(r.details.sources.some((l) => l.acquisitionDate === '2025-07-01'));
    assert.equal(c.compare(r.metrics.projected.days, '17'), 0);
});
test('validates dates and exports real workbook with preserved identifiers and fractions', () => {
    assert.throws(() => report(fixture(), { year: 2025, asOf: '2025-02-30' }), /日期/);
    const XLSX = require('xlsx');
    const data = report(fixture(), { year: 2025 });
    const wb = XLSX.read(workbook(data), { type: 'buffer' });
    assert.deepEqual(wb.SheetNames, ['年度總表', '逐人來源明細']);
    const rows = XLSX.utils.sheet_to_json(wb.Sheets['年度總表'], { header: 1 });
    assert.equal(rows[4][0], '0001');
    assert.deepEqual(rows[3].slice(8, 12), [
        '目前可用（天）',
        '目前可用（小時）',
        '年度預計原值（天）',
        '年度預計原值（小時）',
    ]);
    assert.ok(rows[4].some((x) => x === 6.5));
    assert.ok(Object.values(wb.Sheets['年度總表']).some((cell) => cell?.c?.some((comment) => comment.t === '13/2')));
});

test('selection year and cutoff are independent; acquired allocation plus unacquired equals raw projection', () => {
    const r = report(fixture(), { year: 2025, asOf: '2026-02-01' }).rows[0];
    assert.equal(c.compare(r.metrics.acquired.days, '10'), 0);
    assert.equal(c.compare(r.metrics.annualAcquired.days, '6.5'), 0);
    assert.equal(c.compare(r.metrics.notYet.days, '0'), 0);
    assert.ok(r.warnings.some((w) => w.includes('截止日與所選年度不同')));
    const before = report(fixture(), { year: 2025, asOf: '2025-06-01' }).rows[0];
    assert.equal(c.compare(before.metrics.annualAcquired.days, '3'), 0);
    assert.equal(c.compare(before.metrics.notYet.days, '3.5'), 0);
    assert.equal(
        c.compare(c.add(before.metrics.annualAcquired.days, before.metrics.notYet.days), before.metrics.projected.days),
        0
    );
    assert.equal(before.metrics.posted.hours, null);
});

test('XLSX uses readable allowlisted rows for repeated rehire history and excludes private payloads', () => {
    const secret = 'PRIVATE_EVIDENCE_DO_NOT_EXPORT';
    const history = [1, 2].map((n) => ({
        id: 'history' + n,
        employeeId: '0001',
        hireDate: `202${n}-01-01`,
        leaveDate: `202${n}-05-15`,
        rehireDate: `202${n}-06-01`,
        evidence: secret,
        large: secret.repeat(4000),
        accounts: [
            {
                account: { id: 'old' + n },
                allocations: [
                    {
                        id: 'oldAllocation' + n,
                        kind: 'opening',
                        hours: q('8'),
                        availableHours: q('3'),
                        dayHours: q('8'),
                    },
                ],
                requestRows: [
                    {
                        requestId: 'oldRequest' + n,
                        rows: [
                            {
                                date: `202${n}-02-01`,
                                status: 'used',
                                amount: q('5'),
                                allocationId: 'oldAllocation' + n,
                            },
                        ],
                    },
                ],
                closures: [],
            },
        ],
    }));
    const data = report(
        fixture({
            employmentHistory: history,
            ledger: [
                {
                    id: 'l',
                    employeeId: '0001',
                    createdAt: Date.now(),
                    action: 'usage_delta',
                    delta: q('1/3'),
                    evidence: secret,
                },
            ],
        }),
        { year: 2025 }
    );
    assert.ok(!JSON.stringify(data).includes(secret));
    const XLSX = require('xlsx');
    const wb = XLSX.read(workbook(data), { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets['逐人來源明細'], { header: 1 });
    const all = JSON.stringify(rows);
    assert.ok(all.includes('oldRequest1') && all.includes('oldRequest2'));
    assert.ok(all.includes('oldAllocation1'));
    assert.ok(!all.includes(secret));
    assert.ok(rows.flat().every((v) => String(v).length < 32767));
    assert.ok(!rows.flat().some((v) => String(v).startsWith('{')));
});

test('real isolated SQLite report and XLSX do not write grants or double-subtract future approvals', async (t) => {
    const { startFixture } = require('./fixtures/browser-server');
    const fixture = await startFixture();
    t.after(() => fixture.close());
    const db = fixture.db,
        store = db.getAnnualLeave();
    db.saveEmployees(db.loadEmployees().map((e) => ({ ...e, hire_date: '2024-07-01' })));
    const audit = (entry) => ({ actor_id: 'report-test', actor_role: 'system_admin', ...entry }),
        context = { actorId: 'report-test', sessionKey: 'report-test' };
    const p = store.savePolicy(
        {
            revision: store.revision(),
            name: '總表測試制度',
            leaveTypeId: 'annual',
            period: 'calendar_year',
            prorationBasis: 'calendar_month',
            rounding: 'raw',
            effectiveFrom: '2025-01-01',
            agreementReference: '合成測試',
            confirmAnnualLeave: true,
            reason: '合成測試',
            confirm: true,
        },
        audit
    ).policy;
    store.saveService(
        {
            revision: store.revision(),
            employeeId: 'E001',
            serviceDate: '2024-07-01',
            excludedPeriods: [],
            dayHours: '8',
            employmentType: 'full_time',
            entitlementFactor: '1',
            edgeDateConfirmed: true,
            verified: true,
            cutoverDate: '2025-01-01',
            openingHours: '0',
            openingExpires: '2025-12-31',
            takeoverConfirmed: true,
            openingSource: '合成對帳',
            reason: '合成測試',
            confirm: true,
        },
        audit
    );
    const preview = store.grantPreview(
        {
            revision: store.revision(),
            policyId: p.id,
            employeeIds: ['E001'],
            year: 2025,
            asOf: '2025-12-31',
            reason: '合成測試',
        },
        context
    );
    store.grantConfirm(
        {
            previewId: preview.previewId,
            digest: preview.digest,
            revision: preview.revision,
            confirm: true,
            reason: '合成測試',
            idempotencyKey: require('node:crypto').randomUUID(),
        },
        audit,
        context
    );
    for (const [id, date, hours, status] of [
        ['approved', '2025-05-01', 8, 'approved'],
        ['future', '2025-09-01', 4, 'approved'],
        ['pending', '2025-10-01', 2, 'pending_admin'],
    ])
        db.createLeaveRequest({
            id,
            employee_id: 'E001',
            leave_type_id: 'annual',
            start_at: Date.parse(date + 'T09:00:00+08:00'),
            end_at: Date.parse(date + 'T18:00:00+08:00'),
            duration_hours: hours,
            explicit_duration_hours: hours,
            daily_hours: [{ date, hours }],
            status,
            supervisor_id: 'A001',
            approval_mode: 'admin_paper_approved',
            reason: '合成測試',
            created_at: Date.now(),
            updated_at: Date.now(),
        });
    const revision = store.revision(),
        data = report(db, { year: 2025, asOf: '2025-06-01' }),
        row = data.rows.find((r) => r.employeeId === 'E001');
    assert.equal(store.revision(), revision);
    assert.equal(c.compare(row.metrics.approved.hours, '8'), 0);
    assert.equal(c.compare(row.metrics.future.hours, '4'), 0);
    assert.equal(c.compare(row.metrics.pending.hours, '2'), 0);
    assert.equal(
        c.compare(row.metrics.available.hours, store.balances(['E001'], 2025)[0].exact.usableHours || '38'),
        0
    );
    assert.equal(c.compare(row.metrics.posted.hours, '52'), 0);
    assert.equal(c.compare(row.metrics.acquired.days, '3'), 0);
    assert.equal(c.compare(row.metrics.projected.days, '6.5'), 0);
    assert.ok(workbook(data).length > 1000);
    assert.equal(store.revision(), revision);
});

test('before takeover year is unaccounted, partial year warns, history remains traceable', () => {
    const accounts = [{ id: 'a', employeeId: '0001', leaveTypeId: 'annual', cutoverDate: '2027-01-01', dayHours: '8' }];
    const db = fixture({ accounts, employmentHistory: [{ id: 'old', employeeId: '0001', accounts: [] }] });
    const r = report(db, { year: 2026, asOf: '2026-12-31' }).rows[0];
    assert.equal(r.accountStatus, '接管前未建帳');
    for (const key of ['approved', 'future', 'pending', 'available', 'posted'])
        assert.equal(r.metrics[key].hours, null);
    assert.equal(r.details.history.length, 1);
    assert.ok(r.warnings.some((x) => x.includes('接管起日前')));
    accounts[0].cutoverDate = '2026-06-01';
    const partial = report(db, { year: 2026 }).rows[0];
    assert.ok(partial.warnings.some((x) => x.includes('不足全年')));
});

test('usable balance excludes expired unsettled source and Excel numbers stay summable and formula safe', () => {
    const account = { id: 'a', employeeId: '0001', leaveTypeId: 'annual', cutoverDate: '2026-06-01', dayHours: '8' };
    const allocations = [
        {
            id: 'half',
            accountId: 'a',
            employeeId: '0001',
            periodStart: '2026-12-01',
            periodEndExclusive: '2027-06-01',
            kind: 'grant',
            dayHours: q('8'),
            hours: q('24'),
            usedHours: q('4'),
            availableHours: q('20'),
        },
        {
            id: 'year',
            accountId: 'a',
            employeeId: '0001',
            periodStart: '2027-06-01',
            periodEndExclusive: '2028-06-01',
            kind: 'grant',
            dayHours: q('8'),
            hours: q('56'),
            availableHours: q('56'),
        },
    ];
    const balances = [
        {
            employee_id: '0001',
            availableHours: 76,
            usableHours: 56,
            usableDays: 7,
            expiredHours: 20,
            exact: {
                availableHours: q('76'),
                availableDays: q('9.5'),
                usableHours: q('56'),
                usableDays: q('7'),
                expiredHours: q('20'),
            },
        },
    ];
    const data = report(fixture({ today: '2027-07-01', accounts: [account], allocations, balances }), {
            year: 2027,
            asOf: '2027-07-01',
        }),
        r = data.rows[0];
    assert.equal(c.compare(r.metrics.available.hours, '56'), 0);
    assert.equal(c.compare(r.metrics.available.days, '7'), 0);
    assert.match(r.warnings.join(' '), /到期未清另計 20/);
    assert.match(r.details.allocations[0].usability, /已到期，不可使用/);
    r.name = '=SUM(1,2)';
    const XLSX = require('xlsx'),
        wb = XLSX.read(workbook(data), { type: 'buffer', cellFormula: true });
    const ws = wb.Sheets['年度總表'],
        header = XLSX.utils.sheet_to_json(ws, { header: 1 })[3];
    const availableHour = ws[XLSX.utils.encode_cell({ r: 4, c: header.indexOf('目前可用（小時）') })],
        availableDay = ws[XLSX.utils.encode_cell({ r: 4, c: header.indexOf('目前可用（天）') })];
    assert.equal(availableHour.t, 'n');
    assert.equal(availableHour.v, 56);
    assert.equal(availableDay.v, 7);
    assert.equal(ws.B5.t, 's');
    assert.equal(ws.B5.f, undefined);
});

test('UI rounds summary to two places, names sources and blocks stale print/export after filter edit', () => {
    const vm = require('node:vm'),
        fs = require('node:fs');
    const listeners = {},
        ctx = vm.createContext({
            document: { addEventListener: (event, fn) => (listeners[event] = fn), getElementById: () => null },
            alState: { identity: 'a', year: 2027, data: { today: '2027-01-01' } },
            state: { token: 'a' },
            alToday: () => '2027-01-01',
        });
    vm.runInContext(fs.readFileSync(require.resolve('../browser-client/annual-leave-report.js'), 'utf8'), ctx);
    assert.equal(
        vm.runInContext('alrValue({numerator:"1",denominator:"3",decimal:"0.333333333333333333…"})', ctx),
        '0.33'
    );
    assert.equal(vm.runInContext('alrValue({numerator:"1999",denominator:"200",decimal:"9.995"})', ctx), '10');
    assert.equal(vm.runInContext('alrSource("m6")', ctx), '滿半年');
    assert.equal(vm.runInContext('alrSource("y2")', ctx), '滿二年');
    vm.runInContext('alrGuard();alrState.data={rows:[],departments:[]};alrEdited()', ctx);
    assert.equal(vm.runInContext('alrState.dirty', ctx), true);
    assert.match(vm.runInContext('alReportView()', ctx), /data-alr-action="print" disabled/);
});

test('source sheet reads ledger amounts, signed deltas, zero and snapshots without fabricating unposted entries', () => {
    const XLSX = require('xlsx');
    const events = [
        ['grant', 'amount', '128'],
        ['grant', 'amount', '24'],
        ['grant', 'amount', '56'],
        ['grant', 'amount', '98/3'],
        ['carry_in', 'amount', '4'],
        ['carry_out', 'amount', '4'],
        ['wage_pending', 'amount', '80'],
        ['correction', 'amount', '-1/2'],
        ['rounding_delta', 'amount', '1/5'],
        ['usage_delta', 'delta', '-4'],
        ['reservation_delta', 'delta', '0'],
        ['allocation_snapshot', null, null],
    ];
    const ledger = events.map(([action, key, value], index) => ({
        id: 'event-' + index,
        employeeId: '0001',
        action,
        createdAt: 1,
        allocationId: 'alloc-' + index,
        ...(key ? { [key]: q(value) } : {}),
        reason: 'DO_NOT_EXPORT',
    }));
    const result = report(fixture({ ledger }), { year: 2025 });
    const ws = XLSX.read(workbook(result), { type: 'buffer' }).Sheets['逐人來源明細'];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null });
    for (const [i, [action, , raw]] of events.entries()) {
        const ri = rows.findIndex((r) => r[4] === 'event-' + i);
        assert.ok(ri > 0);
        const cell = ws['I' + (ri + 1)];
        if (raw == null) assert.equal(rows[ri][8], null);
        else {
            const v = q(raw);
            assert.equal(cell.t, 'n', action);
            assert.equal(cell.v, Number(v.numerator) / Number(v.denominator));
            assert.equal(cell.c[0].t, v.numerator + '/' + v.denominator);
        }
        assert.equal(rows[ri][14], 'alloc-' + i);
    }
    assert.doesNotMatch(JSON.stringify(rows), /DO_NOT_EXPORT/);
});
test('source sheet separates expired, current, future and archived balances for the same employee', () => {
    const XLSX = require('xlsx');
    const lot = (id, start, end, hours) => ({
        id,
        accountId: 'a',
        employeeId: '0001',
        kind: 'grant',
        periodStart: start,
        periodEndExclusive: end,
        hours: q(hours),
        dayHours: q('8'),
        availableHours: q(hours),
        sourceLotId: id + '-lot',
    });
    const db = fixture({
        today: '2027-06-01',
        accounts: [{ id: 'a', employeeId: '0001', leaveTypeId: 'annual', cutoverDate: '2026-06-01', dayHours: '8' }],
        allocations: [
            { ...lot('half', '2026-12-01', '2027-06-01', '24'), usedHours: q('4'), availableHours: q('20') },
            lot('year', '2027-06-01', '2028-06-01', '56'),
            lot('later', '2027-12-01', '2028-01-01', '12'),
        ],
        employmentHistory: [
            {
                id: 'past',
                employeeId: '0001',
                accounts: [
                    {
                        allocations: [lot('archived', '2026-01-01', '2027-01-01', '0')],
                    },
                ],
            },
        ],
        balances: [{ employee_id: '0001', usableHours: 56, exact: { usableHours: q('56'), usableDays: q('7') } }],
    });
    const b = XLSX.read(workbook(report(db, { year: 2027, asOf: '2027-01-01' })), { type: 'buffer' });
    const ws = b.Sheets['逐人來源明細'];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null });
    const allocations = rows.filter((r) => r[3] === '入帳批次');
    assert.equal(rows[0][13], '批次有效可用小時');
    assert.equal(rows[0][15], '批次帳面餘額小時');
    assert.equal(rows[0][16], '到期待結小時');
    assert.deepEqual(
        allocations.map((r) => [r[4], r[13], r[15], r[16]]),
        [
            ['half', 0, 20, 20],
            ['year', 56, 56, 0],
            ['later', 0, 12, 0],
            ['archived', 0, 0, 0],
        ]
    );
    assert.equal(
        allocations.reduce((sum, row) => sum + row[13], 0),
        b.Sheets['年度總表'].J5.v
    );
    assert.equal(ws['!autofilter'].ref, 'A1:Q' + rows.length);
});

test('both current and archived settlements have summable hours and an exact value in column K', () => {
    const XLSX = require('xlsx');
    const settlement = (id, amount) => ({
        id,
        employeeId: '0001',
        allocationId: id + '-source',
        amount: q(amount),
        status: 'wage_pending',
    });
    const data = fixture({
        closures: [settlement('current', '98/3')],
        employmentHistory: [
            {
                employeeId: '0001',
                accounts: [{ closures: [settlement('old', '80')] }],
            },
        ],
    });
    const sheet = XLSX.read(workbook(report(data, { year: 2025 })), { type: 'buffer' }).Sheets['逐人來源明細'];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null });
    for (const [label, id, value, exact] of [
        ['結算', 'current', 98 / 3, '98/3'],
        ['封存結算', 'old', 80, '80/1'],
    ]) {
        const i = rows.findIndex((row) => row[3] === label && row[4] === id);
        assert.ok(i > 0);
        const cell = sheet['K' + (i + 1)];
        assert.equal(cell.t, 'n', label);
        assert.equal(cell.v, value);
        assert.equal(cell.c[0].t, exact);
        assert.equal(rows[i][14], id + '-source');
    }
});
