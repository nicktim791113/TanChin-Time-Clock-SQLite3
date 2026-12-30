'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createAnnualLeaveStore } = require('../annual-leave-store');
const { compare } = require('../annual-leave-calculator');
const eq = (a, b) => assert.equal(compare(a, b), 0);
function fixture(t, { managed = true } = {}) {
    const sql = new Database(':memory:');
    t.after(() => sql.close());
    sql.exec(`CREATE TABLE employees(id TEXT PRIMARY KEY,name TEXT,department TEXT,hire_date TEXT,termination_date TEXT);
      CREATE TABLE leave_types(id TEXT PRIMARY KEY,name TEXT,enabled INTEGER,deducts_balance INTEGER,display_order INTEGER);
      CREATE TABLE leave_entitlements(employee_id TEXT,leave_type_id TEXT,year INTEGER);
      CREATE TABLE leave_entitlement_employee_epochs(employee_id TEXT,after_at INTEGER);
      CREATE TABLE leave_requests(id TEXT PRIMARY KEY,employee_id TEXT,leave_type_id TEXT,start_at INTEGER,end_at INTEGER,duration_hours REAL,status TEXT,created_at INTEGER,updated_at INTEGER,reason TEXT);
      CREATE TABLE leave_entitlement_charges(request_id TEXT,date TEXT,units INTEGER);
      INSERT INTO employees VALUES('E001','Same person','QA','2016-01-01','2026-05-15');
      INSERT INTO leave_types VALUES('annual','特休',1,1,0);`);
    const audit = (entry) => ({ actor_id: 'test', ...entry }),
        ctx = { actorId: 'test', sessionKey: 'test' };
    const store = createAnnualLeaveStore(sql, () => {}, { now: () => Date.parse('2027-01-01T12:00:00+08:00') });
    const policy = store.savePolicy(
        {
            revision: store.revision(),
            name: 'Test policy',
            leaveTypeId: 'annual',
            period: 'calendar_year',
            prorationBasis: 'calendar_month',
            rounding: 'raw',
            effectiveFrom: '2026-01-01',
            agreementReference: 'Synthetic',
            reason: 'Synthetic',
            confirm: true,
            confirmAnnualLeave: true,
        },
        audit
    ).policy;
    const save = () =>
        store.saveService(
            {
                revision: store.revision(),
                employeeId: 'E001',
                serviceDate: '2016-01-01',
                serviceEffectiveFrom: '2026-01-01',
                excludedPeriods: [],
                dayHours: '8',
                employmentType: 'full_time',
                entitlementFactor: '1',
                verified: true,
                cutoverDate: '2026-01-01',
                openingHours: '0',
                openingExpires: '2026-12-31',
                openingSource: '',
                takeoverConfirmed: true,
                reason: 'Synthetic',
                confirm: true,
            },
            audit
        );
    const preview = (asOf = '2026-05-15') =>
        store.grantPreview(
            {
                revision: store.revision(),
                employeeIds: ['E001'],
                policyId: policy.id,
                year: 2026,
                asOf,
                reason: 'Synthetic',
            },
            ctx
        );
    const confirm = (kind, p) =>
        store[kind + 'Confirm'](
            {
                previewId: p.previewId,
                digest: p.digest,
                revision: p.revision,
                reason: 'Synthetic',
                confirm: true,
                idempotencyKey: require('node:crypto').randomUUID(),
            },
            audit,
            ctx
        );
    const rehire = (extra = {}) =>
        store.rehire(
            {
                revision: store.revision(),
                employeeId: 'E001',
                hireDate: '2026-06-01',
                reason: 'Confirmed same person',
                confirm: true,
                dayHours: '8',
                employmentType: 'full_time',
                ...extra,
            },
            audit
        );
    const request = (id, date, status = 'approved') => {
        sql.prepare('INSERT INTO leave_requests VALUES(?,?,?,?,?,?,?,?,?,?)').run(
            id,
            'E001',
            'annual',
            Date.parse(date + 'T09:00:00+08:00'),
            Date.parse(date + 'T18:00:00+08:00'),
            8,
            status,
            1,
            1,
            'Synthetic'
        );
        sql.prepare('INSERT INTO leave_entitlement_charges VALUES(?,?,?)').run(id, date, 800);
    };
    const close = () => {
        const allocations = store.state(2026).allocations.filter((a) => compare(a.availableHours, '0') > 0);
        const p = store.closePreview(
            {
                revision: store.revision(),
                year: 2026,
                asOf: '2026-05-15',
                closureType: 'termination',
                reason: 'Synthetic',
                rows: allocations.map((a) => ({ allocationId: a.id, mode: 'wage' })),
            },
            ctx
        );
        assert.equal(p.blocked, false);
        confirm('close', p);
    };
    if (managed) {
        save();
        confirm('grant', preview());
    }
    return { sql, store, save, preview, confirm, rehire, request, close };
}

