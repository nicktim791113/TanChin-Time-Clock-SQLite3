const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function ui() {
    const requests = [],
        listeners = {};
    const context = vm.createContext({
        state: { dashboard: { role: 'admin' } },
        escapeHtml: (v) => String(v).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
        hasCurrentAdminPermission: () => true,
        document: {
            addEventListener(type, fn) {
                (listeners[type] ||= []).push(fn);
            },
            getElementById: () => null,
            querySelector: () => null,
        },
        window: { addEventListener() {}, confirm: () => true, crypto: { randomUUID: () => 'id' } },
        renderDashboard() {},
        renderLeaveEntitlementWorkspace() {},
        postRenderSetup() {},
        handleLogout() {},
        handleDashboardClick() {},
        handleDashboardChange() {},
        handleRealtimeSyncMessage() {},
        setMessage() {},
        FormData: class {
            constructor(form) {
                return Object.entries(form.values);
            }
        },
        async requestJson(route, options) {
            requests.push({ route, options });
            return { annualLeave: context.fixture, permissions: { policyManage: true, grant: true }, message: '完成' };
        },
        fixture: {
            today: '2026-12-30',
            revision: 'r1',
            employees: [{ id: '001', name: '<甲>', hire_date: '2026-01-01' }],
            services: [],
            accounts: [],
            policies: [],
            employmentHistory: [],
        },
    });
    for (const file of ['annual-leave.js', 'annual-leave-employment.js'])
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../browser-client', file), 'utf8'), context);
    const run = (s) => vm.runInContext(s, context);
    run(
        "Object.assign(alState, {identity:'test',data:fixture,permissions:{policyManage:true,grant:true},drafts:{service:alServiceDraft('001')}})"
    );
    return { context, run, requests, listeners };
}

test('exact day/hour conversion keeps rational precision and rejects invalid input', () => {
    const { run } = ui();
    assert.equal(run("alEmploymentRational('1/3','8')"), '8/3');
    assert.equal(run("alEmploymentRational('8/3','8',true)"), '1/3');
    assert.equal(run("alEmploymentRational('0.125','8')"), '1');
    assert.equal(run("alEmploymentRational({numerator:'1',denominator:'3'},'8')"), '8/3');
    assert.throws(() => run("alEmploymentRational('1/0')"));
    assert.throws(() => run("alEmploymentRational('-1')"));
});

test('ordinary service uses roster and 8 hours, one unchecked confirmation and optional zero balance evidence', () => {
    const { run } = ui(),
        html = run('alRenderService()');
    assert.match(html, /name="serviceDate"[^>]*value="2026-01-01"/);
    assert.match(html, /name="dayHours"[^>]*value="8"/);
    assert.match(html, /<details class="al-details" ><summary>特殊/);
    assert.match(html, /name="serviceConfirmed"\s+required/);
    assert.doesNotMatch(html, /name="(?:verified|takeoverConfirmed|confirm)"/);
    assert.doesNotMatch(html, /name="openingExpires"[^>]*required/);
    assert.doesNotMatch(html, /name="openingSource"[^>]*required/);
    assert.doesNotMatch(html, /name="edgeDateConfirmed"[^>]*type="checkbox"/);
    assert.doesNotMatch(html, /name="openingHalfYearOnly"/);
    assert.match(html, /&lt;甲>/);
});

test('nonzero old balance requires expiry and source; frozen records preserve exact original', () => {
    const { run } = ui();
    run(
        "alState.drafts.service.openingHours={numerator:'1',denominator:'3'}; alState.data.accounts=[{employeeId:'001'}]"
    );
    const html = run('alRenderService()');
    assert.match(html, /name="openingExpires"[^>]*required readonly/);
    assert.match(html, /name="openingSource"[^>]*required[^>]*readonly/);
    assert.match(html, /name="serviceEffectiveFrom"[^>]*type="date"[^>]*required/);
    assert.match(html, /接管起日與舊假餘額固定/);
    assert.match(html, /本人已核對年資、留停、工時及舊帳餘額與來源/);
});

test('edge date and pure half-year confirmation only appear for applicable records', () => {
    const { run } = ui();
    run(
        "Object.assign(alState.drafts.service,{serviceDate:'2026-01-31',cutoverDate:'2026-12-30',openingHours:'8'}); alState.data.policies=[{halfYearMode:'full_at_acquisition_year_end'}]"
    );
    const html = run('alRenderService()');
    assert.match(html, /type="checkbox" name="edgeDateConfirmed"/);
    assert.match(html, /name="openingHalfYearOnly"/);
    assert.doesNotMatch(html, /name="openingHalfYearOnly" checked/);
});

test('rehire history shows old segments, escapes text, and blocks unsettled accounts', () => {
    const { run } = ui();
    run(
        "alState.drafts.rehire={employeeId:'001'}; alState.data.employmentHistory=[{employeeId:'001',hireDate:'2020-01-01',leaveDate:'2025-12-31',serviceDate:'2020-01-01',settled:false}]"
    );
    const html = run('alRenderRehire()');
    assert.match(html, /2020-01-01 ～ 2025-12-31/);
    assert.match(html, /未結清，禁止重新入職/);
    assert.match(html, /type="submit" disabled/);
    assert.match(html, /data-al-rehire/);
    assert.doesNotMatch(html, /data-al-form="rehire"/);
});

test('rehire posts one explicit confirmed new segment with original employee id', async () => {
    const { run, context, requests } = ui();
    context.form = {
        values: { employeeId: '001', hireDate: '2027-01-02', serviceDate: '2027-01-02', reason: '重新入職' },
        elements: { confirm: { checked: true } },
        reportValidity: () => true,
    };
    await run('alSubmitRehire(form)');
    const call = requests.find((r) => r.route.endsWith('/rehire'));
    assert.equal(call.options.body.employeeId, '001');
    assert.equal(call.options.body.confirm, true);
    assert.equal(call.options.body.dayHours, '8');
    assert.equal(call.options.body.employmentType, 'full_time');
    assert.equal(call.options.body.revision, 'r1');
});

test('qualification uses saved server data and distinguishes complete statutory days from annual allocation', async () => {
    const { run, context } = ui();
    context.requestJson = async (route) => {
        assert.equal(route, '/api/browser/annual-leave/qualification?employeeId=001');
        return {
            success: true,
            qualification: {
                serviceDate: '2026-01-01',
                asOf: '2026-12-30',
                years: 0,
                months: 11,
                days: 29,
                latest: { date: '2026-07-01', days: '3', hours: '24' },
                next: { date: '2027-01-01', days: '7', hours: '56' },
                warnings: [],
            },
        };
    };
    await run("alLoadEmploymentQualification('001')");
    const html = run("alEmploymentQualification('001')");
    assert.match(html, /0 年 11 月 29 日/);
    assert.match(html, /下次取得資格完整法定日數/);
    assert.match(html, /7 天/);
    assert.match(html, /2027-01-01/);
    assert.match(html, /不等於某一曆年的配置日數/);
    assert.match(html, /表單正在編輯的內容尚未生效/);
});

test('late qualification response cannot appear under a different identity or employee', async () => {
    const { run, context } = ui();
    let release;
    context.requestJson = () =>
        new Promise((resolve) => {
            release = resolve;
        });
    const pending = run("alLoadEmploymentQualification('001')");
    run("alState.identity='another'; alState.drafts.service.employeeId='002'");
    release({ qualification: { years: 99, warnings: [] } });
    await pending;
    assert.equal(run('alState.employmentQualification.qualification'), undefined);
    assert.doesNotMatch(run("alEmploymentQualification('002')"), /99 年/);
});
