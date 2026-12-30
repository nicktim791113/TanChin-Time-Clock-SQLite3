const { fetchConfirmedReview } = require('./fixtures/confirmed-review');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { startFixture } = require('./fixtures/browser-server');

test('custom and complete administrators have identical paper overtime cancellation scope', async t => {
    const { db, url, close } = await startFixture();
    t.after(close);
    const permissions = ['admin.overtime.view', 'admin.overtime.paperCreate', 'admin.overtime.approvedCorrect'];
    db.saveAccountAccessRecord({ employee_id: 'A002', allowed_roles: ['employee', 'admin'], admin_preset: 'custom', admin_permissions: permissions });
    db.saveAccountAccessRecord({ employee_id: 'D001', allowed_roles: ['employee', 'admin', 'developer'], admin_preset: 'complete_admin', admin_permissions: [] });
    const api = async (route, body, token, raw = false) => {
        const response = await (raw ? fetch : fetchConfirmedReview)(url + '/api/browser' + route, {
            method: body ? 'POST' : 'GET',
            headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {})
        });
        return { status: response.status, ...await response.json() };
    };
    const login = async id => {
        const account = await api('/login', { employeeId: id, secret: id + '-test-password', role: 'account' });
        assert.equal(account.status, 200);
        const admin = await api('/workspace', { role: 'admin' }, account.token);
        assert.equal(admin.status, 200);
        assert.ok(permissions.every(code => admin.dashboard.permissions.admin.includes(code)));
        return admin.token;
    };
    const custom = await login('A002'), complete = await login('D001');
    const startAt = Date.parse('2035-01-02T18:00:00+08:00');
    const fixtures = [
        ['paper-shared', 'admin_paper_approved', 'A001', 0],
        ['paper-equivalent', 'admin_paper_approved', 'A001', 1],
        ['online-self', 'self_request', 'E001', 2],
        ['online-proxy', 'supervisor_proxy_auto_approved', 'A001', 3]
    ];
    for (const [id, mode, applicant, day] of fixtures) {
        const start = startAt + day * 86400000;
        db.createOvertimeRequest({
            id, employee_id: 'E001', applicant_id: applicant, approval_mode: mode,
            applicant_role: mode === 'self_request' ? 'self' : mode === 'admin_paper_approved' ? 'admin_paper_proxy' : 'supervisor_proxy',
            start_at: start, end_at: start + 7200000, duration_hours: 2, break_minutes: 0,
            status: 'approved', supervisor_id: 'A001', supervisor_decision: 'approved',
            reason: 'Permission comparison fixture', created_at: start, updated_at: start
        });
    }
    const cancel = '/admin/overtime/paper-approved/cancel';
    for (const token of [custom, complete]) {
        const calendar = await api('/admin/overtime/calendar?month=2035-01&requestId=paper-shared', null, token);
        assert.equal(calendar.status, 200);
        assert.equal(calendar.calendar.request.approval_mode, 'admin_paper_approved');
        assert.equal(calendar.calendar.request.status, 'approved');
        const list = await api('/admin/overtime/requests/query', { startDate: '2035-01-01', endDate: '2035-01-31' }, token);
        assert.equal(list.status, 200);
        assert.ok(list.data.records.some(row => row.id === 'paper-shared' && row.status === 'approved'));
        for (const id of ['online-self', 'online-proxy']) {
            assert.equal((await api(cancel, { requestId: id }, token)).status, 403);
            assert.equal(db.getOvertimeRequestById(id).status, 'approved');
            assert.equal((await api('/admin/overtime/approved-correction?requestId=' + id, null, token)).correction.canCorrect, true);
        }
    }
    for (const [token, id] of [[custom, 'paper-shared'], [complete, 'paper-equivalent']]) {
        assert.equal((await api(cancel, { requestId: id }, token)).status, 200);
        assert.equal(db.getOvertimeRequestById(id).status, 'cancelled');
    }
});

