'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const express = require('express');
const database = require('../database');
const { createAnnualLeaveStore } = require('../annual-leave-store');
const { compare } = require('../annual-leave-calculator');
const { attachAnnualLeaveRoutes, ANNUAL_LEAVE_PERMISSIONS: P } = require('../annual-leave-routes');
const audit = (entry) => ({ actor_id: 'qa-admin', actor_role: 'system_admin', ...entry });
const ctx = { actorId: 'qa-admin', sessionKey: 'qa-session' };
const eq = (actual, expected) => assert.equal(compare(actual, expected), 0, `${JSON.stringify(actual)} != ${expected}`);

function isolated(t, employees = [{ id: 'E001', name: '隔離員工', hire_date: '2016-01-01' }]) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tanchin-annual-auto-'));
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
            halfYearMode: 'prorated',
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
            return store.automation.confirm({ token: p.token, confirm: true, settled: true }, audit, context);
        },
    };
}

test('110-person enrollment is preview-only before 2027, rolls back every table and preserves exact cross-year entitlements', async (t) => {
    const people = Array.from({ length: 110 }, (_, i) => ({
        id: `E${String(i + 1).padStart(3, '0')}`,
        name: `合成人員${i + 1}`,
        hire_date: '2020-01-01',
    }));
    people[0].hire_date = '2016-01-01';
    people[1].hire_date = '2026-06-01';
    people[106].hire_date = '';
    people[107].hire_date = '2026-02-30';
    people[109].termination_date = '2026-12-29';
    const f = isolated(t, people),
        input = { exclude: ['E109'] };
    f.sql
        .prepare('INSERT INTO annual_leave_employment_history VALUES (?,?,?,?)')
        .run(
            'qa-prior-segment',
            'E003',
            JSON.stringify({
                employeeId: 'E003',
                hireDate: '2017-01-01',
                leaveDate: '2018-12-31',
                rehireDate: '2020-01-01',
                serviceDate: '2017-01-01',
                settled: true,
                settlementStatus: 'closed',
                reason: '合成已封存原件',
                accounts: [],
            }),
            1
        );
    assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM employees').get().n, 110);
    assert.ok(f.sql.prepare("SELECT id FROM employees WHERE id='E109'").get());
    const before = f.snapshot(),
        p = f.preview(input);
    assert.equal(p.rows.length, 110);
    assert.equal(p.asOf, '2027-01-01');
    assert.equal(p.canConfirm, false);
    assert.equal(p.count, 106);
    assert.deepEqual(
        f.snapshot(),
        before,
        'preview must roll back audits, services, accounts, allocations and request charge state'
    );
    assert.throws(() => f.confirm(p), /只可預覽|尚未到/);
    assert.equal(f.store.automation.status().config, null);
    eq(p.rows.find((r) => r.employeeId === 'E001').grant, '136');
    eq(p.rows.find((r) => r.employeeId === 'E002').grant, '20');
    for (const id of ['E107', 'E108', 'E109', 'E110'])
        assert.equal(p.rows.find((r) => r.employeeId === id).status, 'review');

    f.setDate('2027-01-01');
    assert.throws(() => f.confirm(p), /過期|變更/);
    const live = f.preview(input);
    assert.equal(live.canConfirm, true);
    const result = f.confirm(live);
    assert.equal(result.count, 106);
    assert.equal(result.created, 106);
    assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_allocations WHERE year<=2026').get().n, 0);
    assert.equal(f.store.state(2027).employmentHistory.length, 1);
    assert.deepEqual(f.snapshot().annual_leave_employment_history, before.annual_leave_employment_history);
    eq(f.store.balances(['E001'], 2027)[0].exact.grantHours, '136');
    eq(f.store.balances(['E002'], 2027)[0].exact.grantHours, '20');
    assert.equal(f.store.state(2027).services.find((s) => s.employeeId === 'E001').serviceDate, '2016-01-01');
    assert.throws(() => f.confirm(live), /過期|變更/);
    const lots = f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_grant_lots').get().n;
    f.store.automation.tick();
    f.store.automation.tick({ daily: true });
    assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_grant_lots').get().n, lots);
    f.setDate('2027-06-01');
    f.store.automation.tick();
    eq(f.store.balances(['E002'], 2027)[0].exact.grantHours, '158/3');
    eq(f.store.balances(['E002'], 2028)[0].exact.grantHours, '70/3');
    assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_allocations WHERE year<=2026').get().n, 0);
    assert.deepEqual(f.snapshot().employees, before.employees);
    assert.deepEqual(f.snapshot().leave_requests, before.leave_requests);
    assert.deepEqual(f.snapshot().leave_entitlements, before.leave_entitlements);
    assert.deepEqual(f.snapshot().annual_leave_employment_history, before.annual_leave_employment_history);
});

