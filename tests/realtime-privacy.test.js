'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {startFixture} = require('./fixtures/browser-server');

test('broadcast closes all expired streams before delivery and never renews the login lifetime', {timeout:16000}, async t => {
    const f = await startFixture();
    const streams = [];
    const realNow = Date.now;
    let now = realNow();
    t.after(async () => {
        Date.now = realNow;
        for (const reader of streams) await reader.cancel().catch(()=>{});
        await f.close();
    });
    Date.now = () => now;
    f.db.setSetting('browserSecuritySettings',{deviceBindingEnabled:false});
    const root = f.url + '/api/browser';
    async function login() {
        const res = await fetch(root+'/login', {method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({employeeId:'E001',secret:'employee-card',role:'account'})});
        assert.equal(res.status,200);
        return (await res.json()).token;
    }
    async function connect(token) {
        const response = await fetch(root+'/events',{headers:{Authorization:'Bearer '+token}});
        assert.equal(response.status,200);
        const reader = response.body.getReader();
        streams.push(reader);
        assert.match(Buffer.from((await reader.read()).value).toString(), /connected/);
        return reader;
    }
    const token = await login();
    const old = [await connect(token), await connect(token)];
    const broadcast = require('../server').broadcastDataUpdate;
    now += 60 * 60 * 1000;
    const currentToken = await login();
    const current = await connect(currentToken);
    now += 10 * 60 * 60 * 1000;
    broadcast('beforeExpiry');
    for (const reader of streams) assert.match(Buffer.from((await reader.read()).value).toString(), /beforeExpiry/);
    // Opening streams and receiving updates must not move authenticatedAt.
    now += 60 * 60 * 1000 + 5000;
    // A targeted broadcast must also prune expired clients outside its recipient.
    broadcast('otherRecipient', {}, 'A001');
    for (const reader of old) assert.equal((await reader.read()).done,true);
    assert.equal((await fetch(root+'/events',{headers:{Authorization:'Bearer '+token}})).status,401);
    broadcast('afterExpiry', {}, 'E001');
    assert.match(Buffer.from((await current.read()).value).toString(), /afterExpiry/);
});

test('sync frames contain no credentials, personal data or arbitrary metadata and echo only to sender', {timeout:16000}, async t => {
    const f = await startFixture();
    const streams = [];
    t.after(async () => {
        for (const stream of streams) await stream.cancel().catch(()=>{});
        await f.close();
    });
    f.db.setSetting('browserSecuritySettings',{deviceBindingEnabled:false});
    const root = f.url + '/api/browser';
    const post = async (path, body, token='') => {
        const res = await fetch(root+path,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
        const json=await res.json();
        assert.equal(res.status,200,json.error);
        return json;
    };
    const first=await post('/login',{employeeId:'A001',secret:'A001-test-password',role:'account'});
    const manager=await post('/workspace',{role:'admin'},first.token);
    const employee=await post('/login',{employeeId:'E001',secret:'employee-card',role:'account'});
    assert.equal((await fetch(root+'/events?token='+manager.token)).status,401);
    for(const token of [manager.token,employee.token]){
        const response=await fetch(root+'/events',{headers:{Authorization:'Bearer '+token}});
        assert.equal(response.status,200);
        const reader=response.body.getReader();
        streams.push(reader);
        const connected=Buffer.from((await reader.read()).value).toString();
        assert.deepEqual(Object.keys(JSON.parse(connected.slice(5))).sort(),['timestamp','type']);
    }
    await post('/admin/change-admin-password',{currentSystemPassword:'0000',newPassword:'new-test-fixture-password'},manager.token);
    require('../server').broadcastDataUpdate('testBoundary',{origin:'desktop',sessionToken:'never forward',reason:'private reason'});
    for(const [i,reader] of streams.entries()){
        let text='';
        while(!text.includes('testBoundary')) text+=Buffer.from((await reader.read()).value).toString();
        const events=text.split('\n').filter(l=>l.startsWith('data:')).map(l=>JSON.parse(l.slice(5)));
        for(const event of events){
            assert.deepEqual(Object.keys(event).sort(),['origin','self','timestamp','type']);
            assert.equal(event.self, event.origin==='browser' && i===0);
            assert.ok(!JSON.stringify(event).includes(manager.token) && !JSON.stringify(event).includes(employee.token));
        }
        assert.ok(events.some(e=>e.origin==='browser'));
    }
});
