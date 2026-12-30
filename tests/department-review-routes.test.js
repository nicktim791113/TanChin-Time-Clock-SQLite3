'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { departmentFixture } = require('./fixtures/department-demo');

async function setup(t) {
    const f = await departmentFixture();
    const sql = new Database(f.databasePath, { readonly: true });
    t.after(async () => { sql.close(); await f.close(); });
    const audit = (target, action) => sql.prepare('SELECT * FROM audit_logs WHERE target_id=? AND action=? ORDER BY id').all(target, action)
        .map(row => ({ ...row, after: JSON.parse(row.after_json), before: JSON.parse(row.before_json) }));
    const manager = await f.login('A001'), other = await f.login('D001'), staff = await f.login('E001');
    return { ...f, audit, manager, other, staff };
}
const period = (kind, day = '2030-05-10') => ({
    startDate: day, endDate: day, startTime: '09:00', endTime: '11:00', durationHours: 2, breakMinutes: 0,
    ...(kind === 'leave' ? { leaveTypeId: 'personal' } : {}), reason: '隔離樣本測試申請'
});
const approved = requestId => ({ requestId, decision: 'approved', comment: '核對完成' });
const preview = body => ({ ...body, previewDecision: true });
const pathFor = kind => '/employee/' + kind + '/supervisor-decision';
const final = '/admin/leave/final-decision';
const saved = (db, kind) => (kind === 'leave' ? db.queryLeaveRequests : db.queryOvertimeRequests)({ limit: null });
function ok(result) { assert.equal(result.http, 200, result.error); return result; }

test('department API separates active choices from manager data and permits no new vote or assignment', async t => {
    const { api, login, db, audit, staff } = await setup(t);
    const admin = await login('D001', 'admin'), limited = await login('A002', 'admin');
    const path = '/review-departments';
    const options = ok(await api(path + '/options', staff)).departments;
    assert.ok(options.some(d => d.id === 'support'));
    for (const d of options) assert.deepEqual(Object.keys(d).sort(), ['id', 'name']);
    const before = db.getReviewSupervisors().state();
    const d = ok(await api(path, admin)).departments.find(d => d.id === 'support');
    const body = { departmentId: d.id, revision: d.revision, supervisorIds: ['A002'], reason: '核對測試名單' };
    for (const token of [staff, limited]) {
        assert.equal((await api(path, token)).http, 403);
        assert.equal((await api(path, token, body)).http, 403);
    }
    assert.equal((await api(path, admin, { ...body, reason: '  ' })).http, 400);
    ok(await api(path, admin, body));
    assert.equal((await api(path, admin, body)).http, 409);
    assert.deepEqual(db.getReviewSupervisors().state(), before);
    assert.equal(db.getSupervisors().isAssigned('A002', 'E001'), false);
    const log = audit('support', 'review_department_settings').at(-1);
    assert.equal(log.actor_id, 'D001');
    assert.equal(log.role, 'admin');
    assert.ok(log.timestamp && log.actor_name);
    assert.deepEqual(log.before.supervisorIds, ['A002', 'D001']);
    assert.deepEqual(log.after.supervisorIds, ['A002']);
});

