'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {startNotificationFixture}=require('./fixtures/notification-demo');

test('personal bell isolates accounts, live tasks and group receipts across real HTTP sessions',async t=>{
    const f=await startNotificationFixture();
    t.after(()=>f.close());
    const {api,call,login,leave,ot}=f;
    const root='/notifications',read=root+'/read',prefs=root+'/preferences';
    const boss=await login('A001'),user=await login('E001'),admin=await login('D001','admin');
    const summary=token=>api(root+'?summary=1',token);
    const history=token=>api(root,token);
    const pending=token=>api(root+'?tab=tasks',token);
    await t.test('read-state sync goes only to the same account and carries no document data',{timeout:12000},async()=>{
        const ownSession=await login('A001');
        const readers=[];
        try{
            for(const token of [boss,ownSession,user]){
                const res=await fetch(f.url+'/api/browser/events',{headers:{Authorization:'Bearer '+token}});
                assert.equal(res.status,200);
                const reader=res.body.getReader();
                readers.push(reader);
                assert.match(Buffer.from((await reader.read()).value).toString(),/connected/);
            }
            await api(prefs,boss,{reminders:true,sound:false});
            require('../server').broadcastDataUpdate('notificationTestEnd',{origin:'system'});
            for(const [i,reader] of readers.entries()){
                let frames='';
                while(!frames.includes('notificationTestEnd'))frames+=Buffer.from((await reader.read()).value).toString();
                const events=frames.split('\n').filter(line=>line.startsWith('data:')).map(line=>JSON.parse(line.slice(5)));
                assert.deepEqual(events.filter(e=>e.type==='notifications').map(e=>e.self),i===2?[]:[i===0]);
                assert.doesNotMatch(frames,/A001|E001|sessionToken|subjectId|notificationId|event_key/);
            }
        }finally{
            await Promise.all(readers.map(r=>r.cancel().catch(()=>{})));
            await api('/logout',ownSession,{});
        }
    });
    await t.test('no bearer, impersonated ID and foreign reads cannot access the other inbox',async()=>{
        assert.equal((await call(root,'')).http,401);
        const account=await api(root+'?employeeId=A001&userId=A001',user);
        assert.equal(account.items.some(i=>i.batchSize),false);
        assert.ok(account.items.some(i=>i.target.id===ot.requestIds[0]&&i.title.includes('已核准')));
        assert.deepEqual(account.items.filter(i=>i.target.id===f.selfId).map(i=>i.title),['加班已核准']);
        assert.ok(!(await history(boss)).items.some(i=>i.target.id===f.selfId));
        assert.ok(account.items.some(i=>i.target.id===leave.requestIds[0]&&i.title.includes('已駁回')));
        assert.ok(account.items.some(i=>i.category==='salary'&&i.title.includes('核准金額有調整')));
        assert.doesNotMatch(JSON.stringify(account.items),/A002|QA confidential|NT\$|approvedAmount|requestedAmount|event_key|groupKey/);
        const other=(await history(boss)).items.find(i=>i.category==='overtime');
        for (const body of [{id:other.id},{through:other.id}]) assert.equal((await call(read,user,body)).http,404);
        for (const body of [{id:-1},{id:1,through:1},{id:'1'},{through:1.5},{}]) assert.equal((await call(read,user,body)).http,400);
        assert.equal((await call(root+'?category=__proto__',user)).http,400);
        assert.equal((await call(prefs,user,{sound:'1',reminders:1})).http,400);
        assert.equal((await summary(user)).unread,account.unread);
    });
    const initial=await history(boss);
    await t.test('two distinct batches, only creator sees membership, first rejected; read is idempotent',async()=>{
        const groups=initial.items.filter(i=>i.batchSize);
        assert.equal(groups.length,2);
        assert.ok(groups.every(i=>i.batchSize===2&&!i.members));
        const item=groups.find(i=>i.category==='overtime');
        assert.match(item.body,/已駁回 1 筆/);
        assert.match(item.body,/已核准 1 筆/);
        const result=await api(read,boss,{id:item.id});
        assert.deepEqual(result.item.members.map(i=>[i.target.id,i.status]),[[ot.requestIds[1],'rejected'],[ot.requestIds[0],'approved']]);
        assert.doesNotMatch(JSON.stringify(result.item),/QA confidential/);
        await api(read,boss,{id:item.id});
        assert.equal((await summary(boss)).unread,initial.unread-1);
        assert.equal((await api(root+'?category=overtime&unread=1',boss)).total,0);
        assert.equal((await api(root+'?category=overtime&unread=1',user)).total>0,true);
    });
    await t.test('marking through an old high-water mark never consumes a new decision, even in same batch',async()=>{
        const tasks=await pending(admin);
        assert.ok(tasks.items.some(i=>i.target.id===leave.requestIds[1]));
        const open=root+'/task?key='+encodeURIComponent(tasks.items.find(i=>i.target.id===leave.requestIds[1]).key);
        assert.equal((await api(open,admin)).item.target.id,leave.requestIds[1]);
        assert.equal((await call(open,user)).http,404);
        assert.ok(!(await pending(user)).items.some(i=>i.target.id===leave.requestIds[1]));
        const state=await history(admin);
        if (state.latest) await api(read,admin,{through:state.latest});
        assert.ok((await pending(admin)).items.some(i=>i.target.id===leave.requestIds[1]));
        await api('/admin/leave/final-decision',admin,{requestId:leave.requestIds[1],decision:'approved',comment:'QA confidential'});
        assert.ok(!(await pending(admin)).items.some(i=>i.target.id===leave.requestIds[1]));
        assert.equal((await call(open,admin)).http,404);
        await api(read,boss,{through:initial.latest});
        const next=await api(root+'?unread=1',boss);
        assert.equal(next.unread,1);
        assert.equal(next.items[0].category,'leave');
        assert.ok(next.latest>initial.latest);
        assert.match(next.items[0].body,/已核准 1 筆/);
        assert.equal((await summary(boss)).latestUnread,next.latest);
        await api(read,boss,{through:next.latest});
        assert.equal((await summary(boss)).unread,0);
        assert.equal((await history(boss)).unread,0);
    });
    await t.test('logout, new browser session, independent preferences and read flags',async()=>{
        const settings={sound:true,reminders:false};
        await api(prefs,boss,settings);
        await api('/logout',boss,{});
        assert.equal((await call(root,boss)).http,401);
        const token=await login('A001'),after=await summary(token);
        assert.deepEqual(after.preferences,settings);
        assert.equal(after.unread,0);assert.deepEqual(after.items,[]);
        assert.deepEqual((await summary(user)).preferences,{sound:false,reminders:true});
        await api('/logout',token,{});
    });
    await t.test('closing a supervisor proposal does not change the original or notify its owner, executing a void does',async()=>{
        const token=await login('A001'),requestId=ot.requestIds[0];
        const route='/employee/supervisor/approved-changes',voidRoute='/admin/overtime/approved-void';
        const propose=async()=>{
            const source=await api(route+'?kind=overtime&requestId='+requestId,token);
            const res=await api(route,token,{kind:'overtime',requestId,action:'void',
                revision:source.changeRequest.revisions.void,reason:'QA confidential',confirm:true});
            return res.changeRequest;
        };
        const before=(await summary(user)).latest;
        const first=await propose();
        assert.ok((await pending(admin)).items.some(i=>i.target.id===first.id&&i.target.requestKind==='overtime'));
        await api('/admin/approved-changes/resolve',admin,{id:first.id,revision:first.revision,decision:'close',reason:'QA confidential',confirm:true});
        assert.ok((await history(token)).items.some(i=>i.target.id===first.id&&i.title.includes('未執行')));
        assert.equal((await summary(user)).latest,before);
        assert.equal(f.db.getOvertimeRequestById(requestId).status,'approved');
        const second=await propose();
        const record=await api(voidRoute+'?requestId='+requestId,admin);
        await api(voidRoute,admin,{requestId,revision:record.voiding.revision,reason:'QA confidential',confirm:true,changeRequestId:second.id});
        const result=await history(user);
        assert.equal(result.items.filter(i=>i.target.id===requestId&&i.title.includes('作廢')).length,1);
        assert.ok(!result.items.some(i=>i.category==='changes'));
        assert.ok((await history(token)).items.some(i=>i.target.id===second.id&&i.title.includes('已完成')));
        assert.ok(!(await pending(admin)).items.some(i=>i.target.id===second.id));
        await api('/logout',token,{});
    });
    await t.test('paging and category filters do not change global unread; invalidated device and simulation are forbidden',async()=>{
        for(let i=0;i<18;i++) f.db.addAuditLog({actor_id:'D001',action:'punch',target_type:'manual_punch',target_id:String(i),
            timestamp:Date.now(),summary:'QA confidential',after_data:{employee_id:'E001',date:f.date,type:'out',time:'17:00'}});
        const page1=await api(root+'?category=attendance',user),page2=await api(root+'?category=attendance&page=2',user);
        assert.equal(page1.items.length,15);
        assert.equal(page1.total,page1.items.length+page2.items.length);
        assert.equal(new Set([...page1.items,...page2.items].map(i=>i.id)).size,page1.total);
        assert.equal(page2.unread,(await summary(user)).unread);
        await api('/logout',admin,{});
        f.db.setSetting('developerImpersonationEnabled',true);
        const dev=await login('D001','developer');
        await api('/developer/impersonation/start',dev,{targetRole:'employee',targetEmployeeId:'A001',systemPassword:'0000'});
        assert.equal((await call(root,dev)).http,403);
        assert.equal((await call(read,dev,{id:initial.latest})).http,403);
        assert.equal((await call(prefs,dev,{sound:false,reminders:false})).http,403);
        f.db.setSetting('browserSecuritySettings',{deviceBindingEnabled:true});
        assert.ok([401,403].includes((await call(root,user)).http));
    });
});