test('approved online corrections require delegated authority, preserve approvals, CAS and immutable history, and roll back audit failures', async t => {
    const f = await startFixture(), sql = new Database(f.databasePath), {db}=f;
    t.after(async()=>{sql.close();await f.close();});
    db.setSetting('browserSecuritySettings',{deviceBindingEnabled:false,gpsRequiredOnPunch:false});
    const api = async(route,body,token, raw = false)=>{const response=await (raw ? fetch : fetchConfirmedReview)(f.url+'/api/browser'+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:response.status,...await response.json()};};
    const login = async(id,role='admin')=>{const account=await api('/login',{employeeId:id,secret:id+'-test-password',role:'account'});return (await api('/workspace',{role},account.token)).token;};
    const start=Date.parse('2035-01-02T18:00:00+08:00');
    const base={employee_id:'E001',applicant_id:'A002',applicant_role:'supervisor_proxy',start_at:start,end_at:start+7200000,duration_hours:1.33,reason:'Original',status:'approved',supervisor_id:'A002',supervisor_decision:'approved',supervisor_comment:'Actual approval',supervisor_decided_at:123,approval_mode:'employee_request',created_at:1,updated_at:1};
    db.createOvertimeRequest({...base,id:'online',approval_mode:'self_request'});
    db.createOvertimeRequest({...base,id:'paper',start_at:start+864000000,end_at:start+871200000,approval_mode:'admin_paper_approved'});
    const admin=await login('A001'),route='/admin/overtime/approved-correction';
    const readOnly=await api(route+'?requestId=online',null,admin);
    assert.equal(readOnly.status,200);assert.equal(readOnly.correction.canCorrect,false);assert.equal(readOnly.correction.history.length,0);
    assert.equal((await api(route,{requestId:'online',revision:readOnly.correction.revision,confirm:true,correctionReason:'Not authorized',reason:'Changed'},admin)).status,403,'full admin does not imply delegated correction');
    db.saveAccountAccessRecord({employee_id:'A002',allowed_roles:['employee','admin'],admin_preset:'custom',admin_permissions:['admin.overtime.approvedCorrect']});
    let delegated=await login('A002');
    assert.equal((await api(route+'?requestId=online',null,delegated)).status,403,'new privilege requires existing view');
    db.saveAccountAccessRecord({employee_id:'A002',allowed_roles:['employee','admin'],admin_preset:'custom',admin_permissions:['admin.overtime.approvedCorrect','admin.overtime.view','admin.leave.approvedCorrect','admin.leave.review']});
    delegated=await login('A002');
    let loaded=await api(route+'?requestId=online',null,delegated);assert.equal(loaded.status,200);
    const original=db.getOvertimeRequestById('online'),steps=sql.prepare('SELECT * FROM overtime_approval_steps WHERE request_id=?').all('online');
    const body={requestId:'online',revision:loaded.correction.revision,correctionReason:'Correct recorded reason',confirm:true,reason:'Corrected'};
    for(const extra of [{correctionReason:''},{employeeId:'A001'},{status:'approved'},{applicant_id:'A001'},{reviewPolicy:{}}]) assert.equal((await api(route,{...body,...extra},delegated)).status,400);
    const saved=await api(route,body,delegated);assert.equal(saved.status,200,JSON.stringify(saved));
    assert.equal(saved.correction.canCorrect,true);assert.equal(saved.correction.record.correctionSummary.count,1);assert.equal(saved.correction.record.correctionSummary.lastActorId,'A002');assert.equal(saved.correction.record.correctionSummary.lastReason,body.correctionReason);
    assert.equal(saved.correction.history.length,1);assert.equal(saved.correction.record.breakMinutes,null);assert.equal(saved.correction.record.duration_hours,1.33);
    assert.deepEqual(sql.prepare('SELECT * FROM overtime_approval_steps WHERE request_id=?').all('online'),steps);
    for(const key of ['employee_id','applicant_id','status','approval_mode','supervisor_id','supervisor_decision','supervisor_comment','supervisor_decided_at'])assert.equal(db.getOvertimeRequestById('online')[key],original[key]);
    assert.equal((await api(route,body,delegated)).status,409);
    assert.equal((await api(route+'?requestId=paper',null,delegated)).status,403);
    loaded=await api(route+'?requestId=online',null,delegated);
    const timed={...body,revision:loaded.correction.revision,startDate:'2035-01-03',endDate:'2035-01-03',startTime:'18:00',endTime:'20:01',breakMinutes:30};
    assert.equal((await api(route,timed,delegated)).status,400);
    const calculated=await api(route,{...timed,confirmLegacyBreak:true,durationHours:999},delegated);assert.equal(calculated.status,200,JSON.stringify(calculated));assert.equal(calculated.correction.record.duration_hours,1.51);
    assert.throws(()=>sql.prepare("UPDATE approved_request_corrections SET reason='changed'").run(),/immutable/);
    assert.throws(()=>sql.prepare('DELETE FROM approved_request_corrections').run(),/immutable/);
    const before=db.getOvertimeRequestById('online'),count=calculated.correction.history.length;
    sql.exec("CREATE TRIGGER reject_correct_audit BEFORE INSERT ON audit_logs WHEN NEW.action='approved_correct' BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END");
    assert.equal((await api(route,{...body,revision:calculated.correction.revision},delegated)).status,500);
    assert.deepEqual(db.getOvertimeRequestById('online'),before);assert.equal(db.getApprovedCorrections().history('overtime','online').length,count);
    sql.exec('DROP TRIGGER reject_correct_audit');
    db.createLeaveRequest({...base,id:'leave-online',applicant_role:'self',leave_type_id:'personal',date_selection_mode:'legacy_range',duration_hours:2});
    const leaveRoute='/admin/leave/approved-correction';
    const leave=await api(leaveRoute+'?requestId=leave-online',null,delegated);assert.equal(leave.status,200,JSON.stringify(leave));
    const leaveSteps=sql.prepare("SELECT * FROM leave_approval_steps WHERE request_id='leave-online'").all();
    const leaveSave=await api(leaveRoute,{requestId:'leave-online',revision:leave.correction.revision,correctionReason:'Clarify reason',confirm:true,reason:'Updated leave reason'},delegated);
    assert.equal(leaveSave.status,200,JSON.stringify(leaveSave));assert.deepEqual(sql.prepare("SELECT * FROM leave_approval_steps WHERE request_id='leave-online'").all(),leaveSteps);
    const leaveTimed={requestId:'leave-online',revision:leaveSave.correction.revision,correctionReason:'Actual daily hours',confirm:true,startDate:'2035-01-04',endDate:'2035-01-04',startTime:'09:00',endTime:'12:00',durationHours:3,dailyHours:[{date:'2035-01-04',hours:3}]};
    const leaveMoved=await api(leaveRoute,leaveTimed,delegated);assert.equal(leaveMoved.status,200,JSON.stringify(leaveMoved));assert.deepEqual(db.getLeaveEntitlements().charges('leave-online'),[{date:'2035-01-04',hours:3}]);
    const beforeLeave=db.getLeaveRequestById('leave-online');
    sql.exec("CREATE TRIGGER reject_leave_history BEFORE INSERT ON approved_request_corrections WHEN NEW.kind='leave' BEGIN SELECT RAISE(ABORT,'fixture history failure'); END");
    assert.equal((await api(leaveRoute,{...leaveTimed,revision:leaveMoved.correction.revision,durationHours:2,dailyHours:[{date:'2035-01-04',hours:2}]},delegated)).status,500);
    assert.deepEqual(db.getLeaveRequestById('leave-online'),beforeLeave);assert.deepEqual(db.getLeaveEntitlements().charges('leave-online'),[{date:'2035-01-04',hours:3}]);
    sql.exec('DROP TRIGGER reject_leave_history');
    const allocationStart=Date.parse('2037-01-01T09:00:00+08:00'),allocationEnd=Date.parse('2037-01-02T18:00:00+08:00');
    db.createLeaveRequest({...base,id:'legacy-daily',approval_mode:'employee_request',leave_type_id:'personal',date_selection_mode:'legacy_range',start_at:allocationStart,end_at:allocationEnd,duration_hours:4,explicit_duration_hours:4,daily_hours:[{date:'2037-01-01',hours:3},{date:'2037-01-02',hours:1}]});
    const legacyLoaded=await api(leaveRoute+'?requestId=legacy-daily',null,delegated);
    assert.deepEqual(legacyLoaded.correction.record.accountingDailyHours,[{date:'2037-01-01',hours:3},{date:'2037-01-02',hours:1}]);assert.deepEqual(legacyLoaded.correction.record.daily_hours,[]);
    const legacySaved=await api(leaveRoute,{requestId:'legacy-daily',revision:legacyLoaded.correction.revision,correctionReason:'Correct daily distribution only',confirm:true,startDate:'2037-01-01',endDate:'2037-01-02',startTime:'09:00',endTime:'18:00',durationHours:4,dailyHours:[{date:'2037-01-01',hours:1},{date:'2037-01-02',hours:3}]},delegated);
    assert.equal(legacySaved.status,200,JSON.stringify(legacySaved));
    const change=legacySaved.correction.history[0];assert.deepEqual(change.before.accountingDailyHours,legacyLoaded.correction.record.accountingDailyHours);assert.deepEqual(change.after.accountingDailyHours,[{date:'2037-01-01',hours:1},{date:'2037-01-02',hours:3}]);assert.equal(change.before.duration_hours,change.after.duration_hours);assert.equal(change.after.date_selection_mode,'legacy_range');assert.deepEqual(db.getLeaveRequestById('legacy-daily').daily_hours,[]);
    const allocationAudit=sql.prepare("SELECT before_json,after_json FROM audit_logs WHERE target_id='legacy-daily' AND action='approved_correct'").get();assert.deepEqual(JSON.parse(allocationAudit.before_json).accountingDailyHours,change.before.accountingDailyHours);assert.deepEqual(JSON.parse(allocationAudit.after_json).accountingDailyHours,change.after.accountingDailyHours);
    const preciseStart=Date.parse('2035-02-01T09:00:00+08:00');
    db.createLeaveRequest({...base,id:'precise-online',leave_type_id:'personal',approval_mode:'employee_request',date_selection_mode:'explicit_segments',leave_segments:[{date:'2035-02-01',startAt:preciseStart,endAt:preciseStart+4*3600000,hours:3.5,breakMinutes:30}]});
    const precise=await api(leaveRoute+'?requestId=precise-online',null,delegated),segment=precise.correction.record.leave_segments[0];
    const preciseSaved=await api(leaveRoute,{requestId:'precise-online',revision:precise.correction.revision,correctionReason:'Correct actual segment',confirm:true,dateSelectionMode:'explicit_segments',leaveSegments:[{...segment,endAt:preciseStart+3*3600000,hours:2.5}]},delegated);
    assert.equal(preciseSaved.status,200,JSON.stringify(preciseSaved));assert.equal(preciseSaved.correction.record.leave_segments[0].id,segment.id);assert.equal(preciseSaved.correction.record.duration_hours,2.5);
    const preciseSnapshot=db.getLeaveRequestById('precise-online');
    assert.equal((await api(leaveRoute,{requestId:'precise-online',revision:preciseSaved.correction.revision,correctionReason:'Invalid downgrade',confirm:true,dateSelectionMode:'legacy_range',startDate:'2035-02-01',endDate:'2035-02-01',startTime:'09:00',endTime:'12:00',durationHours:3},delegated)).status,400);
    assert.deepEqual(db.getLeaveRequestById('precise-online'),preciseSnapshot);
    db.createOvertimeRequest({...base,id:'overlap',approval_mode:'self_request',start_at:Date.parse('2035-01-05T18:00:00+08:00'),end_at:Date.parse('2035-01-05T20:00:00+08:00')});
    assert.equal((await api(route,{...body,revision:calculated.correction.revision,startDate:'2035-01-05',endDate:'2035-01-05',startTime:'19:00',endTime:'21:00',breakMinutes:0},delegated)).status,409);
    const review=db.getReviewSupervisors();
    review.saveBatch({employeeIds:['A001'],supervisorId:'A002',confirmReview:true,reason:'Fixture actual review',revisions:{A001:review.state().employees.find(e=>e.id==='A001').revision}},entry=>({actor_id:'fixture',...entry}));
    const selfToken=await login('A001','employee'),reviewerToken=await login('A002','employee');
    const submitted=await api('/employee/overtime/request',{startDate:'2036-01-10',endDate:'2036-01-10',startTime:'18:00',endTime:'20:00',breakMinutes:30,reason:'Actual employee submission'},selfToken);
    assert.equal(submitted.status,200,JSON.stringify(submitted));
    const actual=db.queryOvertimeRequests({employeeId:'A001',status:'pending_supervisor',limit:null}).find(row=>row.reason==='Actual employee submission');assert.ok(actual);
    assert.equal((await api('/employee/overtime/supervisor-decision',{requestId:actual.id,decision:'approved',comment:'Actual supervisor approval'},reviewerToken)).status,200);
    const actualSteps=sql.prepare('SELECT * FROM overtime_approval_steps WHERE request_id=? ORDER BY id').all(actual.id),actualPolicies=sql.prepare("SELECT * FROM request_review_policies WHERE kind='overtime' AND request_id=?").all(actual.id),actualVotes=sql.prepare("SELECT * FROM request_review_votes WHERE kind='overtime' AND request_id=? ORDER BY reviewer_id").all(actual.id);
    assert.ok(actualSteps.length>0);assert.ok(actualPolicies.length>0);assert.ok(actualVotes.length>0);assert.ok(actualVotes.some(v=>v.decision==='approved'));
    const actualLoaded=await api(route+'?requestId='+encodeURIComponent(actual.id),null,delegated);
    assert.equal((await api(route,{requestId:actual.id,revision:actualLoaded.correction.revision,correctionReason:'Correct actual submitted record',confirm:true,reason:'Corrected actual record'},delegated)).status,200);
    assert.deepEqual(sql.prepare('SELECT * FROM overtime_approval_steps WHERE request_id=? ORDER BY id').all(actual.id),actualSteps);assert.deepEqual(sql.prepare("SELECT * FROM request_review_policies WHERE kind='overtime' AND request_id=?").all(actual.id),actualPolicies);assert.deepEqual(sql.prepare("SELECT * FROM request_review_votes WHERE kind='overtime' AND request_id=? ORDER BY reviewer_id").all(actual.id),actualVotes);
    db.setSetting('systemPassword','correction-fixture');db.setSetting('developerImpersonationEnabled',true);
    const developer=await login('D001','developer');
    assert.equal((await api('/developer/impersonation/start',{targetRole:'admin',targetEmployeeId:'A002',systemPassword:'correction-fixture'},developer)).status,200);
    const simulated=await api(route+'?requestId=online',null,developer);assert.equal(simulated.status,200);assert.equal(simulated.correction.canCorrect,false);
    assert.equal((await api(route,{...body,revision:calculated.correction.revision},developer)).status,403);
    sql.prepare("UPDATE overtime_requests SET status='withdrawn' WHERE id='online'").run();
    assert.equal((await api(route+'?requestId=online',null,delegated)).status,403);
});

