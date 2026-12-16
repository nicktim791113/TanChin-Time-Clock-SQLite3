const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '../browser-client/app.js'), 'utf8');
const supervisor = fs.readFileSync(path.join(__dirname, '../browser-client/supervisor.js'), 'utf8');
function section(start, end) { return app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start))); }
function setup() {
    const state = { token: 'test', dashboard: { role: 'employee', supervisorProxy: { canUse: true } }, activeSections: {} };
    const listeners = {};
    const context = vm.createContext({ state, Date, URLSearchParams, listeners, auditActionLabels: {}, auditTargetTypeLabels: {}, ui: {},
        escapeHtml: (text) => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'),
        document: { addEventListener(type, handler) { listeners[type] = handler; }, getElementById() { return null; } }, renderDashboard() {}, renderEmployeeWorkspaceItems() { return []; },
        renderAdminPermissionAwareContent() {}, renderSystemAdminDashboard() {}, postRenderSetup() {}, handleDashboardClick() {},
        handleDashboardChange() {}, handleDashboardSubmit() {}, handleRealtimeSyncMessage() {}, handleLogout() {}, setMessage() {},
        hasCurrentAdminPermission() { return true; }, renderAdminLeaveRouteRows() { return ''; } });
    vm.runInContext(section('function buildDepartmentOptions(', 'function buildEmployeeDirectoryDepartmentOptions('), context);
    vm.runInContext(section('const paperEmployeePickerHeights', 'function getAdminPaperRequest('), context);
    vm.runInContext(section('const originalHandleDashboardClickWithPaperEmployeePicker', 'function renderAdminPaperLeaveForm('), context);
    vm.runInContext(section('function renderBrowserPunchPermissions(', 'function renderAdminSecuritySection('), context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../browser-client/leave-days.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../browser-client/overtime-defaults.js'), 'utf8'), context);
    vm.runInContext(supervisor, context);
    vm.runInContext("supervisorState.managementView = 'assignments'", context);
    return context;
}

// A small DOM double exercises the shared filter and selection handlers without a browser dependency.
function picker(ids, { selected = [], disabled = [], limit = 0 } = {}) {
    const field = { dataset: { paperSelectionLimit: String(limit) } }, count = {}, empty = {}, search = { value: '', closest: () => field }, department = { value: '', closest: () => field };
    const items = ids.map((id, index) => {
        const classes = new Set();
        const input = { value: id, type: 'checkbox', checked: selected.includes(id), disabled: disabled.includes(id),
            closest: (selector) => selector === 'form' || selector === '[data-sp-form]' ? field.form : field,
            matches: (selector) => selector.includes('[data-paper-employee-checkbox]') };
        return { input, dataset: { searchText: `${id} person${index}`, department: index % 2 ? 'B' : 'A' },
            classList: { contains: (name) => classes.has(name), toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) },
            querySelector: () => input };
    });
    field.querySelectorAll = (selector) => selector.includes('data-paper-employee-item') ? items : items.map((item) => item.input).filter((input) => !selector.includes(':checked') || input.checked);
    field.querySelector = (selector) => selector === '[data-sp-employee]' ? items.map(item => item.input).find(input => input.hasAttribute?.('data-sp-employee')) || null : selector.includes('employee-search') ? search : selector.includes('employee-department') ? department : selector.includes('employee-empty') ? empty : count;
    const event = (action) => ({ preventDefault() {}, target: { closest: () => ({ dataset: { action }, closest: (selector) => selector === '[data-sp-form]' ? field.form : field }) } });
    return { field, items, count, empty, search, department, event };
}

