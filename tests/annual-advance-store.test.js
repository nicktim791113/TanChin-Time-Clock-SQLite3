'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const XLSX = require('xlsx');
const database = require('../database');
const { createAnnualLeaveStore } = require('../annual-leave-store');
const { compare } = require('../annual-leave-calculator');

const audit = (entry) => ({ actor_id: 'qa-admin', actor_role: 'system_admin', ...entry });
const ctx = { actorId: 'qa-admin', sessionKey: 'qa-session' };
const eq = (actual, expected) => assert.equal(compare(actual, expected), 0, `${JSON.stringify(actual)} != ${expected}`);

function isolated(t, employees = [{ id: 'E001', name: '隔離員工', hire_date: '2016-01-01' }]) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-january-tests-'));
    const filename = path.join(directory, 'qa-only.sqlite');
    database.init(filename);
    database.saveEmployees(employees.map((e) => ({ department: '合成驗證', card: `qa-card-${e.id}`, ...e })));
    const sql = new Database(filename);
    sql.exec('CREATE TABLE qa_auto_audit (data_json TEXT NOT NULL)');
    let timestamp = Date.parse('2026-12-30T12:00:00+08:00');
    const reopen = () =>
        createAnnualLeaveStore(
            sql,
            (entry) => sql.prepare('INSERT INTO qa_auto_audit VALUES (?)').run(JSON.stringify(entry)),
            { now: () => timestamp }
        );
    let store = reopen();
    t.after(() => {
        sql.close();
        database.close();
        assert.ok(filename.startsWith(directory + path.sep));
        fs.rmSync(directory, { recursive: true, force: true });
    });
    const policy = store.savePolicy(
        {
            revision: store.revision(),
            name: '合成曆年制',
            leaveTypeId: 'annual',
            period: 'calendar_year',
            halfYearMode: 'full_at_acquisition_year_end',
            yearGrantMode: 'january_advance',
            prorationBasis: 'calendar_month',
            rounding: 'raw',
            effectiveFrom: '2027-01-01',
            agreementReference: '合成前期已結清',
            confirmAnnualLeave: true,
            reason: '隔離測試',
            confirm: true,
        },
        audit
    ).policy;
    const body = (extra = {}) => ({ year: 2027, policyId: policy.id, dayHours: '8', exclude: [], ...extra });
    const snapshot = () =>
        Object.fromEntries(
            sql
                .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
                .all()
                .map(({ name }) => [name, sql.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()])
        );
    return {
        directory,
        filename,
        sql,
        policy,
        body,
        snapshot,
        get store() {
            return store;
        },
        db: database,
        setDate(date) {
            timestamp = Date.parse(`${date}T12:00:00+08:00`);
            assert.ok(Number.isFinite(timestamp));
        },
        advance(ms) {
            timestamp += ms;
        },
        restart() {
            store = reopen();
            return store;
        },
        preview(extra) {
            return store.automation.preview(body(extra), ctx);
        },
        confirm(p, context = ctx) {
            return store.automation.confirm(
                { token: p.token, confirm: true, settled: true, priorFullSettled: true },
                audit,
                context
            );
        },
    };
}
const roster = (...dates) => dates.map((hire_date, i) => ({ id: 'X' + i, name: '合成' + i, hire_date }));
const forecastYear = '2027-01-01';
function post(f, kind, p) {
    return f.store[kind + 'Confirm'](
        {
            previewId: p.previewId,
            revision: p.revision,
            confirm: true,
            idempotencyKey: p.previewId,
            digest: p.digest,
            reason: '合成確認',
        },
        audit,
        ctx
    );
}
function absence(f, id, emp, date, hours, status = 'approved') {
    f.db.createLeaveRequest({
        id,
        employee_id: emp,
        leave_type_id: 'annual',
        start_at: Date.parse(date + 'T08:00:00+08:00'),
        end_at: Date.parse(date + 'T17:00:00+08:00'),
        duration_hours: hours,
        explicit_duration_hours: hours,
        daily_hours: [{ date, hours }],
        status,
        supervisor_id: 'ZQA',
        approval_mode: 'admin_paper_approved',
        reason: '合成假單',
        created_at: Date.now(),
        updated_at: Date.now(),
    });
}
function figures(f, id, y = 2027) {
    const b = f.store.balances([id], y)[0];
    return [b.grantHours, b.usedHours, b.heldHours, b.usableHours];
}
function verify(f, id, hire, extra = {}) {
    return f.store.saveService(
        {
            revision: f.store.revision(),
            employeeId: id,
            serviceDate: hire,
            serviceEffectiveFrom: forecastYear,
            cutoverDate: forecastYear,
            dayHours: '8',
            employmentType: 'full_time',
            entitlementFactor: '1',
            excludedPeriods: [],
            verified: true,
            edgeDateConfirmed: true,
            openingHours: '0',
            openingExpires: '2027-12-31',
            takeoverConfirmed: true,
            openingSource: '合成核對',
            reason: '合成確認',
            confirm: true,
            ...extra,
        },
        audit
    );
}
test('January: preview is read-only, yearly tiers and dates posted once including catch-up and restarts', (t) => {
    const f = isolated(
        t,
        roster(
            '2025-02-20',
            '2019-04-01',
            '2010-08-04',
            '2026-03-17',
            '2026-07-09',
            '2026-01-01',
            '1990-03-01',
            '2026-12-31'
        )
    );
    assert.equal(f.policy.yearGrantMode, 'january_advance');
    const before = f.snapshot(),
        p = f.preview();
    assert.equal(p.canConfirm, false);
    assert.equal(p.rows[0].available, 80, 'future start preview must use the simulated January date');
    assert.equal(p.rows[2].available, 184);
    assert.deepEqual(
        p.rows.map((r) => r.grant),
        [80, 120, 184, 0, 0, 56, 240, undefined]
    );
    assert.match(p.rows[7].warning, /月底/);
    assert.deepEqual(f.snapshot(), before);
    assert.throws(() => f.confirm(p), /尚未/);
    f.setDate(forecastYear);
    const v = f.preview();
    assert.throws(
        () => f.store.automation.confirm({ token: v.token, settled: true, confirm: true }, audit, ctx),
        /前期|整筆/
    );
    const wb = XLSX.read(f.store.automation.workbook(v.token, ctx), { type: 'buffer' });
    const first = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })[1];
    assert.ok(first.includes('2027-02-20') && first.includes('2027-01-01'));
    assert.equal(first[0], 'X0');
    f.confirm(v);
    assert.deepEqual(figures(f, 'X0'), [80, 0, 0, 80]);
    const detail = f.store.employeeView(['X0'], 2027).employees[0];
    assert.equal(detail.lots[0].availableFrom, '2027-01-01');
    assert.equal(detail.lots[0].acquisitionDate, '2027-02-20');
    assert.equal(detail.lots[0].status, 'projected');
    eq(detail.lots[0].calculation.annual.companyDueDays, '10');
    eq(detail.lots[0].calculation.annual.companyDueHours, '80');
    eq(detail.lots[0].calculation.annual.acquiredRawDays, '0');
    const futureStatus = () =>
        require('../annual-leave-forecast').forecast({ getAnnualLeave: () => f.store }, { year: 2027 }).rows[0]
            .sources[0].status;
    assert.equal(futureStatus(), 'projected');
    assert.equal(detail.allocations[0].canCarry, false);
    const ticks = (day) => {
        f.setDate(day);
        f.restart();
        f.store.automation.tick({ daily: true });
        f.store.automation.tick();
    };
    ticks('2027-01-09');
    assert.deepEqual(figures(f, 'X4'), [24, 0, 0, 24]);
    ticks('2027-02-20');
    assert.equal(futureStatus(), 'acquired');
    assert.deepEqual(figures(f, 'X0'), [80, 0, 0, 80]);
    assert.equal(f.store.employeeView(['X0'], 2027).employees[0].lots[0].status, 'acquired');
    ticks('2027-03-17');
    assert.deepEqual(figures(f, 'X3'), [56, 0, 0, 56]);
    ticks('2027-07-09');
    assert.deepEqual(figures(f, 'X4'), [80, 0, 0, 80]);
    ticks('2028-03-17');
    assert.deepEqual(figures(f, 'X3', 2028), [80, 0, 0, 80]);
    assert.deepEqual(figures(f, 'X4', 2028), [80, 0, 0, 80]);
    assert.equal(f.store.state(2028).lots.filter((l) => l.employeeId === 'X3').length, 2);
});
test('January: no silently switching period, proration, half-year or midyear effective dates', (t) => {
    const f = isolated(t);
    for (const fields of [
        { yearGrantMode: 'unknown' },
        { halfYearMode: 'prorated' },
        { rounding: 'ceil_1_decimal' },
        { period: 'anniversary' },
        { effectiveFrom: '2028-03-01' },
    ]) {
        assert.throws(() =>
            f.store.savePolicy(
                {
                    ...f.policy,
                    effectiveFrom: '2028-01-01',
                    ...fields,
                    revision: f.store.revision(),
                    confirm: true,
                    confirmAnnualLeave: true,
                },
                audit
            )
        );
    }
});

