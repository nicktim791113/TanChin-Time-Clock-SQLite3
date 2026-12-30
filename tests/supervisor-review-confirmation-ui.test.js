'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
const app = fs.readFileSync(require.resolve('../browser-client/app.js'), 'utf8');
const source = fs.readFileSync(require.resolve('../browser-client/department-review.js'), 'utf8');
function fixture({ code = 'mismatch', comment = '原因', identityChange = false } = {}) {
    const calls = [], messages = [], timers = [], events = {};
    let clock = 1000;
    const confirm = { disabled: true, addEventListener(k, fn) { this[k] = fn; } };
    const cancel = { addEventListener(k, fn) { this[k] = fn; } };
    const input = { value: comment, focus() {} };
    const panel = { isConnected: true, setAttribute() {}, contains() { return false; }, remove() { this.isConnected = false; }, querySelector(s) { return s.includes('-confirm]') ? confirm : cancel; } };
    const button = { dataset: { id: 'R', decision: 'approved' }, disabled: false, focus() {}, closest() { return stack; } };
    const stack = { append() {}, querySelector() { return input; }, querySelectorAll() { return [button]; } };
    const context = vm.createContext({ state: { token: 's', dashboard: { role: 'employee', user: { id: 'A' } } }, Date: { now: () => clock }, setTimeout(fn) { timers.push(fn); }, escapeHtml: value => String(value).replaceAll('<', '&lt;'), document: { createElement: () => panel, addEventListener(k, fn) { events[k] = fn; } }, requestJson: async (url, options) => { calls.push({ url, body: options.body }); if (identityChange) context.state.token = 'new'; return options.body.previewDecision ? { decisionConfirmation: 'signed', departmentNotice: { code, message: '<提醒>', requestDepartmentName: '申請部門' }, employeeId: 'E', employeeName: '<員工>', effect: '下一關', startAt: '09:00', endAt: '10:00' } : { data: { dashboard: {} } }; }, renderDashboard() {}, reloadDashboard: async () => {}, setMessage(_host, text) { messages.push(text); }, ui: { dashboardMessage: {} } });
    vm.runInContext(source, context);
    return { context, calls, messages, panel, input, button, confirm, cancel, events, run: (kind = 'leave', role = 'supervisor') => context.departmentReviewDecision(button, kind, role), ready() { clock += 500; timers.forEach(fn => fn()); } };
}
for (const kind of ['leave', 'overtime']) test(kind + ' preview only then separate confirmation with 500ms guard and signed token', async () => {
    const f = fixture(); await f.run(kind);
    assert.equal(f.calls.length, 1); assert.equal(f.calls[0].body.previewDecision, true);
    assert.match(f.panel.innerHTML, /仍要核准/); assert.match(f.panel.innerHTML, /&lt;提醒>/);
    assert.doesNotMatch(f.panel.innerHTML, /<員工>/);
    await f.confirm.click(); assert.equal(f.calls.length, 1);
    f.ready(); await f.confirm.click(); assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].body.decisionConfirmation, 'signed'); assert.equal(f.calls[1].body.previewDecision, undefined);
    await f.confirm.click(); assert.equal(f.calls.length, 2);
});
test('cancel and Escape preserve draft and allow another row; no decision post', async () => {
    const f = fixture(); await f.run(); f.cancel.click(); assert.equal(f.input.value, '原因'); assert.equal(f.calls.length, 1); assert.equal(f.button.disabled, false);
    await f.run(); f.events.keydown({ key: 'Escape', preventDefault() {} }); assert.equal(f.input.value, '原因'); assert.equal(f.calls.length, 2);
});
test('rejection requires nonblank reason and has ordinary confirmation without department warning', async () => {
    const f = fixture({ comment: '   ' }); f.button.dataset.decision = 'rejected'; await f.run(); assert.equal(f.calls.length, 0);
    f.input.value = '補件'; await f.run(); assert.match(f.panel.innerHTML, /確認駁回/); assert.doesNotMatch(f.panel.innerHTML, /role="alert"/);
    f.ready(); await f.confirm.click(); assert.equal(f.calls[1].body.comment, '補件');
});
test('matched and management review show ordinary confirmation', async () => {
    for (const [code, role] of [['matched', 'supervisor'], ['mismatch', 'admin']]) {
        const f = fixture({ code }); await f.run('leave', role); assert.match(f.panel.innerHTML, /確認核准/); assert.doesNotMatch(f.panel.innerHTML, /仍要核准|role="alert"/);
        if (role === 'admin') assert.equal(f.calls[0].url, '/api/browser/admin/leave/final-decision');
    }
});
test('edited note or changed session invalidates preview without posting decision', async () => {
    const f = fixture(); await f.run(); f.ready(); f.input.value = '新原因'; await f.confirm.click(); assert.equal(f.calls.length, 1); assert.match(f.messages.at(-1), /重新點選/);
    const g = fixture({ identityChange: true }); await g.run(); assert.equal(g.calls.length, 1); assert.equal(g.panel.isConnected, false);
});
test('server conflict removes stale confirmation and preserves note for a fresh preview', async () => {
    const f = fixture(); await f.run(); f.ready(); f.context.requestJson = async () => { throw Error('資料已變更'); }; await f.confirm.click(); assert.equal(f.panel.isConnected, false); assert.equal(f.input.value, '原因'); assert.match(f.messages.at(-1), /重新點選/);
});
test('all legacy handler entries delegate shared confirmation and Saturday uses original form token', () => {
    for (const kind of ['leave', 'overtime']) assert.match(app, new RegExp('await departmentReviewDecision\\(actionTarget, "' + kind + '", "supervisor"\\)'));
    assert.match(app, /departmentReviewDecision\(actionTarget, "leave", "admin"\)/);
    assert.doesNotMatch(app, /confirmRequestReviewApproval/);
    const saturday = fs.readFileSync(require.resolve('../browser-client/conditional-overtime.js'), 'utf8');
    assert.match(saturday, /body.decisionConfirmation = decisionConfirmation/); assert.doesNotMatch(saturday, /confirmRequestReviewApproval/);
    const calendar = fs.readFileSync(require.resolve('../browser-client/request-calendar.js'), 'utf8');
    assert.match(calendar, /所屬部門/); assert.match(calendar, /row.requestDepartmentName/); assert.match(calendar, /requestReviewSubmitterText/);
});
test('in-flight final submission ignores repeated confirmation and Escape', async () => {
    const f = fixture(); await f.run(); f.ready();
    let finish, writes = 0;
    f.context.requestJson = async () => { writes += 1; return new Promise(resolve => { finish = resolve; }); };
    const sending = f.confirm.click();
    await f.confirm.click();
    f.events.keydown({ key: 'Escape', preventDefault() {} });
    assert.equal(writes, 1); assert.equal(f.panel.isConnected, true); assert.equal(f.confirm.disabled, true);
    finish({ data: { dashboard: {} } }); await sending;
});
