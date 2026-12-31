'use strict';
const { test } = require('node:test'),
    assert = require('node:assert/strict');
const c = require('../annual-leave-calculator');
const { forecast } = require('../annual-leave-forecast');
const { forecastWorkbook } = require('../annual-leave-forecast-workbook');
const eq = (a, b) => assert.equal(c.compare(a, b), 0, JSON.stringify(a) + ' != ' + b);
const policy = {
    id: 'advance',
    name: '公司元旦預給',
    leaveTypeId: 'annual',
    effectiveFrom: '2027-01-01',
    yearGrantMode: 'january_advance',
    period: 'calendar_year',
    halfYearMode: 'full_at_acquisition_year_end',
    rounding: 'raw',
    prorationBasis: 'calendar_month',
};
const input = (hire, extra = {}) => ({
    employeeId: 'E1',
    hireDate: hire,
    serviceDate: hire,
    year: 2027,
    asOf: '2027-01-01',
    dayHours: '8',
    edgeDateConfirmed: true,
    ...policy,
    ...extra,
});
const db = (hire, extra = {}) => ({
    getAnnualLeave: () => ({
        forecastInputs: () => ({
            today: '2026-12-31',
            employees: [{ id: 'E1', name: '合成', hire_date: hire }],
            policies: [policy],
            services: [],
            accounts: [],
            lots: [],
            employmentHistory: [],
            ...extra,
        }),
    }),
});
test('January advances full target tier with legal date retained and no prior-year shares', () => {
    for (const [hire, hours, tier] of [
        ['2025-02-20', '80', 'y2'],
        ['2019-04-01', '120', 'y8'],
        ['2010-08-04', '184', 'y17'],
        ['1980-05-01', '240', 'y47'],
    ]) {
        const r = c.calculate(input(hire));
        assert.equal(r.sourceLots.length, 1);
        const l = r.sourceLots[0];
        assert.equal(l.eventKey, tier);
        assert.equal(l.availableFrom, '2027-01-01');
        assert.equal(l.periodStart, '2027-01-01');
        assert.equal(l.periodEndExclusive, '2028-01-01');
        assert.equal(l.status, 'projected');
        eq(r.annual.rawHours, hours);
        eq(r.statutory.acquiredSourceDays, '0');
        assert.equal(r.segments[0].acquisitionDate, l.acquisitionDate);
    }
});
test('half and first year are full only at their real milestone; January anniversary appears once', () => {
    const first = c.calculate(input('2026-03-17'));
    assert.equal(first.sourceLots.length, 1);
    assert.equal(first.sourceLots[0].availableFrom, '2027-03-17');
    eq(first.annual.rawHours, '56');
    const half = c.calculate(input('2026-07-09'));
    assert.deepEqual(
        half.sourceLots.map((l) => [l.eventKey, l.availableFrom]),
        [
            ['m6', '2027-01-09'],
            ['y1', '2027-07-09'],
        ]
    );
    eq(half.annual.rawHours, '80');
    const jan = c.calculate(input('2025-01-01'));
    assert.equal(jan.sourceLots.length, 1);
    assert.equal(jan.sourceLots[0].status, 'acquired');
    eq(jan.annual.rawHours, '80');
    const last = c.calculate(input('2025-12-31'));
    assert.equal(last.sourceLots[0].availableFrom, '2027-01-01');
    assert.equal(last.sourceLots[0].acquisitionDate, '2027-12-31');
});
test('leaving before anniversary keeps actual company advance, never marks statutory vested; prior leaver excluded', () => {
    const r = c.calculate(input('2025-02-20', { leaveDate: '2027-02-01', asOf: '2027-12-31' }));
    eq(r.annual.rawHours, '80');
    eq(r.statutory.acquiredSourceDays, '0');
    assert.equal(r.sourceLots[0].status, 'ineligible_after_leave');
    assert.ok(r.warnings.some((w) => w.code === 'ADVANCE_BEFORE_TERMINATION'));
    const prior = c.calculate(input('2025-02-20', { leaveDate: '2026-12-31' }));
    assert.equal(prior.sourceLots.length, 0);
    eq(prior.annual.rawHours, '0');
});
test('leave periods shift legal dates and unresolved year tier blocks; invalid modes are rejected', () => {
    const r = c.calculate(input('2025-02-20', { excludedPeriods: [{ start: '2026-01-01', end: '2026-02-01' }] }));
    assert.equal(r.sourceLots[0].availableFrom, '2027-01-01');
    assert.equal(r.sourceLots[0].acquisitionDate, '2027-03-23');
    const edge = c.calculate(input('2025-12-31', { edgeDateConfirmed: false }));
    assert.equal(edge.manualConfirmationRequired, true);
    assert.throws(() => c.calculate(input('2025-01-01', { rounding: 'ceil_1_decimal' })));
    const delayed = c.calculate(input('2024-12-01', { excludedPeriods: [{ start: '2025-12-02', end: '2027-12-31' }] }));
    assert.equal(delayed.manualConfirmationRequired, true);
    assert.ok(delayed.warnings.some((w) => w.code === 'ADVANCE_SERVICE_REVIEW'));
});
test('forecast switches cleanly to advance; early termination earned zero but allocation retained', () => {
    const r = forecast(db('2025-02-20'), { year: 2027 }).rows[0];
    eq(r.annual.hours, '80');
    eq(r.earned.hours, '80');
    assert.equal(r.sources.length, 1);
    assert.equal(r.sources[0].availableFrom, '2027-01-01');
    const left = forecast(
        db('2025-02-20', {
            employees: [{ id: 'E1', name: '合成', hire_date: '2025-02-20', leave_date: '2027-02-01' }],
        }),
        { year: 2027 }
    ).rows[0];
    eq(left.allocated.hours, '80');
    eq(left.earned.hours, '0');
    assert.ok(left.warnings.some((w) => w.includes('法定週年前已離職')));
});
test('advance terms freeze at available day and later legal-day hours require review', () => {
    const service = {
        employeeId: 'E1',
        hireDate: '2025-02-20',
        leaveDate: '',
        serviceDate: '2025-02-20',
        dayHours: '8',
        edgeDateConfirmed: true,
        excludedPeriods: [],
        versions: [
            { effectiveFrom: '2025-02-20', dayHours: '8' },
            { effectiveFrom: '2027-02-01', dayHours: '4' },
        ],
    };
    const r = forecast(db('2025-02-20', { services: [service] }), { year: 2027 }).rows[0];
    eq(r.annual.hours, '80');
    assert.match(r.warnings.join(' '), /可用日與法定取得日適用不同工時/);
});
test('real pinned old allocation is retained and flagged instead of blended into new advance', () => {
    const old = {
        ...policy,
        id: 'old',
        name: '舊比例',
        effectiveFrom: '2025-01-01',
        yearGrantMode: undefined,
        halfYearMode: 'prorated',
    };
    const lot = c
        .calculate({ ...input('2025-02-20'), ...old, year: 2026, asOf: '2026-12-31' })
        .sourceLots.find((l) => l.eventKey === 'y1');
    const r = forecast(
        db('2025-02-20', {
            policies: [old, policy],
            accounts: [{ id: 'a', employeeId: 'E1', leaveTypeId: 'annual' }],
            lots: [{ ...lot, employeeId: 'E1', accountId: 'a', policy: old }],
        }),
        { year: 2027 }
    ).rows[0];
    assert.equal(r.annual.hours, null);
    assert.ok(r.sources.some((l) => l.prior && l.posted));
    assert.match(r.warnings.join(' '), /真實舊制/);
});
test('forecast workbook distinguishes legal and available dates and remains numeric', () => {
    const data = forecast(db('2025-02-20'), { year: 2027 });
    const XLSX = require('xlsx'),
        wb = XLSX.read(forecastWorkbook(data), { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets['逐人取得日期明細'], { header: 1 });
    assert.ok(rows[2].includes('法定取得日期'));
    assert.ok(rows[2].includes('可用／預給日期'));
    assert.ok(rows[3].includes('2027-02-20'));
    assert.ok(rows[3].includes('2027-01-01'));
    assert.ok(rows[3].includes(80));
});

test('advance workbook appends new dates without shifting legacy amount columns', () => {
    const data = forecast(db('2025-02-20'), { year: 2027 });
    const XLSX = require('xlsx');
    const book = XLSX.read(forecastWorkbook(data), { type: 'buffer' });
    const main = book.Sheets['全年特休預估'],
        detail = book.Sheets['逐人取得日期明細'];
    assert.equal(main.F4.v, '2027-02-20');
    assert.equal(main.G4.v, 10);
    assert.equal(main.H4.v, 80);
    assert.equal(main.R3.v, '本年可用／預給日期');
    assert.equal(main.R4.v, '2027-01-01');
    assert.equal(detail.D4.v, '2027-02-20');
    assert.equal(detail.E4.v, '滿二年');
    assert.equal(detail.H4.v, 80);
    assert.equal(detail.J4.v, 80);
    assert.equal(detail.M3.v, '可用／預給日期');
    assert.equal(detail.M4.v, '2027-01-01');
});

test('forecast empty year due to long exclusion needs review, and posted January does not vest on early exit', () => {
    const hire = '2024-12-01';
    const service = {
        employeeId: 'E1',
        hireDate: hire,
        serviceDate: hire,
        dayHours: '8',
        effectiveFrom: hire,
        excludedPeriods: [{ start: '2025-12-02', end: '2027-12-31' }],
    };
    const missing = forecast(db(hire, { services: [service] }), { year: 2027 }).rows[0];
    assert.equal(missing.annual.hours, null);
    assert.match(missing.warnings.join(' '), /另行核對/);
    const lot = c.calculate(input('2025-02-20')).sourceLots[0];
    const early = forecast(
        db('2025-02-20', {
            employees: [{ id: 'E1', name: '合成', hire_date: '2025-02-20', leave_date: '2027-02-01' }],
            lots: [{ ...lot, employeeId: 'E1', policy }],
        }),
        { year: 2027 }
    ).rows[0];
    assert.equal(early.sources[0].status, 'ineligible_after_leave');
    eq(early.earned.hours, '0');
    eq(early.annual.hours, '80');
});
