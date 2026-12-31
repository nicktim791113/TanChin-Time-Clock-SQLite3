'use strict';
const { test } = require('node:test'),
    assert = require('node:assert/strict'),
    fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path'),
    Database = require('better-sqlite3');
const database = require('../database');
const { createAnnualLeaveStore } = require('../annual-leave-store');
const { compare } = require('../annual-leave-calculator');
const audit = (entry) => ({ actor_id: 'guard-qa', actor_role: 'system_admin', ...entry }),
    ctx = { actorId: 'guard-qa', sessionKey: 'isolated-guards' };
const eq = (a, b) => assert.equal(compare(a, b), 0, JSON.stringify(a) + ' != ' + b);
function fixture(t, { old = false } = {}) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'advance-guards-')),
        file = path.join(directory, 'qa.sqlite');
    database.init(file);
    database.saveEmployees(
        ['E001', 'E002'].map((id) => ({
            id,
            name: '合成' + id,
            hire_date: '2025-02-20',
            department: '合成',
            card: 'QA-' + id,
        }))
    );
    const sql = new Database(file);
    let date = '2027-01-01';
    sql.exec('CREATE TABLE guard_audit (data_json TEXT)');
    const store = createAnnualLeaveStore(
        sql,
        (e) => sql.prepare('INSERT INTO guard_audit VALUES (?)').run(JSON.stringify(e)),
        { now: () => Date.parse(date + 'T12:00:00+08:00') }
    );
    t.after(() => {
        sql.close();
        database.close();
        assert.equal(path.dirname(file), directory);
        fs.rmSync(directory, { recursive: true, force: true });
    });
    const makePolicy = (fields) =>
        store.savePolicy(
            {
                revision: store.revision(),
                name: '合成制度',
                leaveTypeId: 'annual',
                period: 'calendar_year',
                prorationBasis: 'calendar_month',
                rounding: 'raw',
                halfYearMode: 'prorated',
                effectiveFrom: '2026-01-01',
                agreementReference: '全合成',
                reason: '全合成',
                confirmAnnualLeave: true,
                confirm: true,
                ...fields,
            },
            audit
        ).policy;
    const prior = old ? makePolicy({}) : null;
    const policy = makePolicy({
        yearGrantMode: 'january_advance',
        halfYearMode: 'full_at_acquisition_year_end',
        effectiveFrom: '2027-01-01',
    });
    const snapshot = () =>
        Object.fromEntries(
            sql
                .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
                .all()
                .map(({ name }) => [name, sql.prepare('SELECT * FROM "' + name + '" ORDER BY rowid').all()])
        );
    const preview = () =>
        store.automation.preview({ year: 2027, policyId: policy.id, dayHours: '8', exclude: [] }, ctx);
    const confirm = (p) =>
        store.automation.confirm({ token: p.token, confirm: true, settled: true, priorFullSettled: true }, audit, ctx);
    const post = (kind, p) => {
        assert.equal(p.blocked, false, JSON.stringify(p.rows));
        return store[kind + 'Confirm'](
            {
                previewId: p.previewId,
                digest: p.digest,
                revision: p.revision,
                confirm: true,
                idempotencyKey: p.previewId,
                reason: '合成確認',
            },
            audit,
            ctx
        );
    };
    const request = (id, days, status = 'pending_admin', employeeId = 'E001') =>
        database.createLeaveRequest({
            id,
            employee_id: employeeId,
            leave_type_id: 'annual',
            start_at: Date.parse(days[0] + 'T08:00:00+08:00'),
            end_at: Date.parse(days.at(-1) + 'T17:00:00+08:00'),
            duration_hours: days.length * 8,
            explicit_duration_hours: days.length * 8,
            daily_hours: days.map((date) => ({ date, hours: 8 })),
            status,
            supervisor_id: 'E002',
            approval_mode: 'admin_paper_approved',
            reason: '全合成',
            created_at: Date.now(),
            updated_at: Date.now(),
        });
    const balance = (id = 'E001', year = 2027) => store.balances([id], year)[0];
    return {
        db: database,
        sql,
        store,
        policy,
        prior,
        preview,
        confirm,
        post,
        request,
        snapshot,
        balance,
        setDate: (value) => {
            date = value;
        },
        service: () =>
            store.saveService(
                {
                    revision: store.revision(),
                    employeeId: 'E001',
                    serviceDate: '2025-02-20',
                    serviceEffectiveFrom: '2026-01-01',
                    cutoverDate: '2026-01-01',
                    dayHours: '8',
                    employmentType: 'full_time',
                    entitlementFactor: '1',
                    excludedPeriods: [],
                    openingHours: '0',
                    openingExpires: '2026-12-31',
                    openingSource: '全合成',
                    verified: true,
                    edgeDateConfirmed: true,
                    takeoverConfirmed: true,
                    confirm: true,
                    reason: '全合成',
                },
                audit
            ),
    };
}
test('old-year pending prevents enrollment with no grants or silent clearing, normal colleague proceeds', (t) => {
    const f = fixture(t);
    f.request('old', ['2026-12-30']);
    const original = f.db.getLeaveRequestById('old'),
        before = f.snapshot(),
        p = f.preview();
    assert.equal(p.rows.find((r) => r.employeeId === 'E001').status, 'review');
    assert.equal(p.rows.find((r) => r.employeeId === 'E002').status, 'ready');
    assert.deepEqual(f.snapshot(), before);
    f.confirm(p);
    assert.equal(
        f.store.state(2027).accounts.some((a) => a.employeeId === 'E001'),
        false
    );
    assert.equal(
        f.sql
            .prepare(
                "SELECT COUNT(*) n FROM annual_leave_grant_lots WHERE account_id IN (SELECT id FROM annual_leave_accounts WHERE employee_id='E001')"
            )
            .get().n,
        0
    );
    assert.deepEqual(f.db.getLeaveRequestById('old'), original);
    eq(f.balance('E002').exact.grantHours, '80');
});
test('a single cross-year pending request blocks takeover; original dates, daily charges and status preserved', (t) => {
    const f = fixture(t);
    f.request('cross-held', ['2026-12-31', '2027-01-04']);
    const before = f.snapshot(),
        p = f.preview();
    assert.equal(p.rows.find((r) => r.employeeId === 'E001').status, 'review');
    assert.deepEqual(f.snapshot(), before);
    f.confirm(p);
    assert.equal(f.balance(), undefined);
    assert.deepEqual(f.snapshot().leave_requests, before.leave_requests);
    assert.deepEqual(f.snapshot().leave_entitlement_charges, before.leave_entitlement_charges);
});
test('approved cross-year daily request charges only actual current-year eight hours, never total sixteen', (t) => {
    const f = fixture(t);
    f.request('cross-approved', ['2026-12-31', '2027-01-04'], 'approved');
    const original = f.db.getLeaveRequestById('cross-approved'),
        p = f.preview();
    assert.equal(p.rows.find((r) => r.employeeId === 'E001').status, 'ready', JSON.stringify(p.rows));
    f.confirm(p);
    eq(f.balance().exact.usedHours, '8');
    eq(f.balance().exact.usableHours, '72');
    assert.deepEqual(f.db.getLeaveRequestById('cross-approved'), original);
    const map = f.store.chargeSnapshots('E001')[0].requestRows.find((r) => r.requestId === 'cross-approved');
    assert.deepEqual(
        map.rows.map((r) => r.date),
        ['2027-01-04']
    );
});
test('pending40 -> approved40 -> cancellation restores exactly once across repeated reconciliation and ticks', (t) => {
    const f = fixture(t);
    f.request('five-days', ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08']);
    f.confirm(f.preview());
    eq(f.balance().exact.grantHours, '80');
    eq(f.balance().exact.heldHours, '40');
    eq(f.balance().exact.usedHours, '0');
    eq(f.balance().exact.usableHours, '40');
    const count = f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_grant_lots').get().n;
    f.db.updateLeaveRequestAdminDecision({
        requestId: 'five-days',
        decision: 'approved',
        adminId: 'E002',
        comment: '全合成',
        decidedAt: Date.now(),
    });
    for (let i = 0; i < 3; i++) {
        f.store.reconcile();
        f.store.automation.tick();
    }
    eq(f.balance().exact.heldHours, '0');
    eq(f.balance().exact.usedHours, '40');
    eq(f.balance().exact.usableHours, '40');
    assert.equal(f.store.chargeSnapshots('E001')[0].requestRows[0].rows.length, 5);
    f.db.cancelPaperLeaveRequest({
        requestId: 'five-days',
        cancelledAt: Date.now(),
        auditLog: audit({
            action: 'qa_cancel',
            target_type: 'leave_request',
            target_id: 'five-days',
            summary: '全合成',
        }),
    });
    for (let i = 0; i < 3; i++) {
        f.store.reconcile();
        f.store.automation.tick();
    }
    eq(f.balance().exact.usedHours, '0');
    eq(f.balance().exact.heldHours, '0');
    eq(f.balance().exact.usableHours, '80');
    assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_grant_lots').get().n, count);
    const snapshot = f.snapshot();
    f.store.reconcile();
    assert.deepEqual(f.snapshot(), snapshot);
});
test('pending withdrawal releases original source once without rewriting request or minting a lot', (t) => {
    const f = fixture(t);
    f.confirm(f.preview());
    f.request('withdraw', ['2027-01-10']);
    f.store.reconcile();
    eq(f.balance().exact.heldHours, '8');
    f.db.withdrawLeaveRequest({ requestId: 'withdraw', withdrawnAt: Date.now() });
    f.store.reconcile();
    eq(f.balance().exact.heldHours, '0');
    eq(f.balance().exact.usableHours, '80');
    const before = f.snapshot();
    f.store.reconcile();
    assert.deepEqual(f.snapshot(), before);
    assert.equal(f.db.getLeaveRequestById('withdraw').status, 'withdrawn');
});
test('existing manual annual entitlement remains unchanged and excluded from automatic advance takeover', (t) => {
    const f = fixture(t),
        ent = f.db.getLeaveEntitlements(),
        body = {
            revision: ent.revision(),
            rows: [
                {
                    employeeId: 'E001',
                    leaveTypeId: 'annual',
                    year: 2027,
                    grantHours: '40',
                    dayHours: '8',
                    reason: '全合成',
                },
            ],
        },
        check = ent.preview(body);
    ent.save({ ...body, digest: check.digest, confirm: true }, audit);
    const old = f.sql.prepare('SELECT * FROM leave_entitlements').all(),
        p = f.preview();
    assert.equal(p.rows.find((r) => r.employeeId === 'E001').status, 'review');
    f.confirm(p);
    assert.deepEqual(f.sql.prepare('SELECT * FROM leave_entitlements').all(), old);
    assert.equal(f.balance(), undefined);
});
test('old posted cross-year sources and agreed carry are never overwritten or added to a new January account', (t) => {
    const f = fixture(t, { old: true });
    f.setDate('2026-12-31');
    f.service();
    f.post(
        'grant',
        f.store.grantPreview(
            {
                revision: f.store.revision(),
                policyId: f.prior.id,
                employeeIds: ['E001'],
                year: 2026,
                asOf: '2026-12-31',
                reason: '全合成舊來源',
            },
            ctx
        )
    );
    const old = f.store.state(2026),
        lotIds = old.lots.filter((l) => l.employeeId === 'E001').map((l) => l.id),
        rows = old.allocations.filter((a) => a.employeeId === 'E001' && a.year === 2026);
    assert.ok(old.allocations.some((a) => a.employeeId === 'E001' && a.year === 2027));
    f.setDate('2027-01-01');
    f.post(
        'close',
        f.store.closePreview(
            {
                revision: f.store.revision(),
                year: 2026,
                asOf: '2027-01-01',
                closureType: 'year_end',
                reason: '全合成遞延',
                rows: rows.map((a) => ({
                    allocationId: a.id,
                    mode: 'carry',
                    agreementDate: '2026-12-31',
                    evidence: '全合成同意',
                })),
            },
            ctx
        )
    );
    const before = f.snapshot(),
        p = f.preview();
    assert.equal(p.rows.find((r) => r.employeeId === 'E001').status, 'review');
    assert.deepEqual(f.snapshot(), before);
    f.confirm(p);
    const after = f.store.state(2027);
    assert.deepEqual(
        after.lots.filter((l) => l.employeeId === 'E001').map((l) => l.id),
        lotIds
    );
    assert.equal(after.accounts.filter((a) => a.employeeId === 'E001').length, 1);
    assert.ok(after.allocations.some((a) => a.employeeId === 'E001' && a.kind === 'carry'));
    assert.deepEqual(f.snapshot().annual_leave_year_closures, before.annual_leave_year_closures);
});

test('one request spans two January grants, then approval, daily correction and cancellation move only affected alerts', (t) => {
    const f = fixture(t);
    f.confirm(f.preview());
    f.setDate('2028-01-01');
    f.store.automation.tick();
    const dates = (year, count) =>
        Array.from({ length: count }, (_, index) => year + '-03-' + String(index + 1).padStart(2, '0'));
    f.request('base27', dates(2027, 10), 'approved');
    f.request('base28', dates(2028, 13), 'approved');
    const check = (requested27, requested28, warn27, warn28) => {
        const a = f.balance('E001', 2027);
        const b = f.balance('E001', 2028);
        assert.deepEqual([a.grantHours, b.grantHours], [80, 112]);
        assert.deepEqual([a.usedHours + a.heldHours, b.usedHours + b.heldHours], [requested27, requested28]);
        assert.deepEqual([a.advanceNotice.exceeded, b.advanceNotice.exceeded], [warn27, warn28]);
    };
    check(80, 104, false, false);
    f.request('spanning', ['2027-12-31', '2028-01-03']);
    check(88, 112, true, false);
    f.db.updateLeaveRequestAdminDecision({
        requestId: 'spanning',
        decision: 'approved',
        adminId: 'E002',
        comment: '合成核准',
        decidedAt: Date.now(),
    });
    check(88, 112, true, false);
    const auditLog = audit({
        action: 'qa_change',
        target_type: 'leave_request',
        target_id: 'spanning',
        summary: '合成更正',
    });
    f.db.updatePaperLeaveRequest({
        requestId: 'spanning',
        updates: {
            ...f.db.getLeaveRequestById('spanning'),
            start_at: Date.parse('2028-01-03T08:00:00+08:00'),
            end_at: Date.parse('2028-01-04T17:00:00+08:00'),
            daily_hours: ['2028-01-03', '2028-01-04'].map((date) => ({ date, hours: 8 })),
            updated_at: Date.now(),
        },
        auditLog,
    });
    check(80, 120, false, true);
    f.db.cancelPaperLeaveRequest({
        requestId: 'spanning',
        cancelledAt: Date.now(),
        auditLog: { ...auditLog, action: 'qa_cancel' },
    });
    check(80, 104, false, false);
});
