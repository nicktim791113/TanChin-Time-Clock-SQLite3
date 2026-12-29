'use strict';

const labels = { leave: '請假', overtime: '加班', changes: '更正／作廢需求' };
const statuses = { pending_supervisor: '待主管審核', pending_admin: '待管理部終審', pending_additional: '待額外複核', approved: '已核准', rejected: '已駁回', withdrawn: '已撤回', cancelled: '已作廢', pending: '待處理', returned: '已退回', closed: '已結案', completed: '已完成' };
function init(sql) {
    sql.exec(`CREATE TABLE IF NOT EXISTS notification_workflow_subjects (
        kind TEXT NOT NULL, subject_id TEXT NOT NULL, creator_id TEXT, batch_id TEXT,
        PRIMARY KEY(kind,subject_id));
        CREATE INDEX IF NOT EXISTS notification_workflow_batch ON notification_workflow_subjects(kind,batch_id);`);
}
const hasTable = (sql, name) => Boolean(sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
const parse = value => { if (typeof value !== 'string') return value || {}; try { return JSON.parse(value) || {}; } catch { return {}; } };
const rowFor = (ctx, kind, id) => kind === 'leave' ? ctx.db.getLeaveRequestById(id) : kind === 'overtime' ? ctx.db.getOvertimeRequestById(id) : null;
// A read request owns its context. Cache only cheap SQL snapshots, never enriched getters
// (those calculate leave charges and conditional-review eligibility).
const readCaches=new WeakMap();
function cachedRead(ctx,key,read) {
    let cache=readCaches.get(ctx);if(!cache){cache=new Map();readCaches.set(ctx,cache);}
    if(!cache.has(key)) cache.set(key,read());return cache.get(key);
}
const table=(ctx,name)=>cachedRead(ctx,'table:'+name,()=>hasTable(ctx.sql,name));
function readRow(ctx,kind,id) {
    const name=kind === 'leave' ? 'leave_requests' : 'overtime_requests';
    return table(ctx,name) ? cachedRead(ctx,'row:'+kind+':'+id,()=>ctx.sql.prepare(`SELECT * FROM ${name} WHERE id=?`).get(id)) : rowFor(ctx,kind,id);
}
const conditional=(ctx,id)=>table(ctx,'overtime_additional_reviews') ? cachedRead(ctx,'conditional:'+id,()=>parse(ctx.sql.prepare('SELECT data_json FROM overtime_additional_reviews WHERE request_id=?').get(id)?.data_json)) : ctx.db.getConditionalOvertimeReview?.().detail(id);
const membership = (ctx, kind, id) => hasTable(ctx.sql, 'notification_workflow_subjects') ? ctx.sql.prepare('SELECT * FROM notification_workflow_subjects WHERE kind=? AND subject_id=?').get(kind,id) : null;
const date = row => Number.isFinite(Number(row.start_at)) ? new Date(Number(row.start_at) + 8 * 3600000).toISOString().slice(0,10) : undefined;
function brief(row) {
    const source=row.approval_mode==='admin_paper_approved'?'管理者紙本補登':
        row.applicant_role==='supervisor_proxy'?'主管代辦':row.employee_id===row.applicant_id?'本人申請':'';
    const time=Number.isFinite(row.start_at)?new Date(row.start_at+28800000).toISOString().slice(0,16).replace('T',' '):'';
    return [row.employee_id,time,source].filter(Boolean).join(' · ');
}
const target = (kind,row,scope) => ({ kind, id:row.id, date:date(row), scope, employeeId:row.employee_id,
    conditional:kind === 'overtime' && row.status === 'pending_additional', ...(kind === 'changes' ? {requestKind:row.kind} : {}) });
const permission = (ctx,p) => Boolean(ctx.can?.(p));
const workflow = (ctx,kind,row) => ctx.db.getReviewWorkflow?.().state(kind,row.id);
const reviewer = (ctx,kind,row,id) => {
    const policy=workflow(ctx,kind,row);
    if (policy) return policy.reviewers.some(r => r.id === id && !r.revoked);
    const epoch=hasTable(ctx.sql,'request_review_epochs') ? ctx.sql.prepare('SELECT after_at FROM request_review_epochs WHERE employee_id=?').get(id)?.after_at : -1;
    return row.supervisor_id === id && row.created_at > (epoch ?? -1);
};
const group = (kind, member) => member?.batch_id ? `workflow:${kind}:${member.batch_id}` : undefined;
const changeRow = (ctx,id) => hasTable(ctx.sql,'approved_change_requests') ? ctx.sql.prepare('SELECT * FROM approved_change_requests WHERE id=?').get(id) : null;
// An employee number may be reissued. Compare the source document, never
// the later decision timestamp, with the last removal of each identity.
function sameIdentity(ctx,id,createdAt) {
    if (!table(ctx,'request_review_epochs')) return true;
    const cutoff=cachedRead(ctx,'epoch:'+id,()=>ctx.sql.prepare('SELECT after_at FROM request_review_epochs WHERE employee_id=?').get(id)?.after_at);
    return cutoff == null || createdAt > cutoff;
}
function activeProxy(ctx,row,id) {
    return row.applicant_role==='supervisor_proxy' && row.applicant_id===id &&
        row.approval_mode!=='admin_paper_approved' && sameIdentity(ctx,row.employee_id,row.created_at) &&
        sameIdentity(ctx,id,row.created_at) && cachedRead(ctx,'proxy:'+JSON.stringify([id,row.employee_id]),()=>
            table(ctx,'supervisor_assignments')
                ? Boolean(ctx.sql.prepare('SELECT 1 FROM supervisor_assignments WHERE employee_id=? AND supervisor_id=?').get(row.employee_id,id))
                : Boolean(ctx.db.getSupervisors?.().isAssigned(id,row.employee_id)));
}
function notify(ctx,record,recipient,kind,row,title,body,scope,member) {
    if (!recipient || recipient === 'system' || recipient === 'api') return;
    if (!sameIdentity(ctx,recipient,row.proposed_at ?? row.created_at)) return;
    ctx.emit({ recipient, category:kind, title, body, target:target(kind,row,scope), subjectId:row.id,
        groupKey:member?.creator_id === recipient ? group(kind,member) : undefined, key:`workflow:${record.id}:${kind}:${row.id}:${recipient}` });
}
function onAudit(ctx,record) {
    readCaches.delete(ctx);
    if (record.success === false || record.success === 0 || typeof record.action !== 'string') return;
    const kind = record.target_type === 'leave_request' ? 'leave' : record.target_type === 'overtime_request' ? 'overtime' : null;
    if (!kind && record.target_type !== 'approved_change_request') return;
    if (!kind) {
        const change = changeRow(ctx,record.target_id);
        if (!change || !['approved_change_returned','approved_change_closed','approved_change_completed'].includes(record.action) || change.proposer_id === record.actor_id) return;
        const result=change.status==='closed'?'已結案（未執行）':statuses[change.status] || change.status;
        notify(ctx,record,change.proposer_id,'changes',change,`${labels.changes}${result}`,`原單 ${change.request_id}`,'review');
        return;
    }
    const row = rowFor(ctx,kind,record.target_id);
    if (!row) return;
    const after = parse(record.after_data), before = parse(record.before_data);
    const create = ['create','supervisor_proxy_create'].includes(record.action);
    if (create) {
        init(ctx.sql);
        ctx.sql.prepare(`INSERT INTO notification_workflow_subjects(kind,subject_id,creator_id,batch_id) VALUES(?,?,?,?)
            ON CONFLICT(kind,subject_id) DO UPDATE SET creator_id=COALESCE(creator_id,excluded.creator_id),batch_id=COALESCE(batch_id,excluded.batch_id)`)
            .run(kind,row.id,record.actor_id || row.applicant_id || null,after.batchSize === 1 ? null : after.batchId || record.batchId || null);
    }
    let member = membership(ctx,kind,row.id);
    // Existing paper/proxy applications retain their actual creator when the original audit is still available.
    if (!member && hasTable(ctx.sql,'audit_logs')) {
        const original=ctx.sql.prepare("SELECT actor_id,after_json FROM audit_logs WHERE target_type=? AND target_id=? AND action IN ('create','supervisor_proxy_create') AND success=1 ORDER BY id LIMIT 1").get(record.target_type,row.id);
        if (original) {
            init(ctx.sql);
            const originalAfter=parse(original.after_json);
            ctx.sql.prepare('INSERT OR IGNORE INTO notification_workflow_subjects VALUES(?,?,?,?)').run(kind,row.id,original.actor_id || null,originalAfter.batchSize === 1 ? null : originalAfter.batchId || null);
            member=membership(ctx,kind,row.id);
        }
    }
    // Initial handoff, rejection and withdrawal also write a supervisor audit.
    // Only a genuine reopening or the independent decision is a separate result.
    const reopened=kind === 'overtime' && row.status === 'pending_additional' && after.reconciliationRequired === true &&
        (record.action === 'overtime_additional_trigger' || record.action === 'overtime_additional_refresh' && before.status === 'approved');
    const known = create || reopened || ['approve','reject','withdraw','cancel','correct','approved_correct','approved_void','supervisor_proxy_withdraw','overtime_additional_decision'].includes(record.action);
    if (!known) return;
    const recipients = new Map();
    recipients.set(row.employee_id,'mine');
    const paper = row.approval_mode === 'admin_paper_approved';
    const creator = member?.creator_id || row.applicant_id;
    if (creator && creator !== row.employee_id) {
        if (paper) recipients.set(creator,'admin');
        else if (activeProxy(ctx,row,creator)) recipients.set(creator,'proxy');
    }
    const policy=!create && workflow(ctx,kind,row);
    if (!create) for (const person of policy?.reviewers || []) {
        if (!person.revoked && person.decision !== 'pending' && !recipients.has(person.id)) recipients.set(person.id,'review');
    }
    if (!create && !paper && !policy && row.supervisor_decision && reviewer(ctx,kind,row,row.supervisor_id) && !recipients.has(row.supervisor_id)) recipients.set(row.supervisor_id,'review');
    const extra=!create && kind === 'overtime' && ctx.db.getConditionalOvertimeReview?.().detail(row.id);
    for (const vote of extra?.reviewerVotes || []) {
        if (extra.eligibleReviewerIds?.includes(vote.reviewerId) && !recipients.has(vote.reviewerId)) recipients.set(vote.reviewerId,'review');
    }
    const corrected = ['correct','approved_correct'].includes(record.action);
    const title = `${labels[kind]}${corrected ? '已更正' : reopened ? '原已核准，待重新複核' : statuses[row.status] || row.status}`;
    for (const [id,scope] of recipients) {
        // The submitter already receives the successful action response. Proxy targets still need notice.
        const batchReceipt=create && scope==='proxy' && member?.batch_id;
        if (id === record.actor_id && !batchReceipt && !reopened) continue;
        notify(ctx,record,id,kind,row,title,brief(row),scope,member);
    }
}
function tasks(ctx) {
    if (!['employee','admin','system_admin'].includes(ctx.role) || ctx.session?.impersonation?.active) return [];
    const result = [];
    const canReassign=ctx.role === 'system_admin' || ctx.role === 'admin' && permission(ctx,'admin.overtime.conditionalSettings');
    const add = (kind,row,scope,title) => result.push({ key:`workflow:${kind}:${row.id}:${scope}`,category:kind,title,body:brief(row),target:target(kind,row,scope),createdAt:row.created_at || row.proposed_at || ctx.now });
    for (const kind of ['leave','overtime']) {
        const query = kind === 'leave' ? ctx.db.queryLeaveRequests : ctx.db.queryOvertimeRequests;
        const scoped = ctx.role === 'employee' ? [query({status:'pending_supervisor',supervisorId:ctx.userId,limit:null})] : [];
        if (kind === 'leave' && permission(ctx,'admin.leave.review')) scoped.push(query({status:'pending_admin',limit:null}));
        if (kind === 'overtime' && (ctx.role === 'employee' || canReassign)) scoped.push(query({status:'pending_additional',
            ...(canReassign ? {} : {additionalReviewerId:ctx.userId}),limit:null}));
        const rows = [...new Map(scoped.flat().map(row=>[row.id,row])).values()];
        for (const row of rows) {
            if (row.status === 'pending_supervisor' && ctx.db.getReviewWorkflow?.().canReview(kind,row,ctx.userId)) add(kind,row,'review',`${labels[kind]}待您審核`,row.employee_id);
            if (kind === 'leave' && row.status === 'pending_admin' && permission(ctx,'admin.leave.review')) add(kind,row,'admin','請假待管理部終審',row.employee_id);
            if (kind === 'overtime' && row.status === 'pending_additional') {
                const store = ctx.db.getConditionalOvertimeReview?.(), detail = store?.detail(row.id);
                if (ctx.role === 'employee' && store?.canReview(row,ctx.userId)) add(kind,row,'review','週六加班待您額外複核',row.employee_id);
                else if (detail && !(detail.eligibleReviewerIds || []).length && canReassign) add(kind,row,'admin','週六加班缺複核人，待改派',row.employee_id);
            }
        }
    }
    const changesPermissions=['leave','overtime'].flatMap(kind=>['correction','void'].map(action=>({kind,action})))
        .filter(p=>ctx.role === 'admin' && permission(ctx,p.kind === 'leave' ? 'admin.leave.review' : 'admin.overtime.view') && permission(ctx,`admin.${p.kind}.${p.action === 'void' ? 'approvedVoid' : 'approvedCorrect'}`));
    if (changesPermissions.length && hasTable(ctx.sql,'approved_change_requests')) for (const row of ctx.sql.prepare("SELECT * FROM approved_change_requests WHERE status='pending' AND ("+changesPermissions.map(()=>'(kind=? AND action=?)').join(' OR ')+')').all(...changesPermissions.flatMap(p=>[p.kind,p.action]))) {
        add('changes',row,'admin',`${labels[row.kind]}${row.action === 'void' ? '作廢' : '更正'}需求待處理`,row.employee_id);
    }
    return result;
}
function visible(ctx,item) {
    const t = item.target || {}, kind=t.kind;
    if (kind === 'changes') {
        const row=cachedRead(ctx,'change:'+t.id,()=>changeRow(ctx,t.id));
        return Boolean(row && sameIdentity(ctx,ctx.userId,row.proposed_at) && (row.proposer_id === ctx.userId || permission(ctx,row.kind === 'leave' ? 'admin.leave.review' : 'admin.overtime.view')));
    }
    if (!['leave','overtime'].includes(kind)) return false;
    const row=readRow(ctx,kind,t.id);
    if (!row) return false;
    if (!sameIdentity(ctx,ctx.userId,row.created_at)) return false;
    if (row.employee_id === ctx.userId) return true;
    const admin=permission(ctx,kind === 'leave' ? 'admin.leave.review' : 'admin.overtime.view');
    if (row.approval_mode === 'admin_paper_approved' && t.scope !== 'review') return admin;
    // A proxy receipt and its batch projection require a live delegation, even
    // when this actor also has an independent vote or administrative role.
    if (t.scope === 'proxy' || !t.scope && row.applicant_id === ctx.userId) return activeProxy(ctx,row,ctx.userId);
    if (admin) return true;
    if (table(ctx,'request_review_policies') && table(ctx,'request_review_votes')) {
        const allowed=cachedRead(ctx,'reviewer:'+kind+':'+row.id,()=>{
            const policy=ctx.sql.prepare('SELECT 1 FROM request_review_policies WHERE kind=? AND request_id=?').get(kind,row.id);
            if(policy) return Boolean(ctx.sql.prepare('SELECT 1 FROM request_review_votes WHERE kind=? AND request_id=? AND reviewer_id=? AND revoked=0').get(kind,row.id,ctx.userId));
            const epoch=table(ctx,'request_review_epochs') ? ctx.sql.prepare('SELECT after_at FROM request_review_epochs WHERE employee_id=?').get(ctx.userId)?.after_at : -1;
            return row.supervisor_id === ctx.userId && row.created_at > (epoch ?? -1);
        });
        if(allowed) return true;
    } else if (reviewer(ctx,kind,row,ctx.userId)) return true;
    if (kind === 'overtime') {
        const detail=conditional(ctx,row.id);
        if(!detail) return false;
        if(!table(ctx,'overtime_additional_reviews')) return Boolean(detail.eligibleReviewerIds?.includes(ctx.userId));
        return cachedRead(ctx,'conditional-visible:'+row.id,()=>{
            if(!(detail.reviewerIds || []).includes(ctx.userId) || [row.employee_id,row.applicant_id].includes(ctx.userId)) return false;
            const epoch=table(ctx,'request_review_epochs') ? ctx.sql.prepare('SELECT after_at FROM request_review_epochs WHERE employee_id=?').get(ctx.userId)?.after_at : -1;
            if((epoch ?? -1) >= detail.assignedAt) return false;
            if(table(ctx,'request_review_votes') && ctx.sql.prepare("SELECT 1 FROM request_review_votes WHERE kind='overtime' AND request_id=? AND reviewer_id=? AND decision='approved'").get(row.id,ctx.userId)) return false;
            if(table(ctx,'overtime_approval_steps') && ctx.sql.prepare("SELECT 1 FROM overtime_approval_steps WHERE request_id=? AND reviewer_id=? AND reviewer_role='supervisor' AND status='approved'").get(row.id,ctx.userId)) return false;
            return true;
        });
    }
    return false;
}
function batch(ctx,groupKey) {
    const match=/^workflow:(leave|overtime):(.+)$/.exec(groupKey || '');
    if (!match || !hasTable(ctx.sql,'notification_workflow_subjects')) return [];
    const employees=new Map(ctx.db.loadEmployees().map(e=>[e.id,e.name]));
    return ctx.sql.prepare('SELECT * FROM notification_workflow_subjects WHERE kind=? AND batch_id=? AND creator_id=? ORDER BY subject_id').all(match[1],match[2],ctx.userId).flatMap(m=>{
        const row=readRow(ctx,match[1],m.subject_id);
        if (!row || !visible(ctx,{target:target(match[1],row,'proxy')})) return [];
        return [{subjectId:row.id,name:employees.get(row.employee_id) || row.employee_id,status:row.status,
            reopened:match[1] === 'overtime' && row.status === 'pending_additional' && conditional(ctx,row.id)?.reconciliationRequired === true,
            target:target(match[1],row,row.employee_id === ctx.userId ? 'mine' : row.approval_mode === 'admin_paper_approved' ? 'admin' : 'proxy')}];
    });
}
function currentTarget(ctx,t) {
    if(!['leave','overtime'].includes(t.kind)) return t;
    const row=readRow(ctx,t.kind,t.id);
    return row ? target(t.kind,row,t.scope) : t;
}
module.exports = {init,onAudit,tasks,visible,batch,currentTarget};