test('annual corrections reconcile precise source usage atomically and refuse changes after closure',async t=>{
    const f=await startFixture(),{db}=f,sql=new Database(f.databasePath);t.after(async()=>{sql.close();await f.close();});
    const annual=db.getAnnualLeave(),audit=entry=>({actor_id:'fixture',actor_role:'system_admin',...entry}),context={actorId:'fixture',sessionKey:'fixture'};
    db.saveEmployees(db.loadEmployees().map(e=>({...e,hire_date:'2024-07-01'})));
    const policy=annual.savePolicy({revision:annual.revision(),name:'Fixture policy',leaveTypeId:'annual',period:'calendar_year',prorationBasis:'calendar_month',rounding:'raw',effectiveFrom:'2025-01-01',agreementReference:'Fixture agreement',confirmAnnualLeave:true,reason:'Fixture policy',confirm:true},audit).policy;
    annual.saveService({revision:annual.revision(),employeeId:'E001',serviceDate:'2024-07-01',excludedPeriods:[],dayHours:'8',employmentType:'full_time',entitlementFactor:'1',edgeDateConfirmed:true,verified:true,cutoverDate:'2025-01-01',openingHours:'0',openingExpires:'2025-12-31',takeoverConfirmed:true,openingSource:'Fixture opening',reason:'Fixture service',confirm:true},audit);
    const preview=annual.grantPreview({revision:annual.revision(),policyId:policy.id,employeeIds:['E001'],year:2025,asOf:'2025-12-31',reason:'Fixture grant'},context);
    annual.grantConfirm({previewId:preview.previewId,digest:preview.digest,revision:preview.revision,confirm:true,reason:'Fixture grant',idempotencyKey:'fixture-grant'},audit,context);
    const start=Date.parse('2025-05-20T09:00:00+08:00');
    db.createLeaveRequest({id:'annual-online',employee_id:'E001',applicant_id:'E001',leave_type_id:'annual',start_at:start,end_at:start+9*3600000,duration_hours:8,explicit_duration_hours:8,daily_hours:[{date:'2025-05-20',hours:8}],status:'approved',supervisor_id:'A001',approval_mode:'employee_request',reason:'Original',created_at:1,updated_at:1});
    const store=db.getApprovedCorrections(),current=store.state('leave','annual-online');
    const body={requestId:'annual-online',revision:current.revision,correctionReason:'Correct actual hours',confirm:true};
    const updates={duration_hours:4,explicit_duration_hours:4,daily_hours:[{date:'2025-05-20',hours:4}]};
    store.correct('leave',body,updates,'fixture',audit);
    const compare=require('../annual-leave-calculator').compare;
    assert.equal(compare(annual.balances(['E001'],2025)[0].exact.usedHours,'4'),0);
    const before=db.getLeaveRequestById('annual-online'),charges=db.getLeaveEntitlements().charges('annual-online'),ledger=sql.prepare('SELECT * FROM annual_leave_ledger ORDER BY id').all();
    assert.throws(()=>store.correct('leave',{...body,revision:store.state('leave','annual-online').revision},{...updates,duration_hours:2,explicit_duration_hours:2,daily_hours:[{date:'2025-05-20',hours:2}]},'fixture',()=>{throw Error('audit failure')}),/audit failure/);
    assert.deepEqual(db.getLeaveRequestById('annual-online'),before);assert.deepEqual(db.getLeaveEntitlements().charges('annual-online'),charges);assert.deepEqual(sql.prepare('SELECT * FROM annual_leave_ledger ORDER BY id').all(),ledger);
    const allocations=annual.state(2025).allocations.filter(a=>a.employeeId==='E001'&&a.year===2025);
    const closing=annual.closePreview({revision:annual.revision(),year:2025,asOf:'2026-01-01',closureType:'year_end',reason:'Fixture closure',rows:allocations.map(a=>({allocationId:a.id,mode:'carry',agreementDate:'2025-12-30',evidence:'Fixture agreement'}))},context);
    annual.closeConfirm({previewId:closing.previewId,digest:closing.digest,revision:closing.revision,confirm:true,reason:'Fixture closure',idempotencyKey:'fixture-close'},audit,context);
    const closedState=sql.prepare('SELECT * FROM annual_leave_charge_state ORDER BY account_id,request_id').all(),closedLedger=sql.prepare('SELECT * FROM annual_leave_ledger ORDER BY id').all(),closedHistory=store.history('leave','annual-online'),auditCount=sql.prepare('SELECT COUNT(*) n FROM audit_logs').get().n;
    assert.throws(()=>store.correct('leave',{...body,revision:store.state('leave','annual-online').revision},{...updates,duration_hours:3,explicit_duration_hours:3,daily_hours:[{date:'2025-05-20',hours:3}]},'fixture',audit),/已有結算/);
    assert.deepEqual(db.getLeaveRequestById('annual-online'),before);assert.deepEqual(sql.prepare('SELECT * FROM annual_leave_charge_state ORDER BY account_id,request_id').all(),closedState);assert.deepEqual(sql.prepare('SELECT * FROM annual_leave_ledger ORDER BY id').all(),closedLedger);assert.deepEqual(store.history('leave','annual-online'),closedHistory);assert.equal(sql.prepare('SELECT COUNT(*) n FROM audit_logs').get().n,auditCount);
    // The closed 2025 source must not block new-year usage against its separate,
    // unclosed carry source, even for the same employee and leave type.
    const nextStart=Date.parse('2026-05-20T09:00:00+08:00');
    db.createLeaveRequest({id:'annual-next-year',employee_id:'E001',applicant_id:'E001',leave_type_id:'annual',start_at:nextStart,end_at:nextStart+9*3600000,duration_hours:4,explicit_duration_hours:4,daily_hours:[{date:'2026-05-20',hours:4}],status:'approved',supervisor_id:'A001',approval_mode:'employee_request',reason:'Current year',created_at:2,updated_at:2});
    const nextBody={requestId:'annual-next-year',revision:store.state('leave','annual-next-year').revision,correctionReason:'Current year actual hours',confirm:true};
    store.correct('leave',nextBody,{duration_hours:2,explicit_duration_hours:2,daily_hours:[{date:'2026-05-20',hours:2}]},'fixture',audit);
    assert.equal(db.getLeaveRequestById('annual-next-year').duration_hours,2);assert.equal(compare(annual.balances(['E001'],2026)[0].exact.usedHours,'2'),0);
    const historicalState=sql.prepare("SELECT data_json FROM annual_leave_charge_state WHERE request_id='annual-online'").get();assert.deepEqual(historicalState,closedState.find(row=>row.request_id==='annual-online') && {data_json:closedState.find(row=>row.request_id==='annual-online').data_json});
    // Simulate a reconcile that indirectly changes a different request's closed
    // mapping: the correction must inspect all closed-source usage, not just self.
    const indirectBefore=db.getLeaveRequestById('annual-next-year'),indirectHistory=store.history('leave','annual-next-year');
    sql.exec("CREATE TRIGGER fixture_indirect_closed_mapping AFTER INSERT ON annual_leave_charge_state WHEN NEW.request_id='annual-next-year' BEGIN UPDATE annual_leave_charge_state SET data_json=json_set(data_json,'$[0].date','2025-05-21') WHERE request_id='annual-online'; END");
    try {assert.throws(()=>store.correct('leave',{...nextBody,revision:store.state('leave','annual-next-year').revision},{duration_hours:1,explicit_duration_hours:1,daily_hours:[{date:'2026-05-20',hours:1}]},'fixture',audit),/已有結算/);} finally {sql.exec('DROP TRIGGER fixture_indirect_closed_mapping');}
    assert.deepEqual(db.getLeaveRequestById('annual-next-year'),indirectBefore);assert.deepEqual(store.history('leave','annual-next-year'),indirectHistory);assert.deepEqual(sql.prepare("SELECT data_json FROM annual_leave_charge_state WHERE request_id='annual-online'").get(),historicalState);
    store.correct('leave',{...body,revision:store.state('leave','annual-online').revision},{reason:'Note after closure'},'fixture',audit);

    const voids = db.getApprovedRequestVoids();
    const voidBody = requestId => ({
        requestId, revision: voids.state('leave', requestId).revision, reason: 'Fixture void', confirm: true
    });
    const beforeClosedVoid = db.getLeaveRequestById('annual-online');
    const auditBeforeVoid = sql.prepare('SELECT COUNT(*) n FROM audit_logs').get().n;
    assert.throws(() => voids.voidRequest('leave', voidBody('annual-online'), 'fixture', audit),
        error => error.statusCode === 409 && /已有結算/.test(error.message));
    assert.deepEqual(db.getLeaveRequestById('annual-online'), beforeClosedVoid);
    assert.deepEqual(voids.history('leave', 'annual-online'), []);
    assert.deepEqual(sql.prepare("SELECT data_json FROM annual_leave_charge_state WHERE request_id='annual-online'").get(), historicalState);
    assert.equal(sql.prepare('SELECT COUNT(*) n FROM audit_logs').get().n, auditBeforeVoid);

    const openCharges = db.getLeaveEntitlements().charges('annual-next-year');
    const saved = voids.voidRequest('leave', voidBody('annual-next-year'), 'fixture', audit);
    assert.equal(saved.record.status, 'cancelled');
    assert.deepEqual(saved.history[0].before.accountingDailyHours, openCharges);
    assert.deepEqual(saved.history[0].after.accountingDailyHours, openCharges);
    assert.deepEqual(db.getLeaveEntitlements().charges('annual-next-year'), openCharges);
    assert.equal(compare(annual.balances(['E001'],2026)[0].exact.usedHours,'0'),0);
    assert.deepEqual(sql.prepare("SELECT data_json FROM annual_leave_charge_state WHERE request_id='annual-online'").get(), historicalState);
});
