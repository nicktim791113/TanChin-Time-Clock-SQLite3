'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { startFixture } = require('./fixtures/browser-server');

test('all four batch entry points persist individual reasons and reject invalid selections atomically', async t => {
    const fixture = await startFixture(), { db, url } = fixture;
    const sql = new Database(fixture.databasePath);
    t.after(async () => { sql.close(); await fixture.close(); });
    db.setSetting('browserSecuritySettings', { deviceBindingEnabled:false });
    db.setSetting('developerImpersonationEnabled', true);
    db.saveLeaveApprovalRoutes([{department:'*',supervisor_id:'A001',enabled:true}]);
    const grants = db.getSupervisors();
    for (const employeeId of ['E001','A002']) grants.saveAssignments({
        employeeId, supervisorIds:['A001'], reason:'Fixture authorization',
        revision:grants.assignmentsState().employees.find(row => row.id === employeeId).revision
    }, entry => ({ ...entry,actor_id:'fixture',actor_role:'system' }));
    const api = async (route,token,body) => {
        const response = await fetch(url + '/api/browser' + route,{
            method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer ' + token},body:JSON.stringify(body)
        });
        return {status:response.status,...await response.json()};
    };
    const login = async (id,role) => {
        let result = await api('/login','',{employeeId:id,secret:id + '-test-password',role:'account'});
        if (result.dashboard?.role === 'workspace') result = await api('/workspace',result.token,{role});
        assert.equal(result.status,200,JSON.stringify(result));
        return result.token;
    };
    const proxy = await login('A001','employee'), admin = await login('A001','admin');
    const limited = await login('A002','admin'), developer = await login('D001','developer');
    const type = db.loadLeaveTypes().find(row => row.enabled).id;
    let day = 1;
    for (const kind of ['leave','overtime']) for (const paper of [false,true]) {
        const route = paper ? '/admin/' + kind + '/paper-approved' : '/employee/supervisor/' + kind;
        const token = paper ? admin : proxy;
        const date = '2035-02-' + String(day++).padStart(2,'0');
        const body = {employeeIds:['E001','A002'],startDate:date,endDate:date,startTime:'09:00',endTime:'10:00',
            durationHours:1,breakMinutes:0,leaveTypeId:type,reason:'Shared fallback reason',proxyReason:'Shared proxy authorization',
            confirmApproval:true};
        const rows = () => (kind === 'leave' ? db.queryLeaveRequests : db.queryOvertimeRequests)({limit:null});
        const before = rows().length;
        const auditBefore = sql.prepare('SELECT COUNT(*) n FROM audit_logs').get().n;
        const badMaps = [null, [], 'text', {}, {E001:'Valid reason'}, {E001:'Valid reason',A002:'Another reason',D001:'Unrelated'},
            {E001:'Valid reason',A002:42},{E001:'Valid reason',A002:'  '}];
        if (!paper) badMaps.push({E001:'Valid reason',A002:'四個字元'});
        for (const employeeReasons of badMaps) {
            const rejected = await api(route,token,{...body,employeeReasons});
            assert.equal(rejected.status,400,route + ': ' + JSON.stringify(rejected));
            assert.equal(rows().length,before);
            assert.equal(sql.prepare('SELECT COUNT(*) n FROM audit_logs').get().n,auditBefore);
        }
        const valid = {E001:paper ? '  甲  ' : '  個別員工甲事由  ',A002:paper ? '乙' : '個別員工乙事由'};
        assert.equal((await api(route,limited,{...body,employeeReasons:valid})).status,403);
        assert.equal((await api('/developer/impersonation/start',developer,{
            targetRole:paper ? 'admin' : 'employee',targetEmployeeId:'A001',systemPassword:'0000'
        })).status,200);
        assert.equal((await api(route,developer,{...body,employeeReasons:valid})).status,403);
        assert.equal((await api('/developer/impersonation/stop',developer,{})).status,200);
        if (!paper) {
            assert.equal((await api(route,token,{...body,employeeIds:['E001','D001'],employeeReasons:{E001:'Valid reason',D001:'Other reason'}})).status,403);
            assert.equal(rows().length,before);
        }
        sql.exec("CREATE TRIGGER fixture_fail_second_reason BEFORE INSERT ON audit_logs WHEN json_extract(NEW.after_json,'$.employee_id')='A002' BEGIN SELECT RAISE(ABORT,'fixture rollback'); END");
        assert.equal((await api(route,token,{...body,employeeReasons:valid})).status,500);
        assert.equal(rows().length,before);
        sql.exec('DROP TRIGGER fixture_fail_second_reason');
        const saved = await api(route,token,{...body,employeeReasons:valid});
        assert.equal(saved.status,200,route + ': ' + JSON.stringify(saved));
        const newRows = rows().filter(row => row.start_at === Date.parse(date + 'T09:00:00+08:00'));
        assert.equal(newRows.length,2);
        for (const row of newRows) {
            assert.equal(row.reason,valid[row.employee_id].trim());
            if (!paper) assert.equal(row.proxy_reason,body.proxyReason);
            const audit = sql.prepare('SELECT after_json FROM audit_logs WHERE target_id=? ORDER BY id DESC LIMIT 1').get(row.id);
            assert.equal(JSON.parse(audit.after_json).reason,row.reason);
        }
        const fallbackDate = '2035-02-' + String(day++).padStart(2,'0');
        assert.equal((await api(route,token,{...body,startDate:fallbackDate,endDate:fallbackDate})).status,200);
        assert.ok(rows().filter(row => row.start_at === Date.parse(fallbackDate + 'T09:00:00+08:00')).every(row => row.reason === body.reason));
    }
});