test('paper-style picker supports single, multiple, checked and unavailable staff with escaped scope', () => {
    const context = setup();
    context.staff = [{ id: 'E1', name: '<script>name</script>', department: 'A&B' }, { id: 'E2', name: 'Other', department: 'B' }];
    const html = vm.runInContext("renderAdminPaperEmployeePicker(staff, 'Staff', [], { name: 'supervisorIds', selectedIds: ['E1'], disabledIds: ['E2'] })", context);
    assert.ok(html.includes('name="supervisorIds"')); assert.ok(html.includes('value="E1" data-paper-employee-checkbox checked'));
    assert.ok(html.includes('value="E2" data-paper-employee-checkbox  disabled'));
    assert.ok(html.includes('&lt;script&gt;')); assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('<option value="A&amp;B"')); assert.ok(html.includes('已選 1 位 / 顯示 2 位'));
    const single = vm.runInContext("renderAdminPaperEmployeePicker(staff, 'Staff', [], { single: true, name: 'viewEmployeeId', selectedIds: ['E1'] })", context);
    assert.equal((single.match(/type="radio"/g) || []).length, 2);
    assert.ok(!single.includes('paper-select-visible-employees')); assert.ok(!single.includes('paper-clear-employees'));
    const readonly = vm.runInContext("renderAdminPaperEmployeePicker(staff, 'Staff', [], { disabled: true, selectedIds: ['E1'] })", context);
    assert.equal((readonly.match(/ disabled/g) || []).length, 4);
});

test('list height is independent per picker, retained on rerender and not a permission or form edit', async () => {
    const context = setup();
    function sizeField(key) {
        const control = { value: '186', matches: (selector) => selector.includes('data-paper-employee-height'), closest: () => field };
        const list = { style: {} }, output = {};
        const field = { dataset: { paperPickerSizeKey: key }, querySelector: (selector) => selector.includes('height-value') ? output : selector.includes('employee-height') ? control : list };
        return { field, control, list, output };
    }
    const fields = ['enabledIds', 'assignmentEmployeeIds', 'supervisorIds'].map(sizeField);
    for (const [i, dom] of fields.entries()) {
        dom.control.value = String([400, 250, 600][i]); context.control = dom.control;
        vm.runInContext('resizePaperEmployeePicker(control)', context);
        assert.equal(dom.list.style.height, `${dom.control.value}px`);
        assert.equal(dom.output.textContent, dom.list.style.height);
        assert.equal(dom.control.defaultValue, dom.control.value);
        const html = vm.runInContext(`renderAdminPaperEmployeePicker([], 'Staff', [], { name: '${dom.field.dataset.paperPickerSizeKey}', disabled: true })`, context);
        assert.ok(html.includes(`style="height: ${dom.control.value}px"`));
        const slider = html.match(/<input type="range"[^>]+>/)[0];
        assert.ok(!slider.includes('name=') && !slider.includes('disabled'));
        await context.listeners.input({ target: dom.control });
        context.event = { target: dom.control }; await vm.runInContext('handleDashboardChange(event)', context);
        assert.equal(vm.runInContext('supervisorState.dirty', context), false);
    }
    for (const [input, expected] of [['9000', '1200'], ['-2', '100'], ['NaN', '186']]) {
        fields[0].control.value = input; context.control = fields[0].control;
        vm.runInContext('resizePaperEmployeePicker(control)', context);
        assert.equal(fields[0].control.value, expected);
    }
});

test('native resize synchronizes the slider, ignores collapsed/detached lists and releases old observers', () => {
    const context = setup(), observers = [], control = {}, output = {};
    const field = { dataset: { paperPickerSizeKey: 'supervisorIds' }, querySelector: (selector) => selector.includes('height-value') ? output : control };
    const list = { isConnected: true, height: 360, closest: () => field, getBoundingClientRect() { return { height: this.height }; } };
    context.document.querySelectorAll = () => [list];
    context.ResizeObserver = class {
        constructor(callback) { this.callback = callback; observers.push(this); }
        observe(target) { this.target = target; }
        disconnect() { this.disconnected = true; }
    };
    vm.runInContext('setupPaperEmployeePickerSizes()', context);
    assert.equal(observers[0].target, list);
    observers[0].callback([{ target: list }]); assert.equal(control.value, '360');
    list.height = 0; observers[0].callback([{ target: list }]); assert.equal(control.value, '360');
    list.isConnected = false; list.height = 186; observers[0].callback([{ target: list }]); assert.equal(control.value, '360');
    vm.runInContext('setupPaperEmployeePickerSizes()', context); assert.equal(observers[0].disconnected, true);
    assert.equal(observers.length, 2);
});