function manual(f, id = 'X0', asOf = forecastYear, fields = {}) {
    return f.store.grantPreview(
        {
            revision: f.store.revision(),
            policyId: f.policy.id,
            employeeIds: [id],
            year: Number(asOf.slice(0, 4)),
            asOf,
            reason: '合成元旦手動給假',
            ...fields,
        },
        ctx
    );
}
function close(f, asOf, fields = {}, row = {}) {
    return f.store.closePreview(
        {
            revision: f.store.revision(),
            year: 2027,
            closureType: 'year_end',
            asOf,
            reason: '合成結清',
            rows: [{ allocationId: f.store.state(2027).allocations[0].id, mode: 'wage', ...row }],
            ...fields,
        },
        ctx
    );
}
function terminate(f, day) {
    f.setDate(day);
    f.db.saveEmployees(f.db.loadEmployees().map((e) => ({ ...e, termination_date: day })));
    verify(f, 'X0', '2025-02-20', {
        serviceEffectiveFrom: day,
        openingSource: f.store.state(2027).services[0].openingSource,
        openingExpires: f.store.state(2027).services[0].openingExpires,
    });
}
test('Manual January: explicit proof, date guard, year end pending wage without rollover, preserve snapshots', (t) => {
    const f = isolated(t, roster('2025-02-20'));
    f.setDate(forecastYear);
    verify(f, 'X0', '2025-02-20');
    assert.match(manual(f).rows[0].warnings.join(), /整筆/);
    const p = manual(f, 'X0', forecastYear, { priorFullSettled: true });
    post(f, 'grant', p);
    assert.deepEqual(figures(f, 'X0'), [80, 0, 0, 80]);
    const lot = f.store.state(2027).lots[0];
    assert.equal(lot.postedStatus, 'projected');
    assert.equal(lot.status, 'projected');
    f.setDate('2027-02-20');
    assert.equal(manual(f, 'X0', '2027-02-20').rows[0].status, 'unchanged');
    assert.equal(f.store.state(2027).lots[0].status, 'acquired');
    assert.equal(f.store.state(2027).lots[0].postedStatus, 'projected');
    f.setDate('2027-12-31');
    assert.equal(close(f, '2027-12-31').blocked, true);
    assert.deepEqual(figures(f, 'X0'), [80, 0, 0, 80]);
    assert.throws(() => post(f, 'close', close(f, '2028-01-01')), /未來/);
    f.setDate('2028-01-01');
    f.restart();
    assert.deepEqual(figures(f, 'X0'), [80, 0, 0, 0]);
    eq(f.store.state(2027).allocations[0].pendingSettlementHours, '80');
    assert.match(
        close(
            f,
            '2028-01-01',
            {},
            { mode: 'carry', evidence: '合成測試', agreementDate: '2027-12-31' }
        ).rows[0].warnings.join(),
        /不得遞延/
    );
    const c = close(f, '2028-01-01');
    assert.equal(c.rows[0].wageStatus, 'wage_pending');
    post(f, 'close', c);
    const s = f.store.state(2027);
    eq(s.closures[0].amount, '80');
    eq(s.allocations[0].pendingSettlementHours, '0');
    assert.equal(s.allocations.length, 1);
    assert.equal(s.closures[0].mode, 'wage');
});
test('End before anniversary: isolate advance, usage, earned and wage review, archive rehire, new half-year only', (t) => {
    const f = isolated(t, roster('2025-02-20'));
    f.setDate(forecastYear);
    f.confirm(f.preview());
    absence(f, 'QA1', 'X0', '2027-01-05', 8);
    const day = '2027-02-01';
    terminate(f, day);
    const exit = { closureType: 'termination' };
    const c = close(f, day, exit);
    assert.equal(c.blocked, true);
    assert.match(c.rows[0].warnings.join(), /法定/);
    assert.equal(close(f, day, { ...exit, advanceReviewed: true }).blocked, true);
    const ok = close(f, day, { ...exit, advanceReviewed: true, advanceEvidence: '匿名複核' });
    const r = ok.rows[0].advanceReview;
    eq(r.statutoryHours, '0');
    eq(r.advancedHours, '80');
    eq(r.usedHours, '8');
    eq(r.remainingHours, '72');
    assert.ok(r.reviewed);
    post(f, 'close', ok);
    assert.deepEqual(figures(f, 'X0'), [80, 8, 0, 0]);
    const e = f.store.employeeView(['X0'], 2027).employees[0];
    assert.equal(e.closures[0].evidence, undefined);
    assert.equal(e.lots[0].status, 'ineligible_after_leave');
    f.setDate('2027-06-01');
    f.store.rehire(
        { revision: f.store.revision(), employeeId: 'X0', hireDate: '2027-06-01', confirm: true, reason: '合成重入' },
        audit
    );
    assert.equal(f.store.state(2027).employmentHistory.length, 1);
    f.setDate('2027-11-30');
    f.store.automation.tick();
    assert.deepEqual(figures(f, 'X0'), [0, 0, 0, 0]);
    f.setDate('2027-12-01');
    f.store.automation.tick();
    assert.deepEqual(figures(f, 'X0'), [24, 0, 0, 24]);
    f.setDate('2028-06-01');
    f.store.automation.tick();
    assert.deepEqual(figures(f, 'X0', 2028), [56, 0, 0, 56]);
    assert.equal(f.store.state(2028).lots.length, 2);
});
test('Late termination lists previous allocation and prevents post-termination leave consumption', (t) => {
    const f = isolated(t, roster('2025-02-20'));
    f.setDate(forecastYear);
    f.confirm(f.preview());
    const day = '2027-10-01';
    terminate(f, day);
    f.setDate('2028-01-02');
    const c = close(f, '2028-01-02', { year: 2028, closureType: 'termination' });
    assert.equal(c.blocked, false);
    post(f, 'close', c);
    assert.equal(f.store.state(2027).closures[0].year, 2028);
});
test('Leave after departure cannot consume the previous advance and cannot silently close', (t) => {
    const f = isolated(t, roster('2025-02-20'));
    f.setDate(forecastYear);
    f.confirm(f.preview());
    absence(f, 'QA2', 'X0', '2027-05-04', 8);
    const day = '2027-03-01';
    terminate(f, day);
    const state = f.store.state(2027);
    eq(state.allocations[0].usedHours, '0');
    eq(state.allocations[0].availableHours, '80');
    assert.equal(state.balances[0].usableHours, null);
    assert.match(state.balances[0].warnings.join(), /最後在職日/);
    assert.equal(close(f, day, { closureType: 'termination' }).blocked, true);
});