test('confirmation rejects unconfirmed, stale, expired, cross-session and restarted preview tokens without writes', (t) => {
    const f = isolated(t);
    f.setDate('2027-01-01');
    const p = f.preview(),
        before = f.snapshot();
    assert.throws(
        () => f.store.automation.confirm({ token: p.token, confirm: false, settled: true }, audit, ctx),
        /確認/
    );
    assert.throws(
        () => f.store.automation.confirm({ token: p.token, confirm: true, settled: false }, audit, ctx),
        /確認/
    );
    assert.throws(() => f.confirm(p, { ...ctx, sessionKey: 'different-session' }), /過期|變更/);
    assert.deepEqual(f.snapshot(), before);
    f.advance(900001);
    assert.throws(() => f.confirm(p), /過期|變更/);
    const q = f.preview();
    f.restart();
    assert.throws(() => f.confirm(q), /過期|變更/);
    const r = f.preview();
    f.sql.prepare("UPDATE employees SET department='合成異動' WHERE id='E001'").run();
    assert.throws(() => f.confirm(r), /過期|變更/);
    assert.equal(f.store.state(2027).accounts.length, 0);
});

test('invalid enrollment dates, policy, hours and exclusion ids fail without mutating any business rows', (t) => {
    const f = isolated(t),
        before = f.snapshot();
    for (const input of [
        { year: 2029 },
        { year: 2026 },
        { year: '2027-02-30' },
        { policyId: 'missing' },
        { dayHours: '0' },
        { dayHours: '25' },
        { dayHours: 'NaN' },
        { exclude: ['missing'] },
    ]) {
        assert.throws(() => f.preview(input), undefined, JSON.stringify(input));
        assert.deepEqual(f.snapshot(), before);
    }
});

test('pending leave reserves exact hours and withdrawal refunds original allocations without duplicate grants', (t) => {
    const f = isolated(t);
    f.setDate('2027-01-01');
    f.confirm(f.preview());
    const lotCount = f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_grant_lots').get().n;
    f.db.createLeaveRequest({
        id: 'auto-pending',
        employee_id: 'E001',
        leave_type_id: 'annual',
        start_at: Date.parse('2027-01-04T09:00:00+08:00'),
        end_at: Date.parse('2027-01-04T18:00:00+08:00'),
        duration_hours: 8,
        explicit_duration_hours: 8,
        daily_hours: [{ date: '2027-01-04', hours: 8 }],
        status: 'pending_admin',
        supervisor_id: 'E001',
        reason: '合成待審',
        created_at: Date.parse('2027-01-01T12:00:00+08:00'),
        updated_at: Date.parse('2027-01-01T12:00:00+08:00'),
    });
    f.store.reconcile();
    eq(f.store.balances(['E001'], 2027)[0].exact.heldHours, '8');
    eq(f.store.balances(['E001'], 2027)[0].exact.availableHours, '128');
    f.db.withdrawLeaveRequest({ requestId: 'auto-pending', withdrawnAt: Date.parse('2027-01-01T13:00:00+08:00') });
    f.store.reconcile();
    eq(f.store.balances(['E001'], 2027)[0].exact.heldHours, '0');
    eq(f.store.balances(['E001'], 2027)[0].exact.availableHours, '136');
    f.store.automation.tick();
    assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_grant_lots').get().n, lotCount);
    assert.equal(f.db.getLeaveRequestById('auto-pending').status, 'withdrawn');
});

