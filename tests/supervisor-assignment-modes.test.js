'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createSupervisorStore } = require('../supervisor-management');
const { createReviewSupervisorStore } = require('../review-supervisors');
const { startFixture } = require('./fixtures/browser-server');

function fixture(t) {
    const sql = new Database(':memory:');
    t.after(()=>sql.close());
    sql.exec(`CREATE TABLE employees(id TEXT PRIMARY KEY,name TEXT,department TEXT);
        CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
        CREATE TABLE leave_approval_routes(department TEXT,supervisor_id TEXT,enabled INTEGER);
        CREATE TABLE audit_logs(data TEXT);
        INSERT INTO employees VALUES('E1','One','A'),('E2','Two','B'),('S1','Primary','A'),('S2','Secondary','A'),('S3','Third','B');`);
    let failAudit = false;
    const addAudit = entry => {
        if (failAudit && entry.target_id === 'E2') throw Error('fixture audit failure');
        sql.prepare('INSERT INTO audit_logs VALUES(?)').run(JSON.stringify(entry));
    };
    const proxy = createSupervisorStore(sql,addAudit), review = createReviewSupervisorStore(sql,addAudit);
    const audit = entry => ({actor_id:'fixture',...entry});
    const payload = (store,ids,supervisorIds,extra={}) => ({
        employeeIds:ids,supervisorIds,reason:'Fixture assignment change',confirmAssignment:true,confirmReview:true,
        revisions:Object.fromEntries((store === proxy ? proxy.assignmentsState() : review.state()).employees.filter(row=>ids.includes(row.id)).map(row=>[row.id,row.revision])),
        ...extra
    });
    return {sql,proxy,review,audit,payload,failAudit:()=>{failAudit=true;}};
}

test('proxy add/remove/replace/clear use each employee membership and require confirmation before any empty result', t => {
    const f=fixture(t), {proxy,payload,audit}=f;
    const save=(ids,supervisors,mode,extra={}) => proxy.saveAssignmentsBatch(payload(proxy,ids,supervisors,{mode,...extra}),audit);
    save(['E1'],['S1'],'replace'); save(['E2'],['S2'],'replace');
    save(['E1','E2'],['S3'],'add'); save(['E1','E2'],['S3'],'add');
    const members=id=>proxy.assignmentsState().employees.find(row=>row.id===id).supervisorIds;
    assert.deepEqual(members('E1'),['S1','S3']); assert.deepEqual(members('E2'),['S2','S3']);
    save(['E1','E2'],['S1'],'remove');
    assert.deepEqual(members('E1'),['S3']); assert.deepEqual(members('E2'),['S2','S3']);
    assert.throws(()=>save(['E1','E2'],['S3'],'remove'),/確認清除/);
    assert.deepEqual(members('E1'),['S3']); assert.deepEqual(members('E2'),['S2','S3']);
    save(['E1','E2'],['S3'],'remove',{confirmClear:true});
    assert.deepEqual(members('E1'),[]); assert.deepEqual(members('E2'),['S2']);
    assert.throws(()=>save(['E2'],[],'clear'),/確認清除/);
    save(['E2'],[],'clear',{confirmClear:true});
    assert.deepEqual(members('E2'),[]);
    for (const mode of ['add','remove']) assert.throws(()=>save(['E1'],[],mode),/至少/);
    const stale=payload(proxy,['E1'],['S1'],{mode:'add'});
    f.sql.exec("UPDATE employees SET name='Renamed' WHERE id='S1'");
    assert.throws(()=>proxy.saveAssignmentsBatch(stale,audit),error=>error.status===409);
    f.failAudit();
    assert.throws(()=>save(['E1','E2'],['S1'],'add'),/audit failure/);
    assert.deepEqual(members('E1'),[]);
});