for (const kind of ['leave', 'overtime']) {
    test(kind + ' uses a server preview bound to the vote, department settings and original actor; no bypass or side effects', async t => {
        const { api, login, db, audit, manager, other, staff, settings } = await setup(t);
        const path = pathFor(kind), observer = await login('A002');
        const submit = requestDepartmentId => api('/employee/' + kind + '/request', staff, {
            ...period(kind), requestDepartmentId, requestDepartmentName: '忽略客戶端名稱'
        });
        assert.equal((await submit('fake-id')).http, 400);
        ok(await submit('support'));
        const [row] = saved(db, kind);
        assert.equal(row.requestDepartmentName, '支援組');
        const body = approved(row.id);
        const before = db.getReviewWorkflow().state(kind, row.id);
        assert.deepEqual(before.reviewers.map(r => r.id), ['A001', 'D001']);
        assert.equal((await api(path, observer, preview(body))).http, 403);
        const first = ok(await api(path, manager, preview(body)));
        const matched = ok(await api(path, other, preview(body)));
        assert.equal(first.departmentNotice.code, 'mismatch');
        assert.equal(matched.departmentNotice.code, 'matched');
        assert.equal((await api(path, manager, body)).http, 409);
        assert.equal((await api(path, other, { ...body, decisionConfirmation: first.decisionConfirmation })).http, 409);
        assert.equal((await api(path, manager, { ...body, decisionConfirmation: first.decisionConfirmation, comment: '已換內容' })).http, 409);
        const rejection = { ...body, decision: 'rejected', comment: '   ' };
        for (const payload of [preview(rejection), rejection]) assert.equal((await api(path, manager, payload)).http, 400);
        settings('support', ['A002']);
        assert.equal((await api(path, manager, { ...body, decisionConfirmation: first.decisionConfirmation })).http, 409);
        assert.deepEqual(db.getReviewWorkflow().state(kind, row.id), before);
        assert.equal(audit(row.id, 'approve').length, 0);
        const latest = ok(await api(path, manager, preview(body)));
        const decision = { ...body, decisionConfirmation: latest.decisionConfirmation };
        ok(await api(path, manager, decision));
        assert.equal((await api(path, manager, decision)).http, 403);
        assert.equal((await api(path, other, { ...body, decisionConfirmation: matched.decisionConfirmation })).http, 403);
        assert.equal(audit(row.id, 'approve').length, 1);
        const log = audit(row.id, 'approve')[0];
        assert.equal(log.actor_id, 'A001');
        assert.equal(log.after.departmentReview.code, 'mismatch');
        assert.equal(log.after.departmentReview.warningAcknowledged, true);
        assert.equal(log.after.departmentReview.requestDepartmentName, '支援組');
        if (kind === 'leave') {
            const admin = await login('D001', 'admin');
            assert.equal(saved(db, kind)[0].status, 'pending_admin');
            assert.equal((await api(final, admin, rejection)).http, 400);
            assert.equal((await api(final, admin, body)).http, 409);
            const review = ok(await api(final, admin, preview(body)));
            assert.equal(review.departmentNotice.code, 'not_applicable');
            assert.equal(saved(db, kind)[0].status, 'pending_admin');
            ok(await api(final, admin, { ...body, decisionConfirmation: review.decisionConfirmation }));
        }
        assert.equal(saved(db, kind)[0].status, 'approved');
    });

    test(kind + ' proxy preview consolidates only selected auto approvals, prevents stale and partial submissions', async t => {
        const { db, api, manager, audit, settings } = await setup(t);
        const path = '/employee/supervisor/' + kind;
        const body = { ...period(kind), employeeIds: ['A002', 'E001'], confirmApproval: true,
            proxyReason: '員工交代代辦', autoApproveEmployeeIds: ['E001', 'A002'],
            requestDepartmentIds: { A002: 'support', E001: '' } };
        const pre = value => api(path, manager, { ...value, previewDepartments: true });
        const first = ok(await pre(body));
        assert.deepEqual(first.departmentWarnings.map(r => r.code), ['mismatch', 'missing']);
        assert.ok(first.departmentWarnings.every(r => r.employeeName));
        const old = { ...body, departmentConfirmation: first.departmentConfirmation };
        assert.equal((await api(path, manager, body)).http, 409);
        assert.equal((await api(path, manager, { ...old, autoApproveEmployeeIds: ['A002'] })).http, 409);
        assert.equal((await api(path, manager, { ...old, requestDepartmentIds: { A002: 'home' } })).http, 409);
        assert.equal((await api(path, manager, { ...old, requestDepartmentIds: { A002: 'fake' } })).http, 400);
        settings('support', ['A001']);
        assert.equal((await api(path, manager, old)).http, 409);
        const mixed = { ...body, autoApproveEmployeeIds: ['E001'] };
        const current = ok(await pre(mixed));
        assert.deepEqual(current.departmentWarnings.map(r => r.employeeId), ['E001']);
        assert.equal(saved(db, kind).length, 0);
        const result = ok(await api(path, manager, { ...mixed, departmentConfirmation: current.departmentConfirmation }));
        assert.equal(result.createdCount, 2);
        const rows = saved(db, kind), auto = rows.find(r => r.employee_id === 'E001'), manual = rows.find(r => r.employee_id === 'A002');
        assert.equal(auto.requestDepartmentId, '');
        assert.equal(auto.status, kind === 'leave' ? 'pending_admin' : 'approved');
        assert.equal(manual.status, 'pending_supervisor');
        assert.equal(manual.requestDepartmentId, 'support');
        const mark = audit(auto.id, 'supervisor_proxy_create')[0].after.departmentReview;
        assert.equal(mark.code, 'missing');
        assert.equal(mark.confirmedDecision, 'approved');
        assert.equal(mark.warningAcknowledged, true);
        assert.equal(ok(await api(pathFor(kind), manager, preview(approved(manual.id)))).departmentNotice.code, 'matched');
    });
}

test('required reviewers confirm their own department warning separately and cannot use stale vote previews', async t => {
    const { db, staff, api, manager, other, audit } = await setup(t);
    const review = db.getReviewSupervisors();
    review.saveBatch({ employeeIds: ['E001'], supervisorIds: ['A001', 'D001'], mode: 'required',
        requiredSupervisorIds: ['A001', 'D001'], confirmReview: true, reason: '必審流程隔離測試',
        revisions: { E001: review.state().employees.find(e => e.id === 'E001').revision } }, e => ({ ...e, actor_id: 'D001' }));
    ok(await api('/employee/leave/request', staff, { ...period('leave'), requestDepartmentId: 'home' }));
    const [row] = saved(db, 'leave');
    const path = pathFor('leave'), body = approved(row.id);
    const first = ok(await api(path, manager, preview(body)));
    const second = ok(await api(path, other, preview(body)));
    assert.match(first.effect, /等待其他必審主管/);
    assert.equal(first.departmentNotice.code, 'matched');
    assert.equal(second.departmentNotice.code, 'mismatch');
    ok(await api(path, manager, { ...body, decisionConfirmation: first.decisionConfirmation }));
    assert.equal(saved(db, 'leave')[0].status, 'pending_supervisor');
    assert.equal((await api(path, other, { ...body, decisionConfirmation: second.decisionConfirmation })).http, 409);
    const updated = ok(await api(path, other, preview(body)));
    assert.match(updated.effect, /管理部/);
    ok(await api(path, other, { ...body, decisionConfirmation: updated.decisionConfirmation }));
    assert.equal(saved(db, 'leave')[0].status, 'pending_admin');
    assert.deepEqual(audit(row.id, 'approve').map(e => e.after.departmentReview.code), ['matched', 'mismatch']);
});