test('pause preserves ledger, missed-year catchup grants once, and malformed roster dates stay isolated', (t) => {
    const f = isolated(t, [
        { id: 'E001', name: '正常', hire_date: '2026-06-01' },
        { id: 'BAD', name: '錯日期', hire_date: '2026-02-30' },
    ]);
    f.setDate('2027-01-01');
    const initial = f.preview();
    assert.equal(initial.count, 1, JSON.stringify(initial.rows));
    f.confirm(initial);
    assert.equal(f.store.automation.status().rows.find((r) => r.employeeId === 'BAD').status, 'review');
    const before = f.store.state(2027).allocations;
    assert.throws(() => f.store.automation.pause({ confirm: true, revision: 'stale' }, audit), /重新整理/);
    f.store.automation.pause({ confirm: true, revision: f.store.revision() }, audit);
    f.setDate('2028-01-01');
    assert.equal(f.store.automation.tick(), null);
    assert.deepEqual(f.store.state(2027).allocations, before);
    const resumed = f.preview();
    f.confirm(resumed);
    eq(f.store.balances(['E001'], 2027)[0].exact.grantHours, '158/3');
    eq(f.store.balances(['E001'], 2028)[0].exact.grantHours, '70/3');
    const count = f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_grant_lots').get().n;
    f.store.automation.tick();
    assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_grant_lots').get().n, count);
    assert.equal(
        f.store.state(2027).services.some((s) => s.employeeId === 'BAD'),
        false
    );
});

test('already granted manual preview remains compatible and automation does not duplicate same-version sources', (t) => {
    const f = isolated(t);
    f.setDate('2027-01-01');
    f.store.saveService(
        {
            revision: f.store.revision(),
            employeeId: 'E001',
            serviceDate: '2016-01-01',
            cutoverDate: '2027-01-01',
            dayHours: '8',
            employmentType: 'full_time',
            entitlementFactor: '1',
            excludedPeriods: [],
            openingHours: '0',
            verified: true,
            takeoverConfirmed: true,
            confirm: true,
            reason: '合成已核對',
        },
        audit
    );
    const preview = f.store.grantPreview(
        {
            revision: f.store.revision(),
            policyId: f.policy.id,
            employeeIds: ['E001'],
            year: 2027,
            asOf: '2027-01-01',
            reason: '合成手動給假',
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
            reason: '合成手動給假',
            idempotencyKey: 'manual-before-auto',
        },
        audit,
        ctx
    );
    const before = f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_grant_lots').get().n;
    f.confirm(f.preview());
    eq(f.store.balances(['E001'], 2027)[0].exact.grantHours, '136');
    assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_grant_lots').get().n, before);
});

test('automation HTTP routes require both real policy/grant permissions and bind preview tokens to session', async (t) => {
    const f = isolated(t);
    f.setDate('2027-01-01');
    const sessions = new Map([
        ['policy', { role: 'admin', employeeId: 'qa', permissions: [P.policyManage] }],
        ['grant', { role: 'admin', employeeId: 'qa', permissions: [P.grant] }],
        ['both', { role: 'admin', employeeId: 'qa', permissions: [P.policyManage, P.grant] }],
        ['other', { role: 'admin', employeeId: 'qa', permissions: [P.policyManage, P.grant] }],
        ['fake', { role: 'employee', employeeId: 'qa', permissions: [P.policyManage, P.grant] }],
        [
            'simulate',
            {
                role: 'admin',
                employeeId: 'qa',
                permissions: [P.policyManage, P.grant],
                impersonation: { active: true },
            },
        ],
    ]);
    const app = express();
    app.use(express.json());
    attachAnnualLeaveRoutes(app, {
        db: { getAnnualLeave: () => f.store },
        requireSession(req, res, next) {
            const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
            const session = sessions.get(token);
            if (!session) return res.status(401).json({ success: false });
            req.browserSession = { ...session, token };
            next();
        },
        hasPermission: (s, code) => s.permissions.includes(code),
        auditEntry: (_, entry) => audit(entry),
        notify() {},
        validateBoundDevice() {},
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    });
    const call = async (route, body, token = 'both') => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/browser/annual-leave/${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(body),
        });
        return { status: response.status, data: await response.json() };
    };
    for (const token of ['policy', 'grant', 'fake', 'simulate'])
        for (const route of ['automation-preview', 'automation-confirm', 'automation-export', 'automation-pause', 'automation-schedule', 'automation-cancel'])
            assert.equal((await call(route, f.body(), token)).status, 403, `${token} ${route}`);
    for (const token of ['policy', 'grant', 'both', 'fake', 'simulate']) {
        assert.equal(
            (await call('rehire', {}, token)).status,
            403,
            'rehire rejects missing personnel or grant rights and simulated identity'
        );
    }
    const p = await call('automation-preview', f.body());
    assert.equal(p.status, 200);
    const exported = await fetch(
        `http://127.0.0.1:${server.address().port}/api/browser/annual-leave/automation-export`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer both' },
            body: JSON.stringify({ previewToken: p.data.preview.token }),
        }
    );
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-type'), /spreadsheetml/);
    const book = require('xlsx').read(Buffer.from(await exported.arrayBuffer()), { type: 'buffer' });
    assert.equal(book.SheetNames[0], '自動特休試算');
    assert.equal(require('xlsx').utils.sheet_to_json(book.Sheets[book.SheetNames[0]])[0]['工號'], 'E001');
    const input = { previewToken: p.data.preview.token, confirm: true, settled: true };
    assert.equal((await call('automation-confirm', input, 'other')).status, 409);
    const confirmed = await call('automation-confirm', input);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
    assert.equal((await call('automation-confirm', input)).status, 409);
});

