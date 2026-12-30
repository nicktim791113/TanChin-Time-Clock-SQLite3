'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { forecast } = require('../annual-leave-forecast');
const c = require('../annual-leave-calculator');
const eq = (a, b) => assert.equal(c.compare(a, b), 0);
function data(extra = {}) {
    return {
        today: '2026-12-30',
        employees: [{ id: '0001', name: '甲', department: '測試', hire_date: '2026-06-01', leave_date: '' }],
        policies: [],
        services: [],
        accounts: [],
        lots: [],
        employmentHistory: [],
        ...extra,
    };
}
const policy = (extra = {}) => ({
    id: 'p',
    name: '曆年制',
    leaveTypeId: 'annual',
    effectiveFrom: '2026-01-01',
    period: 'calendar_year',
    prorationBasis: 'calendar_month',
    rounding: 'raw',
    halfYearMode: 'prorated',
    ...extra,
});
const db = (s) => ({
    getAnnualLeave: () => ({
        forecastInputs: () => s,
        state: () => {
            throw Error('不得讀請假流水');
        },
    }),
});
const service = (extra = {}) => ({
    employeeId: '0001',
    hireDate: '2026-06-01',
    leaveDate: '',
    serviceDate: '2026-06-01',
    excludedPeriods: [],
    dayHours: '8',
    employmentType: 'full_time',
    entitlementFactor: '1',
    edgeDateConfirmed: true,
    ...extra,
});
test('unenrolled roster forecasts all staff, default8 is explicit, missing policy retains legal annual entitlement', () => {
    const s = data(),
        before = JSON.stringify(s),
        r = forecast(db(s), { year: 2027 }).rows[0];
    assert.equal(r.employeeId, '0001');
    eq(r.earned.days, '7');
    eq(r.earned.hours, '56');
    assert.equal(r.annual.days, null);
    assert.equal(r.allocated.hours, null);
    assert.match(r.warnings.join(' '), /8小時/);
    assert.equal(JSON.stringify(s), before);
});
test('calendar year uses prior half denominator and late starting policy for cross-year sources', () => {
    const r = forecast(db(data({ policies: [policy({ effectiveFrom: '2026-11-01' })] })), { year: 2027 }).rows[0];
    eq(r.allocated.days, '79/12');
    eq(r.earned.days, '7');
    const half = r.sources.find((x) => x.eventKey === 'm6');
    assert.equal(half.prior, true);
    eq(half.allocated.days, '2.5');
    assert.match(r.basis, /年度適用制度/);
});
test('half-year full acquisition year changes annual allocation; anniversary counts acquisition year only', () => {
    const full = forecast(db(data({ policies: [policy({ halfYearMode: 'full_at_acquisition_year_end' })] })), {
        year: 2027,
    }).rows[0];
    eq(full.allocated.days, '49/12');
    assert.equal(
        full.sources.some((l) => l.eventKey === 'm6'),
        false
    );
    const anniversary = forecast(db(data({ policies: [policy({ period: 'anniversary' })] })), { year: 2027 }).rows[0];
    eq(anniversary.annual.days, '7');
    eq(anniversary.earned.days, '7');
    assert.ok(anniversary.sources.every((l) => !l.prior));
});
test('source policy selected at event, not year-end; fixed posted policy and amounts win', () => {
    const old = policy(),
        next = policy({ id: 'new', name: '新制度', effectiveFrom: '2027-07-01', prorationBasis: 'actual_day' });
    const r = forecast(db(data({ policies: [old, next] })), { year: 2027 }).rows[0];
    assert.equal(r.sources.find((l) => l.eventKey === 'y1').policyLabel, '曆年制');
    const pinned = {
        employeeId: '0001',
        accountId: 'a',
        eventKey: 'm6',
        acquisitionDate: '2026-12-01',
        periodStart: '2026-12-01',
        periodEndExclusive: '2027-06-01',
        statutoryDays: c.rational('1.5'),
        statutoryHours: c.rational('12'),
        policy: { ...old, name: '固定來源' },
    };
    const fixed = forecast(
        db(
            data({
                policies: [old, next],
                accounts: [{ id: 'a', employeeId: '0001', leaveTypeId: 'annual' }],
                lots: [pinned],
            })
        ),
        { year: 2027 }
    ).rows[0];
    eq(fixed.sources.find((l) => l.eventKey === 'm6').full.hours, '12');
    assert.equal(fixed.sources.find((l) => l.eventKey === 'm6').policyLabel, '固定來源');
});
test('terms are effective per acquisition; leave exclusion and known termination preserved without leaking detail', () => {
    const secret = 'SENSITIVE_REASON';
    const s = data({
        policies: [policy()],
        services: [
            service({
                excludedPeriods: [{ start: '2026-07-01', end: '2026-08-01', reason: secret }],
                versions: [
                    {
                        id: 'v1',
                        effectiveFrom: '2026-06-01',
                        dayHours: '8',
                        employmentType: 'full_time',
                        entitlementFactor: '1',
                    },
                    {
                        id: 'v2',
                        effectiveFrom: '2027-01-01',
                        dayHours: '4',
                        employmentType: 'part_time_same_days',
                        entitlementFactor: '1',
                    },
                ],
            }),
        ],
    });
    const r = forecast(db(s), { year: 2027 }).rows[0];
    const first = r.sources.find((l) => l.eventKey === 'm6'),
        second = r.sources.find((l) => l.eventKey === 'y1');
    eq(first.full.hours, '12');
    eq(second.full.hours, '28');
    assert.equal(second.acquisitionDate, '2027-07-02');
    assert.ok(!JSON.stringify(r).includes(secret));
    assert.ok(!JSON.stringify(r).includes('excludedPeriods'));
    const leaver = forecast(
        db(
            data({
                policies: [policy()],
                employees: [{ id: '0001', name: '離職', hire_date: '2026-06-01', leave_date: '2027-05-15' }],
            })
        ),
        { year: 2027 }
    ).rows[0];
    eq(leaver.earned.days, '0');
    assert.ok(leaver.sources.every((l) => l.acquisitionDate <= '2027-05-15'));
});
test('annual rounding occurs once and mixed hours leave rounding hours unknown', () => {
    const r = forecast(db(data({ policies: [policy({ rounding: 'ceil_1_decimal' })] })), { year: 2027 }).rows[0];
    eq(r.allocated.days, '79/12');
    eq(r.annual.days, '6.6');
    eq(r.annual.hours, '52.8');
    const mixed = forecast(
        db(
            data({
                policies: [policy({ rounding: 'ceil_1_decimal' })],
                services: [
                    service({
                        versions: [
                            { id: 'a', effectiveFrom: '2026-06-01', dayHours: '8' },
                            { id: 'b', effectiveFrom: '2027-01-01', dayHours: '4' },
                        ],
                    }),
                ],
            })
        ),
        { year: 2027 }
    ).rows[0];
    eq(mixed.annual.days, '6.6');
    assert.equal(mixed.annual.hours, null);
});
test('part-time proportional uses verified factor once; former employment sources never join current segment', () => {
    const r = forecast(
        db(
            data({
                policies: [policy()],
                services: [
                    service({
                        employmentType: 'part_time_proportional',
                        entitlementFactor: '1/2',
                        factorBasis: 'PRIVATE_HOURS',
                    }),
                ],
                employmentHistory: [
                    {
                        employeeId: '0001',
                        hireDate: '2020-01-01',
                        leaveDate: '2025-05-15',
                        evidence: 'PRIVATE_HISTORY',
                    },
                ],
                lots: [
                    {
                        employeeId: '0001',
                        eventKey: 'y5',
                        acquisitionDate: '2025-01-01',
                        statutoryDays: c.rational('30'),
                        statutoryHours: c.rational('240'),
                    },
                ],
            })
        ),
        { year: 2027 }
    ).rows[0];
    eq(r.earned.days, '3.5');
    eq(r.earned.hours, '28');
    assert.ok(!JSON.stringify(r).includes('PRIVATE'));
    assert.ok(!r.sources.some((l) => l.eventKey === 'y5'));
});
test('invalid one employee does not poison others; ambiguous policy and stale service are unknown', () => {
    const s = data({
        employees: [
            { id: 'bad', name: '缺日期' },
            { id: '0001', name: '好', hire_date: '2026-06-01' },
        ],
        policies: [policy()],
    });
    const rows = forecast(db(s), { year: 2027 }).rows;
    assert.equal(rows[0].annual.days, null);
    assert.ok(rows[1].annual.days);
    const stale = forecast(db(data({ policies: [policy()], services: [service({ reviewRequired: true })] })), {
        year: 2027,
    }).rows[0];
    assert.equal(stale.earned.days, null);
    const ambiguous = forecast(db(data({ policies: [policy(), policy({ id: 'x', leaveTypeId: 'other' })] })), {
        year: 2027,
    }).rows[0];
    assert.equal(ambiguous.annual.days, null);
    assert.throws(() => forecast(db(data()), { year: '2027oops' }));
});

