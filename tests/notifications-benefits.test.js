'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const benefits = require('../notifications-benefits');
function fixture() {
    const sql = new Database(':memory:'), emitted = [];
    const ctx = { sql, now: Date.parse('2026-10-15T08:00:00+08:00'), userId: 'E1', db: {}, can: () => false, emit: item => emitted.push(item) };
    return { ctx, emitted, close: () => sql.close() };
}
function realMeals(f) {
    f.ctx.sql.exec("CREATE TABLE employees(id TEXT,name TEXT,department TEXT); CREATE TABLE leave_requests(id TEXT,employee_id TEXT,status TEXT,start_at INTEGER,end_at INTEGER); INSERT INTO employees VALUES('E1','One','Test'),('E2','Two','Test')");
    let auditId = 0;
    const store = require('../meal-management').createMealStore(f.ctx.sql, record => benefits.onAudit(f.ctx, { ...record, id: ++auditId }));
    f.ctx.db.getMeals = () => store;
    const context = { manager: true, actorId: 'ADMIN', audit: entry => ({ ...entry, actor_id: 'ADMIN' }) };
    const schedule = (date, weekdays) => store.saveSchedule({ effectiveDate: date, weekdays, cutoff: '09:00', leaveStart: '08:00', leaveEnd: '17:00', reason: 'fixture' }, context, f.ctx.now);
    const join = (id, date) => store.saveMember({ employeeId: id, effectiveDate: date, participating: true, reason: 'fixture' }, context, f.ctx.now);
    const choice = (id, date, eating, reason = 'fixture') => store.saveChoice({ employeeId: id, date, eating, reason, version: store.dayState(date, f.ctx.now).version }, context, f.ctx.now);
    return { store, context, schedule, join, choice };
}
test('salary outcomes notify only the affected employee without amount or reason', () => {
    const f = fixture(); try {
        for (const suffix of ['approved', 'rejected', 'cancelled', 'withdrawn', 'paper_approved', 'paper_corrected']) benefits.onAudit(f.ctx, { action: `salary_advance_${suffix}`, target_id: 'S1', after_data: JSON.stringify({ employeeId: 'E2', applicationMonth: '2026-10', requestedAmount: 99999, note: 'private reason' }) });
        assert.equal(f.emitted.length, 6);
        assert.ok(f.emitted.every(item => item.recipient === 'E2' && item.target.scope === 'mine'));
        assert.doesNotMatch(JSON.stringify(f.emitted), /99999|private reason/);
        assert.equal(benefits.visible(f.ctx, f.emitted[0]), false);
        f.ctx.userId = 'E2'; assert.equal(benefits.visible(f.ctx, f.emitted[0]), true);
    } finally { f.close(); }
});
test('salary pending tasks follow live permission and live status', () => {
    const f = fixture(); try {
        f.ctx.sql.exec("CREATE TABLE salary_advance_requests(id TEXT,status TEXT,application_month TEXT,created_at INTEGER); INSERT INTO salary_advance_requests VALUES('S1','pending_admin','2026-10',1)");
        assert.deepEqual(benefits.tasks(f.ctx), []);
        f.ctx.can = p => p === 'admin.salary_advances.review';
        assert.equal(benefits.tasks(f.ctx).length, 1);
        f.ctx.sql.exec("UPDATE salary_advance_requests SET status='withdrawn'");
        assert.deepEqual(benefits.tasks(f.ctx), []);
    } finally { f.close(); }
});
test('meal proxy results and cancelled leave do not silently restore meals', () => {
    const f = fixture(); try {
        f.ctx.sql.exec("CREATE TABLE leave_requests(id TEXT,employee_id TEXT,status TEXT); CREATE TABLE meal_choices(employee_id TEXT,date TEXT,eating INTEGER,reason TEXT); INSERT INTO leave_requests VALUES('L1','E1','rejected'); INSERT INTO meal_choices VALUES('E1','2026-10-16',0,'請假申請 L1：申請人勾選當日不用餐'),('E1','2026-10-17',0,'員工自行取消')");
        benefits.onAudit(f.ctx, { id: 8, target_type: 'leave_request', target_id: 'L1' });
        assert.equal(f.emitted.length, 1); assert.match(f.emitted[0].title, /仍已取消/); assert.match(f.emitted[0].body, /洽團膳管理者/);
        assert.equal(f.ctx.sql.prepare('SELECT SUM(eating) n FROM meal_choices').get().n, 0);
        benefits.onAudit(f.ctx, { action: 'meal_choice', actor_id: 'MANAGER', before_data: { eating: true }, after_data: { employee_id: 'E1', date: '2026-10-16', eating: false } });
        assert.equal(f.emitted.length, 2);
    } finally { f.close(); }
});
test('scheduled reminders are scoped to current user, dated, and explicitly deduplicated', () => {
    const f = fixture(); try {
        f.ctx.sql.exec("CREATE TABLE annual_leave_accounts(employee_id TEXT,active INTEGER); INSERT INTO annual_leave_accounts VALUES('E1',1)");
        f.ctx.sql.exec("CREATE TABLE leave_requests(id TEXT,employee_id TEXT,status TEXT,start_at INTEGER,end_at INTEGER); CREATE TABLE meal_schedules(effective_date TEXT,data_json TEXT); CREATE TABLE meal_memberships(employee_id TEXT,effective_date TEXT,participating INTEGER); INSERT INTO meal_memberships VALUES('E1','2026-10-01',1)");
        f.ctx.sql.prepare('INSERT INTO meal_schedules VALUES (?,?)').run('2026-10-01', JSON.stringify({ weekdays: [5], cutoff: '09:00', leaveStart: '08:00', leaveEnd: '17:00' }));
        f.ctx.sql.prepare('INSERT INTO leave_requests VALUES(?,?,?,?,?)').run('L1', 'E1', 'approved', Date.parse('2026-10-16T08:00:00+08:00'), Date.parse('2026-10-16T17:00:00+08:00'));
        f.ctx.db.getMeals = () => { throw Error('scheduled reminders must not load all employees'); };
        f.ctx.db.getAnnualLeave = () => ({ employeeView: ids => { assert.deepEqual(ids, ['E1']); return { employees: [{ allocations: [{ id: 'A1', employeeId: 'E1', availableHours: 1, periodEndExclusive: '2026-10-30' }] }] }; } });
        benefits.scheduled(f.ctx); assert.equal(f.emitted.length, 2);
        assert.ok(f.emitted.every(item => item.key && item.recipient === 'E1'));
    } finally { f.close(); }
});
test('annual batch rows notify each employee once and previews produce no notifications', () => {
    const f = fixture(); try {
        benefits.onAudit(f.ctx, { action: 'annual_leave_grant', target_id: 'B1', after_data: { rows: [{ employeeId: 'E1' }, { employeeId: 'E1' }, { employeeId: 'E2' }] } });
        assert.equal(f.emitted.length, 2);
        benefits.onAudit(f.ctx, { action: 'annual_leave_grant_preview', after_data: { rows: [{ employeeId: 'E1' }] } });
        assert.equal(f.emitted.length, 2);
    } finally { f.close(); }
});
test('meal stop supply targets participants and difference tasks require both permissions', () => {
    const f = fixture(); try {
        f.ctx.sql.exec("CREATE TABLE meal_orders(date TEXT); INSERT INTO meal_orders VALUES('2026-10-16')");
        f.ctx.db.getMeals = () => ({ dayState: () => ({ date: '2026-10-16', revision: 1, changes: [{}], rows: [{ employee_id: 'E1', eligible: true }, { employee_id: 'E2', eligible: false }] }), calendar: () => { throw Error('tasks must not scan whole meal month'); } });
        benefits.onAudit(f.ctx, { action: 'meal_day', before_data: { serving: true }, after_data: { serving: false, date: '2026-10-16' } });
        assert.equal(f.emitted.length, 1); assert.equal(f.emitted[0].recipient, 'E1');
        f.ctx.can = p => p === 'admin.meals.view'; assert.equal(benefits.tasks(f.ctx).length, 0);
        f.ctx.can = p => p.startsWith('admin.meals.'); assert.equal(benefits.tasks(f.ctx).length, 1);
        assert.equal(benefits.visible(f.ctx, benefits.tasks(f.ctx)[0]), true);
    } finally { f.close(); }
});
test('unresolved real meal orders remain tasks at 0, 31, 32 and 71 days until resubmission', () => {
    const f = fixture(); try {
        const date = '2026-10-19', start = Date.parse(`${date}T08:00:00+08:00`);
        f.ctx.now = start;
        const m = realMeals(f); m.schedule(date, [1]); m.join('E1', date);
        m.choice('E1', date, false); m.choice('E1', date, true);
        m.store.closeOrder({ date, version: m.store.dayState(date, start).version, reason: 'initial submission' }, m.context, start);
        m.choice('E1', date, false);
        const notifications = require('../notifications').createNotificationStore(f.ctx.sql, f.ctx.db);
        const can = p => ['admin.meals.view', 'admin.meals.close'].includes(p);
        const options = () => ({ userId: 'ADMIN', role: 'admin', now: f.ctx.now, can });
        const query = { tab: 'tasks', category: 'meals' };
        const originalDayState = m.store.dayState;
        let calls = [];
        m.store.dayState = (...args) => { calls.push(args[0]); return originalDayState(...args); };
        for (const days of [0, 31, 32, 71]) {
            f.ctx.now = start + days * 86400000;
            const day = originalDayState(date, f.ctx.now);
            assert.equal(day.revision, 1); assert.equal(day.changes.length, 1);
            calls = [];
            const listed = notifications.list(options(), query);
            assert.equal(listed.taskCount, 1, `${days} days: live difference remains a task`);
            assert.deepEqual(listed.taskKeys, [`meals:difference:${date}`]);
            assert.equal(listed.items[0].target.date, date);
            assert.deepEqual(calls, [date]);
            for (const permissions of [[], ['admin.meals.view'], ['admin.meals.close']]) {
                calls = [];
                assert.equal(notifications.list({ ...options(), can: p => permissions.includes(p) }, query).taskCount, 0);
                assert.deepEqual(calls, [], 'unauthorized reads do not compute meal state');
            }
            assert.equal(notifications.list({ ...options(), session: { impersonation: { active: true } } }, query).taskCount, 0);
        }
        m.store.closeOrder({ date, version: originalDayState(date, f.ctx.now).version, reason: 'resubmit difference' }, m.context, f.ctx.now);
        assert.equal(originalDayState(date, f.ctx.now).revision, 2);
        assert.deepEqual(originalDayState(date, f.ctx.now).changes, []);
        calls = [];
        assert.equal(notifications.list(options(), query).taskCount, 0);
        assert.deepEqual(calls, [date], 'multiple revisions only compute the date once');
        assert.throws(() => notifications.task(options(), `meals:difference:${date}`), { statusCode: 404 });
        m.choice('E1', date, true);
        assert.equal(notifications.list(options(), query).taskCount, 1, 'a new historical difference reappears after resubmission');
    } finally { f.close(); }
});