test('anniversary availability excludes expired but unsettled half-year, without losing its closing basis', (t) => {
    const f = isolated(t, [{ id: 'E001', name: '週年制新進', hire_date: '2027-06-01' }]);
    const p = f.store.savePolicy(
        {
            revision: f.store.revision(),
            name: '週年制',
            period: 'anniversary',
            leaveTypeId: 'annual',
            halfYearMode: 'prorated',
            prorationBasis: 'calendar_month',
            rounding: 'raw',
            effectiveFrom: '2027-01-02',
            agreementReference: '測試',
            reason: '測試',
            confirmAnnualLeave: true,
            confirm: true,
        },
        audit
    ).policy;
    const person = {
        employeeId: 'E001',
        cutoverDate: '2027-06-01',
        serviceDate: '2027-06-01',
        dayHours: '8',
        employmentType: 'full_time',
        entitlementFactor: '1',
        excludedPeriods: [],
        verified: true,
        openingHours: '0',
        openingExpires: '2027-12-31',
        takeoverConfirmed: true,
        confirm: true,
        reason: '測試',
    };
    f.setDate('2027-12-31');
    f.store.saveService({ ...person, revision: f.store.revision() }, audit);
    function grant(asOf) {
        const plan = f.store.grantPreview(
            {
                revision: f.store.revision(),
                employeeIds: ['E001'],
                policyId: p.id,
                year: Number(asOf.slice(0, 4)),
                asOf,
                reason: '測試',
            },
            ctx
        );
        assert.equal(plan.blocked, false, JSON.stringify(plan.rows[0].warnings));
        f.store.grantConfirm(
            {
                previewId: plan.previewId,
                digest: plan.digest,
                revision: plan.revision,
                idempotencyKey: require('node:crypto').randomUUID(),
                confirm: true,
                reason: '測試',
            },
            audit,
            ctx
        );
    }
    grant('2027-12-31');
    eq(f.store.balances(['E001'], 2027)[0].exact.usableHours, '24');
    f.setDate('2028-06-01');
    grant('2028-06-01');
    const previous = f.store.balances(['E001'], 2027)[0],
        current = f.store.balances(['E001'], 2028)[0];
    eq(current.exact.usableHours, '56');
    eq(current.exact.usableDays, '7');
    eq(current.exact.expiredHours, '24');
    eq(current.exact.availableHours, '80');
    assert.equal(
        f.store.employeeView(['E001'], 2028).employees[0].allocations.find((a) => a.year === 2027).expired,
        true
    );
    eq(previous.exact.availableHours, '24');
    eq(previous.exact.usableHours, '24');
    assert.equal(previous.usableAsOf, '2027-12-31');
    assert.equal(f.store.state(2028).allocations.find((a) => a.year === 2027).expired, true);
});