test('picker CSS permits vertical resizing with natural rows and supervisor forms use the available width', () => {
    const style = fs.readFileSync(path.join(__dirname, '../browser-client/style.css'), 'utf8');
    const pickerRule = style.match(/\.paper-employee-picker\s*\{([^}]+)\}/)[1];
    assert.match(pickerRule, /resize:\s*vertical/); assert.match(pickerRule, /align-content:\s*start/);
    assert.match(pickerRule, /min-height:\s*100px/); assert.match(pickerRule, /max-height:\s*1200px/);
    const supervisorStyle = fs.readFileSync(path.join(__dirname, '../browser-client/supervisor.css'), 'utf8');
    assert.ok(!supervisorStyle.includes('850px'));
    assert.match(supervisorStyle, /\.sp-form\s*\{[^}]+width:\s*100%/);
});

test('filtering retains hidden selections, combines department and text, and exposes no-match state', () => {
    const context = setup(), dom = picker(['E1', 'E2', 'E3'], { selected: ['E1'] });
    context.control = dom.search;
    dom.search.value = 'PERSON1'; dom.department.value = 'B';
    vm.runInContext('filterAdminPaperEmployeePicker(control)', context);
    assert.equal(dom.count.textContent, '已選 1 位 / 顯示 1 位'); assert.equal(dom.items[0].input.checked, true);
    dom.department.value = 'A'; vm.runInContext('filterAdminPaperEmployeePicker(control)', context);
    assert.equal(dom.count.textContent, '已選 1 位 / 顯示 0 位'); assert.equal(dom.empty.hidden, false);
    dom.search.value = ''; dom.department.value = ''; vm.runInContext('filterAdminPaperEmployeePicker(control)', context);
    assert.equal(dom.empty.hidden, true); assert.equal(dom.count.textContent, '已選 1 位 / 顯示 3 位');
});

test('select visible skips unavailable and hidden staff, clear covers hidden selections, and batch caps at 100', async () => {
    const context = setup(), dom = picker(['E1', 'E2', 'E3', 'E4'], { selected: ['E1'], disabled: ['E4'] });
    dom.items[0].classList.toggle('is-hidden', true); dom.items[2].classList.toggle('is-hidden', true);
    context.event = dom.event('paper-select-visible-employees'); await vm.runInContext('handleDashboardClick(event)', context);
    assert.deepEqual(dom.items.map((item) => item.input.checked), [true, true, false, false]);
    context.event = dom.event('paper-clear-employees'); await vm.runInContext('handleDashboardClick(event)', context);
    assert.ok(dom.items.every((item) => !item.input.checked));
    const batch = picker(Array.from({ length: 105 }, (_, i) => `E${i}`), { limit: 100 });
    batch.field.form = { dataset: {} };
    context.event = batch.event('paper-select-visible-employees'); await vm.runInContext('handleDashboardClick(event)', context);
    assert.equal(batch.items.filter((item) => item.input.checked).length, 100);
    assert.equal(vm.runInContext('supervisorState.dirty', context), true);
    batch.items[104].input.checked = true;
    context.event = { target: batch.items[104].input }; await vm.runInContext('handleDashboardChange(event)', context);
    assert.equal(batch.items[104].input.checked, false);
    assert.equal(batch.count.textContent, '已選 100 位 / 顯示 105 位');
});

test('proxy approvals are explicit, employee-specific and separate from confirmation on both forms', () => {
    const context = setup();
    vm.runInContext(`supervisorState.data = {employees:[
        {id:'E1',name:'<One>',canAutoApprove:true},
        {id:'E2',name:'Two',canAutoApprove:false,autoApproveHint:'指定必審'},
        {id:'E3',name:'Three',canSubmitRequest:false},
        {id:'E4',name:'Four',canAutoApprove:false,autoApproveHint:'無審核權'}
    ]}`, context);
    assert.match(context.spTargets(), /value="E3" data-paper-employee-checkbox  disabled/);
    for (const kind of ['leave', 'overtime']) {
        const host = {}, confirmApproval = {checked:true};
        let selected = ['E1','E2','E4'];
        const form = {dataset:{spForm:kind}, elements:{confirmApproval}, querySelector:()=>host,
            querySelectorAll: selector => (selector.includes('employeeIds') ? selected : []).map(value => ({value}))};
        context.spSyncProxyApproval(form);
        assert.equal(confirmApproval.checked, false);
        assert.equal(host.hidden, false);
        assert.match(host.innerHTML, /&lt;One&gt;/);
        assert.equal((host.innerHTML.match(/type="checkbox"/g) || []).length, 1);
        assert.match(host.innerHTML, /指定必審/);
        assert.match(host.innerHTML, /無審核權/);
        assert.match(host.innerHTML, kind === 'leave' ? /管理部複核/ : /週六.*獨立複核/);
        assert.doesNotMatch(host.innerHTML, / checked/);
        context.spSyncProxyApproval(form, ['E1','E2']);
        assert.match(host.innerHTML, /value="E1" checked/);
        assert.doesNotMatch(host.innerHTML, /value="E2"/);
        selected = [];
        context.spSyncProxyApproval(form, ['E1']);
        assert.equal(host.hidden, true);
        assert.equal(host.innerHTML, '');
    }
});

