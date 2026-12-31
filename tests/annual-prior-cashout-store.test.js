'use strict';
const { test } = require('node:test'),
    assert = require('node:assert/strict'),
    fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path'),
    crypto = require('node:crypto'),
    Database = require('better-sqlite3');
const db = require('../database'),
    { createAnnualLeaveStore } = require('../annual-leave-store'),
    automation = require('../annual-leave-automation'),
    calc = require('../annual-leave-calculator');
const audit = (entry) => ({ actor_id: 'cashout-test', actor_role: 'system_admin', ...entry }),
    ctx = { actorId: 'cashout-test', sessionKey: 'cashout-test' };
const eq = (a, b) => assert.equal(calc.compare(a, b), 0);
function fixture(t, { hire = '2025-02-20', oldPolicy = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'annual-cashout-tests-')),
        file = path.join(dir, 'qa.sqlite');
    db.init(file);
    db.saveEmployees([{ id: 'E001', name: '合成', hire_date: hire, department: '合成', card: 'QA-E001' }]);
    const sql = new Database(file);
    let captured,
        day = '2027-01-01';
    const original = automation.createAnnualLeaveAutomation;
    automation.createAnnualLeaveAutomation = (deps) => {
        captured = deps;
        return original(deps);
    };
    let store;
    try {
        store = createAnnualLeaveStore(sql, () => {}, { now: () => Date.parse(day + 'T12:00:00+08:00') });
    } finally {
        automation.createAnnualLeaveAutomation = original;
    }
    t.after(() => {
        sql.close();
        db.close();
        assert.equal(path.dirname(file), dir);
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const savePolicy = (extra) =>
        store.savePolicy(
            {
                revision: store.revision(),
                name: '合成',
                leaveTypeId: 'annual',
                period: 'calendar_year',
                halfYearMode: 'full_at_acquisition_year_end',
                yearGrantMode: 'january_advance',
                rounding: 'raw',
                prorationBasis: 'calendar_month',
                effectiveFrom: '2027-01-01',
                agreementReference: '合成',
                reason: '合成',
                confirm: true,
                confirmAnnualLeave: true,
                ...extra,
            },
            audit
        ).policy;
    const old = oldPolicy
        ? savePolicy({ yearGrantMode: undefined, halfYearMode: 'prorated', effectiveFrom: '2026-01-01' })
        : null;
    const policy = savePolicy({});
    const person = () => store.state(2027).employees.find((e) => e.id === 'E001');
    const service = (extra = {}) =>
        store.saveService(
            {
                revision: store.revision(),
                employeeId: 'E001',
                serviceDate: hire,
                serviceEffectiveFrom: '2027-01-01',
                cutoverDate: '2027-01-01',
                dayHours: '8',
                employmentType: 'full_time',
                entitlementFactor: '1',
                excludedPeriods: [],
                openingHours: '0',
                openingExpires: '2027-12-31',
                openingSource: '合成：前年度整筆給假全折現，不宣稱付款',
                verified: true,
                takeoverConfirmed: true,
                edgeDateConfirmed: true,
                confirm: true,
                reason: '合成',
                ...extra,
            },
            audit
        );
    const request = (id, daily, status = 'pending_admin') =>
        db.createLeaveRequest({
            id,
            employee_id: 'E001',
            leave_type_id: 'annual',
            start_at: Date.parse(daily[0].date + 'T08:00:00+08:00'),
            end_at: Date.parse(daily.at(-1).date + 'T17:00:00+08:00'),
            duration_hours: daily.reduce((n, d) => n + d.hours, 0),
            explicit_duration_hours: daily.reduce((n, d) => n + d.hours, 0),
            daily_hours: daily,
            status,
            supervisor_id: 'E001',
            approval_mode: 'self_request',
            reason: '合成',
            created_at: Date.now(),
            updated_at: Date.now(),
        });
    const body = (extra) => ({
        revision: store.revision(),
        employeeIds: ['E001'],
        policyId: policy.id,
        year: 2027,
        asOf: '2027-01-01',
        reason: '合成',
        ...extra,
    });
    return {
        sql,
        db,
        store,
        policy,
        old,
        person,
        service,
        request,
        body,
        setDate: (d) => {
            day = d;
        },
        prepare: (extra = {}) => captured.prepareAuto(body({ priorCashout: true, ...extra }), '2027-01-01'),
        post: (plan) => sql.transaction(() => captured.postGrant(plan, crypto.randomUUID()))(),
        pending: () => store.priorPending(person(), 'annual', '2027-01-01'),
    };
}
test('pending helper is read-only and aggregates only prior-year daily portions in current employment', (t) => {
    const f = fixture(t);
    f.request('supervisor', [{ date: '2026-12-20', hours: 4 }], 'pending_supervisor');
    f.request('cross', [
        { date: '2026-12-31', hours: 8 },
        { date: '2027-01-04', hours: 8 },
    ]);
    f.request('current', [{ date: '2027-01-05', hours: 8 }]);
    const before = f.store.revision(),
        notice = f.pending();
    assert.equal(notice.issue, '');
    assert.match(notice.warning, /E001.*2026 年 12 小時/);
    assert.match(notice.warning, /需核對折現/);
    assert.match(notice.warning, /不代表已結清或已付款/);
    assert.equal(f.store.revision(), before);
});
test('explicit internal priorCashout permits January takeover without forging priorFullSettled, old days never debit new year', (t) => {
    const f = fixture(t);
    f.request('old', [{ date: '2026-12-20', hours: 4 }]);
    f.request(
        'cross',
        [
            { date: '2026-12-31', hours: 8 },
            { date: '2027-01-04', hours: 8 },
        ],
        'pending_supervisor'
    );
    f.service();
    const original = f.db.queryLeaveRequests({ limit: false }),
        plan = f.prepare();
    assert.equal(plan.blocked, false, JSON.stringify(plan.rows));
    assert.equal(plan.plans[0].priorFullSettled, false);
    assert.equal(plan.plans[0].priorCashout, true);
    assert.ok(plan.rows[0].warnings.some((w) => w.includes('2026 年 12 小時')));
    f.post(plan);
    f.store.reconcile();
    const state = f.store.state(2027),
        account = state.accounts[0],
        balance = f.store.balances(['E001'], 2027)[0];
    assert.equal(account.priorCashout, true);
    assert.equal(account.priorFullSettled, false);
    assert.ok(state.allocations.every((a) => a.year === 2027 && a.periodStart === '2027-01-01'));
    eq(balance.exact.grantHours, '80');
    eq(balance.exact.heldHours, '8');
    eq(balance.exact.availableHours, '72');
    assert.deepEqual(f.db.queryLeaveRequests({ limit: false }), original);
    const charges = f.store.chargeSnapshots('E001')[0].requestRows;
    assert.deepEqual(
        charges.map((r) => r.requestId),
        ['cross']
    );
    assert.deepEqual(
        charges[0].rows.map((r) => r.date),
        ['2027-01-04']
    );
    const repeat = f.prepare();
    assert.equal(repeat.plans[0].lotPlans.length, 0);
    f.post(repeat);
    f.store.reconcile();
    eq(f.store.balances(['E001'], 2027)[0].exact.heldHours, '8');
    assert.equal(f.store.state(2027).lots.length, 1);
});
test('unselected internal mode and client-supplied priorCashout retain legacy pending and prior settlement gates', (t) => {
    const f = fixture(t);
    f.service();
    assert.equal(f.prepare({ priorCashout: false }).blocked, true);
    assert.equal(f.store.grantPreview(f.body({ priorCashout: true }), ctx).blocked, true);
    f.request('old', [{ date: '2026-12-20', hours: 8 }]);
    assert.equal(f.prepare({ priorCashout: false, priorFullSettled: true }).blocked, true);
    assert.equal(f.store.grantPreview(f.body({ priorCashout: true, priorFullSettled: true }), ctx).blocked, true);
});
test('unreliable multi-day allocations, total mismatch and crossed employment produce issues rather than false cashout reminders', (t) => {
    const f = fixture(t);
    f.request('bad', [
        { date: '2026-12-30', hours: 8 },
        { date: '2027-01-04', hours: 8 },
    ]);
    f.sql.prepare("DELETE FROM leave_entitlement_charges WHERE request_id='bad'").run();
    assert.ok(f.pending().issue);
    f.service();
    assert.equal(f.prepare().blocked, true);
    f.sql.prepare('INSERT INTO leave_entitlement_charges VALUES (?,?,?)').run('bad', '2026-12-30', 800);
    assert.ok(f.pending().issue);
    f.sql.prepare('INSERT INTO leave_entitlement_charges VALUES (?,?,?)').run('bad', '2027-01-04', 800);
    assert.equal(f.pending().issue, '');
    f.sql
        .prepare("UPDATE leave_entitlement_charges SET date='2024-01-01' WHERE request_id='bad' AND date='2026-12-30'")
        .run();
    assert.ok(f.pending().issue);
});
test('former employment pending is not current cashout; crossing a new hire boundary remains an issue', (t) => {
    const f = fixture(t, { hire: '2026-06-01' });
    f.request('prior', [{ date: '2026-03-01', hours: 8 }]);
    assert.deepEqual(f.pending(), { warning: '', issue: '' });
    f.request('cross-hire', [
        { date: '2026-05-31', hours: 8 },
        { date: '2026-06-02', hours: 8 },
    ]);
    assert.ok(f.pending().issue);
});
test('manual entitlements and nonzero opening balances remain protected under priorCashout', (t) => {
    const f = fixture(t);
    const ent = f.db.getLeaveEntitlements(),
        body = {
            revision: ent.revision(),
            rows: [
                {
                    employeeId: 'E001',
                    leaveTypeId: 'annual',
                    year: 2026,
                    grantHours: '8',
                    dayHours: '8',
                    reason: '合成舊人工',
                },
            ],
        },
        p = ent.preview(body);
    ent.save({ ...body, digest: p.digest, confirm: true }, audit);
    f.service();
    const before = f.sql.prepare('SELECT * FROM leave_entitlements').all();
    assert.equal(f.prepare().blocked, true);
    assert.deepEqual(f.sql.prepare('SELECT * FROM leave_entitlements').all(), before);
});
test('old posted rights with next-year allocation cannot be superseded by priorCashout', (t) => {
    const f = fixture(t, { oldPolicy: true });
    f.setDate('2026-12-31');
    f.service({ serviceEffectiveFrom: '2026-01-01', cutoverDate: '2026-01-01', openingExpires: '2026-12-31' });
    const preview = f.store.grantPreview(
        {
            revision: f.store.revision(),
            employeeIds: ['E001'],
            policyId: f.old.id,
            year: 2026,
            asOf: '2026-12-31',
            reason: '合成',
        },
        ctx
    );
    assert.equal(preview.blocked, false);
    f.store.grantConfirm(
        {
            previewId: preview.previewId,
            digest: preview.digest,
            revision: preview.revision,
            confirm: true,
            idempotencyKey: preview.previewId,
            reason: '合成',
        },
        audit,
        ctx
    );
    const before = f.store.state(2027);
    assert.ok(before.allocations.some((a) => a.year === 2027));
    f.setDate('2027-01-01');
    assert.equal(f.prepare().blocked, true);
    assert.deepEqual(
        f.store.state(2027).lots.map((l) => l.id),
        before.lots.map((l) => l.id)
    );
});

test('staff without prior pending never get a false cashout issue even when roster dates are missing', (t) => {
    const f = fixture(t);
    assert.deepEqual(f.store.priorPending({ id: 'E001', hire_date: '' }, 'annual', '2027-01-01'), {
        warning: '',
        issue: '',
    });
    f.request('new-only', [{ date: '2027-01-04', hours: 8 }]);
    assert.deepEqual(f.store.priorPending({ id: 'E001', hire_date: '' }, 'annual', '2027-01-01'), {
        warning: '',
        issue: '',
    });
});

test('legacy multi-day request entirely in one old year uses known yearly total and cannot block new-year compute', (t) => {
    const f = fixture(t);
    f.request('legacy-old', [
        { date: '2026-12-20', hours: 8 },
        { date: '2026-12-21', hours: 8 },
    ]);
    f.sql.prepare("DELETE FROM leave_entitlement_charges WHERE request_id='legacy-old'").run();
    const prior = f.pending();
    assert.equal(prior.issue, '');
    assert.match(prior.warning, /2026 年 16 小時/);
    f.service();
    const plan = f.prepare();
    assert.equal(plan.blocked, false);
    f.post(plan);
    f.store.reconcile();
    eq(f.store.balances(['E001'], 2027)[0].exact.heldHours, '0');
    eq(f.store.balances(['E001'], 2027)[0].exact.availableHours, '80');
});

test('full automation priorCashout preview and confirmation preserve pending originals and never claim paid or settled', (t) => {
    const f = fixture(t);
    f.request(
        'cross-auto',
        [
            { date: '2026-12-31', hours: 8 },
            { date: '2027-01-04', hours: 8 },
        ],
        'pending_supervisor'
    );
    const original = f.db.getLeaveRequestById('cross-auto'),
        before = f.store.revision();
    const preview = f.store.automation.preview(
        { year: 2027, policyId: f.policy.id, dayHours: '8', exclude: [], priorCashout: true },
        ctx
    );
    assert.equal(f.store.revision(), before);
    assert.equal(preview.rows[0].status, 'ready', JSON.stringify(preview.rows));
    assert.match(preview.rows[0].warning, /2026 年 8 小時/);
    f.store.automation.confirm({ token: preview.token, confirm: true, settled: true, priorCashout: true }, audit, ctx);
    const account = f.store.state(2027).accounts[0];
    assert.equal(account.priorFullSettled, false);
    assert.equal(account.priorCashout, true);
    eq(f.store.balances(['E001'], 2027)[0].exact.heldHours, '8');
    assert.deepEqual(f.db.getLeaveRequestById('cross-auto'), original);
    f.db.updateLeaveRequestAdminDecision({
        requestId: 'cross-auto',
        decision: 'approved',
        adminId: 'E001',
        comment: '合成核准',
        decidedAt: Date.now(),
    });
    f.store.reconcile();
    assert.deepEqual(f.pending(), { warning: '', issue: '' });
    f.store.automation.tick();
    f.store.automation.tick();
    const balance = f.store.balances(['E001'], 2027)[0];
    eq(balance.exact.heldHours, '0');
    eq(balance.exact.usedHours, '8');
    eq(balance.exact.availableHours, '72');
    assert.equal(f.store.state(2027).lots.length, 1);
});

test('nonzero opening remains a hard source protection despite the cashout auto switch', (t) => {
    const f = fixture(t);
    f.service({ openingHours: '8' });
    assert.equal(f.prepare().blocked, true);
    assert.equal(f.store.state(2027).accounts.length, 0);
});