test('prior-year pending cases stay separate; approval, hires and next milestones do not backfill the previous year', (t) => {
    const f = isolated(t, [
        { id: 'E001', name: '普通員工', hire_date: '2016-01-01' },
        { id: 'E002', name: '待結清', hire_date: '2026-06-01' },
        { id: 'E003', name: '留停另核', hire_date: '2026-06-01' },
        { id: 'E004', name: '空白', hire_date: '2023-04-01' },
    ]);
    f.db.createLeaveRequest({
        id: 'before',
        employee_id: 'E002',
        leave_type_id: 'annual',
        status: 'pending_admin',
        start_at: Date.parse('2026-12-28T09:00:00+08:00'),
        end_at: Date.parse('2026-12-28T13:00:00+08:00'),
        duration_hours: 4,
        explicit_duration_hours: 4,
        daily_hours: [{ date: '2026-12-28', hours: 4 }],
        supervisor_id: 'E001',
        reason: '驗證前期',
        created_at: 1,
        updated_at: 1,
    });
    f.setDate('2027-01-01');
    const first = f.preview({ exclude: ['E003'] });
    assert.equal(first.count, 1);
    assert.match(first.rows.find((r) => r.employeeId === 'E002').warning, /待審/);
    f.confirm(first);
    f.sql
        .prepare('INSERT INTO employees (id,name,hire_date,department,card) VALUES (?,?,?,?,?)')
        .run('NEW', '合成新人', '2027-01-02', '隔離', 'qa-card-new');
    f.setDate('2027-01-02');
    f.store.automation.tick();
    assert.equal(f.store.state(2027).services.find((r) => r.employeeId === 'NEW').cutoverDate, '2027-01-02');
    f.setDate('2027-07-01');
    f.store.automation.tick();
    eq(f.store.balances(['NEW'], 2027)[0].exact.grantHours, '0');
    f.setDate('2027-07-02');
    f.store.automation.tick({ daily: true });
    assert.equal(f.store.state(2027).lots.filter((l) => l.employeeId === 'NEW' && l.eventKey === 'm6').length, 1);
    assert.equal(f.store.automation.tick({ daily: true }), null);
    assert.equal(f.store.balances(['E002', 'E003', 'E004'], 2027).length, 0);
    assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM annual_leave_allocations WHERE year<2027').get().n, 0);
    assert.equal(f.db.getLeaveRequestById('before').status, 'pending_admin');
});

test('automatic start preserves the confirmed special half-year mode and never reopens a closed half-year', (t) => {
    const f = isolated(t, [
        { id: 'E001', name: '前期滿半年', hire_date: '2026-06-01' },
        { id: 'E002', name: '元旦滿半年', hire_date: '2026-07-01' },
    ]);
    f.store.reviseUnusedPolicy(
        {
            ...f.policy,
            policyId: f.policy.id,
            revision: f.store.revision(),
            halfYearMode: 'full_at_acquisition_year_end',
            reason: '獨立半年假',
            confirmAnnualLeave: true,
            confirmUnusedRevision: true,
            confirm: true,
        },
        audit
    );
    f.setDate('2027-01-01');
    f.confirm(f.preview());
    eq(f.store.balances(['E001'], 2027)[0].exact.grantHours, '0');
    eq(f.store.balances(['E002'], 2027)[0].exact.grantHours, '24');
    assert.equal(f.store.state(2027).lots.length, 1);
    f.setDate('2027-06-01');
    f.store.automation.tick();
    eq(f.store.balances(['E001'], 2027)[0].exact.grantHours, '98/3');
    eq(f.store.balances(['E001'], 2028)[0].exact.grantHours, '70/3');
});

function january(t, employees) {
    const f = isolated(t, employees);
    const revise = () =>
        f.store.reviseUnusedPolicy(
            {
                ...f.policy,
                policyId: f.policy.id,
                revision: f.store.revision(),
                yearGrantMode: 'january_advance',
                halfYearMode: 'full_at_acquisition_year_end',
                confirm: true,
                confirmUnusedRevision: true,
                confirmAnnualLeave: true,
            },
            audit
        );
    revise();
    const preview = (extra = {}) => f.preview({ priorCashout: true, ...extra });
    const accept = (p) => ({ token: p.token, priorCashout: true, confirm: true });
    const reserve = (p = preview()) => f.store.automation.schedule(accept(p), audit, ctx);
    const cancel = (revision = f.store.revision()) => f.store.automation.cancel({ confirm: true, revision }, audit);
    const daily = () => f.store.automation.tick({ daily: true });
    const log = () =>
        f.sql
            .prepare('SELECT data_json FROM qa_auto_audit ORDER BY rowid')
            .all()
            .map((r) => JSON.parse(r.data_json));
    return { f, revise, preview, reserve, accept, cancel, daily, log };
}