test('proxy leave and overtime forms appear immediately; meal and assignment pickers retain eligibility and contracts', () => {
    const context = setup();
    vm.runInContext(`Object.assign(supervisorState, { employeeId: 'E1', date: '2026-10-05', month: '2026-10', form: '', proxyView: 'create',
        data: { employees: [{ id: 'E1', name: 'One', department: 'A' }, { id: 'E2', name: 'Two', department: 'B' }],
            leaveTypes: [{ id: 'annual', name: 'Annual' }], batchMeal: { employees: [{ id: 'E1', canChange: true }, { id: 'E2', canChange: false }] },
            calendar: { days: [], detail: { records: [], totalPages: 1 } } } }); state.dashboard.supervisorProxy = { canUse: true };`, context);
    for (const kind of ['leave', 'overtime']) {
        context.kind = kind;
        const html = vm.runInContext('supervisorState.kind = kind; renderSupervisorWorkspace()', context);
        assert.ok(html.includes(`data-sp-form="${kind}"`)); assert.ok(html.includes('name="proxyReason"'));
        assert.ok(html.includes('data-paper-selection-limit="100"')); assert.ok(!html.includes('data-action="sp-create"'));
        assert.ok(html.includes('data-action="sp-reset-form"')); assert.equal((html.match(/name="startDate"/g) || []).length, 1);
        assert.ok(!html.includes('name="viewEmployeeIds"'), 'creation must not show a second employee record selector');
        const records = vm.runInContext("supervisorState.proxyView='records'; supervisorState.recordEmployeeIds=['E1']; renderSupervisorWorkspace()", context);
        assert.ok(records.includes('name="viewEmployeeIds"')); assert.ok(!records.includes('type="radio"')); assert.ok(records.includes('paper-clear-employees')); assert.ok(records.includes('paper-select-visible-employees')); assert.ok(records.includes('紀錄查詢對象'));
        assert.ok(!records.includes('name="employeeIds"')); assert.ok(!records.includes(`data-sp-form="${kind}"`));
        vm.runInContext("supervisorState.proxyView='create'", context);
    }
    const meal = vm.runInContext('spTargets(true)', context);
    assert.ok(meal.includes('value="E2" data-paper-employee-checkbox  disabled'));
    assert.ok(meal.includes('本日無法代登午餐'));
    vm.runInContext(`supervisorState.assignments = { employees: [
        { id: 'E1', name: 'One', department: 'A', supervisorIds: ['E2'] }, { id: 'E2', name: 'Two', department: 'B', supervisorIds: [] }] };`, context);
    const assignment = vm.runInContext('renderSupervisorAssignments()', context);
    const targets = assignment.slice(assignment.indexOf('<form data-sp-form="assignments/batch"'));
    assert.equal((targets.match(/name="assignmentEmployeeIds"/g) || []).length, 2);
    assert.equal((targets.match(/name="supervisorIds"/g) || []).length, 2);
    assert.ok(!targets.includes('type="radio"')); assert.ok(!targets.includes('data-paper-employee-checkbox checked'));
    assert.ok(targets.includes('value="add"')); assert.ok(targets.includes('value="replace"'));
    const punch = vm.runInContext("renderBrowserPunchPermissions({ revision: 'test', employees: [{ id: 'E1', name: 'One', enabled: true }, { id: 'E2', name: 'Two', enabled: false }] })", context);
    assert.equal((punch.match(/name="enabledIds"/g) || []).length, 2); assert.ok(punch.includes('paper-select-visible-employees'));
});

