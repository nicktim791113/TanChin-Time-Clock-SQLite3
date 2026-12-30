'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const fs = require('node:fs');
const { departmentFixture } = require('./fixtures/department-demo');

const auditActor = entry => ({ ...entry, actor_id: 'fixture', role: 'system' });
const period = kind => ({
    startDate: '2030-05-13', endDate: '2030-05-13', startTime: '09:00', endTime: '11:00',
    durationHours: 2, breakMinutes: 0, ...(kind === 'leave' ? { leaveTypeId: 'personal' } : {}),
    reason: 'Identity continuity regression fixture'
});
function ok(response) { assert.equal(response.http, 200, response.error); return response; }

async function setup(t) {
    const fixture = await departmentFixture();
    assert.match(fixture.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const sql = new Database(fixture.databasePath, { readonly: true });
    t.after(async () => {
        sql.close();
        await fixture.close();
        assert.equal(fs.existsSync(fixture.databasePath), false, 'disposable database removed');
    });
    // The fixture API sends only the supplied body and never refreshes a confirmation.
    const snapshot = () => ({
        leave: sql.prepare('SELECT * FROM leave_requests ORDER BY id').all(),
        overtime: sql.prepare('SELECT * FROM overtime_requests ORDER BY id').all(),
        votes: sql.prepare('SELECT * FROM request_review_votes ORDER BY kind,request_id,reviewer_id').all(),
        audit: sql.prepare('SELECT * FROM audit_logs ORDER BY id').all()
    });
    return { ...fixture, sql, snapshot };
}

function replaceSubject(db, employeeId, variant) {
    const original = db.loadEmployees().find(row => row.id === employeeId);
    assert.ok(original, 'fixture subject exists');
    if (variant === 'terminated') {
        db.saveEmployees(db.loadEmployees().map(row => row.id === employeeId
            ? { ...row, termination_date: '2000-01-01' } : row));
        assert.equal(db.loadEmployees().find(row => row.id === employeeId).termination_date, '2000-01-01');
        return;
    }
    const remaining = db.loadEmployees().filter(row => row.id !== employeeId);
    db.saveEmployees(remaining);
    assert.equal(db.loadEmployees().some(row => row.id === employeeId), false);
    db.saveEmployees([...remaining, {
        ...original, name: variant === 'same-name' ? original.name : 'Replacement Employee',
        card: 'identity-replacement-' + employeeId
    }]);
    assert.equal(db.loadEmployees().find(row => row.id === employeeId).name,
        variant === 'same-name' ? original.name : 'Replacement Employee');
    assert.ok(db.getReviewWorkflow().removedAt(employeeId), 'reused id has an employee removal epoch');
}

function reauthorizeProxy(db, employeeId) {
    const proxy = db.getSupervisors(), review = db.getReviewSupervisors();
    proxy.saveAssignments({ employeeId, supervisorIds: ['A001'], reason: 'Explicit replacement proxy authorization',
        revision: proxy.assignmentsState().employees.find(row => row.id === employeeId).revision }, auditActor);
    review.saveBatch({ employeeIds: [employeeId], supervisorIds: ['A001', 'D001'], mode: 'any',
        requiredSupervisorIds: [], confirmReview: true, confirmClear: false, reason: 'Explicit replacement review authorization',
        revisions: { [employeeId]: review.state().employees.find(row => row.id === employeeId).revision } }, auditActor);
    assert.equal(proxy.isAssigned('A001', employeeId), true);
}

function assertNoDecisionSideEffects(t, before, after, response) {
    t.diagnostic(JSON.stringify({ http: response.http, beforeRequests: before.leave.length + before.overtime.length,
        afterRequests: after.leave.length + after.overtime.length, beforeVotes: before.votes.length,
        afterVotes: after.votes.length, newAuditEntries: after.audit.length - before.audit.length }));
    assert.equal(response.http, 409, 'stale subject confirmation must be rejected');
    assert.deepEqual(after.leave, before.leave, 'leave requests retain original rows and statuses');
    assert.deepEqual(after.overtime, before.overtime, 'overtime requests retain original rows and statuses');
    assert.deepEqual(after.votes, before.votes, 'no added or modified review vote');
    assert.deepEqual(after.audit, before.audit, 'no business decision audit written');
}

for (const kind of ['leave', 'overtime']) {
    for (const selection of ['selected-auto', 'unselected-manual']) {
        const subject = 'E001';
        for (const variant of ['renamed', 'same-name', 'terminated']) {
            test(`${kind} proxy old batch confirmation rejects ${selection} ${subject} ${variant} identity change atomically`, async t => {
                const { db, login, api, snapshot } = await setup(t);
                const actor = await login('A001'), path = '/employee/supervisor/' + kind;
                const body = { ...period(kind), employeeIds: ['A002', 'E001'],
                    requestDepartmentIds: { A002: 'home', E001: 'support' }, autoApproveEmployeeIds: [selection === 'selected-auto' ? 'E001' : 'A002'],
                    confirmApproval: true, proxyReason: 'Fixture employee requested assistance' };
                const preview = ok(await api(path, actor, { ...body, previewDepartments: true }));
                assert.equal(typeof preview.departmentConfirmation, 'string');
                replaceSubject(db, subject, variant);
                if (variant !== 'terminated') reauthorizeProxy(db, subject);
                const before = snapshot();
                assert.equal(before.leave.length + before.overtime.length, 0);
                const response = await api(path, actor, { ...body, departmentConfirmation: preview.departmentConfirmation });
                assertNoDecisionSideEffects(t, before, snapshot(), response);
                if (variant === 'terminated') {
                    assert.equal((await api(path, actor, { ...body, previewDepartments: true })).http, 409);
                    assert.deepEqual(snapshot(), before);
                } else {
                    const fresh = ok(await api(path, actor, { ...body, previewDepartments: true }));
                    assert.notEqual(fresh.departmentConfirmation, preview.departmentConfirmation);
                    const result = ok(await api(path, actor, { ...body, departmentConfirmation: fresh.departmentConfirmation }));
                    assert.equal(result.createdCount, 2, 'a reviewed new batch can proceed with fresh authorization');
                }
            });
        }
    }
}

for (const [stage, kind] of [['supervisor', 'leave'], ['supervisor', 'overtime'], ['admin', 'leave']]) {
    for (const variant of ['renamed', 'same-name']) {
        test(`${stage} ${kind} old confirmation rejects ${variant} reused applicant id without advancing original`, async t => {
            const { db, login, api, sql, snapshot } = await setup(t);
            const employee = await login('E001'), manager = await login('A001');
            ok(await api('/employee/' + kind + '/request', employee, { ...period(kind), requestDepartmentId: 'support' }));
            const requestId = sql.prepare('SELECT id FROM ' + kind + '_requests').get().id;
            const body = { requestId, decision: 'approved', comment: 'Fixture verified original applicant' };
            let path = '/employee/' + kind + '/supervisor-decision', actor = manager;
            if (stage === 'admin') {
                const supervisor = ok(await api(path, manager, { ...body, previewDecision: true }));
                ok(await api(path, manager, { ...body, decisionConfirmation: supervisor.decisionConfirmation }));
                path = '/admin/leave/final-decision'; actor = await login('D001', 'admin');
            }
            const preview = ok(await api(path, actor, { ...body, previewDecision: true }));
            assert.equal(preview.employeeName, 'Test Employee');
            assert.equal(typeof preview.decisionConfirmation, 'string');
            replaceSubject(db, 'E001', variant);
            const before = snapshot();
            assert.equal(before[kind][0].status, stage === 'admin' ? 'pending_admin' : 'pending_supervisor');
            const response = await api(path, actor, { ...body, decisionConfirmation: preview.decisionConfirmation });
            assertNoDecisionSideEffects(t, before, snapshot(), response);
            // Reopening the original must also stop: a fresh preview cannot turn it into the replacement's request.
            const refreshed = await api(path, actor, { ...body, previewDecision: true });
            assert.equal(refreshed.http, 409, 'historical applicant identity must not silently become the replacement');
            assert.deepEqual(snapshot(), before, 'refreshing a blocked original creates no decisions or audit');
        });
    }
}