test('annual review and unpaid settlement tasks retain separate action permissions', () => {
    const f = fixture(); try {
        f.ctx.sql.exec("CREATE TABLE employee_service_periods(employee_id TEXT,data_json TEXT); CREATE TABLE annual_leave_year_closures(id TEXT,data_json TEXT)");
        f.ctx.sql.prepare('INSERT INTO employee_service_periods VALUES (?,?)').run('E1', JSON.stringify({ employeeId: 'E1', reviewRequired: true }));
        f.ctx.sql.prepare('INSERT INTO annual_leave_year_closures VALUES (?,?)').run('C1', JSON.stringify({ status: 'wage_pending', calculatedAt: 1 }));
        f.ctx.db.getAnnualLeave = () => ({ state: () => ({ services: [{ employeeId: 'E1', reviewRequired: true }], closures: [{ id: 'C1', status: 'wage_pending', calculatedAt: 1 }] }) });
        f.ctx.can = p => p === 'admin.leave.entitlements.policy.manage';
        assert.equal(benefits.tasks(f.ctx).length, 1);
        f.ctx.can = p => p === 'admin.leave.entitlements.close';
        const tasks = benefits.tasks(f.ctx); assert.equal(tasks.length, 1); assert.match(tasks[0].title, /工資/);
        assert.equal(benefits.visible(f.ctx, tasks[0]), true);
        f.ctx.can = () => false; assert.equal(benefits.visible(f.ctx, tasks[0]), false);
    } finally { f.close(); }
});
test('real salary store audit emits adjusted approval and paper correction outcomes', () => {
    const f = fixture(); try {
        f.ctx.sql.exec("CREATE TABLE employees(id TEXT,name TEXT,department TEXT,termination_date TEXT); INSERT INTO employees VALUES('E1','Fixture','Test',NULL)");
        let auditId = 0;
        const store = require('../salary-advances').createSalaryAdvanceStore(f.ctx.sql, record => benefits.onAudit(f.ctx, { ...record, id: ++auditId }), { now: () => f.ctx.now });
        const audit = entry => ({ ...entry, actor_id: 'MANAGER' });
        store.saveSettings({ ...store.settings(), enabled: true, startDay: 1, endDay: 31, maxAmount: 10000, maxActivePerMonth: 3, deductionMonthOffset: 1, reason: 'private policy' }, audit);
        const submitted = store.submit('E1', { applicationMonth: '2026-10', requestedAmount: 5000, note: 'private note', idempotencyKey: 'fixture-one' }, audit);
        store.review({ requestId: submitted.request.requestId, revision: 1, decision: 'approved', approvedAmount: 4000, reason: 'private reason' }, audit, 'MANAGER');
        assert.equal(f.emitted.length, 1); assert.match(f.emitted[0].title, /金額有調整/); assert.match(f.emitted[0].title, /不表示已發放/);
        assert.doesNotMatch(JSON.stringify(f.emitted), /4000|5000|private/);
        const paper = store.paperApproved({ confirm: true, employeeId: 'E1', applicationMonth: '2026-10', requestedAmount: 1000, note: '', idempotencyKey: 'fixture-paper' }, audit, 'MANAGER');
        store.correctPaperApproved({ confirm: true, requestId: paper.request.requestId, revision: 1, requestedAmount: 900, note: 'corrected' }, audit, 'MANAGER');
        assert.equal(f.emitted.length, 3); assert.match(f.emitted[2].title, /修正/);
        store.cancel({ requestId: paper.request.requestId, revision: 2, reason: 'private cancellation' }, entry => ({ ...entry, actor_id: 'SECOND' }), 'SECOND');
        assert.equal(f.emitted.length, 5); assert.equal(f.emitted[4].recipient, 'MANAGER'); assert.equal(f.emitted[4].target.watcher, true);
        benefits.onAudit(f.ctx, { action: 'unrelated', after_data: 'not JSON' });
        assert.equal(f.emitted.length, 5);
    } finally { f.close(); }
});
test('real meal store writes trigger participant and delegated choice outcomes', () => {
    const f = fixture(); try {
        f.ctx.sql.exec("CREATE TABLE employees(id TEXT,name TEXT,department TEXT); CREATE TABLE leave_requests(id TEXT,employee_id TEXT,status TEXT,start_at INTEGER,end_at INTEGER); INSERT INTO employees VALUES('E1','Fixture','Test')");
        const store = require('../meal-management').createMealStore(f.ctx.sql, record => benefits.onAudit(f.ctx, record));
        f.ctx.db.getMeals = () => store;
        const context = { manager: true, actorId: 'ADMIN', audit: entry => ({ ...entry, actor_id: 'ADMIN' }) };
        store.saveSchedule({ effectiveDate: '2026-10-15', weekdays: [0,1,2,3,4,5,6], cutoff: '09:00', leaveStart: '08:00', leaveEnd: '17:00', reason: 'fixture' }, context, f.ctx.now);
        store.saveMember({ employeeId: 'E1', effectiveDate: '2026-10-15', participating: true, reason: 'fixture' }, context, f.ctx.now);
        store.saveChoice({ employeeId: 'E1', date: '2026-10-16', eating: false, reason: 'private reason', version: store.dayState('2026-10-16', f.ctx.now).version }, context, f.ctx.now);
        store.saveDay({ date: '2026-10-16', serving: false, cutoff: '09:00', reason: 'fixture' }, context, f.ctx.now);
        assert.deepEqual(f.emitted.map(item => item.title), ['團膳參加資格已更新', '午餐代登結果已更新']);
        assert.doesNotMatch(JSON.stringify(f.emitted), /private reason/);
    } finally { f.close(); }
});
test('real entitlement and annual grant audits retain employee routing and exact expiry balances', () => {
    const f = fixture(); try {
        f.ctx.sql.exec("CREATE TABLE employees(id TEXT,name TEXT,department TEXT,hire_date TEXT,termination_date TEXT); CREATE TABLE settings(key TEXT,value TEXT); CREATE TABLE leave_types(id TEXT,name TEXT,unit TEXT,enabled INTEGER,deducts_balance INTEGER,display_order INTEGER); CREATE TABLE leave_requests(id TEXT,employee_id TEXT,leave_type_id TEXT,start_at INTEGER,end_at INTEGER,duration_hours REAL,status TEXT,created_at INTEGER,updated_at INTEGER); INSERT INTO employees VALUES('E1','Fixture','Test','2024-07-01',NULL); INSERT INTO leave_types VALUES('annual','特休','hour',1,1,1)");
        const audit = entry => ({ ...entry, actor_id: 'ADMIN' });
        const entitlements = require('../leave-entitlements').createLeaveEntitlementStore(f.ctx.sql, record => benefits.onAudit(f.ctx, record));
        const body = { revision: entitlements.revision(), rows: [{ employeeId: 'E1', leaveTypeId: 'annual', year: 2025, grantHours: 8, reason: 'fixture' }] };
        const preview = entitlements.preview(body);
        entitlements.save({ ...body, digest: preview.digest, confirm: true }, audit);
        assert.equal(f.emitted.length, 1); assert.equal(f.emitted[0].recipient, 'E1');
        // Remove the synthetic legacy grant before adopting the precise ledger.
        f.ctx.sql.exec('DELETE FROM leave_entitlements');
        const annual = require('../annual-leave-store').createAnnualLeaveStore(f.ctx.sql, record => benefits.onAudit(f.ctx, record), { now: () => f.ctx.now });
        const policy = annual.savePolicy({ revision: annual.revision(), name: 'Fixture policy', leaveTypeId: 'annual', period: 'calendar_year', prorationBasis: 'calendar_month', rounding: 'raw', effectiveFrom: '2025-01-01', agreementReference: 'fixture', confirmAnnualLeave: true, reason: 'fixture', confirm: true }, audit).policy;
        annual.saveService({ revision: annual.revision(), employeeId: 'E1', serviceDate: '2024-07-01', excludedPeriods: [], dayHours: '8', employmentType: 'full_time', entitlementFactor: '1', edgeDateConfirmed: true, verified: true, cutoverDate: '2025-01-01', openingHours: '0', openingExpires: '2025-12-31', takeoverConfirmed: true, openingSource: 'fixture', reason: 'fixture', confirm: true }, audit);
        const context = { actorId: 'ADMIN', sessionKey: 'fixture' };
        const grant = annual.grantPreview({ revision: annual.revision(), policyId: policy.id, employeeIds: ['E1'], year: 2025, asOf: '2025-12-31', reason: 'fixture' }, context);
        annual.grantConfirm({ previewId: grant.previewId, digest: grant.digest, revision: grant.revision, confirm: true, reason: 'fixture', idempotencyKey: 'fixture-grant' }, audit, context);
        assert.equal(f.emitted.length, 2); assert.equal(f.emitted[1].title, '特休額度已入帳');
        f.ctx.now = Date.parse('2025-12-20T00:00:00+08:00'); f.ctx.db.getAnnualLeave = () => annual;
        benefits.scheduled(f.ctx);
        assert.ok(f.emitted.some(item => item.title === '特休權利期間即將到期'));
    } finally { f.close(); }
});
test('schedule removal notifies only actual default or explicit diners once', () => {
    const f = fixture(); try {
        f.ctx.db.getMeals = () => ({ dayState: date => ({ date, serving: false, rows: [{ employee_id: 'E1', eligible: true, choice: 'default' }, { employee_id: 'E2', eligible: true, choice: 'skip' }, { employee_id: 'E3', eligible: false, choice: 'eat' }] }) });
        benefits.onAudit(f.ctx, { action: 'meal_schedule', target_id: '2026-10-15', before_data: { weekdays: [5] }, after_data: { weekdays: [] } });
        assert.equal(f.emitted.length, 1); assert.equal(f.emitted[0].recipient, 'E1');
    } finally { f.close(); }
});
test('unused benefits modules do not compute annual state or meal month during task reads', () => {
    const f = fixture(); try {
        f.ctx.can = () => true;
        f.ctx.db.getAnnualLeave = () => { throw Error('unused annual module'); };
        f.ctx.db.getMeals = () => { throw Error('unused meal module'); };
        assert.deepEqual(benefits.tasks(f.ctx), []);
        benefits.scheduled({ ...f.ctx, db: { getAnnualLeave: f.ctx.db.getAnnualLeave } });
    } finally { f.close(); }
});
test('true schedule audit shapes detect new and replaced versions across month boundaries', () => {
    for (const replace of [false, true]) {
        const f = fixture(); try {
            f.ctx.now = Date.parse('2026-10-30T08:00:00+08:00');
            const m = realMeals(f); m.schedule('2026-10-30', [0]); m.join('E1', '2026-10-30'); m.join('E2', '2026-10-30');
            m.choice('E2', '2026-11-01', false);
            m.schedule('2026-11-02', [0]); // A later version bounds the changed policy.
            if (replace) m.schedule('2026-10-31', [0]);
            f.emitted.length = 0; m.schedule('2026-10-31', []);
            assert.deepEqual(f.emitted.map(item => item.recipient), ['E1']);
            assert.equal(f.emitted[0].target.date, '2026-10-31');
        } finally { f.close(); }
    }
});
test('true single-day stop supply excludes skip and does not repeat a persisted zero override', () => {
    const f = fixture(); try {
        const m = realMeals(f); m.schedule('2026-10-15', [5]); m.join('E1', '2026-10-15'); m.join('E2', '2026-10-15'); m.choice('E2', '2026-10-16', false);
        f.emitted.length = 0;
        const stop = () => m.store.saveDay({ date: '2026-10-16', serving: false, cutoff: '09:00', reason: 'fixture' }, m.context, f.ctx.now);
        stop(); assert.deepEqual(f.emitted.map(item => item.recipient), ['E1']);
        stop(); assert.equal(f.emitted.length, 1);
    } finally { f.close(); }
});
test('leave result reminds only the original cancelled date and distinguishes open, closed and restored meals', () => {
    const f = fixture(); try {
        const m = realMeals(f); m.schedule('2026-10-15', [0,1,2,3,4,5,6]); m.join('E1', '2026-10-15');
        f.ctx.sql.prepare('INSERT INTO leave_requests VALUES(?,?,?,?,?)').run('L1', 'E1', 'rejected', Date.parse('2026-10-16T08:00:00+08:00'), Date.parse('2026-10-16T17:00:00+08:00'));
        m.choice('E1', '2026-10-16', false, '請假申請 L1：申請人勾選當日不用餐');
        m.choice('E1', '2026-10-17', false, '自行取消'); f.emitted.length = 0;
        benefits.onAudit(f.ctx, { id: 99, target_type: 'leave_request', target_id: 'L1' });
        assert.equal(f.emitted.length, 1); assert.equal(f.emitted[0].target.actionable, true); assert.match(f.emitted[0].body, /重新登記/);
        f.ctx.now = Date.parse('2026-10-16T09:01:00+08:00'); f.emitted.length = 0;
        benefits.onAudit(f.ctx, { id: 100, target_type: 'leave_request', target_id: 'L1' });
        assert.equal(f.emitted.length, 1); assert.equal(f.emitted[0].target.actionable, false); assert.match(f.emitted[0].body, /洽團膳管理者/);
        m.choice('E1', '2026-10-16', true); f.emitted.length = 0;
        benefits.onAudit(f.ctx, { id: 101, target_type: 'leave_request', target_id: 'L1' });
        assert.equal(f.emitted.length, 0);
    } finally { f.close(); }
});
test('paper original operator receives later changes only with current scoped authorization', () => {
    const f = fixture(); try {
        benefits.onAudit(f.ctx, { action: 'salary_advance_paper_corrected', actor_id: 'EDITOR', target_id: 'S1', after_data: { employeeId: 'E1', registeredBy: 'ORIGINAL', applicationMonth: '2026-10' } });
        assert.equal(f.emitted.length, 2); const watcher = f.emitted[1];
        assert.equal(watcher.recipient, 'ORIGINAL'); assert.equal(watcher.target.scope, 'admin');
        f.ctx.can = p => p === 'admin.salary_advances.view'; assert.equal(benefits.visible(f.ctx, watcher), false);
        f.ctx.can = p => ['admin.salary_advances.view','admin.salary_advances.paper'].includes(p); assert.equal(benefits.visible(f.ctx, watcher), true);
        f.ctx.session = { impersonation: { active: true } }; assert.equal(benefits.visible(f.ctx, watcher), false);
        f.emitted.length = 0;
        benefits.onAudit(f.ctx, { action: 'salary_advance_withdrawn', actor_id: 'E1', target_id: 'S2', after_data: { employeeId: 'E1', applicationMonth: '2026-10' } });
        assert.equal(f.emitted.length, 0);
        benefits.onAudit(f.ctx, { action: 'salary_advance_cancelled', actor_id: 'ORIGINAL', target_id: 'S1', after_data: { employeeId: 'E1', registeredBy: 'ORIGINAL', applicationMonth: '2026-10' } });
        assert.equal(f.emitted.length, 1); assert.equal(f.emitted[0].recipient, 'E1');
    } finally { f.close(); }
});
test('scheduled explicit-segment lunch warnings cross months without loading all-person meal calendar', () => {
    const f = fixture(); try {
        f.ctx.now = Date.parse('2026-10-30T08:00:00+08:00');
        const m = realMeals(f); m.schedule('2026-10-30', [1]); m.join('E1', '2026-10-30');
        f.ctx.sql.exec('ALTER TABLE leave_requests ADD COLUMN date_selection_mode TEXT; CREATE TABLE leave_request_segments(id TEXT,request_id TEXT,start_at INTEGER,end_at INTEGER,units INTEGER)');
        const time = value => Date.parse(`2026-11-02T${value}:00+08:00`);
        f.ctx.sql.prepare('INSERT INTO leave_requests VALUES(?,?,?,?,?,?)').run('SEG', 'E1', 'approved', time('08:00'), time('17:00'), 'explicit_segments');
        const segment = f.ctx.sql.prepare('INSERT INTO leave_request_segments VALUES(?,?,?,?,?)');
        segment.run('S1','SEG',time('08:00'),time('12:00'),400); segment.run('S2','SEG',time('13:00'),time('17:00'),400);
        assert.equal(m.store.dayState('2026-11-02', f.ctx.now).rows[0].warning, true);
        f.ctx.db.getMeals = () => { throw Error('must not load other employees'); }; f.emitted.length = 0;
        benefits.scheduled(f.ctx);
        assert.equal(f.emitted.length, 1); assert.equal(f.emitted[0].target.date, '2026-11-02'); assert.equal(f.emitted[0].target.actionable, true);
        f.ctx.now = time('09:01'); f.emitted.length = 0; benefits.scheduled(f.ctx);
        assert.equal(f.emitted.length, 1); assert.equal(f.emitted[0].target.actionable, false); assert.match(f.emitted[0].body, /洽團膳管理者/);
    } finally { f.close(); }
});
test('annual expiry uses only current employee views across the year boundary and deduplicates allocations', () => {
    const f = fixture(); try {
        f.ctx.now = Date.parse('2026-12-20T08:00:00+08:00');
        f.ctx.sql.exec("CREATE TABLE annual_leave_accounts(employee_id TEXT,active INTEGER); INSERT INTO annual_leave_accounts VALUES('E1',1)");
        const years = [];
        f.ctx.db.getAnnualLeave = () => ({ state: () => { throw Error('must not compute all employees'); }, employeeView: (ids, year) => {
            assert.deepEqual(ids, ['E1']); years.push(year);
            return { employees: [{ allocations: [{ id: 'A1', employeeId: 'E1', availableHours: { numerator: '1', denominator: '3' }, periodEndExclusive: '2027-01-10' }] }] };
        } });
        benefits.scheduled(f.ctx); assert.deepEqual(years, [2026,2027]); assert.equal(f.emitted.length, 1);
    } finally { f.close(); }
});