test('optional single-reviewer clear clears radios without enabling select-all or touching locked choices', async () => {
    const context = setup(), dom = picker(['S1', 'S2'], { selected: ['S1'], disabled: ['S2'] });
    dom.items.forEach((item) => { item.input.type = 'radio'; });
    context.event = dom.event('paper-select-visible-employees'); await vm.runInContext('handleDashboardClick(event)', context);
    assert.deepEqual(dom.items.map((item) => item.input.checked), [true, false]);
    context.event = dom.event('paper-clear-employees'); await vm.runInContext('handleDashboardClick(event)', context);
    assert.deepEqual(dom.items.map((item) => item.input.checked), [false, false]);
    const html = vm.runInContext("renderAdminPaperEmployeePicker([{id:'S1',name:'One'}], 'Reviewer', [], { single:true, allowClear:true })", context);
    assert.ok(html.includes('paper-clear-employees')); assert.ok(!html.includes('paper-select-visible-employees'));
});

test('assignment submit sends both selections with per-employee revisions and keeps height out of the payload', async () => {
    const context = setup(), fields = [['assignmentEmployeeIds', 'E1'], ['assignmentEmployeeIds', 'E2'], ['supervisorIds', 'S1'],
        ['supervisorIds', 'S2'], ['mode', 'add'], ['reason', 'Batch test'], ['confirmAssignment', 'on']];
    context.FormData = class {
        [Symbol.iterator]() { return fields[Symbol.iterator](); }
        getAll(name) { return fields.filter(([key]) => key === name).map(([, value]) => value); }
        has(name) { return fields.some(([key]) => key === name); }
    };
    context.event = { target: { closest: () => ({ dataset: { spForm: 'assignments/batch' } }) }, preventDefault() {} };
    context.sent = [];
    vm.runInContext("supervisorState.assignments = { employees: [{id:'E1', revision:'r1'}, {id:'E2', revision:'r2'}] }; spSave = async (operation, body) => sent.push({operation, body});", context);
    await vm.runInContext('handleDashboardSubmit(event)', context);
    assert.deepEqual(JSON.parse(JSON.stringify(context.sent)), [{ operation: 'assignments/batch', body: {
        supervisorIds: ['S1', 'S2'], mode: 'add', reason: 'Batch test', confirmAssignment: true, confirmClear: false,
        employeeIds: ['E1', 'E2'], revisions: { E1: 'r1', E2: 'r2' }
    } }]);
    fields.push(['supervisorIds', 'E1']); await vm.runInContext('handleDashboardSubmit(event)', context);
    assert.equal(context.sent.length, 1);
});

test('explicit clear and last removal require confirmation, edits reset both confirmations', async () => {
    const context = setup();
    const mode = { value: 'remove' }, control = {}, confirm = {}, label = { querySelector: () => control };
    const fields = new Map([['assignmentEmployeeIds', ['E1']], ['supervisorIds', ['S1']], ['reason', ['test']]]);
    context.FormData = class {
        getAll(key) { return key === 'mode' ? [mode.value] : fields.get(key) || []; }
        has(key) { return fields.has(key); }
        *[Symbol.iterator]() { yield* fields; }
    };
    const preview = {}, submit = {};
    context.form = { dataset: { spForm: 'assignments/batch' }, querySelector: (selector) =>
        ({ '[data-sp-mode]': mode, '[data-sp-clear-confirm]': label, '[data-sp-preview]': preview, '[type="submit"]': submit,
            '[name="confirmReview"], [name="confirmAssignment"]': confirm })[selector] || {} };
    context.event = { target: { closest: () => context.form }, preventDefault() {} };
    vm.runInContext("supervisorState.assignments={employees:[{id:'E1',supervisorIds:['S1']},{id:'S1',name:'One'}]}; spSave = async (op, body) => sent.push(body)", context);
    context.sent = [];
    context.spSyncAssignment(context.form);
    assert.equal(label.hidden, false); assert.equal(control.required, true); assert.match(preview.innerHTML, /未指定/);
    fields.set('confirmAssignment', ['on']);
    await context.handleDashboardSubmit(context.event);
    assert.equal(context.sent.length, 0);
    control.checked = confirm.checked = true;
    mode.value = 'replace'; fields.delete('supervisorIds');
    context.spSyncAssignment(context.form);
    assert.equal(control.checked, false); assert.equal(confirm.checked, false);
    assert.equal(label.hidden, true); assert.equal(submit.disabled, true);
    assert.match(preview.innerHTML, /至少勾選一位主管/);
    mode.value = 'clear'; fields.set('supervisorIds', ['S1']);
    context.spSyncAssignment(context.form);
    assert.equal(control.required, true); assert.equal(submit.disabled, false);
    fields.set('confirmClear', ['on']);
    await context.handleDashboardSubmit(context.event);
    assert.equal(context.sent.length, 1); assert.equal(context.sent[0].mode, 'clear'); assert.equal(context.sent[0].supervisorIds.length, 0);
});