test('settled 2016 employment rehires same ID on June 1, retains history and grants new half-year independently', (t) => {
    const h = fixture(t);
    h.request('old', '2026-03-10');
    h.store.reconcile();
    h.close();
    const oldLots = h.sql.prepare('SELECT * FROM annual_leave_grant_lots').all();
    h.sql.prepare('INSERT INTO leave_entitlements VALUES(?,?,?)').run('E001', 'annual', 2026);
    h.sql.prepare('INSERT INTO leave_entitlements VALUES(?,?,?)').run('E001', 'sick', 2026);
    const result = h.rehire();
    assert.equal(result.employmentHistory[0].legacyEntitlements.length, 1);
    assert.deepEqual(h.sql.prepare('SELECT leave_type_id FROM leave_entitlements ORDER BY leave_type_id').all(), [
        { leave_type_id: 'annual' },
        { leave_type_id: 'sick' },
    ]);
    assert.equal(result.service.hireDate, '2026-06-01');
    assert.equal(result.service.serviceDate, '2026-06-01');
    assert.equal(result.employmentHistory.length, 1);
    assert.equal(result.employmentHistory[0].accounts[0].requestRows[0].requestId, 'old');
    assert.deepEqual(h.sql.prepare('SELECT * FROM annual_leave_grant_lots').all(), oldLots);
    const p = h.preview('2026-12-01');
    assert.equal(p.blocked, false);
    h.confirm('grant', p);
    const balance = h.store.balances(['E001'], 2026)[0];
    eq(balance.exact.usedHours, '0');
    eq(balance.exact.heldHours, '0');
    assert.equal(h.store.state(2026).accounts.length, 1);
    assert.equal(h.sql.prepare('SELECT count(*) n FROM annual_leave_accounts WHERE active=0').get().n, 1);
    h.request('new', '2026-12-10');
    h.store.reconcile();
    eq(h.store.balances(['E001'], 2026)[0].exact.usedHours, '8');
    assert.throws(() => h.request('late-old', '2026-04-01'), /舊任職/);
    assert.throws(() => h.sql.prepare("UPDATE leave_requests SET status='cancelled' WHERE id='old'").run(), /人工核對/);
    assert.throws(
        () =>
            h.sql
                .prepare("UPDATE leave_requests SET start_at=? WHERE id='new'")
                .run(Date.parse('2026-05-01T09:00:00+08:00')),
        /人工核對/
    );
    assert.throws(
        () => h.sql.prepare("DELETE FROM leave_entitlement_charges WHERE request_id='old'").run(),
        /人工核對/
    );
    assert.throws(() => h.sql.prepare("UPDATE annual_leave_employment_history SET data_json='{}'").run(), /不可覆寫/);
});

test('A/B reject unsettled, pending, uncovered and conflicting old requests', (t) => {
    const h = fixture(t);
    assert.throws(() => h.rehire(), /未結清/);
    h.request('pending', '2026-04-10', 'pending_admin');
    h.store.reconcile();
    assert.throws(() => h.rehire(), /預占/);
    h.sql.prepare("UPDATE leave_requests SET status='rejected' WHERE id='pending'").run();
    h.close();
    h.request('conflict', '2026-06-02');
    assert.throws(() => h.rehire(), /未覆蓋|衝突/);
});