test('pre-start source uses year-start version; midyear version applies only later acquisitions', () => {
    const s = data({
        employees: [{ id: '0001', name: '甲', hire_date: '2025-07-01' }],
        policies: [
            policy({ effectiveFrom: '2026-11-01', name: '起始制度' }),
            policy({ id: 'p2', effectiveFrom: '2027-03-01', name: '新比例', prorationBasis: 'actual_day' }),
        ],
    });
    const r = forecast(db(s), { year: 2027 }).rows[0];
    const previous = r.sources.find((l) => l.eventKey === 'y1'),
        current = r.sources.find((l) => l.eventKey === 'y2');
    assert.equal(previous.prior, true);
    assert.equal(previous.policyLabel, '起始制度');
    eq(previous.allocated.days, '3.5');
    assert.equal(current.policyLabel, '新比例');
    assert.match(r.warnings.join(' '), /跨年來源依年度起始/);
});
test('mixed rounding policies retain original allocation but do not invent rounded annual total', () => {
    const r = forecast(
        db(
            data({
                policies: [policy(), policy({ id: 'p2', effectiveFrom: '2027-01-01', rounding: 'ceil_1_decimal' })],
            })
        ),
        { year: 2027 }
    ).rows[0];
    assert.ok(r.allocated.days);
    assert.equal(r.annual.days, null);
    assert.match(r.warnings.join(' '), /混用/);
});
test('empty eligible year is a known zero only with valid roster and applicable policy', () => {
    const r = forecast(
        db(data({ employees: [{ id: '0001', name: '新進', hire_date: '2027-11-01' }], policies: [policy()] })),
        { year: 2027 }
    ).rows[0];
    eq(r.earned.days, '0');
    eq(r.annual.days, '0');
    assert.equal(r.sources.length, 0);
});