test('review preview matches mixed membership changes and sends operation separately from review policy', async () => {
    const context = setup();
    context.sent = [];
    vm.runInContext("supervisorState.routes={employees:[{id:'E1',revision:'a',supervisorIds:['S1','S2'],mode:'required',requiredSupervisorIds:['S1']},{id:'E2',revision:'b',supervisorIds:['S2'],mode:'any'},{id:'S1',name:'One'},{id:'S2',name:'Two'},{id:'S3',name:'<Three>'}]};spSave=async(op,body)=>sent.push(body)", context);
    const values = { assignmentMode:['add'], reviewEmployeeIds:['E1','E2'],reviewSupervisorIds:['S3'],confirmReview:['on'],reason:['test'] };
    context.FormData = class {
        getAll(key) { return values[key] || []; }
        has(key) { return key in values; }
        *[Symbol.iterator]() { yield* Object.entries(values); }
    };
    const plan = () => context.spAssignmentPlan(new context.FormData(), true);
    const result = plan();
    assert.equal(result.changed, 2);
    assert.deepEqual(result.rows.map(r => r.after.join(',')).join('/'), 'S1,S2,S3/S2,S3');
    assert.match(context.spAssignmentPreview(result,true), /One（必審）/);
    assert.match(context.spAssignmentPreview(result,true), /&lt;Three&gt;/);
    const event = {target:{closest:()=>({dataset:{spForm:'reviewers/batch'}})},preventDefault(){}};
    await context.handleDashboardSubmit(event);
    assert.equal(context.sent[0].assignmentMode, 'add'); assert.equal(context.sent[0].revisions.E2,'b');
    values.assignmentMode = ['remove']; values.reviewSupervisorIds = ['S1'];
    assert.match(plan().error, /最後一位必審/);
    values.reviewSupervisorIds = ['S2'];
    assert.equal(plan().clearing, 1); assert.equal(plan().rows[0].canOptIn, false); assert.equal(plan().rows[1].canOptIn, false);
    assert.equal(result.rows[1].canOptIn, true);
    assert.match(context.spAssignmentPreview(plan(), true), /無法代送請假或加班/);
    values.assignmentMode = ['replace']; values.reviewMode = ['required'];
    assert.match(plan().error, /至少一位必審/);
    values.requiredSupervisorIds = ['S2'];
    await context.handleDashboardSubmit(event);
    assert.equal(context.sent[1].assignmentMode, 'replace'); assert.equal(context.sent[1].mode,'required');
    assert.equal(context.sent[1].requiredSupervisorIds[0],'S2');
    values.assignmentMode = ['clear']; values.confirmClear = ['on'];
    await context.handleDashboardSubmit(event);
    assert.equal(context.sent[2].supervisorIds.length, 0); assert.equal(context.sent[2].mode, 'any');
    assert.equal(context.sent[2].requiredSupervisorIds.length, 0);
});

