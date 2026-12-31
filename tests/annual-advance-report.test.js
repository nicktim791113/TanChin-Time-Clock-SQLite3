'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('../annual-leave-calculator');
const { report, workbook } = require('../annual-leave-report');
const q = c.rational;
const eq = (a, b) => assert.equal(c.compare(a, b), 0);
const policy = {
    id: 'new',
    leaveTypeId: 'annual',
    effectiveFrom: '2027-01-01',
    yearGrantMode: 'january_advance',
    period: 'calendar_year',
    halfYearMode: 'full_at_acquisition_year_end',
    rounding: 'raw',
    prorationBasis: 'calendar_month',
};
function fixture(hireDate = '2025-02-20', options = {}) {
    const asOf = options.asOf || '2027-01-01';
    const service = {
        employeeId: '0001',
        hireDate,
        serviceDate: hireDate,
        cutoverDate: '2027-01-01',
        dayHours: '8',
        employmentType: 'full_time',
        entitlementFactor: '1',
        edgeDateConfirmed: true,
        excludedPeriods: [],
        versions: options.versions,
    };
    const calculated = c.calculate({
        ...policy,
        employeeId: '0001',
        hireDate,
        serviceDate: hireDate,
        year: 2027,
        asOf,
        dayHours: '8',
        leaveDate: options.leaveDate,
        edgeDateConfirmed: true,
    });
    const lots = options.posted
        ? calculated.sourceLots.map((l, i) => ({
              ...l,
              id: 'lot' + i,
              accountId: 'a',
              employeeId: '0001',
              policyId: policy.id,
              policy,
          }))
        : [];
    if (options.oldPinned) lots.push({ ...options.oldPinned, accountId: 'a', employeeId: '0001' });
    const allocations = lots.map((l, i) => ({
        id: 'allocation' + i,
        accountId: 'a',
        sourceLotId: l.id,
        employeeId: '0001',
        kind: 'grant',
        year: 2027,
        acquisitionDate: l.acquisitionDate,
        availableFrom: l.availableFrom,
        yearGrantMode: l.yearGrantMode,
        periodStart: l.periodStart,
        periodEndExclusive: l.periodEndExclusive,
        hours: l.statutoryHours,
        dayHours: q('8'),
        adjustedHours: q('0'),
        closedHours: q(options.closed || '0'),
        usedHours: q('0'),
        heldHours: q('0'),
        availableHours: q(options.closed ? '0' : l.statutoryHours),
        ...(options.pendingSettlement
            ? {
                  pendingSettlementHours: q(options.pendingSettlement),
                  settlementDue: true,
              }
            : {}),
    }));
    const state = {
        today: options.today || asOf,
        employees: [
            {
                id: '0001',
                name: 'Synthetic employee',
                hire_date: hireDate,
                leave_date: options.leaveDate || '',
            },
        ],
        services: [service],
        accounts:
            options.posted || options.oldPinned
                ? [
                      {
                          id: 'a',
                          employeeId: '0001',
                          leaveTypeId: 'annual',
                          cutoverDate: '2027-01-01',
                          dayHours: '8',
                      },
                  ]
                : [],
        lots,
        allocations,
        balances: [],
        policies: [
            {
                id: 'old',
                leaveTypeId: 'annual',
                effectiveFrom: '2026-01-01',
                period: 'calendar_year',
                halfYearMode: 'prorated',
                rounding: 'raw',
                prorationBasis: 'calendar_month',
            },
            policy,
        ],
        ledger: [],
        closures: [],
        employmentHistory: options.history || [],
    };
    return {
        state,
        db: {
            getAnnualLeave: () => ({ state: () => state, chargeSnapshots: () => [] }),
            queryLeaveRequests: () => [],
            getLeaveEntitlements: () => ({ charges: () => [] }),
        },
    };
}

test('January advance report separates availability, statutory acquisition and actual posting without prior theoretical proration', () => {
    const h = fixture('2025-02-20', { posted: true });
    const before = JSON.stringify(h.state),
        r = report(h.db, { year: 2027, asOf: '2027-01-01' }).rows[0];
    eq(r.metrics.projected.hours, '80');
    eq(r.metrics.posted.hours, '80');
    eq(r.metrics.advanced.hours, '80');
    eq(r.metrics.acquired.hours, '0');
    eq(r.metrics.annualAcquired.hours, '0');
    eq(r.metrics.notYet.hours, '80');
    assert.equal(r.details.sources.length, 1);
    assert.equal(r.details.sources[0].availableFrom, '2027-01-01');
    assert.equal(r.details.sources[0].acquisitionDate, '2027-02-20');
    assert.match(r.details.sources[0].postingStatus, /已預給.*尚未實得/);
    assert.equal(JSON.stringify(h.state), before);
    const acquired = report(h.db, { year: 2027, asOf: '2027-03-01' }).rows[0];
    eq(acquired.metrics.acquired.hours, '80');
    eq(acquired.metrics.advanced.hours, '0');
});