test('rehire rejects unverified termination and explicit prior-service recognition', (t) => {
    const h = fixture(t);
    h.close();
    h.sql.prepare("UPDATE employees SET termination_date='2026-05-14'").run();
    assert.throws(() => h.rehire(), /尚未完成核對/);
    h.sql.prepare("UPDATE employees SET termination_date='2026-05-15'").run();
    assert.throws(() => h.rehire({ serviceDate: '2016-01-01' }), /併計/);
    assert.throws(() => h.rehire({ hireDate: '2026-05-15' }), /須晚於/);
    assert.throws(() => h.rehire({ hireDate: '2026-02-30' }), /有效日期/);
});

test('failed new service validation rolls back archival and roster mutation atomically', (t) => {
    const h = fixture(t);
    h.close();
    assert.throws(() => h.rehire({ dayHours: '0' }), /每日正常工時/);
    assert.equal(h.store.state(2026).employmentHistory.length, 0);
    assert.equal(h.sql.prepare('SELECT hire_date FROM employees').get().hire_date, '2016-01-01');
    assert.equal(h.store.state(2026).accounts.length, 1);
});

test('roster cannot bypass managed rehire while ordinary corrections and first termination remain possible', (t) => {
    const h = fixture(t);
    const next = (hire_date, termination_date) => [{ id: 'E001', hire_date, termination_date }];
    assert.throws(() => h.store.assertRoster(next('2026-06-01', '')), /重新入職/);
    assert.doesNotThrow(() => h.store.assertRoster(next('2015-12-31', '2026-05-15')));
    h.sql.prepare("UPDATE employees SET termination_date='' ").run();
    assert.doesNotThrow(() => h.store.assertRoster(next('2016-01-01', '2026-05-15')));
});

test('unmanaged same person can rehire without inventing a policy account, historical ID cannot be reused', (t) => {
    const h = fixture(t, { managed: false });
    h.sql.prepare('DELETE FROM annual_leave_policy_versions').run();
    h.rehire();
    assert.equal(h.store.state(2026).accounts.length, 0);
    h.sql.prepare('DELETE FROM employees').run();
    assert.throws(
        () => h.store.assertRoster([{ id: 'E001', hire_date: '2026-06-01', termination_date: '' }]),
        /重用工號/
    );
});

test('unposted acquired old rights and missing old service cannot be bypassed by B', (t) => {
    const h = fixture(t, { managed: false });
    h.save();
    assert.throws(() => h.rehire(), /應給未入帳|已取得而未入帳/);
    const p = h.preview();
    h.confirm('grant', p);
    h.close();
    h.sql.prepare('DELETE FROM employee_service_periods').run();
    assert.throws(() => h.rehire(), /尚未完成核對/);
});

