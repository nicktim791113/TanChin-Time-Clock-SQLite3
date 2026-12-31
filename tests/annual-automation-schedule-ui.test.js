'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
function ui({ legacy = false, regular = false } = {}) {
    const requests = [],
        listeners = {},
        messages = [];
    const policy = {
        id: 'qa-policy',
        effectiveFrom: '2027-01-01',
        ...(regular ? {} : { yearGrantMode: 'january_advance' }),
    };
    const cfg = {
        year: 2027,
        start: '2027-01-01',
        policyId: policy.id,
        dayHours: '8',
        ...(regular ? {} : { yearGrantMode: 'january_advance' }),
        ...(!legacy && !regular ? { priorCashout: true } : {}),
    };
    const esc = (v) =>
        String(v ?? '')
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('"', '&quot;');
    const context = vm.createContext({
        alState: {
            identity: 'qa-admin',
            data: {
                today: '2026-12-31',
                revision: 'qa-r1',
                employees: [],
                policies: [policy],
                automation: { config: null, rows: [] },
            },
            drafts: {},
            busy: false,
        },
        state: { token: 'qa-session' },
        preview: {
            token: 'qa-preview',
            asOf: '2027-01-01',
            canConfirm: false,
            canSchedule: !legacy && !regular,
            config: cfg,
            rows: [
                {
                    employeeId: 'QA001',
                    name: '<合成人員>',
                    hireDate: '2024-02-20',
                    status: 'ready',
                    warning: 'QA001 前期待審請另核折現',
                },
            ],
        },
        alIsAdvance: (p) => p?.yearGrantMode === 'january_advance',
        alAdvanceNote: () => '',
        alEsc: esc,
        alExact: (v) => String(v ?? ''),
        alField: (label, name, value) => `<label>${label}<input name="${name}" value="${esc(value)}"></label>`,
        alSelect: (label, name, value, options, attrs = '') =>
            `<label>${label}<select name="${name}" ${attrs}>${options.map(([id, text]) => `<option value="${id}" ${value === id ? 'selected' : ''}>${text}</option>`).join('')}</select></label>`,
        alCheck: (name, label) => `<label><input type="checkbox" name="${name}" required>${label}</label>`,
        alPriorFullCheck: () => '<input type="checkbox" name="priorFullSettled" required>舊年全數結清',
        alPolicyOptions: () => [[policy.id, '合成制度']],
        alEmployees: () => [],
        alPerson: () => '',
        alButton: () => '不可引導逐筆入帳',
        alPaint() {},
        alSetBusy() {},
        alMessage: (m) => messages.push(m),
        async alLoad() {},
        window: { confirm: () => true },
        document: {
            addEventListener(type, fn) {
                (listeners[type] ||= []).push(fn);
            },
            querySelector: () => null,
        },
        FormData: class {
            constructor(form) {
                this.values = form.values;
            }
            get(k) {
                return this.values[k] ?? '';
            }
            getAll(k) {
                return this.values[k] || [];
            }
            [Symbol.iterator]() {
                return Object.entries(this.values)[Symbol.iterator]();
            }
        },
        async requestJson(route, options) {
            requests.push({ route, body: options.body });
            if (route.endsWith('-schedule'))
                context.alState.data.automation.config = { ...cfg, scheduled: true, enabled: false };
            if (route.endsWith('-cancel')) context.alState.data.automation.config = null;
            if (route.endsWith('-confirm'))
                context.alState.data.automation.config = {
                    ...cfg,
                    enabled: true,
                    scheduled: false,
                    activatedOn: '2027-01-01',
                };
            return { preview: context.preview, message: '合成完成' };
        },
    });
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '../browser-client/annual-leave-automation.js'), 'utf8'),
        context
    );
    const run = (s) => vm.runInContext(s, context);
    context.plan = { values: { year: '2027', policyId: policy.id, dayHours: '8', exclude: [] } };
    context.confirmForm = {
        elements: {
            priorCashout: { checked: true },
            confirm: { checked: true },
            settled: { checked: true },
            priorFullSettled: { checked: true },
        },
    };
    return {
        context,
        run,
        requests,
        messages,
        cfg,
        async preview() {
            await run("alAutomationAction('preview',plan)");
        },
        mode(value) {
            for (const fn of listeners.change || [])
                fn({ target: { name: 'activationMode', value, matches: (s) => s === '[data-ala-mode]' } });
        },
    };
}