test('tiers 2019 and 2010 advance 120 and 184 hours; first half-year and first year stay on their own dates', () => {
    for (const [hire, hours, statutory] of [
        ['2019-04-01', '120', '2027-04-01'],
        ['2010-08-04', '184', '2027-08-04'],
    ]) {
        const h = fixture(hire),
            r = report(h.db, { year: 2027, asOf: '2027-01-01' }).rows[0];
        eq(r.metrics.projected.hours, hours);
        eq(r.metrics.acquired.hours, '0');
        assert.equal(r.metrics.advanced.hours, null);
        assert.equal(r.details.sources[0].acquisitionDate, statutory);
        assert.equal(r.details.sources[0].availableFrom, '2027-01-01');
        assert.match(r.details.sources[0].postingStatus, /未取得未入帳/);
    }
    const h = fixture('2026-07-09'),
        r = report(h.db, { year: 2027, asOf: '2027-01-01' }).rows[0];
    eq(r.metrics.projected.hours, '80');
    assert.deepEqual(
        r.details.sources.map((l) => [l.availableFrom, l.acquisitionDate, l.statutoryHours.decimal]),
        [
            ['2027-01-09', '2027-01-09', '24'],
            ['2027-07-09', '2027-07-09', '56'],
        ],
    );
});

test('available-day working terms stay frozen, early exit is not statutory entitlement, archived periods stay separate', () => {
    const versions = [
        {
            id: 'v1',
            effectiveFrom: '2027-01-01',
            dayHours: '8',
            employmentType: 'full_time',
            entitlementFactor: '1',
        },
        {
            id: 'v2',
            effectiveFrom: '2027-02-01',
            dayHours: '4',
            employmentType: 'part_time_same_days',
            entitlementFactor: '1',
        },
    ];
    const h = fixture('2025-02-20', {
        versions,
        posted: true,
        leaveDate: '2027-02-01',
        asOf: '2027-03-01',
        history: [
            {
                id: 'archived',
                employeeId: '0001',
                hireDate: '2000-01-01',
                leaveDate: '2020-01-01',
                accounts: [],
            },
        ],
    });
    const r = report(h.db, { year: 2027, asOf: '2027-03-01' }).rows[0];
    eq(r.metrics.projected.hours, '80');
    eq(r.metrics.acquired.hours, '0');
    eq(r.metrics.advanced.hours, '80');
    assert.equal(r.details.sources[0].status, 'ineligible_after_leave');
    assert.match(r.warnings.join(' '), /未成就/);
    assert.equal(r.details.history.length, 1);
});

test('real old pinned source remains traceable but mixed policy projection is explicitly unknown', () => {
    const old = {
        id: 'oldLot',
        eventKey: 'y1',
        acquisitionDate: '2026-02-20',
        periodStart: '2026-02-20',
        periodEndExclusive: '2027-02-20',
        statutoryHours: q('56'),
        statutoryDays: q('7'),
        policy: { period: 'calendar_year', prorationBasis: 'calendar_month' },
    };
    const h = fixture('2025-02-20', { posted: true, oldPinned: old });
    const r = report(h.db, { year: 2027, asOf: '2027-01-01' }).rows[0];
    assert.equal(r.metrics.projected.hours, null);
    assert.equal(r.details.sources.length, 2);
    assert.match(r.warnings.join(' '), /舊制.*原快照|混用/);
    eq(r.metrics.advanced.hours, '80');
});

test('Excel and report keep pending settlement, confirmed closing and both dates distinct', () => {
    const h = fixture('2025-02-20', {
        posted: true,
        pendingSettlement: '80',
        today: '2028-01-01',
    });
    const data = report(h.db, { year: 2027, asOf: '2027-12-31' }),
        r = data.rows[0];
    eq(r.metrics.pendingSettlement.hours, '80');
    eq(r.metrics.closed.hours, '0');
    const XLSX = require('xlsx'),
        book = XLSX.read(workbook(data), { type: 'buffer', cellComments: true });
    const rows = XLSX.utils.sheet_to_json(book.Sheets['逐人來源明細'], {
        header: 1,
        defval: '',
    });
    assert.ok(rows[0].includes('可用／預給日'));
    assert.ok(rows[0].includes('法定資格日'));
    const source = rows.find((r) => r[3] === '完整年資權利');
    assert.equal(source[17], '2027-01-01');
    assert.equal(source[18], '2027-02-20');
    const allocation = rows.find((r) => r[3] === '入帳批次');
    assert.equal(allocation[20], 80);
    assert.match(allocation[21], /待人工確認/);
    assert.match(data.projectionBasis, /wage_pending.*不代表已付款/);
});