test('review deltas preserve heterogeneous policies and never downgrade the last required reviewer', t => {
    const f=fixture(t),{review,payload,audit}=f;
    const save=(ids,supervisors,extra={}) => review.saveBatch(payload(review,ids,supervisors,extra),audit);
    save(['E1'],['S1','S2'],{mode:'required',requiredSupervisorIds:['S1']});
    save(['E2'],['S2'],{mode:'any'});
    save(['E1','E2'],['S3'],{assignmentMode:'add',mode:'any'});
    save(['E1','E2'],['S3'],{assignmentMode:'add'});
    assert.deepEqual(review.policy('E1'),{supervisorIds:['S1','S2','S3'],supervisorId:'S1',mode:'required',requiredSupervisorIds:['S1']});
    assert.equal(review.policy('E2').mode,'any');
    assert.throws(()=>save(['E1','E2'],['S1'],{assignmentMode:'remove'}),/取代重新設定/);
    assert.deepEqual(review.policy('E2').supervisorIds,['S2','S3']);
    save(['E1','E2'],['S3'],{assignmentMode:'remove'});
    assert.deepEqual(review.policy('E1').requiredSupervisorIds,['S1']);
    assert.deepEqual(review.policy('E2').supervisorIds,['S2']);
    assert.throws(()=>save(['E1','E2'],[],{assignmentMode:'clear'}),/確認清除/);
    save(['E1','E2'],[],{assignmentMode:'clear',confirmClear:true});
    assert.deepEqual(review.policy('E1'),{supervisorIds:[],supervisorId:'',mode:'any',requiredSupervisorIds:[]});
    save(['E1'],['S1']); // Legacy omission continues to replace.
    assert.deepEqual(review.policy('E1').supervisorIds,['S1']);
    assert.throws(()=>save(['E1'],['S1'],{assignmentMode:'remove'}),/確認清除/);
    save(['E1'],['S1'],{assignmentMode:'remove',confirmClear:true});
    for (const assignmentMode of ['add','remove']) assert.throws(()=>save(['E1'],[],{assignmentMode}),/至少/);
    save(['E1'],['S1'],{mode:'required',requiredSupervisorIds:['S1']});
    f.sql.prepare("UPDATE employee_review_policies SET required_json=? WHERE employee_id='E1'").run(JSON.stringify(['missing']));
    assert.throws(()=>save(['E1'],['S3'],{assignmentMode:'add'}),/失效.*取代/);
    save(['E1'],['S2']); // Explicit replace repairs invalid policy.
    const stale=payload(review,['E1'],['S1'],{assignmentMode:'add'});
    f.sql.exec("UPDATE employees SET department='changed' WHERE id='S3'");
    assert.throws(()=>review.saveBatch(stale,audit),error=>error.status===409);
    const before=review.policy('E1');
    const logs=f.sql.prepare('SELECT COUNT(*) n FROM audit_logs').get().n;
    f.failAudit();
    assert.throws(()=>save(['E1','E2'],['S3'],{assignmentMode:'add'}),/audit failure/);
    assert.deepEqual(review.policy('E1'),before);
    assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM audit_logs').get().n,logs);
});

test('union limits apply after adding to existing memberships in both assignment stores', t => {
    const {sql,proxy,review,payload,audit}=fixture(t);
    const insert=sql.prepare('INSERT INTO employees VALUES(?,?,?)');
    const supervisors=Array.from({length:101},(_,index)=>'X'+String(index).padStart(3,'0'));
    supervisors.forEach(id=>insert.run(id,id,'A'));
    proxy.saveAssignmentsBatch(payload(proxy,['E1'],supervisors.slice(0,100),{mode:'replace'}),audit);
    review.saveBatch(payload(review,['E1'],supervisors.slice(0,100)),audit);
    assert.throws(()=>proxy.saveAssignmentsBatch(payload(proxy,['E1'],[supervisors[100]],{mode:'add'}),audit),/最多指定 100/);
    assert.throws(()=>review.saveBatch(payload(review,['E1'],[supervisors[100]],{assignmentMode:'add'}),audit),/最多指定 100/);
    assert.equal(review.policy('E1').supervisorIds.length,100);
    assert.equal(proxy.assignmentsState().employees.find(row=>row.id==='E1').supervisorIds.length,100);
});