test('advance notice uses original full grant, not upgrade, availability or adjustments; exact equality and partial hours', (t) => {
    const f = isolated(t, roster('2025-02-20', '2026-01-01', '2026-07-01', '2025-01-01'));
    f.setDate(forecastYear);
    f.confirm(f.preview());
    const get = (n = 0) => f.store.balances(['X' + n], 2027)[0]?.advanceNotice;
    assert.equal(get().label, '元旦預發 10 天（80 小時） · 2/20 滿兩年');
    assert.ok(get(1) === undefined && get(2) === undefined && get(3) === undefined);
    const a = f.store.state(2027).allocations.find((a) => a.employeeId === 'X0');
    post(
        f,
        'correction',
        f.store.correctionPreview(
            { revision: f.store.revision(), allocationId: a.id, quantity: '16', reason: '額外核實調整' },
            ctx
        )
    );
    for (let i = 0; i < 10; i++)
        absence(
            f,
            'CASE' + i,
            'X0',
            '2027-03-' + String(i + 1).padStart(2, '0'),
            8,
            i >= 8 ? 'pending_admin' : 'approved'
        );
    assert.equal(get().warning, '');
    assert.equal(get().exceeded, false);
    absence(f, 'EXTRA', 'X0', '2027-04-06', 8, 'pending_admin');
    const before = f.snapshot();
    assert.equal(get().warning, '預發 10 天，已申請 11 天，超出 1 天（8 小時）。其他額度足以支應。');
    assert.equal(get().insufficient, false);
    assert.deepEqual(f.snapshot(), before);
    f.sql.prepare("UPDATE leave_requests SET status='approved' WHERE id='EXTRA'").run();
    assert.match(get().warning, /已申請 11 天/);
    for (const status of ['withdrawn', 'rejected', 'voided', 'cancelled']) {
        f.sql.prepare('UPDATE leave_requests SET status=? WHERE id=?').run(status, 'EXTRA');
        assert.equal(get().warning, '');
    }
    absence(f, 'PART', 'X0', '2027-05-06', 0.5, 'pending_admin');
    assert.match(get().warning, /超出 0.0625 天（0.5 小時）/);
    f.setDate('2027-02-20');
    f.store.automation.tick();
    assert.match(get().label, /資格已到，不重發/);
    assert.equal(figures(f, 'X0')[0], 80);
});
test('unfunded applications above the advance warn separately and do not change the entitlement', (t) => {
    const f = isolated(t, roster('2025-02-20'));
    for (let i = 0; i < 11; i++)
        absence(
            f,
            'CASE' + i,
            'X0',
            '2027-03-' + String(i + 1).padStart(2, '0'),
            8,
            i >= 8 ? 'pending_supervisor' : 'approved'
        );
    f.setDate(forecastYear);
    f.confirm(f.preview());
    const b = f.store.balances(['X0'], 2027)[0];
    assert.equal(b.advanceNotice.insufficient, true);
    assert.match(b.advanceNotice.warning, /已申請 11 天，超出 1 天（8 小時）。總額度不足 8 小時/);
    assert.equal(b.grantHours, 80);
});