test('read-only records projection retains availability and grant mode without widening permissions', () => {
    const Database = require('better-sqlite3'),
        sql = new Database(':memory:');
    try {
        sql.exec(
            'CREATE TABLE annual_leave_grant_lots(id TEXT,account_id TEXT,event_key TEXT,data_json TEXT,created_at INTEGER)',
        );
        sql.prepare('INSERT INTO annual_leave_grant_lots VALUES(?,?,?,?,?)').run(
            'lot',
            'a',
            'y2',
            JSON.stringify({
                acquisitionDate: '2027-02-20',
                availableFrom: '2027-01-01',
                yearGrantMode: 'january_advance',
                credential: 'never expose',
            }),
            1,
        );
        const record = require('../external-readonly').queryPage(sql, {
            dataset: 'annual_leave_grant_lots',
        }).records[0].data_json;
        assert.equal(record.availableFrom, '2027-01-01');
        assert.equal(record.acquisitionDate, '2027-02-20');
        assert.equal(record.yearGrantMode, 'january_advance');
        assert.equal(record.credential, undefined);
    } finally {
        sql.close();
    }
});

test('formal and forecast UI render both dates and explicitly distinguish advance from earned rights', () => {
    const vm = require('node:vm'),
        fs = require('node:fs');
    const context = vm.createContext({
        document: { addEventListener() {} },
        alState: { identity: 'test', year: 2027 },
        state: { token: 'test' },
        alToday: () => '2027-01-01',
    });
    vm.runInContext(
        fs.readFileSync(require.resolve('../browser-client/annual-leave-report.js'), 'utf8'),
        context,
    );
    context.row = {
        annual: { days: q('10'), hours: q('80') },
        allocated: { days: q('10'), hours: q('80') },
        earned: { days: q('0'), hours: q('0') },
        sources: [
            {
                eventKey: 'y2',
                availableFrom: '2027-01-01',
                acquisitionDate: '2027-02-20',
                yearGrantMode: 'january_advance',
                full: { days: q('10'), hours: q('80') },
                allocated: { days: q('10'), hours: q('80') },
            },
        ],
    };
    const html = vm.runInContext('alForecastSources(row)', context);
    assert.match(html, /可用／預給日/);
    assert.match(html, /法定資格日/);
    assert.match(html, /2027-01-01/);
    assert.match(html, /2027-02-20/);
    assert.match(html, /元旦預發/);
});

test('changed statutory date on a fixed advance is a review issue rather than a second grant source', () => {
    const h = fixture('2025-02-20', { posted: true });
    h.state.lots[0].acquisitionDate = '2027-02-21';
    const r = report(h.db, { year: 2027, asOf: '2027-01-01' }).rows[0];
    assert.equal(r.details.sources.length, 1);
    assert.equal(r.details.sources[0].acquisitionDate, '2027-02-21');
    assert.equal(r.metrics.projected.hours, null);
    assert.equal(r.metrics.acquired.hours, null);
    assert.match(r.warnings.join(' '), /法定資格日.*不同/);
});

test('confirmed wage closure is not counted again as unconfirmed pending settlement', () => {
    const h = fixture('2025-02-20', {
        posted: true,
        pendingSettlement: '0',
        closed: '80',
        today: '2028-01-01',
    });
    h.state.closures = [
        {
            id: 'confirmed',
            employeeId: '0001',
            allocationId: 'allocation0',
            amount: q('80'),
            status: 'wage_pending',
            mode: 'wage',
            year: 2027,
        },
    ];
    const data = report(h.db, { year: 2027, asOf: '2027-12-31' }),
        r = data.rows[0];
    eq(r.metrics.pendingSettlement.hours, '0');
    eq(r.metrics.closed.hours, '80');
    assert.equal(r.details.closures[0].status, 'wage_pending');
});