test('database rollback, restart and removal preserve the account boundary',async t=>{
    const {startFixture}=require('./fixtures/browser-server');
    const f=await startFixture();
    t.after(()=>f.close());
    const {db}=f,opts={role:'employee',userId:'E001',can:()=>false};
    const store=()=>db.getNotifications();
    const history=()=>store().list(opts,{category:'attendance'}).items.filter(i=>i.subjectId==='sample');
    const audit=()=>db.addAuditLog({timestamp:Date.now(),actor_id:'D001',action:'punch',target_type:'manual_punch',
        target_id:'sample',summary:'QA',after_data:{employee_id:'E001',date:'2026-11-16',time:'08:20',type:'in'}});
    assert.throws(()=>db.getSupervisors().transaction(()=>{audit();assert.equal(history().length,1);throw Error('rollback');}),/rollback/);
    assert.equal(history().length,0);
    audit();audit();
    const [one,two]=history();store().mark(opts,{id:two.id});
    store().save(opts,{reminders:false,sound:true});
    db.close();db.init(f.databasePath);
    assert.equal(history().find(i=>i.id===one.id).readAt,null);
    assert.ok(history().find(i=>i.id===two.id).readAt);
    assert.equal(store().list(opts).preferences.sound,true);
    const roster=db.loadEmployees();
    db.saveEmployees(roster.filter(e=>e.id!=='E001'));
    db.saveEmployees(roster);
    assert.equal(history().length,0);
    assert.deepEqual(store().list(opts).preferences,{reminders:true,sound:false});
});

