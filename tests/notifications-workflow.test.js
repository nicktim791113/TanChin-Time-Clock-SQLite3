'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const Database=require('better-sqlite3');
const service=require('../notifications-workflow');
function fixture(t) {
    const sql=new Database(':memory:'); t.after(()=>sql.close()); service.init(sql);
    sql.exec('CREATE TABLE approved_change_requests(id TEXT,kind TEXT,request_id TEXT,employee_id TEXT,proposer_id TEXT,status TEXT,action TEXT,created_at INTEGER)');
    const rows={leave:[],overtime:[]},policies=new Map(),details=new Map(),sent=[],permissions=new Set();
    const db={getLeaveRequestById:id=>rows.leave.find(r=>r.id===id),getOvertimeRequestById:id=>rows.overtime.find(r=>r.id===id),
        queryLeaveRequests:filters=>rows.leave.filter(r=>!filters.status||r.status===filters.status),queryOvertimeRequests:filters=>rows.overtime.filter(r=>!filters.status||r.status===filters.status),loadEmployees:()=>[{id:'e1',name:'甲'},{id:'e2',name:'乙'}],
        getReviewWorkflow:()=>({state:(k,id)=>policies.get(id),canReview:(k,r,id)=>r.status==='pending_supervisor' && id!==r.employee_id && Boolean(policies.get(r.id)?.reviewers.some(p=>p.id===id&&!p.revoked&&p.decision==='pending'))}),
        getConditionalOvertimeReview:()=>({detail:id=>details.get(id),canReview:(r,id)=>r.status==='pending_additional'&&Boolean(details.get(r.id)?.eligibleReviewerIds.includes(id))}),
        getSupervisors:()=>({isAssigned:id=>['boss','proxy'].includes(id)})};
    const ctx={sql,db,now:1800000000000,userId:'boss',role:'employee',can:p=>permissions.has(p),emit:i=>sent.push(i)};
    const row=(kind,id,employee='e1',status='pending_supervisor',extra={})=>{const r={id,employee_id:employee,applicant_id:employee,status,start_at:1800000000000,created_at:1700000000000,...extra};rows[kind].push(r);return r;};
    const audit=(kind,r,action,extra={})=>service.onAudit(ctx,{id:sent.length+1,actor_id:'boss',target_type:kind+'_request',target_id:r.id,action,...extra});
    return {ctx,rows,policies,details,sent,permissions,row,audit};
}
test('true batch membership survives module reinitialization and mixed results include unfinished members',t=>{
    const f=fixture(t),a=f.row('leave','a','e1','pending_admin',{applicant_id:'boss',applicant_role:'supervisor_proxy'}),b=f.row('leave','b','e2','pending_supervisor',{applicant_id:'boss',applicant_role:'supervisor_proxy'});
    f.audit('leave',a,'supervisor_proxy_create',{after_data:{batchId:'batch-a'}});
    f.audit('leave',b,'supervisor_proxy_create',{after_data:{batchId:'batch-a'}});
    const c=f.row('leave','c','e2','pending_admin',{applicant_id:'boss'});f.audit('leave',c,'supervisor_proxy_create',{after_data:{batchId:'batch-b'}});
    service.init(f.ctx.sql);a.status='approved';f.audit('leave',a,'approve',{actor_id:'manager'});
    assert.equal(f.sent.at(-1).groupKey,'workflow:leave:batch-a');
    assert.deepEqual(service.batch(f.ctx,'workflow:leave:batch-a').map(r=>[r.subjectId,r.status]),[['a','approved'],['b','pending_supervisor']]);
    assert.equal(service.batch({...f.ctx,userId:'stranger'},'workflow:leave:batch-a').length,0);
    f.permissions.add('admin.leave.review');assert.equal(service.batch({...f.ctx,userId:'e1'},'workflow:leave:batch-a').length,0);
    assert.equal(f.sent.filter(i=>i.recipient==='e1'&&i.title.includes('待管理部')).length,1);
    assert(f.sent.some(i=>i.recipient==='boss'&&i.title.includes('待管理部')&&i.target.scope==='proxy'));
    assert(f.sent.filter(i=>i.recipient==='e1').every(i=>!i.groupKey));
});
test('auto approval and paper overtime retain the real nonfinal status; paper creator receives subsequent corrections',t=>{
    const f=fixture(t),r=f.row('overtime','o','e1','pending_additional',{approval_mode:'admin_paper_approved'});
    f.audit('overtime',r,'create',{batchId:'paper-batch'});
    assert(f.sent[0].title.includes('待額外複核'));assert(!f.sent[0].title.includes('已核准'));
    f.audit('overtime',r,'correct',{actor_id:'other-admin'});
    assert(f.sent.some(i=>i.recipient==='boss'&&i.title==='加班已更正'));
    f.ctx.userId='boss';assert.equal(service.visible(f.ctx,f.sent.at(-1)),false);
    f.permissions.add('admin.overtime.view');assert.equal(service.visible(f.ctx,f.sent.at(-1)),true);
});
test('tasks show only outstanding eligible votes, final leave review and actionable additional review',t=>{
    const f=fixture(t),r=f.row('leave','l');
    f.policies.set('l',{reviewers:[{id:'boss',decision:'approved'},{id:'other',decision:'pending'}]});
    assert.equal(service.tasks(f.ctx).length,0);
    f.policies.get('l').reviewers[0].decision='pending';assert.equal(service.tasks(f.ctx).length,1);
    r.status='pending_admin';assert.equal(service.tasks(f.ctx).length,0);
    f.permissions.add('admin.leave.review');assert.equal(service.tasks(f.ctx)[0].target.scope,'admin');
    const o=f.row('overtime','o','e2','pending_additional');f.details.set(o.id,{eligibleReviewerIds:['boss']});
    assert(service.tasks(f.ctx).some(x=>x.title.includes('待您額外複核')));
    o.status='approved';assert(!service.tasks(f.ctx).some(x=>x.category==='overtime'));
});
test('blocked independent reviewer task requires current settings permission',t=>{
    const f=fixture(t);f.row('overtime','o','e1','pending_additional');f.details.set('o',{eligibleReviewerIds:[]});
    assert.equal(service.tasks(f.ctx).length,0);f.ctx.role='admin';f.permissions.add('admin.overtime.conditionalSettings');
    assert(service.tasks(f.ctx)[0].title.includes('待改派'));
});
test('system administrator only gets genuinely permitted missing-reviewer reassignment task',t=>{
    const f=fixture(t);f.ctx.role='system_admin';f.row('overtime','o','e1','pending_additional');f.details.set('o',{eligibleReviewerIds:[]});
    f.row('leave','l','e2','pending_admin');assert.equal(service.tasks(f.ctx).length,1);
    assert(service.tasks(f.ctx)[0].title.includes('待改派'));
    assert.equal(service.tasks({...f.ctx,role:'developer'}).length,0);
    f.details.set('o',{eligibleReviewerIds:['boss']});assert.equal(service.tasks(f.ctx).length,0);
    f.ctx.role='admin';f.permissions.add('admin.overtime.conditionalSettings');assert.equal(service.tasks(f.ctx).length,0);
});
test('change results go to proposer; task follows exact correction or void permission',t=>{
    const f=fixture(t);f.ctx.sql.prepare('INSERT INTO approved_change_requests VALUES(?,?,?,?,?,?,?,?)').run('c','leave','original','e1','boss','pending','void',10);
    f.permissions.add('admin.leave.approvedCorrect');assert.equal(service.tasks(f.ctx).length,0);
    f.permissions.add('admin.leave.approvedVoid');assert.equal(service.tasks(f.ctx).length,0);
    f.ctx.role='admin';f.permissions.add('admin.leave.review');assert.equal(service.tasks(f.ctx).length,1);
    f.ctx.sql.prepare("UPDATE approved_change_requests SET status='returned'").run();
    service.onAudit(f.ctx,{id:5,target_type:'approved_change_request',target_id:'c',action:'approved_change_returned',summary:'原因'});
    assert.equal(f.sent[0].recipient,'boss');assert(f.sent[0].title.includes('已退回'));
    assert.equal(service.visible({...f.ctx,userId:'e1',can:()=>false},f.sent[0]),false);
});
test('history remains discoverable across workbench roles but revoked reviewers and unrelated accounts lose access',t=>{
    const f=fixture(t),r=f.row('leave','l','e1','approved',{applicant_id:'proxy',applicant_role:'supervisor_proxy'}),item={target:{kind:'leave',id:'l'}};
    assert(service.visible({...f.ctx,userId:'e1',role:'admin'},item));assert(service.visible({...f.ctx,userId:'proxy',role:'admin'},item));
    assert.equal(service.visible(f.ctx,item),false);f.policies.set('l',{reviewers:[{id:'boss',decision:'approved',revoked:0}]});assert(service.visible(f.ctx,item));
    f.policies.get('l').reviewers[0].revoked=1;assert.equal(service.visible(f.ctx,item),false);
    f.rows.leave=[];assert.equal(service.visible({...f.ctx,userId:r.employee_id},item),false);
});
test('evidence-only refresh is quiet and reopening reflects pending review rather than approval',t=>{
    const f=fixture(t),r=f.row('overtime','o','e1','pending_additional');
    f.audit('overtime',r,'overtime_additional_refresh',{before_data:{status:'pending'},after_data:{status:'pending'}});assert.equal(f.sent.length,0);
    f.audit('overtime',r,'overtime_additional_refresh',{before_data:{status:'approved'},after_data:{status:'pending',reconciliationRequired:true}});
    assert.equal(f.sent[0].title,'加班原已核准，待重新複核');
});
test('Saturday stage changes, rejection and reassignment do not duplicate the original decision',t=>{
    const f=fixture(t),r=f.row('overtime','sat','e1','pending_additional');
    f.audit('overtime',r,'overtime_additional_refresh',{before_data:{status:'waiting_supervisor'},after_data:{status:'pending'}});
    f.audit('overtime',r,'approve');
    f.audit('overtime',r,'overtime_additional_reassign',{actor_id:'admin'});
    assert.deepEqual(f.sent.map(i=>i.title),['加班待額外複核']);
    r.status='rejected';
    f.audit('overtime',r,'overtime_additional_rejected');
    f.audit('overtime',r,'reject');
    assert.deepEqual(f.sent.map(i=>i.title),['加班待額外複核','加班已駁回']);
});
test('real required-review workflow keeps intermediate votes nonfinal and tasks scoped by stage',t=>{
    const f=fixture(t),sql=f.ctx.sql;
    sql.exec("CREATE TABLE employees(id TEXT PRIMARY KEY); INSERT INTO employees VALUES('e1'),('boss'),('other')");
    const workflow=require('../review-workflow').createReviewWorkflow(sql);
    f.ctx.db.getReviewWorkflow=()=>workflow;
    const r=f.row('leave','real');
    workflow.snapshot('leave',r,{mode:'required',supervisorIds:['boss','other'],requiredSupervisorIds:['boss','other']});
    assert.equal(service.tasks(f.ctx).length,1);
    assert.equal(workflow.vote('leave',r,'boss','approved','PRIVATE REVIEW COMMENT',f.ctx.now),'pending');
    f.audit('leave',r,'approve',{summary:'PRIVATE REVIEW COMMENT',after_data:{decision:'approved',reviewPolicy:workflow.state('leave',r.id)}});
    assert(f.sent.every(i=>i.title==='請假待主管審核'));
    assert(f.sent.every(i=>!i.body.includes('PRIVATE REVIEW COMMENT')));
    assert.equal(service.tasks(f.ctx).length,0);
    assert.equal(service.tasks({...f.ctx,userId:'other'}).length,1);
    assert.equal(workflow.vote('leave',r,'other','approved','',f.ctx.now),'approved');r.status='pending_admin';
    f.audit('leave',r,'approve',{actor_id:'other'});
    assert(f.sent.at(-1).title.includes('待管理部終審'));
    assert.equal(service.tasks(f.ctx).length,0);f.permissions.add('admin.leave.review');
    assert.equal(service.tasks(f.ctx)[0].target.scope,'admin');
    workflow.removeEmployees(['boss']);assert.equal(service.visible({...f.ctx},{target:{kind:'leave',id:r.id}}),false);
    f.permissions.clear();assert.equal(service.visible(f.ctx,{target:{kind:'leave',id:r.id}}),false);
});
test('failed audits and exports never emit workflow outcomes',t=>{
    const f=fixture(t),r=f.row('leave','l','e1','approved');
    f.audit('leave',r,'approve',{success:false});f.audit('leave',r,'export');assert.equal(f.sent.length,0);
});
test('auto-approved proxy batch has immediate creator receipt and keeps proxy scope after creator reviewed it',t=>{
    const f=fixture(t),r=f.row('overtime','a','e1','approved',{applicant_id:'boss',applicant_role:'supervisor_proxy',approval_mode:'supervisor_proxy_auto_approved'});
    f.policies.set(r.id,{reviewers:[{id:'boss',decision:'approved'}]});
    f.audit('overtime',r,'supervisor_proxy_create',{after_data:{batchId:'auto'}});
    const receipt=f.sent.find(i=>i.recipient==='boss');assert.equal(receipt.title,'加班已核准');assert.equal(receipt.groupKey,'workflow:overtime:auto');
    f.audit('overtime',r,'approved_correct',{actor_id:'manager'});
    const result=f.sent.filter(i=>i.recipient==='boss').at(-1);assert.equal(result.target.scope,'proxy');assert.equal(result.groupKey,receipt.groupKey);
});
test('actual database audit hook persists grouped proxy outcomes without leaking batch to employees',t=>{
    const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tanchin-notify-workflow-'));
    const db=require('../database');
    let readSql;
    t.after(()=>{readSql?.close();db.close();fs.rmSync(directory,{recursive:true,force:true});});
    db.init(path.join(directory,'isolated.db'));
    db.saveEmployees([{id:'E1',name:'甲',department:'Fixture',card:'card-E1'},{id:'E2',name:'乙',department:'Fixture',card:'card-E2'},{id:'BOSS',name:'主管',department:'Fixture',card:'card-BOSS'}]);
    const start=Date.parse('2026-11-14T08:20:00+08:00');
    const proxy=db.getSupervisors();
    for (const employeeId of ['E1','E2']) proxy.saveAssignments({employeeId,supervisorIds:['BOSS'],reason:'QA',
        revision:proxy.assignmentsState().employees.find(r=>r.id===employeeId).revision},entry=>({...entry,actor_id:'BOSS'}));
    for(const [i,id] of ['E1','E2'].entries()) {
        db.createOvertimeRequest({id:'actual-'+id,employee_id:id,applicant_id:'BOSS',applicant_role:'supervisor_proxy',approval_mode:'supervisor_proxy_auto_approved',
            status:'approved',reason:'Fixture',supervisor_id:'BOSS',supervisor_decision:'approved',supervisor_comment:null,supervisor_decided_at:Date.now(),start_at:start+i*7*86400000,end_at:start+i*7*86400000+3600000,duration_hours:1,break_minutes:0,created_at:Date.now(),updated_at:Date.now()});
        const row=db.getOvertimeRequestById('actual-'+id);
        db.addAuditLog({actor_id:'BOSS',action:'supervisor_proxy_create',target_type:'overtime_request',target_id:row.id,after_data:{...row,batchId:'actual-batch'},summary:'PRIVATE BATCH REASON'});
    }
    const context=id=>({session:{},userId:id,role:'employee',can:()=>false});
    const boss=db.getNotifications().list(context('BOSS'));
    assert.equal(boss.items.filter(i=>i.category==='overtime').length,1);
    assert.equal(boss.items.find(i=>i.category==='overtime').batchSize,2);
    const own=db.getNotifications().list(context('E1')).items.filter(i=>i.category==='overtime');
    assert.equal(own.length,1);assert.equal(own[0].batchSize,undefined);
    assert.equal(own[0].target.id,'actual-E1');assert(!JSON.stringify(own).includes('PRIVATE BATCH REASON'));
    const store=db.getConditionalOvertimeReview();
    store.save({enabled:true,effectiveDate:'2026-11-01',leaveTypeIds:['personal'],reviewerIds:['E2'],revision:store.state().revision,confirm:true,reason:'Fixture rule'},entry=>({...entry,actor_id:'BOSS'}));
    db.createLeaveRequest({id:'late-leave',employee_id:'E1',applicant_id:'E1',leave_type_id:'personal',date_selection_mode:'legacy_range',
        start_at:Date.parse('2026-11-09T09:00:00+08:00'),end_at:Date.parse('2026-11-09T10:00:00+08:00'),duration_hours:1,status:'pending_supervisor',reason:'PRIVATE LATE LEAVE',supervisor_id:'BOSS',approval_mode:'employee_request',created_at:Date.now(),updated_at:Date.now()});
    const reopened=db.getNotifications().list(context('E1')).items.filter(i=>i.title.includes('重新複核'));
    assert.equal(reopened.length,1);
    store.refreshRequest('actual-E1');store.refreshRequest('actual-E1');
    assert.equal(db.getNotifications().list(context('E1')).items.filter(i=>i.title.includes('重新複核')).length,1);
    readSql=new Database(path.join(directory,'isolated.db'));
    const trigger=readSql.prepare("SELECT target_type,after_json FROM audit_logs WHERE target_id='actual-E1' AND action='overtime_additional_trigger'").all();
    assert.equal(trigger.length,1);assert.equal(trigger[0].target_type,'overtime_request');assert.equal(JSON.parse(trigger[0].after_json).reconciliationRequired,true);
    const members=service.batch({...context('BOSS'),db,sql:readSql},'workflow:overtime:actual-batch');
    assert.equal(members.find(m=>m.subjectId==='actual-E1').reopened,true);
    assert.equal(members.find(m=>m.subjectId==='actual-E2').reopened,false);
});
test('single proxy is never grouped and own decisions are quiet, while affected employees receive results',t=>{
    const f=fixture(t),r=f.row('overtime','one','e1','approved',{applicant_id:'boss',applicant_role:'supervisor_proxy'});
    f.audit('overtime',r,'supervisor_proxy_create',{batchId:'request-id',after_data:{batchId:'route-id',batchSize:1}});
    assert.equal(f.sent.filter(i=>i.recipient==='boss').length,0);assert(f.sent.every(i=>!i.groupKey));
    f.audit('overtime',r,'approve');assert.equal(f.sent.filter(i=>i.recipient==='boss').length,0);
    assert(f.sent.some(i=>i.recipient==='e1'&&i.title==='加班已核准'));
});
test('paper sources and revoked creator visibility follow actual employee API relationship',t=>{
    const f=fixture(t),leave=f.row('leave','paper-leave','e1','approved',{approval_mode:'admin_paper_approved',applicant_id:null});
    f.audit('leave',leave,'create');f.audit('leave',leave,'correct',{actor_id:'other'});
    const item=f.sent.find(i=>i.recipient==='boss');assert(item.body.includes('紙本補登'));assert.equal(service.visible(f.ctx,item),false);
    f.permissions.add('admin.leave.review');assert(service.visible(f.ctx,item));f.permissions.clear();assert.equal(service.visible(f.ctx,item),false);
    const overtime=f.row('overtime','paper-overtime','e1','approved',{approval_mode:'admin_paper_approved',applicant_id:'boss',applicant_role:'admin_paper_proxy'});
    f.audit('overtime',overtime,'create');f.audit('overtime',overtime,'correct',{actor_id:'other'});
    const own=f.sent.filter(i=>i.recipient==='boss').at(-1);
    assert.equal(own.target.scope,'admin');assert.equal(service.visible(f.ctx,own),false);
    f.permissions.add('admin.overtime.view');assert(service.visible(f.ctx,own));f.permissions.clear();
    assert.equal(service.visible(f.ctx,{...own,target:{...own.target,scope:'mine'}}),false);
});
test('history uses one lightweight raw SQL snapshot per subject per read context and no enriched getter',t=>{
    const f=fixture(t),sql=f.ctx.sql;
    sql.exec("CREATE TABLE leave_requests(id TEXT, employee_id TEXT, applicant_id TEXT, status TEXT); INSERT INTO leave_requests VALUES('raw','e1',NULL,'approved')");
    f.ctx.db.getLeaveRequestById=()=>{throw Error('Enriched getter must not run on history');};
    const original=sql.prepare.bind(sql);let reads=0;
    sql.prepare=(text)=>{if(text==='SELECT * FROM leave_requests WHERE id=?')reads++;return original(text);};
    const ctx={...f.ctx,userId:'e1'},item={target:{kind:'leave',id:'raw'}};
    for(let i=0;i<100;i++)assert(service.visible(ctx,item));
    assert.equal(reads,1);
});
