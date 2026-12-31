'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = (file) => fs.readFileSync(path.join(__dirname, '../browser-client', file), 'utf8');
const esc = (v) =>
    String(v).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const notice = {
    year: 2027,
    label: '元旦預發 10 天（80 小時） · 2/20 滿兩年',
    warning: '預發 10 天，已申請 11 天，超出 1 天（8 小時）',
    exceeded: true,
    insufficient: true,
};
function base() {
    const context = vm.createContext({
        state: { token: 'qa-token', dashboard: { role: 'admin', user: { id: 'qa' }, leave: { leaveTypes: [] } } },
        escapeHtml: esc,
        document: { addEventListener() {}, getElementById: () => null, querySelector: () => null },
        window: { addEventListener() {}, crypto: { randomUUID: () => 'qa-key' } },
        auditActionLabels: {},
        auditTargetTypeLabels: {},
        hasCurrentAdminPermission: () => true,
        renderDashboard() {},
        renderSystemAdminDashboard() {},
        renderLeaveEntitlementWorkspace() {},
        postRenderSetup() {},
        handleDashboardClick() {},
        handleDashboardChange() {},
        handleDashboardSubmit() {},
        handleRealtimeSyncMessage() {},
        handleLogout() {},
        setMessage() {},
    });
    vm.runInContext(read('department-review.js'), context);
    return { context, run: (s) => vm.runInContext(s, context) };
}
test('notice helper displays provided text, escapes it, supports two years and hides absent notices', () => {
    const u = base();
    u.context.notices = [
        notice,
        { ...notice, year: 2028, label: '<下一年度預發>', warning: '', exceeded: false, insufficient: false },
    ];
    const html = u.run('renderAnnualAdvanceNotices(notices)');
    assert.match(html, /2027 年/);
    assert.match(html, /2028 年/);
    assert.match(html, /超出 1 天（8 小時）/);
    assert.match(html, /role="alert"/);
    assert.match(html, /&lt;下一年度預發&gt;/);
    assert.doesNotMatch(html, /<下一年度預發>/);
    assert.equal(u.run('renderAnnualAdvanceNotices(undefined)'), '');
    assert.equal(u.run('renderAnnualAdvanceNotices([])'), '');
});
test('employee label stays beside current usable balance and management sees warning on the same row', () => {
    const u = base();
    vm.runInContext(read('leave-entitlements.js'), u.context);
    u.context.rows = [
        {
            employee_id: '0001',
            leave_type_id: 'annual',
            mode: 'annual_ledger',
            year: 2027,
            dayHours: 8,
            grantHours: '80',
            carryHours: 0,
            adjustmentHours: 0,
            usedHours: 0,
            heldHours: 88,
            usableHours: -8,
            usableDays: -1,
            advanceNotice: notice,
        },
    ];
    u.run("state.dashboard.role='employee'");
    const own = u.run('leBalanceTable(rows)');
    assert.match(own, /元旦預發 10 天（80 小時）/);
    assert.match(own, /-8 小時/);
    assert.doesNotMatch(own, /超出 1 天（8 小時）/);
    assert.ok(
        own.indexOf(notice.label) < own.indexOf('<details class="le-own-details">'),
        'employee notice must be visible before collapsed detail'
    );
    u.run("state.dashboard.role='admin'");
    const managed = u.run("leBalanceTable(rows,[{id:'0001',name:'合成人員'}])");
    assert.match(managed, /annual-advance-notice-warning/);
    assert.match(managed, /元旦預發 10 天/);
    assert.equal(u.run("leNumber({numerator:'1',denominator:'3'})"), '0.33');
    delete u.context.rows[0].advanceNotice;
    assert.doesNotMatch(u.run('leBalanceTable(rows)'), /annual-advance-notice/);
});
test('annual management overview and selected-year employee detail show the supplied notice above snapshots', () => {
    const u = base();
    vm.runInContext(read('annual-leave.js'), u.context);
    u.context.notice = notice;
    u.run(
        "alState.data={policies:[],employees:[],accounts:[],balances:[{employeeId:'0001',year:2027,usableHours:80,usableDays:10,advanceNotice:notice}]}"
    );
    assert.match(u.run('alRenderOverview()'), /元旦預發 10 天（80 小時）/);
    const detail = u.run(
        "alRenderReadonlyEmployee({employeeId:'0001',name:'合成人員',balances:[{advanceNotice:notice}]})"
    );
    assert.match(detail, /2027 年/);
    assert.match(detail, /超出 1 天/);
    assert.ok(detail.indexOf(notice.label) < detail.indexOf('此年度尚無已入帳'));
});
test('legacy pending tables and supervisor calendar show both actual-year notices without requiring expansion', () => {
    const u = base();
    Object.assign(u.context, {
        renderEmptyState: () => '',
        requestReviewSubmitterText: () => '申請人',
        requestReviewSubmitterAttributes: () => '',
        getLeaveStatusBadge: () => '待審',
        renderLeaveDaysSummary: () => '',
    });
    const app = read('app.js');
    vm.runInContext(
        app.slice(
            app.indexOf('function renderEmployeeLeaveRequestRows('),
            app.indexOf('function renderEmployeeLeaveModule(')
        ),
        u.context
    );
    u.context.rows = [
        {
            id: 'qa-request',
            leaveTypeName: '特休',
            advanceNotices: [notice, { ...notice, year: 2028, warning: '' }],
            status: 'pending_supervisor',
        },
    ];
    for (const reviewMode of ['supervisor', 'admin']) {
        const html = u.run(`renderEmployeeLeaveRequestRows(rows,{reviewMode:'${reviewMode}'})`);
        assert.match(html, /2027 年/);
        assert.match(html, /2028 年/);
        assert.match(html, /超出 1 天/);
        assert.match(
            html,
            new RegExp('data-action="leave-' + (reviewMode === 'admin' ? 'admin' : 'supervisor') + '-decision"')
        );
    }
    Object.assign(u.context, {
        rcEscape: esc,
        rcReviewer: () => true,
        rcAdmin: () => false,
        rcActions: () => '原核准按鈕',
        requestCalendarLabels: { leave: '請假', overtime: '加班' },
    });
    const calendar = read('request-calendar.js');
    vm.runInContext(
        calendar.slice(calendar.indexOf('function rcRecordStatusText('), calendar.indexOf('function rcRangeControls(')),
        u.context
    );
    const html = u.run("rcEntries('leave',{records:rows})");
    assert.match(html, /class="rc-advance-row"><td colspan="9"/);
    assert.ok(html.indexOf(notice.label) < html.indexOf('展開詳情'));
    assert.match(html, /2028 年/);
    assert.match(html, /原核准按鈕/);
});
test('supervisor and admin operation preview displays warnings yet keeps the original optional confirmation flow', async () => {
    for (const role of ['supervisor', 'admin']) {
        const calls = [],
            timers = [];
        let clock = 1000;
        const confirm = {
                disabled: true,
                addEventListener(type, fn) {
                    this[type] = fn;
                },
            },
            cancel = { addEventListener() {} };
        const panel = {
            isConnected: true,
            setAttribute() {},
            contains() {
                return false;
            },
            querySelector: (s) => (s.includes('-confirm]') ? confirm : cancel),
        };
        const input = { value: '' },
            stack = { querySelector: () => input, querySelectorAll: () => [button], append() {} };
        const button = { dataset: { id: 'qa-request', decision: 'approved' }, closest: () => stack };
        const context = vm.createContext({
            state: {
                token: 'qa-session',
                dashboard: { role: role === 'admin' ? 'admin' : 'employee', user: { id: 'qa' } },
            },
            escapeHtml: esc,
            Date: { now: () => clock },
            setTimeout: (fn) => timers.push(fn),
            document: { createElement: () => panel, addEventListener() {} },
            async requestJson(url, options) {
                calls.push({ url, body: options.body });
                return options.body.previewDecision
                    ? {
                          decisionConfirmation: 'signed-original',
                          advanceNotices: [notice],
                          departmentNotice: { code: 'matched' },
                      }
                    : { data: { dashboard: {} } };
            },
            renderDashboard() {},
            setMessage() {},
            ui: { dashboardMessage: {} },
        });
        vm.runInContext(read('department-review.js'), context);
        await context.departmentReviewDecision(button, 'leave', role);
        assert.match(panel.innerHTML, /超出 1 天（8 小時）/);
        assert.doesNotMatch(panel.innerHTML, /required|type="checkbox"/);
        assert.equal(calls.length, 1);
        clock += 500;
        timers.forEach((fn) => fn());
        assert.equal(confirm.disabled, false);
        await confirm.click();
        assert.equal(calls.length, 2);
        assert.equal(calls[1].body.decisionConfirmation, 'signed-original');
        assert.equal(calls[1].body.advanceAcknowledged, undefined);
    }
});
