'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const advance = {
    id: 'advance',
    name: '公司整筆',
    yearGrantMode: 'january_advance',
    effectiveFrom: '2027-01-01',
    period: 'calendar_year',
    halfYearMode: 'full_at_acquisition_year_end',
    prorationBasis: 'calendar_month',
    rounding: 'raw',
    canRevise: true,
};
function ui() {
    const requests = [],
        listeners = {};
    const context = vm.createContext({
        state: { token: 'qa-token', dashboard: { role: 'admin' } },
        escapeHtml: (v) => String(v).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
        hasCurrentAdminPermission: () => true,
        document: {
            addEventListener(type, fn) {
                (listeners[type] ||= []).push(fn);
            },
            getElementById: () => null,
            querySelector: () => null,
        },
        window: { addEventListener() {}, confirm: () => true, crypto: { randomUUID: () => 'qa-request' } },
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
                this.values = form.values || {};
            }
            [Symbol.iterator]() {
                return Object.entries(this.values)[Symbol.iterator]();
            }
            get(name) {
                return this.values[name] ?? null;
            }
            getAll(name) {
                const v = this.values[name];
                return v == null ? [] : Array.isArray(v) ? v : [v];
            }
        },
        fixture: {
            revision: 'qa-revision',
            today: '2027-01-01',
            employees: [{ id: '0001', name: '合成員工', hire_date: '2024-06-01', leave_date: '2027-02-01' }],
            services: [],
            accounts: [],
            allocations: [],
            policies: [{ ...advance }],
            automation: { config: null, rows: [] },
        },
        preview: {
            previewId: 'qa-preview',
            digest: 'qa-digest',
            revision: 'qa-revision',
            rows: [],
            canConfirm: true,
            token: 'qa-auto',
            config: { yearGrantMode: 'january_advance' },
            asOf: '2027-01-01',
        },
        async requestJson(route, options) {
            requests.push({ route, options });
            return {
                annualLeave: context.fixture,
                permissions: { policyManage: true, grant: true, close: true },
                preview: context.preview,
                message: '合成成功',
            };
        },
    });
    for (const file of ['annual-leave.js', 'annual-leave-automation.js', 'annual-leave-employment.js'])
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../browser-client', file), 'utf8'), context);
    const run = (s) => vm.runInContext(s, context);
    run(
        "Object.assign(alState,{identity:'qa-admin',data:fixture,permissions:{policyManage:true,grant:true,close:true},selected:['0001']})"
    );
    const form = (operation, values = {}, extra = {}) => ({
        dataset: { alForm: operation },
        values,
        reportValidity: () => true,
        querySelectorAll: (selector) =>
            selector === '[data-al-close-row]'
                ? [{ dataset: { index: '0', allocationId: 'qa-allocation' } }]
                : Object.entries(values)
                      .filter(([, v]) => typeof v === 'boolean')
                      .map(([name, checked]) => ({ name, checked })),
        ...extra,
    });
    return {
        run,
        context,
        requests,
        listeners,
        form,
        async submit(operation, values) {
            context.form = form(operation, values);
            return run('alSubmit(form)');
        },
    };
}

test('policy selection is explicit, legacy settings stay available and advance sets fixed settings with January effective date', async () => {
    const u = ui();
    assert.match(u.run('alRenderPolicy()'), /name="yearGrantMode"/);
    assert.match(u.run('alRenderPolicy()'), /name="period"/);
    u.run("alState.drafts.policy={yearGrantMode:'january_advance'}");
    const html = u.run('alRenderPolicy()');
    assert.match(html, /預定 2027-01-01/);
    assert.match(html, /value="2027-01-01"/);
    assert.doesNotMatch(html, /name="period"|name="halfYearMode"|name="rounding"|name="prorationBasis"/);
    await u.submit('policy', {
        yearGrantMode: 'january_advance',
        period: 'anniversary',
        halfYearMode: 'prorated',
        rounding: 'ceil_1_decimal',
        prorationBasis: 'actual_day',
        effectiveFrom: '2027-01-01',
        confirm: true,
    });
    const body = u.requests[0].options.body;
    assert.equal(body.yearGrantMode, 'january_advance');
    assert.equal(body.period, 'calendar_year');
    assert.equal(body.halfYearMode, 'full_at_acquisition_year_end');
    assert.equal(body.rounding, 'raw');
    assert.equal(body.prorationBasis, 'calendar_month');
    await assert.rejects(
        u.submit('policy', { yearGrantMode: 'january_advance', effectiveFrom: '2027-02-01' }),
        /1 月 1 日生效/
    );
    await u.submit('policy', { period: 'anniversary', halfYearMode: 'prorated', effectiveFrom: '2027-02-01' });
    assert.equal(u.requests.findLast((r) => r.route.endsWith('/policy')).options.body.yearGrantMode, undefined);
});