test('legacy report and forecast keep their original wording without advance-only instructions', () => {
    const vm = require('node:vm'),
        fs = require('node:fs');
    const detailRoot = { innerHTML: '' };
    const context = vm.createContext({
        document: { addEventListener() {}, getElementById: () => detailRoot },
        alState: { identity: 'test', year: 2027 },
        state: { token: 'test' },
        alToday: () => '2027-01-01',
    });
    vm.runInContext(
        fs.readFileSync(require.resolve('../browser-client/annual-leave-report.js'), 'utf8'),
        context,
    );
    context.legacyRow = {
        employeeId: '0001',
        name: 'Legacy synthetic',
        warnings: [],
        annual: { days: q('7'), hours: q('56') },
        allocated: { days: q('7'), hours: q('56') },
        earned: { days: q('7'), hours: q('56') },
        sources: [
            {
                eventKey: 'y1',
                acquisitionDate: '2027-02-20',
                prior: false,
                full: { days: q('7'), hours: q('56') },
                allocated: { days: q('7'), hours: q('56') },
            },
        ],
    };
    const forecast = vm.runInContext('alForecastSources(legacyRow)', context);
    assert.match(forecast, /本年取得完整權利（不含前年度取得）/);
    assert.match(forecast, /取得日／來源/);
    assert.doesNotMatch(forecast, /預給|法定資格日/);
    const body = vm.runInContext("alForecastBody({year:2027,today:'2026-12-31',rows:[legacyRow]})", context);
    assert.doesNotMatch(body, /元旦預給|可用／預給日|新制整筆/);
    const h = fixture('2025-02-20');
    h.state.policies = [h.state.policies[0]];
    context.legacyReport = report(h.db, { year: 2027, asOf: '2027-01-01' });
    const formal = vm.runInContext("alrBody(legacyReport,'hours')", context);
    assert.doesNotMatch(formal, /預給|到期待結算工資（未確認）/);
    vm.runInContext('alrState.data=legacyReport;alrDetail(0)', context);
    assert.doesNotMatch(detailRoot.innerHTML, /預給|元旦預給/);
    assert.match(detailRoot.innerHTML, /資格日/);
});

test('expired advance uses actual system date in report detail and Excel while preserving pending wages', () => {
    const h = fixture('2025-02-20', { posted: true, pendingSettlement: '80', today: '2028-01-01' });
    h.state.balances = [
        {
            employee_id: '0001',
            accountId: 'a',
            usableAsOf: '2028-01-01',
            usableHours: 0,
            expiredHours: 80,
            exact: { usableHours: q('0'), usableDays: q('0'), expiredHours: q('80') },
        },
    ];
    const data = report(h.db, { year: 2027, asOf: '2027-12-31' }),
        row = data.rows[0],
        allocation = row.details.allocations[0];
    eq(row.metrics.available.hours, '0');
    eq(row.metrics.pendingSettlement.hours, '80');
    assert.equal(allocation.balanceDate, '2028-01-01');
    assert.equal(allocation.usableAsOf, '2028-01-01');
    eq(allocation.usableHours, '0');
    eq(allocation.availableHours, '80');
    assert.match(allocation.usability, /已到期，不可使用/);
    assert.match(data.balanceBasis, /新制.*目前實際系統日期.*舊制.*過去年份年底/);
    assert.match(row.warnings.join(' '), /可用基準日 2028-01-01/);
    const XLSX = require('xlsx'),
        book = XLSX.read(workbook(data), { type: 'buffer' });
    const source = XLSX.utils
        .sheet_to_json(book.Sheets['逐人來源明細'], { header: 1, defval: '' })
        .find((r) => r[3] === '入帳批次');
    assert.equal(source[13], 0);
    assert.equal(source[15], 80);
    assert.equal(source[16], 80);
    assert.equal(source[20], 80);
});

test('ended employment cannot remain usable even within the allocation period or with an earlier request cutoff', () => {
    const h = fixture('2025-02-20', { posted: true, leaveDate: '2027-03-31', today: '2027-04-01' });
    h.state.allocations[0].endedEmployment = true;
    const data = report(h.db, { year: 2027, asOf: '2027-02-01' }),
        row = data.rows[0],
        allocation = row.details.allocations[0];
    eq(row.metrics.available.hours, '0');
    eq(allocation.usableHours, '0');
    assert.equal(allocation.endedEmployment, true);
    assert.equal(allocation.balanceDate, '2027-04-01');
    assert.match(allocation.usability, /任職已結束，不可使用/);
    const XLSX = require('xlsx'),
        book = XLSX.read(workbook(data), { type: 'buffer' });
    const source = XLSX.utils
        .sheet_to_json(book.Sheets['逐人來源明細'], { header: 1, defval: '' })
        .find((r) => r[3] === '入帳批次');
    assert.equal(source[13], 0);
    assert.equal(source[15], 80);
    assert.match(source[7], /任職已結束/);
});