test('multiple employment periods append history and remain readable after store reconstruction', (t) => {
    const h = fixture(t);
    h.request('first-period-approved', '2026-03-10');
    h.store.reconcile();
    h.close();
    h.rehire();
    h.confirm('grant', h.preview('2026-12-01'));
    assert.throws(() => h.request('gap-between-periods', '2026-05-20'), /舊任職|跨任職/);
    h.request('second-period-approved', '2026-12-10');
    h.sql.prepare("UPDATE leave_requests SET duration_hours=4 WHERE id='second-period-approved'").run();
    h.sql.prepare("UPDATE leave_entitlement_charges SET units=400 WHERE request_id='second-period-approved'").run();
    h.store.reconcile();
    h.sql.prepare("UPDATE employees SET termination_date='2026-12-20'").run();
    h.store.saveService(
        {
            revision: h.store.revision(),
            employeeId: 'E001',
            serviceDate: '2026-06-01',
            serviceEffectiveFrom: '2026-12-20',
            dayHours: '8',
            employmentType: 'full_time',
            entitlementFactor: '1',
            excludedPeriods: [],
            verified: true,
            confirm: true,
            reason: 'Second termination',
        },
        (entry) => ({ actor_id: 'test', ...entry })
    );
    const rows = h.store.state(2026).allocations.filter((a) => compare(a.availableHours, '0') > 0);
    const ctx = { actorId: 'test', sessionKey: 'test' };
    const p = h.store.closePreview(
        {
            revision: h.store.revision(),
            year: 2026,
            asOf: '2026-12-20',
            closureType: 'termination',
            reason: 'Second close',
            rows: rows.map((a) => ({ allocationId: a.id, mode: 'wage' })),
        },
        ctx
    );
    assert.equal(p.blocked, false);
    h.confirm('close', p);
    h.rehire({ hireDate: '2026-12-25' });
    const reopened = createAnnualLeaveStore(h.sql, () => {}, { now: () => Date.parse('2027-01-01T12:00:00+08:00') });
    const history = reopened.state(2026).employmentHistory;
    assert.equal(history.length, 2);
    assert.equal(history[0].hireDate, '2016-01-01');
    assert.equal(history[1].hireDate, '2026-06-01');
    assert.equal(history[0].serviceSnapshot.versions.length, 1);
    assert.equal(history[1].serviceSnapshot.versions.length, 2);
    assert.equal(history[0].accounts[0].requestRows[0].requestId, 'first-period-approved');
    assert.equal(history[1].accounts[0].requestRows[0].requestId, 'second-period-approved');

    // A pre-2027 source reconciled to zero before managed cutover must not
    // require an invented historical account just because an approved form remains.
    const prior = fixture(t, { managed: false });
    prior.request('pre-2027-settled', '2026-03-10');
    prior.store.saveService(
        {
            revision: prior.store.revision(),
            employeeId: 'E001',
            serviceDate: '2016-01-01',
            cutoverDate: '2027-01-01',
            serviceEffectiveFrom: '2027-01-01',
            dayHours: '8',
            openingHours: '0',
            openingExpires: '2027-12-31',
            openingSource: 'Externally reconciled old employment to zero before 2027 takeover',
            takeoverConfirmed: true,
            reason: 'Verified prior settlement',
            verified: true,
            confirm: true,
        },
        (entry) => ({ actor_id: 'test', ...entry })
    );
    assert.doesNotThrow(() => prior.rehire());
    assert.equal(prior.store.state(2026).employmentHistory[0].accounts.length, 0);
    eq(prior.store.balances(['E001'], 2026)[0].exact.usedHours, '0');

    // An unverified mistaken termination can be cleared at the same hire date,
    // while a later attempt to turn that correction into rehire remains blocked.
    const correction = fixture(t, { managed: false });
    correction.sql.prepare("UPDATE employees SET termination_date=''").run();
    correction.save();
    correction.sql.prepare("UPDATE employees SET termination_date='2026-05-15'").run();
    const correctedRoster = [{ id: 'E001', hire_date: '2016-01-01', termination_date: '' }];
    assert.doesNotThrow(() => correction.store.assertRoster(correctedRoster));
    assert.equal(correction.sql.prepare('SELECT count(*) n FROM annual_leave_roster_departure_guards').get().n, 0);
    const { recordRosterDepartureGuards } = require('../annual-leave-employment');
    const applyCorrection = () => {
        recordRosterDepartureGuards(correction.sql, correctedRoster);
        correction.sql.prepare("UPDATE employees SET termination_date=''").run();
    };
    assert.throws(
        () =>
            correction.sql.transaction(() => {
                applyCorrection();
                throw new Error('Synthetic save failure');
            })(),
        /Synthetic save failure/
    );
    assert.equal(correction.sql.prepare('SELECT count(*) n FROM annual_leave_roster_departure_guards').get().n, 0);
    correction.sql.transaction(applyCorrection)();
    assert.throws(
        () => correction.store.assertRoster([{ id: 'E001', hire_date: '2026-06-01', termination_date: '' }]),
        /不能先清除離職日/
    );
    assert.doesNotThrow(() =>
        correction.store.assertRoster([{ id: 'E001', hire_date: '2016-01-02', termination_date: '' }])
    );
});