test('manual first takeover remains previewable without prior confirmation and preserves the explicit confirmation into grant', async () => {
    const u = ui();
    u.run("alState.drafts.grant={policyId:'advance'}");
    assert.match(u.run('alRenderGrant()'), /name="priorFullSettled"/);
    assert.doesNotMatch(u.run('alRenderGrant()'), /name="priorFullSettled" checked/);
    await u.submit('grant-preview', { policyId: 'advance', year: 2027, asOf: '2027-01-01', priorFullSettled: false });
    assert.equal(u.requests[0].options.body.priorFullSettled, false);
    await u.submit('grant-preview', { policyId: 'advance', year: 2027, asOf: '2027-01-01', priorFullSettled: true });
    await u.submit('grant-confirm', { confirm: true });
    assert.equal(u.requests.find((r) => r.route.endsWith('/grant-confirm')).options.body.priorFullSettled, true);
});

test('automation preview requires no extra confirmation but enable and resume explicitly confirm prior full settlement', async () => {
    const u = ui();
    u.context.plan = u.form('', { year: '2027', policyId: 'advance', dayHours: '8', exclude: [] });
    await u.run("alAutomationAction('preview',plan)");
    assert.equal(u.requests[0].options.body.priorFullSettled, undefined);
    u.run('alState.drafts.auto.priorFullSettled=true');
    await u.run("alAutomationAction('preview',plan)");
    assert.equal(
        u.run('alState.drafts.auto.priorFullSettled'),
        false,
        'fresh roster preview must require a fresh explicit confirmation'
    );
    let html = u.run('alAutomationView()');
    assert.match(html, /舊年確已整筆給假、全數結清且無遞延/);
    assert.match(html, /disabled data-ala-start/);
    assert.doesNotMatch(html, /name="priorFullSettled" checked/);
    u.context.confirmForm = {
        elements: { settled: { checked: true }, confirm: { checked: true }, priorFullSettled: { checked: true } },
    };
    await u.run("alAutomationAction('confirm',confirmForm)");
    assert.equal(u.requests.find((r) => r.route.endsWith('/automation-confirm')).options.body.priorFullSettled, true);
    u.run(
        "fixture.automation.config={policyId:'advance',year:2027,dayHours:'8',enabled:false,priorFullSettled:true};alState.drafts.auto={preview:preview}"
    );
    html = u.run('alAutomationView()');
    assert.match(html, /name="priorFullSettled"/);
    assert.doesNotMatch(html, /name="priorFullSettled" checked/);
});