test('new cashout preview is read-only and defaults to later self activation without booking', async () => {
    const u = ui();
    await u.preview();
    assert.equal(u.requests.length, 1);
    assert.equal(u.requests[0].body.priorCashout, true);
    const html = u.run('alAutomationView()');
    assert.match(html, /value="manual" selected>手動，到日再啟用/);
    assert.match(html, /disabled data-ala-start/);
    assert.doesNotMatch(html, /name="settled"|name="priorFullSettled"|name="priorCashout"/);
    assert.doesNotMatch(html, /不可引導逐筆入帳/);
    assert.match(html, /QA001 前期待審請另核折現/);
    await assert.rejects(u.run("alAutomationAction('schedule',confirmForm)"), /選擇手動/);
    assert.equal(u.requests.length, 1);
});

test('choosing automatic never writes by itself; explicit booking uses only cashout confirmation', async () => {
    const u = ui();
    await u.preview();
    u.mode('automatic');
    assert.equal(u.requests.length, 1);
    const html = u.run('alAutomationView()');
    assert.match(html, /name="priorCashout" required/);
    assert.match(html, /不代表已付款/);
    assert.doesNotMatch(html, /name="settled"|name="priorFullSettled"/);
    assert.match(html, /data-ala-operation="schedule"/);
    u.context.confirmForm.elements.priorCashout.checked = false;
    await assert.rejects(u.run("alAutomationAction('schedule',confirmForm)"), /請確認前期/);
    assert.equal(u.requests.length, 1);
    u.context.confirmForm.elements.priorCashout.checked = true;
    await u.run("alAutomationAction('schedule',confirmForm)");
    const call = u.requests[1];
    assert.match(call.route, /automation-schedule$/);
    assert.equal(call.body.previewToken, 'qa-preview');
    assert.equal(call.body.priorCashout, true);
    assert.equal(call.body.confirm, true);
    assert.equal(call.body.settled, undefined);
    assert.equal(call.body.priorFullSettled, undefined);
    assert.equal(u.context.alState.drafts.auto, undefined);
    const booked = u.run('alAutomationView()');
    assert.match(booked, /已預約於 2027-01-01/);
    assert.doesNotMatch(booked, /data-ala-plan|data-ala-confirm/);
    await assert.rejects(u.run("alAutomationAction('preview',plan)"), /先取消預約/);
});

test('cancellation is explicit, uses current revision, and returns to an unbooked manual default', async () => {
    const u = ui();
    u.context.alState.data.automation.config = { ...u.cfg, scheduled: true, enabled: false };
    assert.match(u.run('alAutomationView()'), /data-ala-action="cancel"/);
    u.context.window.confirm = () => false;
    await u.run("alAutomationAction('cancel')");
    assert.equal(u.requests.length, 0);
    u.context.window.confirm = () => true;
    await u.run("alAutomationAction('cancel')");
    assert.match(u.requests[0].route, /automation-cancel$/);
    assert.equal(u.requests[0].body.revision, 'qa-r1');
    assert.equal(u.requests[0].body.confirm, true);
    assert.equal(u.context.alState.data.automation.config, null);
    assert.match(u.run('alAutomationView()'), /預設手動/);
});

test('activation issues remain visible and cancellable after the planned date; activated date is distinct', () => {
    const u = ui();
    u.context.alState.data.today = '2027-01-02';
    u.context.alState.data.automation.config = {
        ...u.cfg,
        scheduled: true,
        enabled: false,
        scheduleIssue: '<制度已異動>',
    };
    let html = u.run('alAutomationView()');
    assert.match(html, /預約尚未成功開通/);
    assert.match(html, /&lt;制度已異動>/);
    assert.match(html, /data-ala-action="cancel"/);
    u.context.alState.data.automation.config = { ...u.cfg, scheduled: false, enabled: true, activatedOn: '2027-01-01' };
    html = u.run('alAutomationView()');
    assert.match(html, /實際開通日 2027-01-01/);
    assert.doesNotMatch(html, /data-ala-action="cancel"/);
});