test('shared database roster writer guards confirmed rehire across callers without changing unmanaged date edits', (t) => {
    const fs = require('node:fs'),
        os = require('node:os'),
        path = require('node:path'),
        db = require('../database');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tanchin-rehire-writer-'));
    db.init(path.join(dir, 'test.db'));
    t.after(() => {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    db.saveEmployees([
        {
            id: 'E001',
            name: 'Synthetic same person',
            hire_date: '2026-04-01',
            termination_date: '2026-05-15',
            card: 'synthetic-card',
        },
        { id: 'U001', name: 'Unmanaged', hire_date: '2020-01-01', termination_date: '2026-05-01', card: 'unmanaged' },
    ]);
    const store = db.getAnnualLeave(),
        audit = (entry) => ({ actor_id: 'test', actor_role: 'system_admin', ...entry });
    store.saveService(
        {
            revision: store.revision(),
            employeeId: 'E001',
            serviceDate: '2026-04-01',
            cutoverDate: '2026-04-01',
            dayHours: '8',
            openingHours: '0',
            openingExpires: '2026-12-31',
            reason: 'Verified short employment',
            verified: true,
            confirm: true,
        },
        audit
    );
    assert.throws(
        () =>
            db.saveEmployees(
                db
                    .loadEmployees()
                    .map((e) => (e.id === 'E001' ? { ...e, hire_date: '2026-06-01', termination_date: '' } : e))
            ),
        /重新入職/
    );
    assert.equal(db.loadEmployees().find((e) => e.id === 'E001').hire_date, '2026-04-01');
    assert.doesNotThrow(() =>
        db.saveEmployees(
            db
                .loadEmployees()
                .map((e) => (e.id === 'U001' ? { ...e, hire_date: '2026-06-01', termination_date: '' } : e))
        )
    );
    store.rehire(
        {
            revision: store.revision(),
            employeeId: 'E001',
            hireDate: '2026-06-01',
            reason: 'Same verified person',
            confirm: true,
        },
        audit
    );
    assert.throws(
        () =>
            db.createLeaveRequest({
                id: 'old-late',
                supervisor_id: null,
                employee_id: 'E001',
                leave_type_id: 'annual',
                start_at: Date.parse('2026-04-10T09:00:00+08:00'),
                end_at: Date.parse('2026-04-10T18:00:00+08:00'),
                duration_hours: 8,
                explicit_duration_hours: 8,
                daily_hours: [{ date: '2026-04-10', hours: 8 }],
                status: 'approved',
                reason: 'Synthetic',
                created_at: Date.now(),
                updated_at: Date.now(),
            }),
        /舊任職/
    );
    assert.equal(db.getLeaveRequestById('old-late'), null);
});

test('new pre-milestone pending leave is negative in the new account and never uses archived rights', (t) => {
    const h = fixture(t);
    h.close();
    h.rehire();
    assert.equal(h.store.state(2026).accounts.length, 1);
    h.request('new-held-before-six-months', '2026-07-01', 'pending_admin');
    h.store.reconcile();
    const row = h.store.balances(['E001'], 2026)[0];
    eq(row.exact.grantHours, '0');
    eq(row.exact.usedHours, '0');
    eq(row.exact.heldHours, '8');
    eq(row.exact.availableHours, '-8');
    const historical = h.store.state(2026).employmentHistory[0].accounts[0];
    assert.equal(historical.unfunded.length, 0);
    assert.equal(historical.requestRows.length, 0);
});

test('service-only acquired rights remain blocked even when no approved policy exists', (t) => {
    const h = fixture(t, { managed: false });
    h.save();
    h.sql.prepare('DELETE FROM annual_leave_policy_versions').run();
    assert.throws(() => h.rehire(), /已取得而未入帳/);
    assert.equal(h.store.state(2026).employmentHistory.length, 0);
});