test('management and employee calculation separate legal acquisition and available advance dates', () => {
    const u = ui();
    const source = {
        eventKey: 'y3',
        yearGrantMode: 'january_advance',
        status: 'projected',
        acquisitionDate: '2027-06-01',
        availableFrom: '2027-01-01',
        statutoryDays: '14',
        statutoryHours: '112',
    };
    u.context.calculation = {
        policy: advance,
        annual: { companyDueDays: '14', companyDueHours: '112', acquiredRawDays: '0', companyFutureDays: '0' },
        sourceLots: [source],
        segments: [{ ...source, start: '2027-01-01', endExclusive: '2028-01-01', rawDays: '14' }],
    };
    const html = u.run('alRenderCalculation(calculation)');
    assert.match(html, /截至基準日公司配置小時<\/dt><dd>112/);
    assert.match(html, /本期配置原值（含公司預給）<\/dt><dd>14/);
    assert.doesNotMatch(html, /尚待資格日的預估日數（不入帳）/);
    assert.match(html, /法定取得日/);
    assert.match(html, /可用／預給日/);
    assert.match(html, /2027-06-01/);
    assert.match(html, /2027-01-01/);
    assert.match(html, /法定未取得（可用日另列）/);
    u.context.employee = {
        employeeId: '0001',
        lots: [source],
        allocations: [
            { ...source, availableHours: '20', pendingSettlementHours: '20', settlementDue: true, expired: true },
        ],
    };
    const employee = u.run('alRenderReadonlyEmployee(employee)');
    assert.match(employee, /週年不重發/);
    assert.match(employee, /到期待結算工資/);
    assert.match(employee, /尚未確認結算，也未付款/);
    assert.match(employee, /法定取得日/);
});

test('advance termination review is restricted to departed staff, retains evidence, and offers wages only', async () => {
    const u = ui();
    u.run(
        "alState.drafts.close={closureType:'termination',closeEmployeeId:'0001',year:2027,asOf:'2027-02-01'};fixture.allocations=[{id:'qa-allocation',employeeId:'0001',year:2027,yearGrantMode:'january_advance',availableHours:'20',canCarry:true}]"
    );
    const html = u.run('alRenderClose()');
    assert.match(html, /name="advanceReviewed"/);
    assert.match(html, /name="advanceEvidence"/);
    assert.doesNotMatch(html, /name="advanceReviewed" checked/);
    assert.doesNotMatch(html, /value="carry"/);
    await u.submit('close-preview', {
        closureType: 'termination',
        asOf: '2027-02-01',
        year: '2027',
        include_0: true,
        closeMode_0: 'wage',
        reason: '合成離職',
        advanceReviewed: true,
        advanceEvidence: '逐筆核對預給來源',
    });
    assert.equal(u.requests[0].options.body.advanceReviewed, true);
    assert.equal(u.requests[0].options.body.advanceEvidence, '逐筆核對預給來源');
    await u.submit('close-confirm', { confirm: true });
    const confirmed = u.requests.find((r) => r.route.endsWith('/close-confirm')).options.body;
    assert.equal(confirmed.advanceReviewed, true);
    assert.equal(confirmed.advanceEvidence, '逐筆核對預給來源');
    u.run(
        "alState.preview={rows:[{advanceReview:{availableFrom:'2027-01-01',acquisitionDate:'2027-06-01',statutoryHours:'112',advancedHours:'112',usedHours:'92',remainingHours:'20',requiresReview:true}}]};alState.previewKind='close'"
    );
    assert.match(u.run("alRenderPreview('close')"), /未休待核對小時/);
    assert.match(u.run("alRenderPreview('close')"), /不會自動追扣已休或追薪/);
    u.run("fixture.employees[0].leave_date=''");
    assert.doesNotMatch(u.run('alRenderClose()'), /name="advanceReviewed"/);
});

test('rehire with fully used advance still offers a separate human review and transmits evidence', async () => {
    const u = ui();
    u.run(
        "alState.drafts.rehire={employeeId:'0001'};fixture.allocations=[{employeeId:'0001',yearGrantMode:'january_advance',availableHours:'0',needsDepartureReview:true}]"
    );
    assert.match(u.run('alRenderRehire()'), /name="advanceReviewed"/);
    u.context.rehire = {
        reportValidity: () => true,
        values: {
            employeeId: '0001',
            hireDate: '2027-03-01',
            serviceDate: '2027-03-01',
            reason: '合成重入',
            advanceEvidence: '預給全數已休，人工核對完成',
        },
        elements: { confirm: { checked: true }, advanceReviewed: { checked: true } },
    };
    await u.run('alSubmitRehire(rehire)');
    assert.equal(u.requests[0].options.body.advanceReviewed, true);
    assert.equal(u.requests[0].options.body.advanceEvidence, '預給全數已休，人工核對完成');
});