test('manual default, opt-in only after a current preview, cancellation and fresh consent are durable', (t) => {
    const { f, preview, reserve, accept, cancel, daily, log } = january(t);
    const initial = f.snapshot(),
        p = preview(),
        api = f.store.automation;
    assert.equal(p.canSchedule, true);
    assert.equal(p.canConfirm, false);
    assert.equal(api.status().config, null);
    assert.equal(daily(), null);
    assert.throws(() => api.confirm(accept(p), audit, ctx), /尚未/);
    assert.throws(() => api.schedule({ ...accept(p), confirm: false }, audit, ctx), /確認/);
    assert.throws(
        () => api.schedule({ ...accept(p), priorCashout: false, settled: true, priorFullSettled: true }, audit, ctx),
        /折現/
    );
    assert.throws(() => api.schedule(accept(p), audit, { ...ctx, sessionKey: 'other' }), /過期/);
    assert.throws(() => reserve(f.preview()), /僅可/);
    assert.throws(() => reserve(preview({ exclude: ['E001'] })), /沒有/);
    assert.deepEqual(f.snapshot(), initial);
    f.advance(900001);
    assert.throws(() => reserve(p), /過期/);
    const next = preview(),
        replay = preview();
    assert.equal(reserve(next).start, '2027-01-01');
    assert.throws(() => reserve(next), /過期/);
    assert.throws(() => preview(), /已有預約/);
    assert.throws(() => cancel('stale'), /重新整理/);
    assert.throws(() => api.cancel({ revision: f.store.revision(), confirm: false }, audit), /重新整理/);
    assert.equal(api.status().config.enabled, false);
    assert.equal(api.status().config.scheduled, true);
    assert.equal(api.status().config.lastRun, '');
    assert.equal(api.tick(), null);
    const after = f.snapshot();
    for (const table in initial)
        if (!['annual_leave_automation', 'qa_auto_audit'].includes(table))
            assert.deepEqual(after[table], initial[table], table);
    cancel();
    assert.throws(() => reserve(replay), /過期/);
    assert.equal(f.restart().automation.status().config, null);
    assert.throws(() => cancel(), /重新整理/);
    assert.deepEqual(
        log()
            .slice(-2)
            .map((r) => r.action),
        ['annual_leave_auto_schedule', 'annual_leave_auto_cancel']
    );
    f.setDate('2027-01-01');
    assert.equal(daily(), null);
    const sameDay = preview();
    assert.equal(sameDay.canSchedule, false);
    assert.equal(sameDay.canConfirm, true);
    assert.throws(() => reserve(sameDay), /僅可/);
    assert.equal(f.snapshot().annual_leave_accounts.length, 0);
    f.store.automation.confirm(accept(sameDay), audit, ctx);
    assert.equal(f.snapshot().annual_leave_grant_lots.length, 1);
    assert.equal(log().at(-1).after_data.settled, undefined);
    assert.equal(f.store.automation.status().config.priorFullSettled, undefined);
});

