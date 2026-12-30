'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const { startFixture } = require('./fixtures/browser-server');

test('dedicated external business reader uses explicit grants and excludes credentials', async (t) => {
    const f = await startFixture();
    const sql = new Database(f.databasePath);
    t.after(async () => { sql.close(); await f.close(); });
    const create = (id, permissions, enabled = true) => f.db.saveExternalApiKey({
        id, name: id, keyHash: crypto.createHash('sha256').update(id).digest('hex'), permissions, enabled
    });
    const reader = ['records.read', 'attendance', 'leave', 'overtime', 'salary_advances'];
    create('reader', reader);
    create('legacy', ['employees', 'attendance','leave','overtime','salary_advances']);
    const call = async (route, key = 'reader', body, bearer) => {
        const result = await fetch(f.url+'/api/'+route, {method: body ? 'POST' : 'GET',
            headers: { 'Content-Type': 'application/json', ...(key ? {'x-api-key':key} : {}),
                ...(bearer ? { Authorization: 'Bearer '+bearer } : {}) },
            body: body ? JSON.stringify(body) : undefined });
        return { status: result.status, cache: result.headers.get('cache-control'), ...await result.json() };
    };
    assert.equal((await call('readonly')).status,403);
    f.db.setSetting('externalApiEnabled', true);
    assert.equal((await call('readonly','')).status,401);
    assert.equal((await call('readonly','legacy')).status,403);
    assert.equal((await call('readonly/records?dataset=employees','legacy')).status,403);
    const catalog = await call('readonly');
    assert.equal(catalog.status,200);
    assert.equal(catalog.cache,'no-store');
    assert.ok(catalog.data.some(d=>d.dataset==='annual_leave_ledger'));
    assert.ok(catalog.data.some(d=>d.dataset==='meal_orders'));
    assert.ok(catalog.data.some(d=>d.dataset==='audit_logs'));
    sql.prepare("UPDATE employees SET password=?,national_id=?,bank_account=? WHERE id='E001'").run('PRIVATE_TEST','PRIVATE_TEST','PRIVATE_TEST');
    sql.prepare("INSERT INTO audit_logs(timestamp,summary,before_json,after_json,session_token_suffix,target_id) VALUES(1,?,?,?,?,?)")
        .run('PRIVATE_TEST','{"card":"PRIVATE_TEST"}','{"password":"PRIVATE_TEST"}','PRIVATE_TEST','PRIVATE_TEST');
    sql.prepare("INSERT INTO meal_schedules VALUES(?,?,?)")
        .run('2026-02-02',JSON.stringify({cutoff:'10:00',weekdays:[1], nested:[{credential_input:'PRIVATE_TEST',deviceToken:'PRIVATE_TEST'}]}),1);
    for (const d of catalog.data) {
        const result = await call('readonly/records?dataset='+d.dataset);
        assert.equal(result.status,200,d.dataset);
        assert.doesNotMatch(JSON.stringify(result.data), /PRIVATE_TEST|employee-card|test-password|system-admin-test/);
        assert.ok(Array.isArray(result.data.records));
    }
    const read = (q='') => call('readonly/records?dataset=employees'+q);
    const first = await read('&limit=2');
    assert.equal(first.data.records.length,2);
    assert.equal(first.data.hasMore,true);
    const second = await read('&limit=2&after='+first.data.next+'&snapshot='+first.data.snapshot);
    assert.equal(second.data.hasMore,false);
    assert.equal(new Set(first.data.records.concat(second.data.records).map(e=>e.id)).size,4);
    assert.deepEqual((await read('&employeeId=E001')).data.records.map(e=>e.name),['Test Employee']);
    assert.deepEqual((await read('&employeeId=001')).data.records,[]);
    for (const q of ['web_credentials','settings','external_api_keys','constructor','__proto__','employees%20xx',
        'employees&limit=501','employees&limit=-1','employees&employeeId=','employees&after=2',
        'employees&dataset=employees','employees&sql=select','shifts&employeeId=001']) {
        assert.equal((await call('readonly/records?dataset='+q)).status,400,q);
    }
    for (const view of ['annual?year=2027','forecast?year=2027','balances?year=2027','meals?date=2026-12-30']) {
        const result = await call('readonly/'+view);
        assert.equal(result.status,200,view);
        assert.doesNotMatch(JSON.stringify(result.data),/PRIVATE_TEST|employee-card|test-password/);
        assert.equal((await call('readonly/'+view,'legacy')).status,403);
    }
    assert.equal((await call('readonly/meals?date=2026-02-30')).status,400);
    assert.equal((await call('readonly/annual?year=bad')).status,400);
    assert.equal((await call('employees')).status,403);
    assert.equal((await call('employees/E001')).status,403);
    assert.equal((await call('employees','legacy')).status,200);
    assert.equal((await call('leave-types')).status,200);
    assert.equal((await call('salary-advance-requests')).status,200);
    for (const route of ['punch','employees/upsert']) {
        assert.equal((await call(route,'reader',{})).status,403);
    }
    const login = await call('browser/login','',{role:'account',employeeId:'D001',secret:'D001-test-password'});
    const dev = await call('browser/workspace','',{role:'developer'},login.token);
    assert.equal(dev.status,200);
    const save = permissions => call('browser/developer/external-api-keys/save','',
        {name:'read-only test',apiKey:'test-remote-creation',permissions},dev.token || login.token);
    for (const code of ['employees','employees.write','punch']) assert.equal((await save([...reader,code])).status,400);
    assert.equal((await save(reader)).status,200);
    assert.equal((await call('readonly','test-remote-creation')).status,200);
    create('reader',reader,false);
    assert.equal((await call('readonly')).status,403);
});
