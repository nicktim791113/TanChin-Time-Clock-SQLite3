'use strict';

const { spawn } = require('node:child_process');

// Disposable accounts and a loopback listener, shared by the API tests and manual UI checks.
async function departmentFixture() {
    const { startFixture } = require('./browser-server');
    const f = await startFixture();
    const { db } = f;
    try {
        db.setSetting('browserSecuritySettings', { deviceBindingEnabled: false, gpsRequiredOnPunch: false });
        db.saveAccountAccessRecord({ employee_id: 'D001', allowed_roles: ['employee', 'admin', 'developer'],
            admin_preset: 'complete_admin', admin_permissions: [] });
        db.saveDepartments([{ id: 'home', name: 'Test' }, { id: 'support', name: '支援組' }, { id: 'unset', name: '未設定組' }]);
        const audit = entry => ({ ...entry, actor_id: 'fixture', role: 'system' });
        for (const employeeId of ['E001', 'A002']) {
            const proxy = db.getSupervisors(), review = db.getReviewSupervisors();
            proxy.saveAssignments({ employeeId, supervisorIds: ['A001'], reason: 'QA proxy',
                revision: proxy.assignmentsState().employees.find(r => r.id === employeeId).revision }, audit);
            review.saveBatch({ employeeIds: [employeeId], supervisorIds: ['A001', 'D001'], mode: 'any',
                requiredSupervisorIds: [], confirmReview: true, confirmClear: false, reason: 'QA reviewer',
                revisions: { [employeeId]: review.state().employees.find(r => r.id === employeeId).revision } }, audit);
        }
        const settings = (id, ids) => db.reviewDepartments.save({ departmentId: id, supervisorIds: ids,
            revision: db.reviewDepartments.list().find(row => row.id === id).revision, reason: 'QA sample' }, 'D001');
        settings('home', ['A001']);
        settings('support', ['D001', 'A002']);
        async function api(path, token, body) {
            const res = await fetch(f.url + '/api/browser' + path, { method: body ? 'POST' : 'GET',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
                body: body ? JSON.stringify(body) : undefined });
            return { ...await res.json(), http: res.status };
        }
        async function login(id, role = 'employee') {
            let r = await api('/login', '', { employeeId: id, secret: id === 'E001' ? 'employee-card' : id + '-test-password', role: 'account' });
            if (r.dashboard?.role === 'workspace') r = await api('/workspace', r.token, { role });
            if (r.http !== 200 || !r.token) throw Error(r.error || 'Login failed');
            return r.token;
        }
        return { ...f, api, login, settings };
    } catch (error) { await f.close(); throw error; }
}

module.exports = { departmentFixture };

async function demo() {
    const f = await departmentFixture();
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const token = await f.login('E001');
    for (const [kind, dept] of [['leave', 'home'], ['overtime', 'support']]) {
        const leave = kind === 'leave';
        const response = await f.api('/employee/' + kind + '/request', token, {
            startDate: today, endDate: today, startTime: leave ? '09:00' : '17:30', endTime: leave ? '11:00' : '19:30',
            leaveTypeId: 'personal', durationHours: 2, breakMinutes: 0, reason: leave ? '請假流程測試用' : '協助支援組盤點',
            requestDepartmentId: dept
        });
        if (!response.success) throw Error(response.error);
    }
    await f.api('/logout', token, {});
    const [app] = f.server.listeners('request');
    app.get('/qa-phone', (_req, res) => res.type('html').send(`<!doctype html><meta charset="utf-8">
        <title>隔離站手機檢查</title><style>body{margin:0}iframe{border:0;display:block}</style>
        <iframe title="手機檢查" src="/browser/" width="390" height="844"></iframe><output></output>
        <script>setInterval(()=>{const root=document.querySelector("iframe").contentDocument?.documentElement;
        if(root) document.querySelector("output").value="390 × 844　文件寬 "+root.scrollWidth+" / 可視寬 "+root.clientWidth;},500)</script>`));
    console.log('QA ' + f.url + '/browser/  phone ' + f.url + '/qa-phone');
    let stopping = false;
    async function stop() {
        if (stopping) return;
        stopping = true;
        await f.close();
        console.log('QA closed');
        process.exit(0);
    }
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    setTimeout(stop, 30 * 60 * 1000);
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        if (line.trim() === 'quit') stop();
    });
}
if (require.main === module) {
    if (process.versions.electron) demo().catch(error => { console.error(error); process.exit(1); });
    else {
        const child = spawn(require('electron'), [__filename], {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['pipe', 'inherit', 'inherit']
        });
        process.stdin.pipe(child.stdin);
        process.on('SIGINT', () => child.stdin.end('quit\n'));
        child.on('close', code => process.exit(code ?? 1));
    }
}
