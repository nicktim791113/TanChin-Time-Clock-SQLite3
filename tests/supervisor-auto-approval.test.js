'use strict';
const { fetchConfirmedReview } = require('./fixtures/confirmed-review');

const assert = require('node:assert/strict');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { startFixture } = require('./fixtures/browser-server');

test('proxy auto approval requires explicit eligible selection and records real workflow votes atomically', async t => {
    const f=await startFixture(),{db}=f,sql=new Database(f.databasePath);
    t.after(async()=>{sql.close();await f.close();});
    db.setSetting('browserSecuritySettings',{deviceBindingEnabled:false});
    db.setSetting('developerImpersonationEnabled',true);
    const audit=entry=>({...entry,actor_id:'fixture',actor_role:'system'});
    for(const employeeId of ['E001','A002']) db.getSupervisors().saveAssignments({
        employeeId,supervisorIds:['A001'],reason:'Fixture proxy grant',
        revision:db.getSupervisors().assignmentsState().employees.find(row=>row.id===employeeId).revision
    },audit);
    const setPolicy=(employeeId,supervisorIds,mode='any',requiredSupervisorIds=[])=>db.getReviewSupervisors().saveBatch({
        employeeIds:[employeeId],supervisorIds,mode,requiredSupervisorIds,confirmReview:true,confirmClear:!supervisorIds.length,
        reason:'Fixture policy',revisions:{[employeeId]:db.getReviewSupervisors().state().employees.find(row=>row.id===employeeId).revision}
    },audit);
    setPolicy('E001',['A001','D001']); setPolicy('A002',['D001']);
    const api=async(path,token,body, raw = false)=>{
        const response=await (raw ? fetch : fetchConfirmedReview)(f.url+'/api/browser'+path,{method:body?'POST':'GET',
            headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:body?JSON.stringify(body):undefined});
        return {status:response.status,...await response.json()};
    };
    const login=async(id,role='employee')=>{
        let result=await api('/login','',{employeeId:id,secret:id==='E001'?'employee-card':id+'-test-password',role:'account'});
        if(result.dashboard.role==='workspace')result=await api('/workspace',result.token,{role});
        assert.equal(result.status,200,JSON.stringify(result));return result.token;
    };
    const token=await login('A001'),self=await login('E001'),developer=await login('D001','developer');
    const employees=(await api('/employee/supervisor?month=2035-02',token)).proxy.employees;
    assert.equal(employees.find(row=>row.id==='E001').canAutoApprove,true);
    assert.equal(employees.find(row=>row.id==='A002').canAutoApprove,false);
    let dateIndex=1;
    const body=(kind,extra={})=>{
        const date='2035-02-'+String(dateIndex++).padStart(2,'0');
        return {employeeIds:['E001'],startDate:date,endDate:date,startTime:'09:00',endTime:'10:00',durationHours:1,breakMinutes:0,
            leaveTypeId:'personal',reason:'Employee business reason',proxyReason:'Employee requested assistance',confirmApproval:true,...extra};
    };
    const create=(kind,value,raw=false)=>api('/employee/supervisor/'+kind,token,value,raw);
    for(const kind of ['leave','overtime']) {
        const query=kind==='leave'?db.queryLeaveRequests:db.queryOvertimeRequests;
        const get=kind==='leave'?db.getLeaveRequestById:db.getOvertimeRequestById;
        const ordinary=await create(kind,body(kind));
        assert.equal(ordinary.status,200,JSON.stringify(ordinary));
        assert.equal(get(ordinary.requestId).status,'pending_supervisor');
        assert.ok(db.getReviewWorkflow().state(kind,ordinary.requestId).reviewers.every(row=>row.decision==='pending'));
        const batch=body(kind,{employeeIds:['E001','A002'],autoApproveEmployeeIds:['E001']});
        const approved=await create(kind,batch);
        assert.equal(approved.status,200,JSON.stringify(approved));
        const records=approved.requestIds.map(get);
        assert.equal(records.find(row=>row.employee_id==='E001').status,kind==='leave'?'pending_admin':'approved');
        assert.equal(records.find(row=>row.employee_id==='A002').status,'pending_supervisor');
        const vote=db.getReviewWorkflow().state(kind,records[0].id);
        assert.equal(vote.reviewers.find(row=>row.id==='A001').decision,'approved');
        assert.equal(vote.reviewers.find(row=>row.id==='D001').decision,'pending');
        const log=db.queryAuditLogs({limit:100}).find(row=>row.target_id===records[0].id&&row.action==='supervisor_proxy_create');
        assert.equal(log.after_data.autoApproveRequested,true);
        assert.equal(log.after_data.proxy_reason,batch.proxyReason);
        for(const selected of [null,'E001',['E001','E001'],['D001'],['A002']]) {
            const count=query({limit:null}).length;
            const rejected=await create(kind,body(kind,{autoApproveEmployeeIds:selected}));
            assert.ok([400,403].includes(rejected.status),JSON.stringify(rejected));
            assert.equal(query({limit:null}).length,count);
        }
        const mixed=body(kind,{employeeIds:['E001','A002'],autoApproveEmployeeIds:['E001','A002']});
        const before=query({limit:null}).length;
        assert.equal((await create(kind,mixed,true)).status,403);
        assert.equal(query({limit:null}).length,before);
    }
    setPolicy('E001',['A001','D001'],'required',['A001']);
    assert.equal((await api('/employee/supervisor?month=2035-02',token)).proxy.employees.find(row=>row.id==='E001').canAutoApprove,false);
    assert.equal((await create('leave',body('leave',{autoApproveEmployeeIds:['E001']}),true)).status,403);
    assert.equal((await create('leave',body('leave'))).status,200);
    setPolicy('E001',[]);
    const blocked=(await api('/employee/supervisor?month=2035-02',token)).proxy.employees.find(row=>row.id==='E001');
    assert.equal(blocked.canSubmitRequest,false);
    assert.match(blocked.autoApproveHint,/尚未設定/);
    assert.equal((await create('overtime',body('overtime'))).status,409);
    setPolicy('E001',['A001']);
    setPolicy('A002',['A001']);
    const counts=()=>['leave_requests','leave_approval_steps','request_review_policies','request_review_votes','audit_logs']
        .map(table=>sql.prepare('SELECT COUNT(*) n FROM '+table).get().n);
    const beforeFailure=counts();
    sql.exec("CREATE TRIGGER fail_auto_batch BEFORE INSERT ON audit_logs WHEN NEW.action='supervisor_proxy_create' AND json_extract(NEW.after_json,'$.employee_id')='A002' BEGIN SELECT RAISE(ABORT,'fixture rollback'); END");
    assert.equal((await create('leave',body('leave',{employeeIds:['E001','A002'],autoApproveEmployeeIds:['E001','A002']}))).status,500);
    assert.deepEqual(counts(),beforeFailure);
    sql.exec('DROP TRIGGER fail_auto_batch');
    const grants=db.getSupervisors();
    grants.saveAssignments({employeeId:'E001',supervisorIds:['A001','D001'],reason:'Second eligible proxy',
        revision:grants.assignmentsState().employees.find(row=>row.id==='E001').revision},audit);
    setPolicy('E001',['A001','D001']);
    const other=await login('D001');
    const nonFirst=await api('/employee/supervisor/leave',other,body('leave',{autoApproveEmployeeIds:['E001']}));
    assert.equal(nonFirst.status,200,JSON.stringify(nonFirst));
    assert.equal(sql.prepare("SELECT reviewer_id FROM leave_approval_steps WHERE request_id=? AND reviewer_role='supervisor'").get(nonFirst.requestId).reviewer_id,'D001');
    const manual=await create('leave',body('leave'));
    assert.equal(manual.status,200,JSON.stringify(manual));
    assert.equal((await api('/employee/leave/supervisor-decision',other,{requestId:manual.requestId,decision:'approved',comment:'Actual final supervisor'})).status,200);
    assert.equal(sql.prepare("SELECT reviewer_id FROM leave_approval_steps WHERE request_id=? AND reviewer_role='supervisor'").get(manual.requestId).reviewer_id,'D001');
    assert.equal(db.getReviewWorkflow().state('leave',manual.requestId).reviewers.find(row=>row.id==='A001').decision,'pending');
    const own=body('overtime');
    delete own.employeeIds;
    assert.equal((await api('/employee/overtime/request',self,own)).status,200);
    assert.equal(db.queryOvertimeRequests({employeeId:'E001',limit:null}).find(row=>row.start_at===Date.parse(own.startDate+'T09:00:00+08:00')).status,'pending_supervisor');
    assert.equal((await api('/developer/impersonation/start',developer,{targetRole:'employee',targetEmployeeId:'A001',systemPassword:'0000'})).status,200);
    assert.equal((await api('/employee/supervisor/overtime',developer,body('overtime',{autoApproveEmployeeIds:['E001']}), true)).status,403);
});
