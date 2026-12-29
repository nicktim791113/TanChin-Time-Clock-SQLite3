'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const operations = require('../notifications-operations');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

test('real Saturday review settings and case reassignment notify changed responsibilities only', () => {
    const db = require('../database');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tanchin-saturday-assignment-'));
    try {
        db.init(path.join(directory, 'isolated.db'));
        db.saveEmployees(['E1', 'S1', 'S2', 'S3', 'S4'].map(id => ({ id, name: id, card: `synthetic-${id}` })));
        const store = db.getConditionalOvertimeReview();
        const audit = entry => ({ ...entry, actor_id: 'S3', actor_role: 'admin' });
        const list = id => db.getNotifications().list({ session: {}, userId: id, role: 'employee', can: () => false }, { category: 'assignment' }).items;
        const save = (reviewerIds, enabled = true) => store.save({ enabled, effectiveDate: '2026-11-01', leaveTypeIds: ['personal'], reviewerIds,
            revision: store.state().revision, confirm: true, reason: 'PRIVATE SETTING REASON' }, audit);
        save(['S1']);
        assert.equal(list('S1')[0].title, '新增週六複核責任');
        save(['S2']);
        assert.equal(list('S1')[0].title, '週六複核責任已取消');
        assert.equal(list('S2')[0].title, '新增週六複核責任');
        save(['S1', 'S2']);
        assert.equal(list('S1')[0].title, '新增週六複核責任');
        assert.equal(list('S2')[0].title, '週六複核職責已調整');
        assert.match(list('S2')[0].body, /備援/);
        const counts = ['S1', 'S2'].map(id => list(id).length);
        save(['S1', 'S2']);
        assert.deepEqual(['S1', 'S2'].map(id => list(id).length), counts);
        save(['S1', 'S2'], false);
        assert.equal(list('S1')[0].title, '週六複核責任已取消');
        assert.equal(list('S2')[0].title, '週六複核責任已取消');
        const disabledCounts = ['S1', 'S2'].map(id => list(id).length);
        save(['S2', 'S1'], false);
        assert.deepEqual(['S1', 'S2'].map(id => list(id).length), disabledCounts);
        save(['S1', 'S2']);
        const at = (date, time) => Date.parse(`${date}T${time}:00+08:00`);
        db.createLeaveRequest({ id: 'saturday-trigger', employee_id: 'E1', applicant_id: 'E1', leave_type_id: 'personal', date_selection_mode: 'legacy_range',
            start_at: at('2026-11-09', '09:00'), end_at: at('2026-11-09', '10:00'), duration_hours: 1, status: 'pending_supervisor', reason: 'PRIVATE LEAVE',
            supervisor_id: 'S3', approval_mode: 'employee_request', created_at: 1, updated_at: 1 });
        const row = { id: 'saturday-case', employee_id: 'E1', applicant_id: 'E1', applicant_role: 'self', status: 'approved', supervisor_id: 'S4', supervisor_decision: 'approved',
            start_at: at('2026-11-14', '08:20'), end_at: at('2026-11-14', '10:20'), duration_hours: 2, break_minutes: 0,
            reason: 'PRIVATE OVERTIME', approval_mode: 'self_request', created_at: 1, updated_at: 1 };
        row.conditional_review_fingerprint = store.preview({ employeeId: 'E1', applicantId: 'E1', startAt: row.start_at, endAt: row.end_at }).fingerprint;
        db.createOvertimeRequest(row);
        assert.equal(store.canReview(db.getOvertimeRequestById(row.id), 'S1'), true);
        const beforeCounts = ['S1', 'S2', 'S3'].map(id => list(id).length);
        const reassign = reviewerIds => store.reassign({ requestId: row.id, revision: store.detail(row.id).revision, reviewerIds,
            confirm: true, reason: 'PRIVATE CASE REASON' }, 'S3', audit);
        reassign(['S3', 'S2']);
        assert.equal(store.canReview(db.getOvertimeRequestById(row.id), 'S1'), false);
        assert.equal(store.canReview(db.getOvertimeRequestById(row.id), 'S3'), true);
        assert.equal(store.canReview(db.getOvertimeRequestById(row.id), 'S2'), false);
        assert.deepEqual(['S1', 'S2', 'S3'].map((id, i) => list(id).length - beforeCounts[i]), [1, 0, 1]);
        assert.equal(list('S1')[0].title, '週六複核責任已取消');
        assert.equal(list('S3')[0].title, '新增週六複核責任');
        const unchangedCounts = ['S1', 'S2', 'S3'].map(id => list(id).length);
        reassign(['S3', 'S2']);
        assert.deepEqual(['S1', 'S2', 'S3'].map(id => list(id).length), unchangedCounts);
        reassign(['S2', 'S3']);
        assert.equal(store.canReview(db.getOvertimeRequestById(row.id), 'S2'), true);
        assert.equal(store.canReview(db.getOvertimeRequestById(row.id), 'S3'), false);
        assert.equal(list('S2')[0].title, '週六複核職責已調整');
        assert.match(list('S2')[0].body, /主要/);
        assert.equal(list('E1').length, 0);
        assert.equal(JSON.stringify(['S1', 'S2', 'S3'].flatMap(list)).includes('PRIVATE'), false);
    } finally { db.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});
function fixture() {
    const sql = new Database(':memory:');
    operations.init(sql);
    sql.exec('CREATE TABLE device_recovery_requests(id TEXT,employee_id TEXT,requested_at INTEGER,expires_at INTEGER,status TEXT)');
    const emitted = [];
    return { sql, now: Date.parse('2026-11-12T08:00:00+08:00'), role: 'developer', userId: 'D1', can: () => false, emit: value => emitted.push(value), emitted };
}
test('manual punch notifies only its employee and preserves actual date', () => {
    const ctx = fixture();
    try {
        operations.onAudit(ctx, { id: 1, action: 'punch', target_type: 'manual_punch', after_data: { employee_id: 'E1', date: '2026-11-11', time: '17:00', type: 'out' } });
        assert.equal(ctx.emitted.length, 1); assert.equal(ctx.emitted[0].recipient, 'E1');
        assert.equal(ctx.emitted[0].target.date, '2026-11-11');
    } finally { ctx.sql.close(); }
});
test('assignment changes notify added and removed supervisors, not retained', () => {
    const ctx = fixture();
    try {
        operations.onAudit(ctx, { id: 2, action: 'supervisor_assignment', target_id: 'E1', before_data: [{ supervisor_id: 'S1' }, { supervisor_id: 'S2' }], after_data: { supervisorIds: ['S2', 'S3'] } });
        assert.deepEqual(ctx.emitted.map(row => row.recipient).sort(), ['S1', 'S3']);
    } finally { ctx.sql.close(); }
});
test('maintenance faults merge per task, successful different task does not clear them', () => {
    const ctx = fixture();
    try {
        const log = (taskId, status) => operations.onAudit(ctx, { action: 'automation_task_result', after_data: { taskId, status } });
        log('a', 'error'); log('a', 'error'); log('b', 'success');
        assert.equal(operations.tasks(ctx).length, 1);
        assert.equal(operations.tasks({ ...ctx, role: 'employee' }).length, 0);
        log('a', 'success'); assert.equal(operations.tasks(ctx).length, 0);
    } finally { ctx.sql.close(); }
});
test('fault history preserves last success, merges failures, resets episode and ignores stale or malformed results', () => {
    const ctx = fixture();
    try {
        const log = (timestamp, status) => operations.onAudit(ctx, { timestamp, action: 'automation_task_result', after_data: { taskId: 'a', status } });
        log(1000, 'success'); log(2000, 'error'); log(3000, 'warning');
        let item = operations.tasks(ctx)[0];
        assert.equal(item.createdAt, 2000); assert.equal(item.target.lastSuccessAt, 1000);
        assert.equal(item.target.section, 'automationLogs'); assert.match(item.body, /連續故障 2 次/);
        assert.equal(operations.tasks({ ...ctx, role: 'admin', can: () => true }).length, 0);
        assert.equal(operations.tasks({ ...ctx, role: 'system_admin', can: () => true }).length, 0);
        log(4000, 'success'); assert.equal(operations.tasks(ctx).length, 0);
        log(5000, 'error'); log(3500, 'success');
        item = operations.tasks(ctx)[0];
        assert.equal(item.createdAt, 5000); assert.equal(item.target.lastSuccessAt, 4000); assert.match(item.body, /連續故障 1 次/);
        for (const value of ['not json', null, 42, true, 'null', '"error"', '{}']) {
            assert.doesNotThrow(() => operations.onAudit(ctx, { action: 'automation_task_result', after_data: value }));
        }
        assert.equal(operations.tasks(ctx).length, 1);
        operations.onAudit(ctx, { action: 'database_backup_result', after_data: JSON.stringify({ operationId: 'secondary', status: 'error' }) });
        const backup = operations.tasks(ctx).find(row => row.target.section === 'databaseBackup');
        assert.equal(backup.target.lastSuccessAt, null); assert.match(backup.body, /尚無成功紀錄/);
        operations.init(ctx.sql); // Schema migration is idempotent and retains state.
        assert.equal(operations.tasks(ctx).length, 2);
    } finally { ctx.sql.close(); }
});
test('device pending tasks require manage permission, exclude expired and simulation', () => {
    const ctx = fixture();
    try {
        const insert = ctx.sql.prepare('INSERT INTO device_recovery_requests VALUES(?,?,?,?,?)');
        insert.run('active', 'E1', ctx.now - 1000, ctx.now + 1000, 'pending');
        insert.run('expired', 'E2', ctx.now - 1000, ctx.now - 1, 'pending');
        assert.equal(operations.tasks(ctx).length, 0);
        const admin = { ...ctx, role: 'admin', can: permission => ['admin.security.view', 'admin.security.manage'].includes(permission) };
        assert.equal(operations.tasks(admin).length, 1);
        assert.equal(operations.tasks({ ...admin, role: 'system_admin' }).length, 0);
        assert.equal(operations.tasks({ ...admin, role: 'employee' }).length, 0);
        assert.equal(operations.tasks({ ...admin, can: permission => permission === 'admin.security.manage' }).length, 0);
        assert.equal(operations.tasks({ ...admin, session: { impersonation: { active: true } } }).length, 0);
    } finally { ctx.sql.close(); }
});
test('daily check reuses attendance rules and deduplicates by employee/day', () => {
    const ctx = fixture();
    try {
        ctx.role = 'employee'; ctx.userId = 'E1';
        ctx.db = { getEmployeeBrowserSettings: () => ({ forEmployee: () => ({ punchHistoryMode: 'recent7' }) }),
            getAttendanceCalendar: () => ({ state: () => ({ workdays: [1,2,3,4,5], exceptions: [] }) }),
            queryEmployeeAttendancePunches: () => [], queryLeaveRequests: () => [], queryOvertimeRequests: () => [], loadLeaveTypes: () => [] };
        operations.scheduled(ctx);
        assert.equal(ctx.emitted.length, 1);
        assert.equal(ctx.emitted[0].key, 'attendance-check:E1:2026-11-11');
        ctx.now = Date.parse('2026-11-12T18:00:00+08:00');
        ctx.db.queryEmployeeAttendancePunches = () => [{ timestamp: Date.parse('2026-11-12T08:20:00+08:00'), type: 'in', status: '正常' }];
        operations.scheduled(ctx);
        assert.equal(ctx.emitted.at(-1).target.date, '2026-11-12');
        ctx.emitted.length = 0;
        ctx.now = Date.parse('2026-11-12T12:00:00+08:00');
        operations.scheduled(ctx);
        assert.equal(ctx.emitted.some(row => row.target.date === '2026-11-12'), false);
        ctx.emitted.length = 0;
        ctx.db.getAttendanceCalendar = () => ({ state: () => ({ workdays: [], exceptions: [] }) });
        operations.scheduled(ctx); assert.equal(ctx.emitted.length, 0);
        ctx.db.getAttendanceCalendar = () => ({ state: () => ({ workdays: [1,2,3,4,5], exceptions: [] }) });
        ctx.db.getEmployeeBrowserSettings = () => ({ forEmployee: () => ({ punchHistoryMode: 'current_month' }) });
        ctx.now = Date.parse('2026-12-01T18:00:00+08:00');
        ctx.db.queryEmployeeAttendancePunches = () => [{ timestamp: Date.parse('2026-12-01T08:20:00+08:00'), type: 'in', status: '正常' }];
        operations.scheduled(ctx);
        assert.deepEqual(ctx.emitted.map(row => row.target.date), ['2026-12-01']);
    } finally { ctx.sql.close(); }
});
test('real database audit hooks deliver reviewer, proxy assignment and manual punch notifications', () => {
    const db = require('../database');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tanchin-notification-operations-'));
    try {
        db.init(path.join(directory, 'app_data.db'));
        db.saveEmployees([{ id: 'E1', name: 'Synthetic Employee', card: 'synthetic-e1' }, { id: 'S1', name: 'Synthetic Supervisor', card: 'synthetic-s1' }]);
        const audit = entry => ({ ...entry, actor_id: 'S1', actor_name: 'Synthetic', role: 'admin' });
        const list = (id, category) => db.getNotifications().list({ session: {}, userId: id, role: 'employee', can: () => false }, { category }).items;
        const reviewers = db.getReviewSupervisors();
        assert.equal(reviewers.state().employees.some(row => row.id === 'E1'), true, JSON.stringify({ loaded: db.loadEmployees(), state: reviewers.state() }));
        const saveReview = (mode, requiredSupervisorIds) => reviewers.saveBatch({ employeeIds: ['E1'], supervisorIds: ['S1'], mode,
            requiredSupervisorIds, confirmReview: true, reason: 'Synthetic assignment',
            revisions: { E1: reviewers.state().employees.find(row => row.id === 'E1').revision } }, audit);
        saveReview('any', []);
        assert.equal(list('S1', 'assignment')[0].title, '新增審核責任');
        saveReview('required', ['S1']);
        assert.equal(list('S1', 'assignment')[0].title, '已指定為必審主管');
        const proxies = db.getSupervisors();
        proxies.saveAssignmentsBatch({ employeeIds: ['E1'], supervisorIds: ['S1'], mode: 'add', confirmAssignment: true, reason: 'Synthetic proxy',
            revisions: { E1: proxies.assignmentsState().employees.find(row => row.id === 'E1').revision } }, audit);
        assert.equal(list('S1', 'assignment')[0].title, '新增代辦責任');
        proxies.saveAssignmentsBatch({ employeeIds: ['E1'], supervisorIds: [], mode: 'clear', confirmAssignment: true, confirmClear: true, reason: 'Synthetic cancel',
            revisions: { E1: proxies.assignmentsState().employees.find(row => row.id === 'E1').revision } }, audit);
        assert.equal(list('S1', 'assignment')[0].title, '代辦責任已取消');
        db.addAuditLog(audit({ action: 'punch', target_type: 'manual_punch', target_id: 'E1_test', after_data: { employee_id: 'E1', date: '2026-11-11', time: '17:00', type: 'out' } }));
        assert.equal(list('E1', 'attendance').some(row => row.title === '管理者已補登打卡'), true);
        assert.equal(list('S1', 'attendance').some(row => row.title === '管理者已補登打卡'), false);
        db.addAutomationLog({ timestamp: Date.now(), taskId: 'synthetic-backup', status: 'error', message: 'Synthetic failure' });
        const maintenance = () => db.getNotifications().list({ session: {}, userId: 'S1', role: 'developer', can: () => false }, { tab: 'tasks', category: 'maintenance' }).items;
        assert.equal(maintenance().length, 1);
        db.addAutomationLog({ timestamp: Date.now() + 1, taskId: 'synthetic-backup', status: 'success', message: 'Synthetic recovered' });
        assert.equal(maintenance().length, 0);
    } finally { db.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});
test('actual isolated punch data respects previous day, end of shift, paired cards and holidays', () => {
    const db = require('../database');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tanchin-notification-attendance-'));
    const at = (day, time) => Date.parse(`${day}T${time}:00+08:00`);
    try {
        db.init(path.join(directory, 'app_data.db'));
        db.saveEmployees([{ id: 'E1', name: 'Synthetic Employee', card: 'synthetic-e1' }]);
        const emitted = [], ctx = { db, role: 'employee', userId: 'E1', session: {}, emit: value => emitted.push(value) };
        const punch = (day, time, type) => db.addPunchRecord({ id: 'E1', timestamp: at(day, time), type, status: '正常', source: 'manual', shift: 'Synthetic' });
        punch('2026-11-11', '08:20', 'in');
        punch('2026-11-12', '08:20', 'in');
        ctx.now = at('2026-11-12', '16:59'); operations.scheduled(ctx);
        assert.deepEqual(emitted.map(row => row.target.date), ['2026-11-11']);
        emitted.length = 0; ctx.now = at('2026-11-12', '18:00'); operations.scheduled(ctx);
        assert.deepEqual(emitted.map(row => row.target.date), ['2026-11-11', '2026-11-12']);
        punch('2026-11-12', '17:00', 'out');
        emitted.length = 0; operations.scheduled(ctx);
        assert.deepEqual(emitted.map(row => row.target.date), ['2026-11-11']);
        const calendar = db.getAttendanceCalendar();
        calendar.save({ ...calendar.state(), exceptions: [{ date: '2026-11-11', kind: 'offday', note: 'Synthetic holiday' }], confirm: true, reason: 'Synthetic holiday' }, entry => ({ ...entry, actor_id: 'E1' }));
        emitted.length = 0; operations.scheduled(ctx); assert.equal(emitted.length, 0);
    } finally { db.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});