test('assignment and review-only results search the full roster and page independently', () => {
    const context = setup();
    const employees = Array.from({length:32}, (_,i) => ({id:'E'+i, name:'Name'+i,department:i === 30 ? 'UniqueGroup':'A',supervisorIds:i === 30 ? ['E31'] : []}));
    const data = { employees,reviewOnly:employees.map(e=>({employeeId:e.id, supervisorId:'E31'})) };
    for (const kind of ['review','assignments','reviewOnly']) {
        const first = context.spAssignmentTable(data,kind);
        assert.equal((first.match(/<tr>/g)||[]).length,16);
        assert.match(first,/第 1／3 頁/);
        if (kind === 'reviewOnly') assert.match(first,/<details><summary>/);
        const second = context.spAssignmentResults(data,kind,'',2);
        assert.match(second,/第 2／3 頁/); assert.match(second,/E15 Name15/);
        const filtered = context.spAssignmentResults(data,kind,'uniquegroup');
        assert.match(filtered,/共 1 筆/); assert.match(filtered,/E30 Name30/);
        assert.match(context.spAssignmentResults(data,kind,'name31'),/E30 Name30|共 32 筆/);
        assert.match(context.spAssignmentResults(data,kind,'unmatched'),/沒有符合條件的資料/);
    }
});
test('cross-session roster and assignment notifications retain unsaved batch selections and stale revisions', async () => {
    const context = setup();
    vm.runInContext("spRoot = () => ({}); spMessage = () => {}; supervisorState.dirty = true; supervisorState.assignments = { marker: 'original' };", context);
    for (const type of ['supervisorAssignments', 'employees', 'leaveSettings']) {
        context.payload = { type, sessionToken: 'another' };
        await vm.runInContext('handleRealtimeSyncMessage(payload)', context);
        assert.equal(vm.runInContext('supervisorState.assignments.marker', context), 'original');
        assert.equal(vm.runInContext('supervisorState.dirty', context), true);
    }
});

test('canceling a record multi-selection change restores every previous checkbox without erasing the unsaved form', async () => {
    const context = setup(), dom = picker(['E1', 'E2', 'E3'], { selected: ['E2', 'E3'] });
    dom.items.forEach((item) => { item.input.hasAttribute = (name) => name === 'data-sp-employee'; });
    dom.items[1].input.matches = () => true;
    context.event = { target: dom.items[1].input };
    vm.runInContext("supervisorState.recordEmployeeIds = ['E1', 'E3']; supervisorState.employeeId = 'E1'; supervisorState.form = 'unsaved-draft'; supervisorState.dirty = true; spDiscard = async () => false;", context);
    await vm.runInContext('handleDashboardChange(event)', context);
    assert.deepEqual(dom.items.map(item => item.input.checked), [true, false, true]);
    assert.deepEqual(dom.items.map(item => item.input.value), ['E1', 'E2', 'E3']);
    assert.deepEqual(Array.from(vm.runInContext('supervisorState.recordEmployeeIds', context)), ['E1', 'E3']);
    assert.equal(vm.runInContext('supervisorState.form', context), 'unsaved-draft');
    assert.equal(vm.runInContext('supervisorState.dirty', context), true);
    assert.equal(dom.count.textContent, '已選 2 位 / 顯示 3 位');
});

test('existing paper correction remains single-person and read-only punch settings retain checked staff', async () => {
    const context = setup(), dom = picker(['E1', 'E2'], { selected: ['E1', 'E2'] });
    dom.field.form = { dataset: { correctionRequestId: 'original-request' } };
    context.event = { target: dom.items[1].input };
    await vm.runInContext('spPreviousChange(event)', context);
    assert.deepEqual(dom.items.map((item) => item.input.checked), [false, true]);
    const paper = vm.runInContext("renderAdminPaperEmployeePicker([{ id: 'E1', name: 'One' }])", context);
    assert.ok(paper.includes('name="employeeIds"')); assert.ok(!paper.includes(' checked'));
    context.hasCurrentAdminPermission = () => false;
    const readonly = vm.runInContext("renderBrowserPunchPermissions({ revision: 'test', employees: [{ id: 'E1', enabled: true }, { id: 'E2', enabled: false }] })", context);
    assert.ok(readonly.includes('value="E1" data-paper-employee-checkbox checked disabled'));
    assert.ok(!readonly.includes('type="submit"')); assert.ok(!readonly.includes('name="reason"'));
});