test('manager report and same-row Excel preserve backend advance notice without recalculating its warning', () => {
    const h = fixture('2025-02-20', { posted: true });
    const notice = {
        year: 2027,
        label: '元旦預發 10 天（80 小時） · 2/20 滿兩年',
        warning: '預發 10 天，已申請 11 天，超出 1 天（8 小時）',
        exceeded: true,
        insufficient: false,
    };
    h.state.balances = [
        {
            employee_id: '0001',
            advanceNotice: { ...notice, credential: 'must not export' },
            usableAsOf: '2027-01-01',
            usableHours: 80,
            exact: { usableHours: q('80'), usableDays: q('10') },
        },
    ];
    const data = report(h.db, { year: 2027, asOf: '2027-01-01' }),
        row = data.rows[0];
    assert.deepEqual(row.advanceNotice, notice);
    eq(row.metrics.pending.hours, '0');
    const XLSX = require('xlsx'),
        book = XLSX.read(workbook(data), { type: 'buffer' });
    const table = XLSX.utils.sheet_to_json(book.Sheets['年度總表'], { header: 1, defval: '' });
    assert.deepEqual(table[3].slice(-2), ['元旦預發提示', '預發申請警示']);
    assert.deepEqual(table[4].slice(-2), [notice.label, notice.warning]);
    const vm = require('node:vm'),
        fs = require('node:fs');
    const context = vm.createContext({
        document: { addEventListener() {} },
        alState: { identity: 'test' },
        state: { token: 'test' },
    });
    vm.runInContext(
        fs.readFileSync(require.resolve('../browser-client/annual-leave-report.js'), 'utf8'),
        context,
    );
    context.reportData = data;
    const html = vm.runInContext("alrBody(reportData,'hours')", context);
    assert.match(html, /<td[^>]*>80<span class="alr-advance-notice is-exceeded">/);
    assert.match(html, /元旦預發 10 天（80 小時） · 2\/20 滿兩年/);
    assert.match(html, /role="alert"/);
    assert.match(html, /超出 1 天（8 小時）/);
    assert.doesNotMatch(html, /must not export/);
    context.notice = { ...notice, warning: '<img src=x onerror=alert(1)>' };
    const escaped = vm.runInContext('alrAdvanceNotice(notice)', context);
    assert.doesNotMatch(escaped, /<img/);
    assert.match(escaped, /&lt;img/);
});

test('absent or other-year advance notice never labels the current row or adds misleading Excel columns', () => {
    const h = fixture('2025-02-20', { posted: true });
    h.state.balances = [
        {
            employee_id: '0001',
            advanceNotice: {
                year: 2026,
                label: 'Prior year notice',
                warning: 'old',
                exceeded: true,
                insufficient: true,
            },
            usableHours: 80,
            exact: { usableHours: q('80'), usableDays: q('10') },
        },
    ];
    let data = report(h.db, { year: 2027, asOf: '2027-01-01' });
    assert.equal(data.rows[0].advanceNotice, null);
    const XLSX = require('xlsx'),
        book = XLSX.read(workbook(data), { type: 'buffer' });
    assert.ok(!XLSX.utils.sheet_to_json(book.Sheets['年度總表'], { header: 1 })[3].includes('元旦預發提示'));
    delete h.state.balances[0].advanceNotice;
    data = report(h.db, { year: 2027, asOf: '2027-01-01' });
    assert.equal(data.rows[0].advanceNotice, null);
});

test('forecast says planned January advance before posting and retains actual advance after statutory qualification', () => {
    const vm = require('node:vm'),
        fs = require('node:fs');
    const context = vm.createContext({
        document: { addEventListener() {} },
        alState: { identity: 'test' },
        state: { token: 'test' },
    });
    vm.runInContext(
        fs.readFileSync(require.resolve('../browser-client/annual-leave-report.js'), 'utf8'),
        context,
    );
    context.source = {
        yearGrantMode: 'january_advance',
        availableFrom: '2027-01-01',
        acquisitionDate: '2027-02-20',
        status: 'acquired',
        posted: false,
    };
    assert.match(vm.runInContext('alrAdvanceSourceLabel(source)', context), /預計元旦預發/);
    context.source.posted = true;
    assert.match(
        vm.runInContext('alrAdvanceSourceLabel(source)', context),
        /已實際元旦預發（法定資格已成就）/,
    );
    context.source.availableFrom = '2027-02-20';
    assert.equal(vm.runInContext('alrAdvanceSourceLabel(source)', context), '資格當日整筆給假');
});
