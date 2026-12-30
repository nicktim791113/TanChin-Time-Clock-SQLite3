const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function annualUi({ canRevise = true, canManage = true } = {}) {
    const listeners = {}, requests = [];
    const policy = { id: 'policy-original', name: '曆年特休', effectiveFrom: '2026-11-01', leaveTypeId: 'annual',
        period: 'calendar_year', prorationBasis: 'calendar_month', rounding: 'raw', agreementReference: '核對紀錄', canRevise };
    const data = { revision: 'current-revision', today: '2026-10-28', policies: [policy], employees: [], services: [], accounts: [] };
    const permissions = { policyManage: canManage, grant: true };
    const context = vm.createContext({
        state: { dashboard: { role: 'admin' } },
        escapeHtml: (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
        hasCurrentAdminPermission: () => true,
        document: { addEventListener(type, fn) { listeners[type] = fn; }, getElementById: () => null, querySelector: () => null },
        window: { addEventListener() {}, confirm: () => true, crypto: { randomUUID: () => 'fixture-id' } },
        renderDashboard() {}, renderLeaveEntitlementWorkspace() {}, postRenderSetup() {}, handleLogout() {},
        handleDashboardClick() {}, handleDashboardChange() {}, handleRealtimeSyncMessage() {}, setMessage() {},
        FormData: class { constructor(form) { return Object.entries(form.values); } },
        async requestJson(route, options) { requests.push({ route, options }); return { annualLeave: data, permissions }; },
        fixtureData: data, fixturePermissions: permissions
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../browser-client/annual-leave.js'), 'utf8'), context);
    const annualListeners = {...listeners};
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../browser-client/annual-leave-employment.js'), 'utf8'), context);
    Object.assign(listeners, annualListeners);
    const run = (source) => vm.runInContext(source, context);
    run("Object.assign(alState, { identity: 'fixture', data: fixtureData, permissions: fixturePermissions });");
    return { run, requests, policy, data,
        async click(action, policyId = policy.id) {
            return listeners.click({ preventDefault() {}, target: { closest: () => ({ dataset: { alAction: action, policyId } }) } });
        },
        async submit(operation, values) {
            context.fixtureForm = { dataset: { alForm: operation }, values, reportValidity: () => true,
                querySelectorAll: () => Object.entries(values).filter(([, value]) => typeof value === 'boolean').map(([name, checked]) => ({ name, checked })) };
            return run('alSubmit(fixtureForm)');
        }
    };
}

test('unused policy revision preserves identity and effective date, uses revision endpoint and never posts grants', async () => {
    const ui = annualUi();
    await ui.click('revise-policy');
    assert.equal(ui.run('alState.tab'), 'policy');
    assert.equal(ui.run('alState.dirty'), true, 'The revision form must retain the revision it was opened against');
    assert.equal(ui.run('alState.drafts.policy.policyId'), ui.policy.id);
    assert.equal(ui.run('alState.drafts.policy.effectiveFrom'), '2026-11-01');
    assert.match(ui.run('alRenderPolicy()'), /name="effectiveFrom"[^>]*readonly/);
    const draft = JSON.parse(ui.run('JSON.stringify(alState.drafts.policy)'));
    await ui.submit('policy-revision', { ...draft, halfYearMode: 'full_at_acquisition_year_end',
        reason: '半年整筆給，年底結清', confirmAnnualLeave: true, confirmUnusedRevision: true });
    assert.equal(ui.requests[0].route, '/api/browser/annual-leave/policy-revision');
    const body = ui.requests[0].options.body;
    assert.equal(body.policyId, ui.policy.id);
    assert.equal(body.revision, 'current-revision');
    assert.equal(body.effectiveFrom, '2026-11-01');
    assert.equal(body.halfYearMode, 'full_at_acquisition_year_end');
    assert.equal(body.confirmUnusedRevision, true);
    assert.equal(body.confirm, true);
    assert.ok(ui.requests.every(({ route }) => !/grant|service|close/.test(route)));
    assert.equal(ui.run('alState.drafts.policy'), undefined);
});

test('canceling a revision discards its target so a later create cannot revise the prior policy', async () => {
    const ui = annualUi();
    await ui.click('revise-policy');
    ui.run("alState.dirty = true; alState.drafts.policy.name = 'Unsaved';");
    await ui.click('cancel-policy-revision');
    assert.equal(ui.run('alState.drafts.policy'), undefined);
    assert.equal(ui.run('alState.dirty'), false);
    assert.match(ui.run('alRenderPolicy()'), /data-al-form="policy"/);
    assert.doesNotMatch(ui.run('alRenderPolicy()'), /name="policyId"/);
    assert.equal(ui.requests.length, 0);
});

test('revocation or newly used policy blocks revision before submitting any mutation', async () => {
    for (const change of [
        (ui) => { ui.policy.canRevise = false; },
        (ui) => ui.run('alState.permissions.policyManage = false;')
    ]) {
        const ui = annualUi();
        await ui.click('revise-policy');
        change(ui);
        await assert.rejects(ui.submit('policy-revision', { policyId: ui.policy.id, confirmUnusedRevision: true }), /不能修訂|沒有制度設定權限/);
        assert.equal(ui.requests.length, 0);
        assert.doesNotMatch(ui.run('alPolicyList()'), /data-al-action="revise-policy"/);
    }
});

test('legacy policies remain prorated and anniversary submissions cannot enable year-end half-year mode', async () => {
    const ui = annualUi();
    assert.match(ui.run('alRenderPolicy()'), /value="prorated" selected/);
    await ui.submit('policy', { name: '週年制', period: 'anniversary', halfYearMode: 'full_at_acquisition_year_end' });
    assert.equal(ui.requests[0].options.body.halfYearMode, 'prorated');
});

test('full half-year previews explain immediate source availability, year-end wage status and no January regrant', () => {
    const ui = annualUi();
    const html = ui.run("alRenderCalculation({ calculation: { policy: { halfYearMode: 'full_at_acquisition_year_end' } } })");
    assert.match(html, /不拆到明年/);
    assert.match(html, /不代表已付款/);
    assert.match(html, /1\/1 不重發半年假/);
    assert.match(html, /滿一年才取得另一筆 7 天/);
    assert.match(html, /不會背景自動入帳/);
});

test('an already posted opening balance preserves its half-year restriction when service data is revised', async () => {
    const ui = annualUi();
    ui.data.services.push({ employeeId: 'E088', openingHalfYearOnly: true, frozen: true });
    ui.data.accounts.push({ employeeId: 'E088' });
    await ui.submit('service', { employeeId: 'E088', employmentType: 'full_time', openingHalfYearOnly: false });
    assert.equal(ui.requests[0].route, '/api/browser/annual-leave/service');
    assert.equal(ui.requests[0].options.body.openingHalfYearOnly, true);
    assert.ok(ui.requests.every(({ route }) => !/grant-confirm|close-confirm/.test(route)));
});

test('overview separates usable rights from expired unclosed book balance and preserves zero usable values', () => {
    const ui = annualUi();
    ui.data.balances = [{ employeeId: 'E001', year: 2027, dayHours: 8, grantHours: 100, availableHours: 76, availableDays: 9.5,
        usableHours: 55, usableDays: 6, expiredHours: 19, usableAsOf: '2027-06-01', exact: { availableHours: '76', availableDays: '9.5', usableHours: '56', usableDays: '7', expiredHours: '20' } }];
    const html = ui.run('alRenderOverview()');
    assert.match(html, /<th>到期未結<\/th>/);
    assert.match(html, /<td>56<small>基準 2027-06-01<\/small><\/td><td>20<\/td><td>7 天/);
    assert.doesNotMatch(html, />76</);
    ui.data.balances[0].exact.usableHours = '0'; ui.data.balances[0].exact.usableDays = '0';
    assert.match(ui.run('alRenderOverview()'), /<td>0<small>基準 2027-06-01<\/small><\/td><td>20<\/td><td>0 天/);
    delete ui.data.balances[0].exact; delete ui.data.balances[0].usableHours; delete ui.data.balances[0].usableDays;
    assert.match(ui.run('alRenderOverview()'), /<td>76<small>/, 'older payloads retain their existing display');
});

test('expired readonly allocations say awaiting settlement while settlement still displays original book amounts', () => {
    const ui = annualUi();
    ui.data.allocations = [
        { id: 'old', employeeId: 'E001', year: 2027, kind: 'grant', expired: true, availableHours: '20', periodStart: '2026-06-01', periodEndExclusive: '2027-06-01' },
        { id: 'new', employeeId: 'E001', year: 2027, kind: 'grant', expired: false, availableHours: '56', periodStart: '2027-06-01', periodEndExclusive: '2028-06-01' }
    ];
    ui.run('alState.drafts.close={year:2027}');
    const html = ui.run("alRenderReadonlyEmployee({employeeId:'E001',name:'員工',allocations:alState.data.allocations})");
    assert.match(html, /已到期待結 20 小時/);
    assert.match(html, /可用 56 小時/);
    assert.doesNotMatch(html, /可用 20 小時/);
    assert.match(html, /帳面餘額待結算，不列為目前可用額度/);
    assert.match(ui.run('alRenderClose()'), /帳面餘額 20 小時/);
    assert.doesNotMatch(ui.run('alRenderClose()'), /· 可用 /);
    assert.match(ui.run('JSON.stringify(alAllocationOptions())'), /已到期待結／帳面餘額 20/);
    assert.equal(ui.data.allocations[0].availableHours, '20');
});

test('employee and management balance tables use usable hours and days while keeping expired balance separate', () => {
    const context = vm.createContext({ state: { dashboard: { role: 'employee', leave: { leaveTypes: [] } } },
        auditActionLabels: {}, auditTargetTypeLabels: {}, escapeHtml: (v) => String(v), hasCurrentAdminPermission: () => false,
        document: { addEventListener() {} }, renderDashboard() {}, renderSystemAdminDashboard() {}, postRenderSetup() {}, handleDashboardClick() {}, handleDashboardChange() {}, handleDashboardSubmit() {}, handleRealtimeSyncMessage() {}, handleLogout() {} });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../browser-client/leave-entitlements.js'), 'utf8'), context);
    context.rows = [{ employee_id: 'E001', leave_type_id: 'annual', year: 2027, mode: 'annual_ledger', dayHours: 8, grantHours: 100,
        carryHours: 0, adjustmentHours: 0, usedHours: 0, heldHours: 0, availableHours: 76, availableDays: 9.5, usableHours: 56, usableDays: 7, expiredHours: 20 }];
    const run = (s) => vm.runInContext(s, context), own = run('leBalanceTable(rows)');
    assert.match(own, />56 小時<small>7 天/);
    assert.match(own, />20 小時<small>到期帳面餘額待結算，不列可用/);
    assert.doesNotMatch(own, />76(?:<| 小時)/);
    const managed = run("leBalanceTable(rows,[{id:'E001',name:'員工'}])");
    assert.match(managed, /<th>到期未結小時<\/th>/);
    assert.match(managed, />56<\/td><td>7<\/td><td>20<\/td>/);
    context.rows[0].usableHours = 0; context.rows[0].usableDays = 0;
    assert.match(run('leBalanceTable(rows)'), />0 小時<small>0 天/);
    delete context.rows[0].usableHours; delete context.rows[0].usableDays;
    assert.match(run('leBalanceTable(rows)'), />76 小時<small>9.5 天/);
});

test('HTTP intranet without randomUUID uses getRandomValues for request keys and permits preview flow', async () => {
    const ui = annualUi();
    ui.run("window.isSecureContext=false; window.crypto={counter:0,getRandomValues(bytes){this.counter++;bytes.forEach((_,i)=>bytes[i]=(i+this.counter)%256);return bytes;}}; alState.selected=['E001'];");
    const key = ui.run('alRequestKey()');
    assert.match(key, /^[0-9a-f]{32}$/); assert.equal(key, '0102030405060708090a0b0c0d0e0f10');
    assert.notEqual(ui.run('alRequestKey()'), key);
    await ui.submit('grant-preview', { policyId: ui.policy.id, year: '2027', asOf: '2027-06-01', reason: '內網試算' });
    assert.match(ui.run('alState.idempotencyKey'), /^[0-9a-f]{32}$/);
    assert.equal(ui.requests.length, 1); assert.match(ui.requests[0].route, /grant-preview$/);
    ui.run('window.crypto={}');
    assert.throws(() => ui.run('alRequestKey()'), /無法產生作業識別碼/);
});
