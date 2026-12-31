const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function loadHelp({ role = 'admin', section = 'salaryAdvances', salaryVisible = true, page, dialogStage = '', correctionDialog = false, attendanceVisible = false, conditionalVisible = false, conditionalDialog = false, annualTab = '', annualVisible = true } = {}) {
    let toolbar, activeStage = dialogStage, paints = 0;
    const salaryDialog = { querySelector: () => ({ dataset: { saForm: activeStage } }) };
    const salaryRoot = { closest: () => salaryVisible ? null : {}, querySelector: (selector) => selector === '.workspace-subnav-content' ? workspace : selector === '.sa-dialog[open]' && activeStage ? salaryDialog : null };
    const workspace = {
        querySelector: (selector) => selector === ':scope > .wb-page-toolbar' ? toolbar : null,
        prepend: (node) => { toolbar = node; }
    };
    const context = vm.createContext({
        state: { dashboard: { role }, activeSections: { [role]: section }, activeSubSections: {} },
        ...(page ? { saState: { page }, saPaint() { paints++; } } : {}),
        document: {
            getElementById: (id) => id === 'annual-leave-workspace' && annualTab ? { closest: () => annualVisible ? null : {}, querySelector: () => ({ dataset: { alContext: annualTab } }) } : id === 'salary-advance-workspace' ? salaryRoot : (id === 'employee-attendance-workspace' && attendanceVisible) || (id === 'conditional-overtime-settings' && conditionalVisible) ? { closest: () => null } : null,
            querySelector: (selector) => (selector === '#approved-correction-dialog[open]' && correctionDialog) || (selector === '#conditional-overtime-dialog[open]' && conditionalDialog) ? {} : selector === '#salary-advance-workspace' ? salaryRoot : null,
            addEventListener() {}, createElement: () => ({}), body: { dataset: {} }
        },
        ui: { dashboardContent: { querySelector: (selector) => null, querySelectorAll: () => [] } },
        postRenderSetup() {}, handleLogout() {}, renderDashboard() {}, handleDashboardClick() {},
        escapeHtml: (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../browser-client/workbench-help.js'), 'utf8'), context);
    return {
        run: (expression) => vm.runInContext(expression, context),
        toolbar: () => toolbar,
        paints: () => paints,
        setDialog: (stage) => { activeStage = stage; },
        describe({ label, name = '', action, form, linkedForm, submit = false, paperTarget = false, conditionalRefresh = false, modal = false }) {
            context.helpControl = {
                name, dataset: action ? { saAction: action } : {},
                form: linkedForm ? { dataset: { saForm: linkedForm }, querySelector: () => null } : null,
                getAttribute: (attribute) => attribute === 'aria-label' ? label : null,
                matches: (selector) => (selector === 'button[type="submit"]' && submit) || (selector === '[data-sa-paper-target]' && paperTarget) || (selector === '[data-cot-inbox-refresh]' && conditionalRefresh),
                closest: (selector) => selector === 'form' && form ? { dataset: { saForm: form }, querySelector: () => null } : null,
                // Help must never inspect the actual request, amount, note or employee identity.
                get value() { throw new Error('Private form values must not be read'); }
            };
            return vm.runInContext(`workbenchControlDescription(helpControl, workbenchHelpContext(${modal}))`, context);
        }
    };
}

test('conditional review help explains refresh and when backup reviewers can act', () => {
    const ui = loadHelp({ section: 'overtime', salaryVisible: false });
    assert.equal(ui.describe({ label: '重新載入複核案件', conditionalRefresh: true }),
        '重新取得目前範圍內的複核案件與狀態，不會修改規則或案件。');
    const rules = ui.run("workbenchHelpTopics['overtime.conditional'][3].join(' ')");
    assert.match(rules, /申請所屬員工、代辦申請人及第一關實際核准者須迴避/);
    assert.match(rules, /停用或授權撤銷的人不具資格/);
    assert.match(rules, /合格備援才接手，沒有逾時自動接管/);
});

test('salary-only admin page labels its own management context instead of falling back to employee help', () => {
    const ui = loadHelp();
    assert.equal(ui.run('workbenchHelpContext(false).topic[0]'), '借支申請管理');
    assert.equal(ui.run('workbenchHelpContext(false).root'), '#salary-advance-workspace');
    assert.match(ui.run('workbenchHelpContext(false).topic[1]'), /直接交管理部審核/);
    ui.run('installWorkbenchPageHelp()');
    assert.match(ui.toolbar().innerHTML, /<h3>借支申請管理<\/h3>/);
    assert.doesNotMatch(ui.toolbar().innerHTML, /員工工作台/);
});

test('employee active salary panel has personal help while a hidden panel does not override other pages', () => {
    const active = loadHelp({ role: 'employee', section: '' });
    assert.equal(active.run('workbenchHelpContext(false).section'), 'salaryAdvances');
    assert.equal(active.run('workbenchHelpContext(false).topic[0]'), '我的借支');
    assert.match(active.run('workbenchHelpContext(false).topic[3].join(" ")'), /只能查看本人的申請/);
    const hidden = loadHelp({ role: 'employee', section: '', salaryVisible: false });
    assert.equal(hidden.run('workbenchHelpContext(false).topic[0]'), '員工工作台');
    assert.equal(hidden.run('workbenchHelpContext(false).root'), undefined);
    const another = loadHelp({ role: 'admin', section: 'reports', salaryVisible: false });
    assert.equal(another.run('workbenchHelpContext(false).topic[0]'), '考勤報表');
});

test('integrated employee pages explain their distinct review and draft rules without changing admin context', () => {
    const employee = loadHelp({ role: 'employee', section: '', salaryVisible: false });
    employee.run("state.employeeWorkspacePanel = 'leave'");
    assert.equal(employee.run('workbenchHelpContext(false).topic[0]'), '我的請假');
    assert.match(employee.run('workbenchHelpContext(false).topic[3].join(" ")'), /管理部終審/);
    assert.match(employee.run('workbenchHelpContext(false).topic[3].join(" ")'), /重整／關頁不保存/);
    employee.run("state.employeeWorkspacePanel = 'overtime'");
    assert.equal(employee.run('workbenchHelpContext(false).topic[0]'), '我的加班');
    assert.match(employee.run('workbenchHelpContext(false).topic[3].join(" ")'), /待主管或待額外複核時可撤回/);
    assert.match(employee.run('workbenchHelpContext(false).topic[3].join(" ")'), /新申請只限本人/);
    employee.run("state.employeeWorkspacePanel = 'records'");
    assert.equal(employee.run('workbenchHelpContext(false).topic[0]'), '員工工作台');

    const admin = loadHelp({ role: 'admin', section: 'reports', salaryVisible: false });
    admin.run("state.employeeWorkspacePanel = 'leave'");
    assert.equal(admin.run('workbenchHelpContext(false).topic[0]'), '考勤報表');
});

test('conditional overtime help follows the settings panel, reviewer inbox, and open history dialog', () => {
    const admin = loadHelp({ section: 'supervisors', salaryVisible: false, conditionalVisible: true, conditionalDialog: true });
    assert.equal(admin.run('workbenchHelpContext(false).topic[0]'), '條件複核');
    assert.equal(admin.run('workbenchHelpContext(false).root'), '#conditional-overtime-settings');
    assert.match(admin.run('workbenchHelpContext(false).topic[2].join(" ")'), /生效日期.*備援複核人/);
    assert.equal(admin.run('workbenchHelpContext().root'), '#conditional-overtime-dialog');
    assert.match(admin.run('workbenchHelpContext().topic[2].join(" ")'), /必填意見/);
    const employee = loadHelp({ role: 'employee', section: '', salaryVisible: false });
    employee.run("state.employeeWorkspacePanel='supervisor-review'");
    assert.equal(employee.run('workbenchHelpContext(false).topic[0]'), '主管審核');
    assert.match(employee.run('workbenchHelpContext(false).topic[2].join(" ")'), /待額外複核/);
});

test('salary controls explain actual management review, cancellation and monthly export without using leave workflows', () => {
    const ui = loadHelp();
    const cancel = ui.describe({ label: '取消', action: 'cancel' });
    assert.match(cancel, /取消申請表單/);
    assert.match(cancel, /不會自動沖回已發放款項/);
    assert.doesNotMatch(cancel, /捨棄|未儲存|假別|額度/);
    const review = ui.describe({ label: '確認管理部審核', form: 'review', submit: true });
    assert.match(review, /管理部審核/);
    assert.match(review, /核准金額不能超過申請金額/);
    assert.doesNotMatch(review, /必審|投票|主管核准/);
    assert.match(ui.describe({ label: '下載 Excel 總表及明細', action: 'export' }), /所選登記月份/);
    assert.match(ui.describe({ label: '查看登記月份', name: 'applicationMonth' }), /不變更申請月份/);
    assert.match(ui.describe({ label: '預計扣回月份', name: 'deductionMonthOffset' }), /不會執行扣薪/);
});

test('employee salary submission and withdrawal help preserve self-service and pending-only scope', () => {
    const ui = loadHelp({ role: 'employee', section: '' });
    assert.match(ui.describe({ label: '送交管理部審核', form: 'submit', submit: true }), /本人的借支申請，直接交管理部/);
    assert.match(ui.describe({ label: '撤回', action: 'withdraw' }), /本人待審申請/);
    assert.match(ui.describe({ label: '確認撤回申請', form: 'withdraw', submit: true }), /不占每月有效筆數/);
});

test('salary page repaint refreshes the active subpage help without changing toolbar placement', () => {
    const ui = loadHelp({ page: 'query' });
    assert.match(ui.run('workbenchHelpContext(false).topic[1]'), /全員名冊/);
    ui.run('saPaint()'); assert.equal(ui.paints(), 1);
    assert.match(ui.toolbar().innerHTML, /借支申請管理/);
    ui.run('saState.page = "paper"; saPaint()');
    assert.equal(ui.paints(), 2);
    assert.equal(ui.run('workbenchHelpContext(false).sub'), 'paper');
    assert.match(ui.run('workbenchHelpContext(false).topic[1]'), /紙本/);
    ui.run('saState.page = "settings"; saPaint()');
    assert.match(ui.run('workbenchHelpContext(false).topic[1]'), /設定權限/);
});

test('paper help distinguishes selecting the actual registration month, preview confirmation and final save', () => {
    const ui = loadHelp({ page: 'paper' });
    assert.match(ui.describe({ label: '補登月份', name: 'applicationMonth', form: 'filters' }), /新增補登使用此月份/);
    assert.match(ui.describe({ label: '查詢', form: 'filters', submit: true }), /已查詢的登記月份/);
    const amount = ui.describe({ label: '085 補登金額（元）', name: 'requestedAmount', form: 'paper' });
    assert.match(amount, /原單規則快照上限/); assert.doesNotMatch(amount, /本人要借支/);
    assert.match(ui.describe({ label: '085 補登備註（選填）', name: 'note', form: 'paper' }), /不再送管理部待複核/);
    assert.match(ui.describe({ label: '確認儲存', form: 'paper', submit: true }), /此步驟尚未儲存/);
    assert.match(ui.describe({ label: '確認儲存', form: 'paper-confirm', submit: true }), /確認後儲存/);
    assert.match(ui.describe({ label: '編輯紀錄', paperTarget: true }), /不能用此欄修改一般線上申請/);
    assert.match(ui.describe({ label: '重設', action: 'reset-filters' }), /保留目前月份/);
});

test('paper help normalizes row labels without exposing employee identifiers or reading private values', () => {
    const ui = loadHelp({ page: 'paper' });
    for (const employee of ['085', 'PRIVATE-EMPLOYEE']) {
        ui.describe({ label: `${employee} 補登金額（元）`, name: 'requestedAmount', form: 'paper' });
        assert.equal(ui.run('workbenchControlLabel(helpControl)'), '補登金額（元）');
        ui.describe({ label: `${employee} 補登備註（選填）`, name: 'note', form: 'paper' });
        assert.equal(ui.run('workbenchControlLabel(helpControl)'), '補登備註（選填）');
    }
});

test('paper help follows the associated form for dense row fields and hides identity from record selectors', () => {
    const ui = loadHelp({ page: 'paper' });
    for (const ancestorForm of [undefined, 'filters']) {
        const amount = ui.describe({ label: 'PRIVATE-EMPLOYEE 補登金額（元）', name: 'requestedAmount', linkedForm: 'paper', form: ancestorForm });
        assert.equal(ui.run('workbenchControlLabel(helpControl)'), '補登金額（元）');
        assert.match(amount, /原單規則快照上限/);
        assert.doesNotMatch(amount, /本人要借支|PRIVATE-EMPLOYEE/);
        const note = ui.describe({ label: 'PRIVATE-EMPLOYEE 補登備註（選填）', name: 'note', linkedForm: 'paper', form: ancestorForm });
        assert.equal(ui.run('workbenchControlLabel(helpControl)'), '補登備註（選填）');
        assert.match(note, /不再送管理部待複核/);
        assert.doesNotMatch(note, /此次借支申請的補充說明|PRIVATE-EMPLOYEE/);
    }
    for (const employee of ['085', 'PRIVATE-EMPLOYEE']) {
        const description = ui.describe({ label: `${employee} 編輯紀錄與版本`, paperTarget: true });
        assert.equal(ui.run('workbenchControlLabel(helpControl)'), '編輯紀錄與版本');
        assert.match(description, /既有紙本補登/);
        assert.doesNotMatch(description, /085|PRIVATE-EMPLOYEE/);
    }
});

test('salary dialog help uses its exact operation stage and underlying page help remains unchanged', () => {
    const ui = loadHelp({ page: 'paper', dialogStage: 'paper-confirm' });
    assert.equal(ui.run('workbenchHelpContext().stage'), 'paper-confirm');
    assert.equal(ui.run('workbenchHelpContext().root'), '#salary-advance-workspace .sa-dialog[open]');
    assert.match(ui.run('workbenchHelpContext().topic[1]'), /確認後才會儲存/);
    assert.match(ui.describe({ label: '返回修改', action: 'dismiss', modal: true }), /保留欄位草稿/);
    assert.equal(ui.run('workbenchHelpContext(false).sub'), 'paper');
    assert.equal(ui.run('workbenchHelpContext(false).stage'), undefined);
    for (const [stage, title] of [['review', '管理部審核'], ['cancel', '取消借支申請'], ['withdraw', '撤回借支申請']]) {
        ui.setDialog(stage); assert.equal(ui.run('workbenchHelpContext().topic[0]'), title);
    }
    ui.setDialog(''); assert.equal(ui.run('workbenchHelpContext().stage'), undefined);
});

test('leave usage help explains unknown accounting and labels drilldowns without copying employee names',()=>{const ui=loadHelp({section:'leave',salaryVisible:false});ui.run("state.activeSubSections.admin={leave:'usage'}");assert.equal(ui.run('workbenchHelpContext().topic[0]'),'請假使用總覽');assert.match(ui.run('workbenchHelpContext().topic[3].join()'),/待確認.*不計入/);const description=ui.run("workbenchControlDescription({name:'',dataset:{luAction:'detail'},closest:()=>null,matches:()=>false,textContent:'Sensitive Employee Name',getAttribute:()=> 'Sensitive Employee Name'}, {section:'leave',sub:'usage'})");assert.match(description,/唯讀.*不核准或修改/);assert.ok(!description.includes('Sensitive'));assert.equal(ui.run("workbenchControlLabel({dataset:{action:'le-edit-employee'},textContent:'Sensitive Employee Name'})"),'載入員工額度編輯');assert.match(ui.run("workbenchControlDescription({name:'',dataset:{luAction:'export'},closest:()=>null,matches:()=>false,getAttribute:()=>null,textContent:'匯出 Excel'}, {section:'leave',sub:'usage'})"),/全部符合資料.*不只當頁/)});

test('approved correction modal help distinguishes readonly history, preview and final approved save without copying identities', () => {
    const ui = loadHelp({ section: 'leave', salaryVisible: false, correctionDialog: true });
    assert.equal(ui.run('workbenchHelpContext().root'), '#approved-correction-dialog');
    assert.equal(ui.run('workbenchHelpContext().topic[0]'), '已核准申請更正與歷程');
    assert.match(ui.run('workbenchHelpContext().topic[3].join()'), /維持已核准.*不重新送審/);
    assert.notEqual(ui.run('workbenchHelpContext(false).section'), 'approvedCorrection');
    const describe = (dataset, name = '', type = '') => {
        ui.run(`helpControl={dataset:${JSON.stringify(dataset)},name:${JSON.stringify(name)},type:${JSON.stringify(type)},closest:()=>null,matches:()=>false,getAttribute:()=>null,textContent:'PRIVATE EMPLOYEE',get value(){throw Error('must not inspect values')}}`);
        return ui.run('workbenchControlDescription(helpControl,workbenchHelpContext())');
    };
    assert.match(describe({ acOpen: 'leave' }), /讀取.*獨立.*開啟本身不寫入/);
    assert.equal(ui.run('workbenchControlLabel(helpControl)'), '查看已核准申請更正與歷程');
    assert.match(describe({}, '', 'submit'), /只預覽.*不寫入/);
    assert.match(describe({ acAction: 'save' }), /維持已核准.*不重新送審/);
    assert.match(describe({}, 'correctionReason'), /必填.*500字.*分開/);
    assert.match(describe({}, 'confirmLegacyBreak'), /不把NULL默認為零/);
    assert.match(describe({ acAction: 'edit' }), /保留草稿.*尚未儲存/);
    assert.match(describe({ acAction: 'close' }), /未存.*不寫入/);
});


test('attendance help explains permission-scoped raw and daily evidence and calendar settings', () => {
    const employee = loadHelp({ role: 'employee', section: 'records', salaryVisible: false, attendanceVisible: true });
    assert.equal(employee.run('workbenchHelpContext().root'), '#employee-attendance-workspace');
    assert.match(employee.run('workbenchHelpContext().topic[2].join()'), /最近七日.*不會.*擴大.*已核准加班.*待審只提示/);
    const admin = loadHelp({ section: 'shifts', salaryVisible: false });
    admin.run("state.activeSubSections.admin={shifts:'calendar'}");
    assert.equal(admin.run('workbenchHelpContext().topic[0]'), '出勤工作日');
    assert.match(admin.describe({ name: 'reason', label: '原因' }), /必填.*查核/);
    assert.match(admin.describe({ name: 'workdays', label: '工作日' }), /例外優先/);
});

function annualDescription(ui, { dataset = {}, name = '', selectors = [], form = '' } = {}) {
    ui.run(`helpControl={name:${JSON.stringify(name)},dataset:${JSON.stringify(dataset)},getAttribute:()=>null,textContent:'PRIVATE EMPLOYEE',closest:(s)=>s==='form'?helpAnnualForm:null,matches:(s)=>${JSON.stringify(selectors)}.includes(s),get value(){throw Error('must not inspect private values')}};
        helpAnnualForm={dataset:{},querySelector:()=>null,matches:(s)=>s===${JSON.stringify(form)}}`);
    return ui.run('workbenchControlDescription(helpControl,workbenchHelpContext(false))');
}

test('annual report help follows management tabs without a duplicate direct page', () => {
    const managed = loadHelp({ salaryVisible: false, annualTab: 'report' });
    assert.equal(managed.run('workbenchHelpContext(false).section'), 'annual');
    assert.equal(managed.run('workbenchHelpContext(false).topic[0]'), '全公司年度特休總表');
    assert.match(managed.run('workbenchHelpContext(false).topic[3].join()'), /目前可用.*當前帳務.*不是截止日歷史餘額/);
    assert.match(managed.run('workbenchHelpContext(false).topic[2].join()'), /員工整列.*假別額度/);
    const hidden = loadHelp({ salaryVisible: false, section: 'reports', annualTab: 'automation', annualVisible: false });
    assert.equal(hidden.run('workbenchHelpContext(false).topic[0]'), '考勤報表');
    assert.match(managed.run('workbenchHelpContext(false).topic[2].join()'), /全年特休預估.*匯出預估 Excel/);
    assert.match(annualDescription(managed, { dataset: { alfAction: 'open' } }), /無須啟用或建帳/);
    assert.match(annualDescription(managed, { dataset: { alfAction: 'xlsx' } }), /取得日期明細/);
    assert.match(annualDescription(managed, { dataset: { alrFilter: 'asOf' } }), /目前可用仍是當前帳務/);
    assert.match(annualDescription(managed, { selectors: ['button[type="submit"]'], form: '[data-alr-form]' }), /只讀取.*不入帳/);
    assert.match(annualDescription(managed, { dataset: { alrAction: 'xlsx' } }), /已查詢條件.*精確分數/);
    assert.match(annualDescription(managed, { selectors: ['[data-alr-detail]'] }), /封存任職段.*唯讀/);
    assert.equal(managed.run('workbenchControlLabel(helpControl)'), '查看員工特休來源明細');
});

test('automation help distinguishes no-write preview, explicit ongoing authorization, exceptions and pause', () => {
    const ui = loadHelp({ salaryVisible: false, annualTab: 'automation' });
    assert.equal(ui.run('workbenchHelpContext(false).topic[0]'), '自動給假設定');
    assert.match(ui.run('workbenchHelpContext(false).topic[2].join()'), /先.*制度.*原到職日.*全數折現且不遞延.*尚未到啟用日只能預覽/);
    assert.match(ui.run('workbenchHelpContext(false).topic[3].join()'), /15 分鐘.*按比例制度.*不重複發給.*暫停不刪除/);
    assert.match(annualDescription(ui, { selectors: ['button[type="submit"]'], form: '[data-ala-plan]' }), /回滾.*不寫入/);
    assert.match(annualDescription(ui, { selectors: ['button[type="submit"]'], form: '[data-ala-confirm]' }), /持續自動給假.*尚未到啟用日不可確認/);
    assert.match(annualDescription(ui, { dataset: { alaAction: 'pause' } }), /已入帳.*保留.*重新試算確認/);
    assert.match(annualDescription(ui, { name: 'exclude' }), /持續生效.*取消勾選/);
    assert.match(annualDescription(ui, { name: 'settled' }), /本人.*前期已結清/);
});

test('service and rehire help preserve exact opening balances, human confirmation and archived employment', () => {
    const ui = loadHelp({ salaryVisible: false, annualTab: 'service' });
    const instructions = ui.run('workbenchHelpContext(false).topic[2].join()');
    assert.match(instructions, /每日 8|本人勾選一項確認/);
    assert.match(instructions, /日期選取.*0 不要求期限或來源.*已儲存資料/);
    assert.match(annualDescription(ui, { name: 'openingInput' }), /1\/3.*沒有舊假填 0/);
    assert.match(annualDescription(ui, { name: 'openingExpires' }), /餘額 0 不要求期限/);
    assert.match(annualDescription(ui, { name: 'serviceConfirmed' }), /本人.*舊帳餘額與來源/);
    assert.match(annualDescription(ui, { dataset: { alEmployment: 'qualification' } }), /已儲存.*未存修改尚未生效.*不入帳/);
    const rehire = loadHelp({ salaryVisible: false, annualTab: 'rehire' });
    assert.equal(rehire.run('workbenchHelpContext(false).topic[0]'), '重新入職');
    assert.match(rehire.run('workbenchHelpContext(false).topic[3].join()'), /人員編輯.*身份模擬.*舊到離職日.*不會覆寫.*併計舊年資/);
    assert.match(annualDescription(rehire, { selectors: ['button[type="submit"]'], form: '[data-al-rehire]' }), /原工號.*歷史封存保留.*不覆寫/);
    assert.match(annualDescription(rehire, { name: 'serviceDate' }), /新到職日.*併計舊年資.*人工核對/);
    assert.match(rehire.run("workbenchHelpTopics['annual.close'][3].join()"), /待未休工資不是已核薪或已付款/);
});

test('repeated controls have one explanation per purpose without row names, dates or configured values', () => {
    const ui = loadHelp({ salaryVisible: false, section: 'leave' });
    const entries = ui.run(`(() => {
        const controls = ['first', 'second', 'third'].flatMap((id, i) =>
            [['device', {ebsValue:''}], ['history', {ebsValue:''}], ['', {action:'rc-date'}],
             ['', {otTimeField:i ? 'startTime':'endTime'}], ['', {rdAction:'select'}], ['', {alfAction:'detail'}]]
            .map(([kind,dataset]) => ({
                dataset, name:id, disabled:!i && !!dataset.action, form:{dataset:{ ebsKind:kind }},
                closest:()=>null, matches:s=>s === 'button,summary' && !kind,
                get textContent(){throw Error('dynamic value read')}, get value(){throw Error('setting read')}
            })));
        ui.dashboardContent.querySelectorAll = () => controls;
        return workbenchControlInventory({});
    })()`);
    assert.deepEqual(Array.from(entries, e => e.label), ['個別裝置上限','打卡紀錄可見範圍','日曆日期與筆數','開始／結束快捷時間','選擇部門','年度分攤']);
    assert.ok(entries.every(e => !e.disabled && e.description));
    assert.doesNotMatch(JSON.stringify(entries), /first|second|third/);
});

test('only the shared annual report is reachable, from any selected leave type', () => {
    const source = file => fs.readFileSync(path.join(__dirname, '../browser-client', file), 'utf8');
    assert.doesNotMatch(source('app.js'), /id: "annualReport"/);
    assert.doesNotMatch(source('annual-leave-automation.js'), /renderAnnualReportPanel|data-al-direct|data-ala-open/);
    assert.match(source('annual-leave.js'), /\['report', '年度特休總表', true\].+\['automation', '自動給假', alCan\('policyManage'\) && alCan\('grant'\)/);
    const entry = source('leave-entitlements.js').split('\n').find(line => line.includes('data-al-action="open"'));
    assert.match(entry, /alCanOpen\(\)/);
    assert.doesNotMatch(entry, /leIsAnnualType/);
});