test('reissued employee number cannot receive, open or withdraw earlier applications after a real decision',async t=>{
    const f=await startNotificationFixture(); t.after(()=>f.close());
    const {api,call,login,date,db}=f, month=date.slice(0,7);
    const proxy=await login('A001'), reviewer=await login('D001');
    const {requestIds:[id]}=await api('/employee/supervisor/overtime',proxy,{employeeIds:['E001'],startDate:date,endDate:date,
        startTime:'12:00',endTime:'13:00',durationHours:1,breakMinutes:0,reason:'Old private work',proxyReason:'Proxy fixture',confirmApproval:true});
    const former=await login('E001');
    assert.ok((await api('/notifications',former)).items.some(i=>i.target.id===id));
    await api('/notifications/preferences',former,{sound:true,reminders:false});
    await api('/logout',former,{});
    const roster=db.loadEmployees().filter(person=>person.id!=='E001');
    db.saveEmployees(roster);
    db.saveEmployees([...roster,{id:'E001',name:'New identity',department:'New dept',card:'new-employee-card'}]);
    const current=await api('/login','',{employeeId:'E001',secret:'new-employee-card',role:'account'});
    const token=current.token;
    assert.deepEqual((await api('/notifications',token)).preferences,{reminders:true,sound:false});
    assert.equal((await call('/employee/overtime/withdraw',token,{requestId:id})).http,403);
    // Neither a fresh preview nor a decision may transfer the former employee's pending request.
    const attempt = {requestId:id,decision:'approved',comment:'old decision'};
    assert.equal((await call('/employee/overtime/supervisor-decision',reviewer,{...attempt,previewDecision:true})).http,409);
    assert.equal((await call('/employee/overtime/supervisor-decision',reviewer,{...attempt,decisionConfirmation:'stale'})).http,409);
    assert.equal(db.getOvertimeRequestById(id).status,'pending_supervisor');
    // Replay a late event for an actual decision made before removal, so the notification
    // privacy check still runs even though the pending old request cannot be approved now.
    assert.equal(db.getOvertimeRequestById(f.selfId).status,'approved');
    db.addAuditLog({timestamp:Date.now(),actor_id:'D001',role:'employee',action:'approve',
        target_type:'overtime_request',target_id:f.selfId,success:true,summary:'QA late former decision',
        after_data:{decision:'approved',comment:'old decision'}});
    assert.ok(!(await api('/notifications',token)).items.some(i=>[id,f.selfId].includes(i.target.id)));
    for (const [kind,requestId] of [['leave',f.leave.requestIds[0]],['overtime',id],['overtime',f.selfId]]) {
        const link='/employee/'+kind+'/calendar?month='+month+'&requestId='+requestId;
        assert.equal((await call(link,token)).http,404);
    }
    const prior=await api('/employee/salary-advances?applicationMonth='+month,token);
    assert.equal(prior.requests.length,0);
    assert.equal((await call('/employee/salary-advances/submit',token,{applicationMonth:month,requestedAmount:5000,note:'QA confidential',idempotencyKey:'qa-first'})).http,409);
    const reentered=await api('/login','',{employeeId:'E001',secret:'new-employee-card',role:'account'});
    assert.doesNotMatch(JSON.stringify(reentered.dashboard),/Old private work|old decision|QA confidential/);
    assert.equal((await api('/employee/overtime/calendar?month='+month,token)).calendar.totalCount,0);
    // Later, genuine requests of the new employee still work.
    const review=db.getReviewSupervisors();
    review.saveBatch({employeeIds:['E001'],supervisorIds:['D001'],mode:'any',requiredSupervisorIds:[],confirmReview:true,confirmClear:false,reason:'New employment',
        revisions:{E001:review.state().employees.find(r=>r.id==='E001').revision}},e=>({...e,actor_id:'D001',role:'admin'}));
    await api('/employee/overtime/request',token,{startDate:date,endDate:date,startTime:'14:00',endTime:'15:00',durationHours:1,breakMinutes:0,reason:'New job test'});
    const fresh=(await api('/employee/overtime/calendar?month='+month,token)).calendar;
    assert.equal(fresh.totalCount,1);
    await api('/employee/overtime/supervisor-decision',reviewer,{requestId:fresh.events[0].id,decision:'approved'});
    assert.ok((await api('/notifications',token)).items.some(i=>i.target.id===fresh.events[0].id));
});

