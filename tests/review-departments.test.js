const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { createReviewDepartmentStore } = require('../review-departments');

function fixture(audit = () => {}) {
    const sql = new Database(':memory:');
    sql.exec(`CREATE TABLE departments(id TEXT PRIMARY KEY,name TEXT,enabled INTEGER,display_order INTEGER);
        CREATE TABLE employees(id TEXT PRIMARY KEY,name TEXT,termination_date TEXT);
        CREATE TABLE leave_requests(id TEXT PRIMARY KEY); CREATE TABLE overtime_requests(id TEXT PRIMARY KEY);
        INSERT INTO departments VALUES('D1','射出',1,0),('D2','品保',1,1),('D3','停用',0,2);
        INSERT INTO employees VALUES('S1','甲',''),('S2','乙',''),('OLD','離職','2020-01-01');
        INSERT INTO leave_requests VALUES('legacy');`);
    return { sql, store: createReviewDepartmentStore(sql,audit) };
}
test('shared department settings have explicit empty snapshots, safe migration and no permission tables', () => {
    const {sql,store} = fixture();
    try {
        assert.deepEqual(store.options(),[{id:'D1',name:'射出'},{id:'D2',name:'品保'}]);
        assert.deepEqual(store.resolve(''),{requestDepartmentId:'',requestDepartmentName:''});
        assert.deepEqual(store.resolve('D1'),{requestDepartmentId:'D1',requestDepartmentName:'射出'});
        assert.throws(()=>store.resolve('D3'),/停用/); assert.throws(()=>store.resolve('absent'),/不存在/);
        assert.equal(sql.prepare('SELECT request_department_id FROM leave_requests').get().request_department_id,'');
        assert.equal(sql.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE '%review_polic%'").get().n,0);
    } finally {sql.close();}
});
test('multi-supervisor and multi-department settings require reason and fresh revision, with atomic audit', () => {
    const logs=[],{sql,store}=fixture(e=>logs.push(e));
    const body = id => ({departmentId:id,supervisorIds:['S2','S1'],reason:'現場確認',revision:store.list().find(d=>d.id===id).revision});
    try {
        const first=body('D1'); store.save(first,'ADMIN',entry=>({...entry,actor_name:'管理員',channel:'browser',role:'system_admin'})); store.save(body('D2'),'ADMIN');
        assert.deepEqual(store.list()[0].supervisorIds,['S1','S2']); assert.equal(logs.length,2);
        assert.equal(logs[0].actor_id,'ADMIN'); assert.equal(logs[0].before_data.supervisorIds.length,0);
        assert.equal(logs[0].actor_name,'管理員');assert.equal(logs[0].channel,'browser');assert.equal(logs[0].role,'system_admin');
        assert.throws(()=>store.save(first,'ADMIN'),e=>e.status===409);
        assert.throws(()=>store.save({...body('D1'),reason:''},'ADMIN'),/原因/);
        assert.throws(()=>store.save({...body('D1'),supervisorIds:['OLD']},'ADMIN'),/離職/);
        assert.throws(()=>store.save({...body('D1'),supervisorIds:['S1','S1']},'ADMIN'),/不重複/);
        sql.exec("UPDATE departments SET enabled=0 WHERE id='D1'");
        assert.throws(()=>store.save(body('D1'),'ADMIN'),/停用/);
    } finally {sql.close();}
    const broken=fixture(()=>{throw Error('audit failed');});
    try {
        assert.throws(()=>broken.store.save({departmentId:'D1',supervisorIds:['S1'],reason:'test',revision:broken.store.list()[0].revision},'ADMIN'),/audit failed/);
        assert.deepEqual(broken.store.list()[0].supervisorIds,[]);
    } finally {broken.sql.close();}
});
test('department settings UI isolates identity, escapes labels, supports filters and preserves reasons on stale saves', async () => {
    const vm=require('node:vm');
    const context={state:{token:'one',dashboard:{role:'admin',user:{id:'ADMIN'}}},supervisorState:{dirty:false},
        document:{getElementById:()=>null,addEventListener:()=>{}},spCanRoutes:()=>true,spDiscard:async()=>true,
        spEscape:value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),
        handleDashboardClick:()=>{},handleDashboardChange:()=>{},handleDashboardSubmit:()=>{},postRenderSetup:()=>{},handleLogout:()=>{},
        auditActionLabels:{},auditTargetTypeLabels:{},requestJson:async()=>{throw Error('主管名單已變更');}};
    vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'../browser-client/department-settings.js'),'utf8'),context);
    const run=source=>vm.runInContext(source,context);
    run(`rdReset();rdSettings.data={departments:[{id:'D1',name:'<射出>',enabled:true,supervisorIds:['S1'],revision:'r1',updatedAt:1}],employees:[{id:'S1',name:'甲',department:'品保'}]};rdSelect('D1');`);
    assert.match(run('rdRenderSettings()'),/部門主管提醒/);assert.match(run('rdRenderSettings()'),/&lt;射出>/);
    assert.doesNotMatch(run('rdRenderSettings()'),/<射出>/);
    run("rdSettings.filter='missing'");assert.match(run('rdRenderSettings()'),/沒有符合條件/);
    run("rdSettings.filter='all';rdSettings.draft.reason='保留原因'");
    context.form={reportValidity:()=>true,querySelectorAll:()=>[{value:'S1'}],elements:{namedItem:name=>name==='rdReason'?{value:'保留原因'}:null}};
    await run("handleDashboardSubmit({preventDefault(){},target:{closest:()=>form}})");
    assert.equal(run('rdSettings.draft.reason'),'保留原因');assert.match(run('rdSettings.error'),/已保留/);
    assert.equal(run('rdSettings.saving'),false);
    run("state.token='two';rdRenderSettings()");assert.equal(run('rdSettings.data'),null);assert.equal(run('rdSettings.draft'),null);
});
test('leave and overtime notices use snapshot names, current effective list and status-sensitive revisions', () => {
    const {sql,store}=fixture();
    try {
        store.save({departmentId:'D1',supervisorIds:['S1'],reason:'test',revision:store.list()[0].revision},'ADMIN');
        const request={requestDepartmentId:'D1',requestDepartmentName:'送件舊名'};
        for (const kind of ['leave','overtime']) {
            assert.equal(store.notice({},'S1',kind).code,'missing');
            assert.equal(store.notice(request,'S1',kind).code,'matched');
            assert.equal(store.notice(request,'S2',kind).code,'mismatch');
            assert.match(store.notice(request,'S2',kind).message,/送件舊名/);
        }
        const before=store.notice(request,'S1','leave');
        sql.exec("UPDATE employees SET termination_date='2020-01-01' WHERE id='S1'");
        const after=store.notice(request,'S1','leave');
        assert.equal(after.code,'unconfigured'); assert.notEqual(after.revision,before.revision);
        store.removeEmployees(['S1']);
        sql.exec("DELETE FROM employees WHERE id='S1'; INSERT INTO employees VALUES('S1','新員工','')");
        assert.equal(store.notice(request,'S1','leave').code,'unconfigured');
    } finally {sql.close();}
});
test('database persists snapshots for both request types, preserves corrections, and clears removed or terminated supervisor bindings', () => {
    const db=require('../database'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'tc-review-dept-')),file=path.join(dir,'test.db');
    let sql;
    try {
        db.init(file); sql=new Database(file);
        db.saveEmployees([{id:'E1',name:'員工'},{id:'S1',name:'主管'}]);
        db.saveDepartments([{id:'D1',name:'射出',enabled:true}]);
        db.saveLeaveTypes([{id:'L1',name:'事假',enabled:true}]);
        const save = () => db.reviewDepartments.save({departmentId:'D1',supervisorIds:['S1'],reason:'設定',revision:db.reviewDepartments.list()[0].revision},'ADMIN');
        save();
        const common={employee_id:'E1',applicant_id:'E1',applicant_role:'self',supervisor_id:'S1',reason:'測試',start_at:1000,end_at:3601000,duration_hours:1,status:'pending_supervisor',created_at:1,updated_at:1,requestDepartmentId:'D1'};
        db.createLeaveRequest({...common,id:'L',leave_type_id:'L1'});
        db.createOvertimeRequest({...common,id:'O'});
        sql.exec("UPDATE departments SET name='新名' WHERE id='D1'");
        for (const r of [db.getLeaveRequestById('L'),db.getOvertimeRequestById('O')]) {
            assert.equal(r.requestDepartmentId,'D1'); assert.equal(r.requestDepartmentName,'射出'); assert.equal(r.request_department_name,'射出');
        }
        sql.exec("UPDATE leave_requests SET status='approved' WHERE id='L'; UPDATE overtime_requests SET status='approved' WHERE id='O'");
        for (const [kind,id] of [['leave','L'],['overtime','O']]) {
            const correction=db.getApprovedCorrections(),current=correction.state(kind,id);
            const updated=correction.correct(kind,{requestId:id,revision:current.revision,confirm:true,correctionReason:'只改事由'},
                {reason:'更正後事由'},'ADMIN',entry=>({...entry,actor_id:'ADMIN'}));
            assert.equal(updated.record.requestDepartmentName,'射出');
            assert.equal(updated.history[0].before.requestDepartmentName,'射出');
            assert.equal(updated.history[0].after.requestDepartmentName,'射出');
        }
        db.createOvertimeRequest({...common,id:'EMPTY',requestDepartmentId:''});
        assert.equal(db.getOvertimeRequestById('EMPTY').requestDepartmentId,'');
        sql.exec("UPDATE departments SET enabled=0 WHERE id='D1'");
        assert.throws(()=>db.createOvertimeRequest({...common,id:'BAD'}),/停用/);
        assert.equal(db.getOvertimeRequestById('BAD'),null);
        sql.exec("UPDATE departments SET enabled=1 WHERE id='D1'");
        db.saveEmployees([{id:'E1',name:'員工'}]); db.saveEmployees([{id:'E1',name:'員工'},{id:'S1',name:'新人'}]);
        assert.deepEqual(db.reviewDepartments.list()[0].supervisorIds,[]);
        save();
        db.saveEmployees([{id:'E1',name:'員工'},{id:'S1',name:'新人',termination_date:'2020-01-01'}]);
        db.saveEmployees([{id:'E1',name:'員工'},{id:'S1',name:'再到職'}]);
        assert.deepEqual(db.reviewDepartments.list()[0].supervisorIds,[]);
        db.close(); db.init(file);
        assert.equal(db.getLeaveRequestById('L').requestDepartmentName,'射出');
    } finally {sql?.close();db.close();fs.rmSync(dir,{recursive:true,force:true});}
});