test('prior reminders refresh directly from status and do not demand proof of payment or duplicate employee id', () => {
    const u = ui();
    u.context.alState.data.automation.priorReminders = [
        { employeeId: 'QA002', warning: 'QA002 舊期尚有待審，請另核折現' },
    ];
    let html = u.run('alAutomationView()');
    assert.match(html, /前期另行核對提醒/);
    assert.equal((html.match(/QA002/g) || []).length, 1);
    u.context.alState.data.automation.priorReminders = [{ employeeId: 'QA003', warning: 'QA003 新提醒' }];
    html = u.run('alAutomationView()');
    assert.match(html, /QA003 新提醒/);
    assert.doesNotMatch(html, /QA002/);
});

test('due-day cashout activation keeps the original confirm endpoint with explicit authorization', async () => {
    const u = ui();
    u.context.preview.canSchedule = false;
    u.context.preview.canConfirm = true;
    await u.preview();
    u.mode('automatic');
    assert.match(u.run('alAutomationView()'), /data-ala-operation="confirm"/);
    await u.run("alAutomationAction('confirm',confirmForm)");
    assert.match(u.requests[1].route, /automation-confirm$/);
    assert.equal(u.requests[1].body.priorCashout, true);
});

test('old paused advance configurations retain old settlement confirmations despite a new preview request flag', async () => {
    const u = ui({ legacy: true });
    u.context.preview.canConfirm = true;
    u.context.alState.data.automation.config = { ...u.cfg, enabled: false };
    await u.preview();
    assert.equal(u.requests[0].body.priorCashout, true);
    const html = u.run('alAutomationView()');
    assert.match(html, /name="settled"/);
    assert.match(html, /name="priorFullSettled"/);
    assert.doesNotMatch(html, /name="priorCashout"/);
    await u.run("alAutomationAction('confirm',confirmForm)");
    assert.equal(u.requests[1].body.settled, true);
    assert.equal(u.requests[1].body.priorFullSettled, true);
    assert.equal(u.requests[1].body.priorCashout, undefined);
});

test('legacy standard mode retains its old request contract and session changes discard late preview', async () => {
    const u = ui({ regular: true });
    u.context.preview.canConfirm = true;
    await u.preview();
    assert.equal(u.requests[0].body.priorCashout, undefined);
    assert.doesNotMatch(u.run('alAutomationView()'), /name="priorFullSettled"/);
    await u.run("alAutomationAction('confirm',confirmForm)");
    assert.equal(u.requests[1].body.settled, true);
    const late = ui();
    let release;
    late.context.requestJson = () =>
        new Promise((resolve) => {
            release = resolve;
        });
    const pending = late.preview();
    late.context.state.token = 'another-session';
    release({ preview: late.context.preview });
    await pending;
    assert.equal(late.context.alState.drafts.auto.preview, null);
});

test('due but not yet run displays a pending state without an invalid cancellation action', () => {
    const u = ui();
    u.context.alState.data.today = '2027-01-01';
    u.context.alState.data.automation.config = { ...u.cfg, scheduled: true, enabled: false };
    const html = u.run('alAutomationView()');
    assert.match(html, /已到預約日 2027-01-01，尚未完成/);
    assert.doesNotMatch(html, /data-ala-action="cancel"|已啟用自動給假|data-ala-plan/);
});

test('same-day preview separates immediate activation from rerunning an already active plan', async () => {
    const u = ui();
    u.context.alState.data.today = '2027-01-01';
    u.context.preview.canSchedule = false;
    u.context.preview.canConfirm = true;
    await u.preview();
    let html = u.run('alAutomationView()');
    assert.match(html, /只試算，不變更設定/);
    assert.match(html, /立即啟用自動給假/);
    assert.doesNotMatch(html, /手動，到日再啟用/);
    u.context.alState.data.automation.config = { ...u.cfg, enabled: true };
    html = u.run('alAutomationView()');
    assert.match(html, /套用本次設定並補跑/);
    assert.doesNotMatch(html, /立即啟用自動給假/);
});