test('mixed raw hours remain exactly additive without choosing a single conversion factor', () => {
    const r = forecast(
        db(
            data({
                policies: [policy()],
                services: [
                    service({
                        versions: [
                            { id: 'a', effectiveFrom: '2026-06-01', dayHours: '8' },
                            { id: 'b', effectiveFrom: '2027-01-01', dayHours: '4' },
                        ],
                    }),
                ],
            })
        ),
        { year: 2027 }
    ).rows[0];
    eq(r.annual.hours, '109/3');
    eq(r.annual.hours, r.allocated.hours);
    eq(r.annual.days, '79/12');
});

test('unconfirmed month-end is explicitly provisional and confirmation removes the caution', () => {
    const s = data({ employees: [{ id: '0001', name: '月底', hire_date: '2026-08-31' }], policies: [policy()] });
    const unknown = forecast(db(s), { year: 2027 }).rows[0];
    assert.ok(unknown.annual.days);
    assert.match(unknown.warnings.join(' '), /正式給假前仍須核實/);
    s.services = [service({ hireDate: '2026-08-31', serviceDate: '2026-08-31', edgeDateConfirmed: true })];
    const confirmed = forecast(db(s), { year: 2027 }).rows[0];
    assert.ok(confirmed.earned.days);
    assert.doesNotMatch(confirmed.warnings.join(' '), /正式給假前仍須核實/);
});

test('a prior-year termination does not supply an allocation for a year without employment', () => {
    const s = data({
        employees: [{ id: '0001', hire_date: '2026-06-01', leave_date: '2026-12-15' }],
        policies: [policy()],
    });
    const row = forecast(db(s), { year: 2027 }).rows[0];
    eq(row.annual.hours, '0');
    assert.equal(row.sources.length, 0);
    assert.match(row.warnings.join(' '), /任職期間/);
});
test('a later unrelated leave type cannot invalidate a current forecast', () => {
    const s = data({
        policies: [policy(), policy({ id: 'later', leaveTypeId: 'other', effectiveFrom: '2028-01-01' })],
    });
    eq(forecast(db(s), { year: 2027 }).rows[0].annual.hours, '158/3');
});
test('unconfirmed month-end dates are estimates and never an approval', () => {
    const s = data({ employees: [{ id: '0001', hire_date: '2026-08-31' }], policies: [policy()] });
    const row = forecast(db(s), { year: 2027 }).rows[0];
    assert.deepEqual(
        row.sources.map((x) => x.acquisitionDate),
        ['2027-02-28', '2027-08-31']
    );
    assert.match(row.warnings.join(' '), /月底.*暫估/);
    assert.equal(s.services.length, 0);
});

test('verified prior service changes the current tier without importing earlier events', () => {
    const s = data({ policies: [policy()], services: [service({ serviceDate: '2016-01-01' })] });
    const r = forecast(db(s), { year: 2027 }).rows[0];
    assert.deepEqual(
        r.sources.map((x) => [x.eventKey, x.acquisitionDate]),
        [['y11', '2027-01-01']]
    );
    eq(r.annual.hours, '136');
    assert.match(r.warnings.join(' '), /認列年資/);
    const start = forecast(db(s), { year: 2026 }).rows[0];
    assert.equal(start.sources.length, 0);
    eq(start.annual.hours, '0');
    assert.match(start.warnings.join(' '), /本次任職前/);
});
