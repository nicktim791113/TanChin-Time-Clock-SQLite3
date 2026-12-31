'use strict';

const { randomBytes, createHmac } = require('node:crypto');
const { advanceNotices } = require('./annual-leave-review-notices');

// A preview is stateless, scoped to this login and invalidated by a server restart.
// It never substitutes for the current request's permission and stage checks.
const secret = randomBytes(32);
function confirmation(session, scope, context) {
    return createHmac('sha256', secret)
        .update(JSON.stringify([session.token, session.employeeId, session.role, scope, context]))
        .digest('hex');
}

function requireConfirmation(actual, expected) {
    if (actual !== expected) throw Object.assign(new Error('申請、員工或部門設定已變更，請重新核對後再確認。'), { statusCode: 409 });
}

function effectOfVote(kind, row, policy, actorId, decision, stage) {
    if (decision === 'rejected') return '駁回後本次申請即結束。';
    if (stage === 'admin') return '終審核准後請假生效。';
    if (policy?.mode === 'required' && policy.reviewers.some(r =>
        r.required && r.id !== actorId && (r.revoked || r.decision !== 'approved'))) {
        return '記錄您的核准，仍須等待其他必審主管。';
    }
    if (kind === 'leave') return '主管審核完成後，送管理部複核。';
    return row.additionalReview?.status === 'waiting_supervisor'
        ? '主管審核完成後，仍須週六加班獨立複核。' : '核准後加班生效。';
}

function decisionPreview(db, session, kind, row, stage, decision, comment) {
    const actor = session.employeeId;
    const workflow = db.getReviewWorkflow();
    const subject = workflow.subjectIdentity(row.employee_id, row.created_at);
    const policy = workflow.state(kind, row.id);
    const departmentNotice = stage === 'admin' || decision === 'rejected'
        ? { code: 'not_applicable', message: '', requestDepartmentId: row.requestDepartmentId || '',
            requestDepartmentName: row.requestDepartmentName || '' }
        : db.reviewDepartments.notice(row, actor, kind);
    const effect = effectOfVote(kind, row, policy, actor, decision, stage);
    const decisionConfirmation = confirmation(session, [kind, stage], [
        row.id, subject, row.created_at, row.updated_at, row.status, row.start_at, row.end_at, row.supervisor_id,
        row.additionalReview?.revision, policy, departmentNotice, decision, comment, effect
    ]);
    return { departmentNotice, decisionConfirmation, effect, ...(kind === 'leave' ? {advanceNotices:advanceNotices(db,row)} : {}) };
}

function decisionAudit(notice, decision) {
    const { code, requestDepartmentId, requestDepartmentName, revision } = notice;
    return { requestDepartmentId, requestDepartmentName, revision,
        code: decision === 'rejected' ? 'not_applicable' : code,
        warningAcknowledged: decision === 'approved' && ['missing', 'mismatch', 'unconfigured'].includes(code),
        confirmedDecision: decision };
}

module.exports = { confirmation, requireConfirmation, decisionPreview, decisionAudit };