test('removing selected proxy links preserves retained assignment provenance and empty members are idempotent', t => {
    const {sql,proxy,review,payload,audit}=fixture(t);
    const saveProxy=(ids,selected,mode,extra={})=>proxy.saveAssignmentsBatch(payload(proxy,ids,selected,{mode,...extra}),audit,200);
    proxy.saveAssignmentsBatch(payload(proxy,['E1'],['S1','S2'],{mode:'replace'}),entry=>({...entry,actor_id:'original'}),100);
    const retained=sql.prepare("SELECT * FROM supervisor_assignments WHERE employee_id='E1' AND supervisor_id='S2'").get();
    saveProxy(['E1','E2'],['S1'],'remove');
    assert.deepEqual(sql.prepare("SELECT * FROM supervisor_assignments WHERE employee_id='E1' AND supervisor_id='S2'").get(),retained);
    assert.deepEqual(proxy.assignmentsState().employees.find(row=>row.id==='E2').supervisorIds,[]);
    saveProxy(['E1','E2'],['S1'],'remove');
    assert.deepEqual(sql.prepare("SELECT * FROM supervisor_assignments WHERE employee_id='E1' AND supervisor_id='S2'").get(),retained);
    assert.throws(()=>saveProxy(['E1','E2'],['S2'],'remove'),/確認清除/);
    assert.deepEqual(sql.prepare("SELECT * FROM supervisor_assignments WHERE employee_id='E1' AND supervisor_id='S2'").get(),retained);
    saveProxy(['E1','E2'],['S2'],'remove',{confirmClear:true});
    saveProxy(['E1','E2'],['S1'],'remove');
    assert.throws(()=>saveProxy(['E1'],[],'replace'),/確認清除/);
    assert.throws(()=>saveProxy(['E1'],[],'clear'),/確認清除/);

    review.saveBatch(payload(review,['E1'],['S1','S2']),audit);
    const removeReview=(selected,extra={})=>review.saveBatch(payload(review,['E1','E2'],selected,{assignmentMode:'remove',...extra}),audit);
    const unchanged = review.state().employees.find(e => e.id === 'E2').revision;
    removeReview(['S1']);
    assert.equal(review.state().employees.find(e => e.id === 'E2').revision, unchanged);
    assert.deepEqual(review.policy('E1').supervisorIds,['S2']);
    assert.deepEqual(review.policy('E2').supervisorIds,[]);
    removeReview(['S1']);
    assert.throws(()=>removeReview(['S2']),/確認清除/);
    assert.deepEqual(review.policy('E1').supervisorIds,['S2']);
    removeReview(['S2'],{confirmClear:true});
    removeReview(['S1']);
    for (const assignmentMode of ['replace','clear']) {
        assert.throws(()=>review.saveBatch(payload(review,['E1'],[],{assignmentMode}),audit),/確認清除/);
    }
});

test('batch HTTP endpoints authorize each operation and return the actual saved assignment state', async t => {
    const f=await startFixture();
    t.after(f.close);
    f.db.setSetting('browserSecuritySettings',{deviceBindingEnabled:false});
    f.db.setSetting('developerImpersonationEnabled',true);
    const api=async(path,token,body)=>{
        const response=await fetch(f.url+'/api/browser'+path,{method:body?'POST':'GET',
            headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:body?JSON.stringify(body):undefined});
        return {status:response.status,...await response.json()};
    };
    const login=async(id,role)=>{
        let result=await api('/login','',{employeeId:id,secret:id+'-test-password',role:'account'});
        if(result.dashboard.role==='workspace')result=await api('/workspace',result.token,{role});
        assert.equal(result.status,200,JSON.stringify(result));
        return result.token;
    };
    const admin=await login('A001','admin'),limited=await login('A002','admin'),developer=await login('D001','developer');
    for(const [store,path,modeKey] of [
        [f.db.getSupervisors(),'/supervisors/assignments/batch','mode'],
        [f.db.getReviewSupervisors(),'/supervisors/reviewers/batch','assignmentMode']
    ]) {
        const state=()=>modeKey==='mode'?store.assignmentsState():store.state();
        const body=(mode,supervisorIds,extra={})=>({
            employeeIds:['E001'],supervisorIds,[modeKey]:mode,reason:'HTTP fixture change',confirmAssignment:true,confirmReview:true,
            revisions:{E001:state().employees.find(row=>row.id==='E001').revision},...extra
        });
        assert.equal((await api(path,limited,body('add',['A001']))).status,403);
        assert.equal((await api('/developer/impersonation/start',developer,{targetRole:'admin',targetEmployeeId:'A001',systemPassword:'0000'})).status,200);
        assert.equal((await api(path,developer,body('add',['A001']))).status,403);
        assert.equal((await api('/developer/impersonation/stop',developer,{})).status,200);
        for(const [mode,ids,extra,expected] of [
            ['add',['A001'],{},['A001']],['add',['D001'],{},['A001','D001']],
            ['remove',['A001'],{},['D001']],['clear',[],{confirmClear:true},[]]
        ]) {
            const result=await api(path,admin,body(mode,ids,extra));
            assert.equal(result.status,200,JSON.stringify(result));
            assert.deepEqual(state().employees.find(row=>row.id==='E001').supervisorIds,expected);
        }
    }
});