test('Taipei midnight rechecks the roster, exclusion and fresh daily charges, even after restart', (t) => {
    const { f, preview, reserve, cancel, daily, log } = january(
        t,
        Array.from({ length: 5 }, (_, i) => ({
            id: 'E' + i,
            name: '合成' + i,
            hire_date: '2025-02-20',
        }))
    );
    const p = preview({ exclude: ['E4'] });
    assert.equal(p.count, 4);
    assert.equal(p.rows[0].available, 80);
    reserve(p);
    f.sql.exec(
        "UPDATE employees SET hire_date='2024-02-20' WHERE id='E1'; UPDATE employees SET termination_date='2026-12-31' WHERE id='E2'"
    );
    const request = (id, dates, status) =>
        f.db.createLeaveRequest({
            id,
            employee_id: 'E0',
            leave_type_id: 'annual',
            start_at: Date.parse(dates[0] + 'T09:00:00+08:00'),
            end_at: Date.parse(dates.at(-1) + 'T12:00:00+08:00'),
            duration_hours: dates.length * 3,
            explicit_duration_hours: dates.length * 3,
            daily_hours: dates.map((date) => ({ date, hours: 3 })),
            status,
            supervisor_id: 'E3',
            approval_mode: 'admin_paper_approved',
            reason: '合成',
            created_at: Date.now(),
            updated_at: Date.now(),
        });
    request('mixed', ['2026-12-31', '2027-01-04'], 'pending_admin');
    request('future', ['2027-01-05'], 'approved');
    const before = f.snapshot();
    const st = f.restart().automation;
    assert.match(st.status().priorReminders[0].warning, /2026 年 3 小時/);
    f.setDate('2026-12-31');
    f.advance(12 * 3600000 - 1);
    assert.equal(st.tick(), null);
    assert.equal(daily(), null);
    assert.deepEqual(before, f.snapshot());
    f.advance(1);
    assert.throws(() => cancel(), /已到/);
    const activation = daily();
    assert.equal(activation.count, 2, JSON.stringify(activation.rows));
    assert.equal(activation.addedLots, 2);
    assert.match(activation.rows[1].warning, /任職段/);
    assert.match(activation.rows[2].warning, /離職/);
    assert.match(activation.rows[4].warning, /指定/);
    const state = st.status();
    assert.equal(state.config.enabled, true);
    assert.equal(state.config.scheduled, false);
    assert.equal(state.config.activatedOn, '2027-01-01');
    assert.equal(state.config.lastRun, '2027-01-01');
    assert.equal(state.config.scheduledBy, ctx.actorId);
    assert.equal(state.priorReminders.length, 1);
    assert.deepEqual(f.snapshot().leave_requests, before.leave_requests);
    const balance = () => f.store.balances(['E0'], 2027)[0];
    assert.equal(balance().heldHours, 3);
    assert.equal(balance().usedHours, 3);
    assert.equal(balance().usableHours, 74);
    assert.equal(daily(), null);
    assert.equal(f.restart().automation.tick().addedLots, 0);
    f.sql.exec("UPDATE leave_requests SET status='approved' WHERE id='mixed'");
    assert.deepEqual(f.store.automation.status().priorReminders, []);
    assert.equal(balance().heldHours, 0);
    assert.equal(balance().usedHours, 6);
    assert.equal(balance().usableHours, 74);
    f.setDate('2027-02-20');
    assert.equal(daily().addedLots, 0);
    assert.equal(f.snapshot().annual_leave_grant_lots.length, 2);
    assert.equal(f.snapshot().annual_leave_batches.length, 1);
    assert.equal(log().filter((r) => r.action === 'annual_leave_auto_start').length, 1);
    assert.equal(log().find((r) => r.action === 'annual_leave_auto_start').actor_id, 'annual-scheduler');
});

test('missed activation catches up on restart, commits atomically, retries once without issuing duplicates', (t) => {
    const { f, reserve, daily, log } = january(t, [{ id: 'E001', name: '合成到期', hire_date: '2026-07-09' }]);
    reserve();
    f.setDate('2027-07-10');
    f.restart();
    f.sql.exec(
        "CREATE TRIGGER deny_activation BEFORE INSERT ON qa_auto_audit WHEN json_extract(NEW.data_json,'$.action')='annual_leave_auto_start' BEGIN SELECT RAISE(ABORT,'qa rollback'); END"
    );
    const before = f.snapshot();
    assert.match(daily().error, /未完成/);
    assert.deepEqual(f.snapshot(), before);
    f.sql.exec('DROP TRIGGER deny_activation');
    assert.equal(f.restart().automation.tick().addedLots, 2);
    assert.equal(f.store.automation.status().config.activatedOn, '2027-07-10');
    assert.equal(f.store.balances(['E001'], 2027)[0].grantHours, 80);
    assert.equal(daily(), null);
    assert.equal(f.restart().automation.tick().addedLots, 0);
    assert.equal(log().filter((x) => x.action === 'annual_leave_auto_start').length, 1);
    assert.equal(f.snapshot().annual_leave_batches.length, 1);
});

test('a revised policy or disabled leave type never silently changes a scheduled authorization', (t) => {
    const { f, revise, reserve, daily, cancel } = january(t);
    reserve();
    f.sql.exec("UPDATE leave_types SET enabled=0 WHERE id='annual'");
    assert.match(f.store.automation.status().config.scheduleIssue, /制度或假別/);
    f.sql.exec("UPDATE leave_types SET enabled=1 WHERE id='annual'");
    revise();
    f.setDate('2027-01-01');
    const before = f.snapshot();
    assert.match(daily().error, /制度或假別/);
    assert.deepEqual(f.snapshot(), before);
    assert.equal(f.store.automation.status().config.enabled, false);
    assert.equal(f.store.automation.status().config.scheduled, true);
    cancel();
    assert.equal(daily(), null);
    assert.equal(f.store.automation.status().config, null);
});