test('revoked paper creator cannot read overtime in employee role or receive subsequent changes',async t=>{
    const f=await startNotificationFixture(); t.after(()=>f.close());
    const {api,call,login,date,db}=f;
    const setAccess=permissions=>db.saveAccountAccessRecord({employee_id:'A002',allowed_roles:['employee','admin'],admin_preset:'custom',admin_permissions:permissions});
    const grants=['admin.overtime.view','admin.overtime.paperCreate','admin.overtime.approvedCorrect'];
    setAccess(grants);
    const paper=await login('A002','admin'), manager=await login('D001','admin');
    const route='/admin/overtime/paper-approved', body={employeeIds:['E001'],startDate:date,endDate:date,startTime:'12:00',endTime:'13:00',
        breakMinutes:0,reason:'QA paper entry',approvedBy:'Fixture approver'};
    await api(route,paper,body);
    const requestId=db.queryOvertimeRequests({employeeId:'E001',limit:null}).find(row=>row.approval_mode==='admin_paper_approved').id;
    await api(route+'/correct',manager,{...body,requestId,endTime:'13:15',reason:'QA corrected private text'});
    const history=token=>api('/notifications?category=overtime',token);
    const notification=(await history(paper)).items.find(item=>item.target.id===requestId);
    assert.equal(notification.target.scope,'admin');
    const url='/overtime/calendar?month='+date.slice(0,7)+'&requestId='+requestId;
    assert.equal((await api('/admin'+url,paper)).calendar.request.id,requestId);
    await api('/logout',paper,{});
    setAccess(['admin.security.view']);
    const limited=await login('A002','admin'), employee=await login('A002');
    const verify=async()=>{
        assert.equal((await call('/admin'+url,limited)).http,403);
        assert.equal((await call('/employee'+url,employee)).http,404);
        assert.equal((await call('/employee'+url+'&scope=review&status=all',employee)).http,404);
        for(const token of [limited,employee]) {
            assert.equal((await call('/notifications/read',token,{id:notification.id})).http,404);
            assert.ok(!(await history(token)).items.some(item=>item.target.id===requestId));
        }
    };
    await verify();
    await api(route+'/cancel',manager,{requestId,reason:'QA cancel test'});
    await verify();
    setAccess(grants);
    const restored=await login('A002','admin');
    assert.ok(!(await history(restored)).items.some(i=>i.target.id===requestId && i.title.includes('作廢')));
});

test('revoking a proxy removes their solo and batch access including old links across roles',async t=>{
    const f=await startNotificationFixture(); t.after(()=>f.close());
    const {api,call,login,date,db}=f, employees=['E001'];
    const review=db.getReviewSupervisors(), proxy=db.getSupervisors();
    const audit=e=>({...e,actor_id:'D001',role:'admin'});
    review.saveBatch({employeeIds:employees,supervisorIds:['D001'],mode:'any',requiredSupervisorIds:[],confirmReview:true,confirmClear:false,reason:'QA remove supervisor',
        revisions:{E001:review.state().employees.find(r=>r.id==='E001').revision}},audit);
    const creator=await login('A001'), reviewer=await login('D001');
    const {requestIds:[id]}=await api('/employee/supervisor/overtime',creator,{employeeIds:employees,startDate:date,endDate:date,
        startTime:'12:00',endTime:'13:00',durationHours:1,breakMinutes:0,reason:'QA proxy private reason',proxyReason:'QA proxy',confirmApproval:true});
    assert.deepEqual(db.getReviewWorkflow().state('overtime',id).reviewers.map(r=>r.id),['D001']);
    await api('/employee/overtime/supervisor-decision',reviewer,{requestId:id,decision:'approved'});
    const old=await api('/notifications',creator);
    const single=old.items.find(item=>item.target.id===id);
    assert.equal(single.target.scope,'proxy');
    const route='/employee/overtime/calendar?month='+date.slice(0,7)+'&requestId='+id;
    assert.equal((await api(route,creator)).calendar.request.id,id);
    const before=old.items.filter(i=>i.batchSize===2);
    assert.equal(before.length,2);
    proxy.saveAssignments({employeeId:'E001',supervisorIds:[],reason:'QA revoke',confirmClear:true,
        revision:proxy.assignmentsState().employees.find(r=>r.id==='E001').revision},audit);
    assert.equal(proxy.isAssigned('A001','E001'),false);
    await api('/logout',creator,{});
    const revoked=await login('A001');
    assert.equal((await call(route,revoked)).http,404);
    assert.equal((await call(route+'&scope=review&status=all',revoked)).http,404);
    assert.equal((await call('/employee/supervisor/approved-changes?kind=overtime&requestId='+id,revoked)).http,403);
    for(const token of [revoked,await login('A001','admin')]) {
        assert.equal((await call('/notifications/read',token,{id:single.id})).http,404);
        const list=(await api('/notifications',token)).items.filter(i=>['overtime','leave'].includes(i.category));
        assert.deepEqual(list.map(i=>i.target.id).sort(),[f.ot.requestIds[1],f.leave.requestIds[1]].sort());
        for(const item of list) {
            const detail=await api('/notifications/read',token,{id:item.id});
            assert.equal(detail.item.target.employeeId,'A002');
            assert.doesNotMatch(JSON.stringify(detail),/E001|QA proxy private reason/);
        }
    }
});
