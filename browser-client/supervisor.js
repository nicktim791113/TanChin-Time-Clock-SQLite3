const supervisorState = { identity: '', data: null, assignments: null, routes: null, month: '', employeeId: '', recordEmployeeIds: null,
    date: '', kind: 'leave', proxyView: 'create', managementView: 'review', page: 1, form: '', loading: false, busy: false, dirty: false, sequence: 0, error: '' };
Object.assign(auditActionLabels, { supervisor_assignment: '指定代辦主管', supervisor_proxy_create: '主管代申請', supervisor_proxy_withdraw: '主管代撤回' });
auditActionLabels.browser_punch_permission = '網頁打卡權限設定';
auditTargetTypeLabels.browser_punch_permission = '網頁打卡權限';
auditTargetTypeLabels.supervisor_assignment = '主管指定';
auditActionLabels.employee_review_supervisor = '指定審核主管';
auditTargetTypeLabels.employee_review_supervisor = '員工審核主管';
const spEscape = (value) => escapeHtml(String(value ?? ''));
function spToday() { return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10); }
function spManagement() { return state.dashboard?.role === 'system_admin' || (state.dashboard?.role === 'admin' && state.activeSections.admin === 'supervisors'); }
function spRoot() { return document.getElementById(spManagement() ? 'supervisor-assignment-workspace' : 'supervisor-workspace'); }
function spMessage(message, type = 'error') { setMessage(spRoot()?.querySelector('.sp-message') || ui.dashboardMessage, message, type); }
async function spDiscard() {
    if (!supervisorState.dirty) return true;
    if (document.querySelector('.sp-discard-dialog')) return false;
    return new Promise((resolve) => {
        const dialog = document.createElement('dialog');
        dialog.className = 'sp-discard-dialog'; dialog.setAttribute('aria-label', '未儲存的變更');
        dialog.innerHTML = '<p>尚有未儲存的變更，確定捨棄並切換？</p><div class="inline-actions"><button type="button" class="outline-btn" data-sp-discard="no">繼續編輯</button><button type="button" class="primary-btn" data-sp-discard="yes">捨棄並切換</button></div>';
        const finish = (confirmed) => { dialog.close(); dialog.remove(); resolve(confirmed); };
        dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(false); });
        dialog.addEventListener('click', (event) => { const button = event.target.closest('[data-sp-discard]'); if (button) finish(button.dataset.spDiscard === 'yes'); });
        document.body.append(dialog); dialog.showModal();
    });
}
function spButton(action, label, extra = '', disabled = false) {
    return `<button type="button" class="outline-btn" data-action="sp-${action}" ${extra} ${disabled || supervisorState.busy ? 'disabled' : ''}>${label}</button>`;
}
function spOptions(employees, selected) { return employees.map((e) => `<option value="${spEscape(e.id)}" ${e.id === selected ? 'selected' : ''}>${spEscape(e.id)} ${spEscape(e.name)}${e.department ? ` · ${spEscape(e.department)}` : ''}</option>`).join(''); }
function spField(label, name, type, value = '', extra = '', shortcuts = false) {
    const tag = shortcuts ? 'div' : 'label';
    return `<${tag} class="field"><span class="${shortcuts ? 'ot-time-label' : ''}">${label}${shortcuts ? overtimeTimeShortcuts(name) : ''}</span><input name="${name}" type="${type}"${shortcuts ? ` aria-label="${spEscape(label)}"` : ''} value="${spEscape(value)}" ${extra} required></${tag}>`;
}
function spCanAssignments() { return state.dashboard?.role === 'system_admin' || hasCurrentAdminPermission('admin.supervisors.manage'); }
function spCanRoutes() { return state.dashboard?.role === 'system_admin' || hasCurrentAdminPermission('admin.leave.settings'); }
function spManagementView() {
    const views = spManagementViews().filter(([, , visible]) => visible);
    if (!views.some(([id]) => id === supervisorState.managementView)) supervisorState.managementView = views[0]?.[0] || 'review';
    return supervisorState.managementView;
}
function spManagementViews() {
    return [['review', '主管審核', spCanRoutes()], ['departments', '部門主管提醒', spCanRoutes()], ['conditional', '條件複核', typeof cotCanSettings === 'function' && cotCanSettings()], ['assignments', '代辦主管', spCanAssignments()]];
}
function spSupervisorIds(employee) {
    return employee.supervisorIds || [employee.supervisorId].filter(Boolean);
}
function spSupervisorNames(ids, staff, required = []) {
    return ids.map((id) => `${id} ${staff.get(id)?.name || '（已不存在）'}${required.includes(id) ? '（必審）' : ''}`).join('、') || '未指定';
}
function spReviewPolicyLabel(employee) {
    const ids = spSupervisorIds(employee);
    const missing = (employee.requiredSupervisorIds || []).filter((id) => !ids.includes(id));
    if (missing.length) return `必審主管 ${missing.join('、')} 已停用，請重新指定後才能送新單`;
    if (!ids.length) return '本人及主管均無法送出請假或加班';
    return employee.mode === 'required' ? '指定必審主管皆需核准' : '任一位核准即可';
}
function spAssignmentResults(data, kind, query = '', page = 1) {
    const staff = new Map(data.employees.map((e) => [e.id, e]));
    const review = kind === 'review', unmatched = kind === 'reviewOnly';
    const rows = unmatched ? data.reviewOnly.map(({ employeeId, supervisorId }) =>
        ({ ...staff.get(employeeId), id: employeeId, supervisorIds: [supervisorId] })) : data.employees;
    const term = query.trim().toLowerCase();
    const matches = rows.filter((e) => !term || [e.id, e.name, e.department, spSupervisorNames(spSupervisorIds(e), staff, e.requiredSupervisorIds)]
        .some((value) => String(value || '').toLowerCase().includes(term)));
    const size = 15, pages = Math.max(1, Math.ceil(matches.length / size));
    page = Math.min(pages, Math.max(1, page));
    const visible = matches.slice((page - 1) * size, page * size);
    return `<div class="sp-list-pages">
        <span role="status">共 ${matches.length} 筆 · 第 ${page}／${pages} 頁</span>
        ${spButton('list-page', '上一頁', `data-page="${page - 1}"`, page === 1)}
        ${spButton('list-page', '下一頁', `data-page="${page + 1}"`, page === pages)}
        </div>${!matches.length ? '<p class="helper-text">沒有符合條件的資料。</p>' : `
        <div class="sp-table-scroll"><table class="sp-table"><thead><tr><th>員工</th><th>部門</th>
        <th>${unmatched ? '審核主管（尚未有代辦授權）' : review ? '審核主管' : '指定代辦主管'}</th>${review ? '<th>審核規則</th>' : ''}</tr></thead><tbody>
        ${visible.map((e) => `<tr><td>${spEscape(e.id)} ${spEscape(e.name)}</td><td data-label="部門">${spEscape(e.department || '－')}</td>
            <td data-label="${review || unmatched ? '審核主管' : '代辦主管'}">${spEscape(spSupervisorNames(spSupervisorIds(e), staff, e.requiredSupervisorIds))}</td>${review ? `<td data-label="審核規則">${spEscape(spReviewPolicyLabel(e))}</td>` : ''}</tr>`).join('')}
        </tbody></table></div>`}`;
}
function spAssignmentTable(data, kind) {
    const label = { review: '目前審核主管', assignments: '目前代辦主管', reviewOnly: '可審核、未獲代辦授權的主管' }[kind];
    const check = kind === 'reviewOnly';
    return `<section class="sp-list" data-sp-list="${kind}" aria-label="${label}">
        ${check ? `<details><summary>${label}（${data.reviewOnly.length} 筆）</summary>
        <p class="helper-text">以下主管可以審核所列員工的申請。若也需替員工送件，請另在本頁設定代辦授權。此清單與週六加班條件複核分開。</p>` : ''}
        <div class="sp-list-heading">${check ? '' : `<h4>${label}</h4>`}
            <input type="search" data-sp-list-search aria-label="搜尋${label}" placeholder="搜尋工號、姓名、部門或主管">
        </div>
        <div data-sp-results>${spAssignmentResults(data, kind)}</div>${check ? '</details>' : ''}
    </section>`;
}
function spUpdateList(list, page = 1) {
    const kind = list.dataset.spList;
    const data = kind === 'review' ? supervisorState.routes : supervisorState.assignments;
    if (data) list.querySelector('[data-sp-results]').innerHTML = spAssignmentResults(data, kind, list.querySelector('[data-sp-list-search]').value, page);
}
function spAssignmentForm(data, review) {
    if (!data.employees.length) return '<p>尚無可設定的員工。</p>';
    const role = review ? '審核主管' : '代辦主管';
    return `<form data-sp-form="${review ? 'reviewers' : 'assignments'}/batch" class="sp-form sp-assignment-form">
        ${renderAdminPaperEmployeePicker(data.employees, `設定${role}的員工`, [], { name: review ? 'reviewEmployeeIds' : 'assignmentEmployeeIds', maxSelection: 100 })}
        <div class="sp-operation">
            <label class="field"><span>設定模式</span><select name="${review ? 'assignmentMode' : 'mode'}" data-sp-mode>
                <option value="add">新增主管</option><option value="remove">移除指定主管</option>
                <option value="replace">取代全部主管</option><option value="clear">清空主管</option>
            </select></label>
            ${review ? `<label class="field" data-sp-policy hidden><span>審核規則</span><select name="reviewMode" disabled>
                <option value="any">任一位核准即可</option><option value="required">指定必審主管皆需核准</option></select></label>` : ''}
            <span class="helper-text" data-sp-mode-help>保留每位員工原有的主管，只加入本次勾選的人。</span>
        </div>
        <div data-sp-targets>${renderAdminPaperEmployeePicker(data.employees, `指定的${role}`, [], { name: review ? 'reviewSupervisorIds' : 'supervisorIds', maxSelection: 100 })}</div>
        ${review ? '<div data-sp-required hidden></div>' : ''}
        <div class="sp-preview"><strong>變更預覽</strong><div data-sp-preview aria-live="polite">請先選擇要調整的員工。</div></div>
        <label class="sp-confirm sp-clear-warning" data-sp-clear-confirm hidden><input type="checkbox" name="confirmClear" disabled>確認清空預覽中將變為「未指定」的員工之${role}</label>
        <div class="sp-assignment-submit-row">
            ${spField('設定原因', 'reason', 'text', '', 'maxlength="500"')}
            <label class="sp-confirm"><input type="checkbox" name="${review ? 'confirmReview' : 'confirmAssignment'}" required>已核對預覽，確認更新勾選員工的${role}</label>
            <button type="submit" class="primary-btn" disabled>${review ? '批量儲存審核主管' : '批量儲存主管指定'}</button>
        </div>
        <div data-sp-save-error role="alert"></div>
    </form>`;
}
function spRenderRoutes() {
    if (!spCanRoutes()) return '';
    const data = supervisorState.routes;
    return `<section class="sp-route-section"><h3>請假／加班共用主管審核路徑</h3>${!data ? '<p role="status">讀取共用審核路徑中…</p>' :
        spAssignmentForm(data, true) + spAssignmentTable(data, 'review')}</section>`;
}
function spTargets(meal = false) {
    const employees = supervisorState.data.employees;
    const disabledIds = employees.filter(e => meal ? !supervisorState.data.batchMeal.employees.find(m => m.id === e.id)?.canChange : e.canSubmitRequest === false).map(e => e.id);
    return renderAdminPaperEmployeePicker(employees, '代辦員工', [], {
        selectedIds: [], disabledIds, maxSelection: 100,
        notes: Object.fromEntries(disabledIds.map((id) => [id, meal ? '本日無法代登午餐' : '無有效審核主管，請聯絡管理者']))
    });
}
function renderSupervisorAssignments() {
    const data = supervisorState.assignments;
    const view = spManagementView();
    return `<section id="supervisor-assignment-workspace" class="sp-workspace" aria-label="主管指定">
        <div class="inline-message sp-message" aria-live="polite">${spEscape(supervisorState.error)}</div>
        <div class="workspace-subnav-layout">
            <aside class="workspace-subnav-sidebar" aria-label="主管指定子導覽"><nav class="workspace-subnav-card"><div class="workspace-subnav-items">
                ${spManagementViews().filter(([, , visible]) => visible).map(([id, label]) => `<button type="button" class="workspace-subnav-item ${view === id ? 'is-active' : ''}" data-action="sp-management-view" data-view="${id}" aria-current="${view === id ? 'page' : 'false'}">${label}</button>`).join('')}
            </div></nav></aside><div class="workspace-subnav-content">
        ${view === 'departments' ? rdRenderSettings() : view === 'conditional' ? cotRenderSettings() : view === 'review' ? `<div class="sp-toolbar">${spButton('refresh', '重新整理')}</div>${spRenderRoutes()}` : `
        <div class="sp-toolbar"><h3>指定代辦主管</h3>${spButton('refresh', '重新整理')}</div>
        ${!data ? '<p role="status">讀取主管指定資料中…</p>' : spAssignmentForm(data, false) + spAssignmentTable(data, 'assignments') +
            (data.reviewOnly?.length ? spAssignmentTable(data, 'reviewOnly') : '')}`}
        </div></div>
    </section>`;
}
function spCalendar(data) {
    const calendar = data.calendar;
    const days = supervisorState.kind === 'meals' ? data.meals.days : calendar.days;
    const offset = new Date(`${supervisorState.month}-01T00:00:00Z`).getUTCDay();
    return `<div class="meal-calendar sp-calendar" role="group" aria-label="${spEscape(supervisorState.month)} 主管代辦日曆">
        ${['日', '一', '二', '三', '四', '五', '六'].map((day) => `<div class="meal-weekday">${day}</div>`).join('')}
        ${Array.from({ length: offset }, () => '<div class="meal-date-empty" aria-hidden="true"></div>').join('')}
        ${days.map((day) => {
            const meal = supervisorState.kind === 'meals', row = meal ? day.rows[0] : null, multi = meal && day.rows.length > 1;
            const choosing = supervisorState.proxyView === 'create';
            const label = choosing ? meal ? (day.serving ? '供餐' : '未供餐') : '選擇日期' : meal ? !day.serving ? '未供餐' : multi ? `用餐 ${day.rows.filter((r) => r.eating).length}／不用餐 ${day.rows.filter((r) => !r.eating).length}` : !row.eligible ? '未參加' : row.eating ? '用餐' : '不用餐' : `${day.totalCount} 件`;
            return `<button type="button" class="meal-date ${!choosing && !meal && day.totalCount > 0 ? 'has-records' : ''} ${day.date === supervisorState.date ? 'is-selected' : ''} ${meal && row.eating ? 'is-eating' : ''}" data-action="sp-date" data-date="${day.date}" aria-pressed="${day.date === supervisorState.date}" aria-label="${day.date} ${label}">
                <span class="meal-date-number">${Number(day.date.slice(-2))}${day.date === spToday() ? '<small>今天</small>' : ''}</span><span class="meal-date-status ${!choosing && !meal ? 'sp-record-count' : ''}">${label}</span>
                <small class="meal-date-deadline">${meal ? !day.serving ? '&nbsp;' : day.locked ? `<span>${day.revision ? '已結單' : '已截止'}</span>` : `<span>${day.cutoff}</span><span>截止</span>` : choosing ? '' : `<span class="${day.approvedCount > 0 ? 'sp-count-approved' : ''}">核准 ${day.approvedCount}</span><span class="${day.pendingCount > 0 ? 'sp-count-pending' : ''}">待審 ${day.pendingCount}</span>`}</small>
                ${row?.warning ? '<span class="meal-warning-dot" title="全日請假仍預訂午餐">請假</span>' : ''}</button>`;
        }).join('')}</div>`;
}
function spCategoryLabel(kind = supervisorState.kind) {
    return { leave: '請假', overtime: '加班', meals: '午餐團膳' }[kind] || '請假';
}
function spCategoryTitle(text) {
    return spEscape(text).replace(/午餐團膳|午餐|團膳|請假|加班/g, (word) => {
        const kind = word === '請假' ? 'leave' : word === '加班' ? 'overtime' : 'meals';
        return '<span class="sp-category-word sp-category-word-' + kind + '">' + word + '</span>';
    });
}
function spAutoApprovalIds(form) {
    return [...form.querySelectorAll('[name="autoApproveEmployeeIds"]:checked')].map(input => input.value);
}
function spSyncProxyApproval(form, savedIds) {
    if (!['leave', 'overtime'].includes(form?.dataset.spForm)) return;
    const host = form.querySelector('[data-sp-auto-approval]');
    if (!host) return;
    const selected = new Set([...form.querySelectorAll('[name="employeeIds"]:checked')].map(input => input.value));
    const checked = new Set(savedIds || spAutoApprovalIds(form));
    const employees = supervisorState.data.employees.filter(e => selected.has(e.id));
    host.hidden = !employees.length;
    const nextStep = form.dataset.spForm === 'leave' ? '請假仍須管理部複核。' : '符合週六加班條件時仍須獨立複核。';
    host.innerHTML = !employees.length ? '' : `<strong>主管審核方式</strong>
        <p class="helper-text">未勾選者送交主管審核。${nextStep}</p>
        <div class="sp-approval-list">${employees.map(employee => {
            const person = `<strong>${spEscape(employee.id)} ${spEscape(employee.name)}</strong>`;
            if (!spCanWrite() || !employee.canAutoApprove || employee.canSubmitRequest === false) {
                return `<div>${person}<span>${spCanWrite() ? spEscape(employee.autoApproveHint || '送交主管審核') : '身分模擬無法核准'}</span></div>`;
            }
            return `<label>${person}<span><input type="checkbox" name="autoApproveEmployeeIds" value="${spEscape(employee.id)}"${checked.has(employee.id) ? ' checked' : ''}>自動通過主管審核</span></label>`;
        }).join('')}</div>`;
    spResetProxyConfirmation(form);
}
function spResetProxyConfirmation(form) {
    if (form.elements.confirmApproval) form.elements.confirmApproval.checked = false;
    if (form.dataset.spForm === 'overtime' && typeof cotResetForm === 'function') cotResetForm(form);
}
function spRequestForm() {
    const kind = supervisorState.kind, leave = kind === 'leave', date = supervisorState.date;
    const times = overtimeDefaultTimes(date) || { startTime: '17:30', endTime: '19:30' };
    return `<form data-sp-form="${kind}" class="sp-form">
        <h4>${spCategoryTitle(`代申請${spCategoryLabel(kind)}`)}</h4>${spTargets()}
        <div class="sp-entry-grid ${leave ? 'sp-entry-leave' : 'sp-entry-overtime'}">${spField('開始日期', 'startDate', 'date', date)}${spField(leave ? '每日開始時間' : '開始時間', 'startTime', 'time', leave ? '08:20' : times.startTime, '', !leave)}
        ${spField('結束日期', 'endDate', 'date', date)}${spField(leave ? '每日結束時間' : '結束時間', 'endTime', 'time', leave ? '17:00' : times.endTime, '', !leave)}
        ${leave ? `<label class="field"><span>假別</span><select name="leaveTypeId" required><option value="">請選擇假別</option>${supervisorState.data.leaveTypes.map((t) => `<option value="${spEscape(t.id)}">${spEscape(t.name)}</option>`).join('')}</select></label>` : ''}
         ${!leave ? spField('休息（分鐘）', 'breakMinutes', 'number', '0', 'min="0" step="1"') : ''}${spField(leave ? '每人整筆時數' : '扣除休息後時數', 'durationHours', 'number', leave ? '' : '2', 'readonly placeholder="由時段自動計算" min="0.01" step="0.01"')}
        ${leave ? renderLeaveDaysAddTools({ autoHours: true, categoryKeywords: true, supervisorLayout: true }) : ''}</div>
        ${!leave ? `<div class="inline-actions">${spButton('auto-overtime-break', '恢復自動休息')}</div><p class="sp-step-note">每完整涵蓋一天的 12:20–13:00，預帶休息 40 分鐘，可修改。跨夜請核對結束日期。</p>` : ''}
        ${leave ? `${renderLeaveDaysEditor({ batch: true, autoHours: true, externalTools: true, categoryKeywords: true, supervisorSteps: true })}<div data-sp-leave-meals></div>` : ''}
        ${typeof departmentFormsMarkup === 'function' ? departmentFormsMarkup(true, kind) : ''}${spField(`${spCategoryLabel(kind)}事由（必填，至少 5 字元，空白不計）`, 'reason', 'text', '', 'minlength="5" maxlength="2000"')}
        ${typeof employeeReasonsMarkup === 'function' ? employeeReasonsMarkup('online') : ''}${spReasonField('proxyReason')}
        <section class="sp-auto-approval" data-sp-auto-approval aria-label="主管審核方式" hidden></section>
        ${!leave && typeof cotFormPreviewHost === 'function' ? cotFormPreviewHost() : ''}
        <label class="sp-confirm"><input type="checkbox" name="confirmApproval" required>我已核對每位員工的時段、事由與審核方式，確認代為送件</label>
        <div class="inline-actions"><button class="primary-btn" type="submit" ${supervisorState.busy || !spCanWrite() ? 'disabled' : ''}>代送出${spCategoryLabel(kind)}申請</button>${spButton('reset-form', '重設表單')}</div>
    </form>`;
}
function spPaintLeaveMeals(form) {
    const host = form.querySelector('[data-sp-leave-meals]');
    if (host) host.innerHTML = renderLeaveMealOptions(form, supervisorState.data?.employees || [], { categoryKeywords: true });
}
async function spLoadLeaveMeals(form, force = false) {
    if (!form || form.dataset.spForm !== 'leave') return;
    const identity = supervisorState.identity;
    let body;
    try {
        body = { ...collectLeaveDays(form), employeeIds: [...form.querySelectorAll('[name="employeeIds"]:checked')].map((input) => input.value) };
        if (!body.employeeIds.length) throw new Error('請先選擇代辦員工。');
    } catch (error) {
        const meals = leaveMealState(form); meals.sequence += 1; meals.key = ''; meals.options = []; meals.loading = false; meals.error = ''; spPaintLeaveMeals(form);
        if (force) throw error; return;
    }
    await loadLeaveMealOptions(form, body, '/api/browser/employee/supervisor/leave/meal-options',
        () => form.isConnected && supervisorState.identity === identity, () => spPaintLeaveMeals(form), force);
}
function spMealDetail() {
    const day = supervisorState.data.meals.days.find((d) => d.date === supervisorState.date);
    if (!day) return '';
    if (supervisorState.proxyView === 'records' && day.rows.length > 1) return `<section class="sp-day-detail"><h4>${day.date} ${spCategoryTitle('午餐團膳紀錄')}</h4><p>${day.serving ? '供餐' : '未供餐'} · ${day.cutoff} 截止（台北時間）${day.revision ? ' · 已結單' : ''}</p>${day.rows.map((row) => `<article class="sp-record"><strong>${spEscape(row.employee_id)} ${spEscape(supervisorState.data.employees.find((e) => e.id === row.employee_id)?.name || '')}</strong><p>${!row.eligible ? '未參加' : row.eating ? '用餐' : '不用餐'}${row.submittedEating == null ? ' · 未交單' : row.submittedEating ? ' · 已交單：用餐' : ' · 已交單：不用餐'}${row.warning ? ' · 全日請假仍預訂午餐' : ''}</p></article>`).join('')}</section>`;
    const row = day.rows[0], allowed = day.serving && !day.locked && Date.now() < day.deadline;
    const creating = supervisorState.proxyView === 'create';
    return `<section class="sp-day-detail"><h4>${day.date} ${spCategoryTitle(`午餐團膳${creating ? '代登' : '紀錄'}`)}</h4><p>${day.serving ? '供餐' : '未供餐'} · ${day.cutoff} 截止（台北時間）${creating ? '' : ` · ${spEscape(supervisorState.employeeId)} · ${row.eating ? '用餐' : '不用餐'}`}${day.revision ? ' · 已結單' : ''}${creating || row.submittedEating == null ? '' : ` · 已交單：${row.submittedEating ? '用餐' : '不用餐'}`}</p>
        ${!creating && row.warning ? '<div class="meal-warning-row"><span>全日請假仍預訂午餐；請至「建立代辦申請」修改午餐安排。</span></div>' : ''}
        ${creating && allowed ? `<form data-sp-form="meals" class="sp-form">${spTargets(true)}<label class="field"><span>是否用餐</span><select name="eating"><option value="true">用餐</option><option value="false">不用餐</option></select></label>
        ${spReasonField('reason')}<button class="primary-btn" type="submit" ${supervisorState.busy || !spCanWrite() ? 'disabled' : ''}>代送出午餐團膳申請</button></form>` : creating ? `<p class="meal-lock">${!day.serving ? '本日未供餐' : '已截止或已結單，請聯絡團膳管理者。'}</p>` : ''}</section>`;
}
function spRequestDetail() {
    const detail = supervisorState.data.calendar.detail;
    return `<section class="sp-day-detail"><div class="sp-toolbar"><h4>${supervisorState.date} ${spCategoryTitle(spCategoryLabel())}</h4></div>
        ${supervisorState.kind === 'leave' && typeof leBalanceTable === 'function' ? leBalanceTable(supervisorState.data.leaveBalances || []) : ''}
        <div class="sp-records">${detail.records.map((row) => `<article class="sp-record"><div class="sp-toolbar"><strong>${row.leaveTypeName ? spEscape(row.leaveTypeName) : spCategoryTitle('加班')} · ${spEscape(row.statusText)}</strong>
            ${row.canProxyWithdraw ? spButton('withdraw', '代撤回', `data-id="${spEscape(row.id)}"`, !spCanWrite()) : ''}</div>
            <p>對象：${spEscape(row.employeeId)} ${spEscape(row.employeeName)}</p><p>所屬部門：${spEscape(row.employeeDepartment || row.department || '未提供')} · 申請部門：${spEscape(row.requestDepartmentName || row.request_department_name || '未填')}</p><p>${spEscape(row.startText)} 至 ${spEscape(row.endText)} · ${spEscape(row.duration_hours)} 小時${supervisorState.kind === 'overtime' ? ` · ${spEscape((row.breakMinutes ?? row.break_minutes) == null ? '休息未記錄' : `休息 ${row.breakMinutes ?? row.break_minutes} 分鐘`)}` : ''}</p><p>${spEscape(row.reason)}</p>
            ${supervisorState.kind === 'leave' ? renderLeaveDaysSummary(row, { categoryKeywords: true }) : ''}
            <p>${spEscape(row.approvalModeText)}${row.applicantId || row.applicant_id ? ` · 申請人：${spEscape(row.applicantId || row.applicant_id)} ${spEscape(row.applicantName || '姓名未記錄')}` : ' · 申請人：未記錄'}</p>
            ${typeof renderApprovedCorrectionIndicator === 'function' ? renderApprovedCorrectionIndicator(row) : ''}
            ${typeof cotReviewProgress === 'function' ? cotReviewProgress(row) : ''}
            ${row.proxyReason || row.proxy_reason ? `<p>代辦原因：${spEscape(row.proxyReason || row.proxy_reason)}</p>` : ''}
            ${supervisorState.form === `withdraw:${row.id}` && row.canProxyWithdraw ? `<form data-sp-form="leave/withdraw" class="sp-form">
                <input type="hidden" name="employeeId" value="${spEscape(row.employeeId)}"><input type="hidden" name="requestId" value="${spEscape(row.id)}"><input type="hidden" name="updatedAt" value="${row.updated_at}">
                ${spField('代撤回原因', 'reason', 'text', '', 'maxlength="500"')}
                <label class="sp-confirm"><input type="checkbox" name="confirmWithdrawal" required>確認代 ${spEscape(row.employeeId)} ${spEscape(row.employeeName)} 撤回這筆請假</label>
                <div class="inline-actions"><button class="primary-btn" type="submit" ${!spCanWrite() ? 'disabled' : ''}>確認代撤回</button>${spButton('cancel-form', '取消')}</div>
            </form>` : ''}</article>`).join('') || '<p>本日沒有申請紀錄。</p>'}</div>
        ${detail.totalPages > 1 ? `<div class="inline-actions">${spButton('page', '←', `data-page="${detail.page - 1}" aria-label="上一頁"`, detail.page <= 1)}<span>${detail.page} / ${detail.totalPages}</span>${spButton('page', '→', `data-page="${detail.page + 1}" aria-label="下一頁"`, detail.page >= detail.totalPages)}</div>` : ''}</section>`;
}
function renderSupervisorWorkspace() {
    const data = supervisorState.data, canUse = spCanView();
    return `<section id="supervisor-workspace" class="sp-workspace" aria-label="主管代辦">
        <div class="sp-toolbar"><h3>主管代辦</h3>${spButton('refresh', '重新整理', '', !canUse)}</div>
        <div class="inline-message sp-message" aria-live="polite">${spEscape(supervisorState.error)}</div>
        <p class="muted">指定代辦主管可用本人卡號或個人網頁密碼登入，僅能代辦明確指定的員工；申請仍依審核規則處理，並保留操作者與代辦原因。</p>
        ${!spCanWrite() && canUse ? '<p role="status">身份模擬可查看紀錄並試填草稿；送出、撤回及儲存常用原因需主管本人登入。</p>' : ''}${!canUse ? '<p>目前沒有主管代辦檢視權限。</p>' : !data ? `<p role="status">${supervisorState.error ? '無法讀取目前查詢；可清除名單後重新選擇。' : '讀取代辦資料中…'}</p>${supervisorState.error ? spButton('reset-record-selection', '重新選擇查詢員工') : ''}` : !data.employees.length ? '<p>目前沒有獲指定的代辦員工。</p>' : `
        <div class="sp-mode-tabs" role="tablist" aria-label="代辦工作模式">${[['create', '建立代辦申請'], ['records', '查看代辦紀錄']].map(([view, label]) => `<button type="button" role="tab" data-action="sp-proxy-view" data-view="${view}" aria-selected="${supervisorState.proxyView === view}" class="${supervisorState.proxyView === view ? 'is-active' : ''}">${label}</button>`).join('')}</div>
        <p class="sp-mode-description">${supervisorState.proxyView === 'create' ? '先選項目與日期，再在申請表勾選本次代辦對象。下方日曆僅用來選擇日期。' : '可多選已授權員工合併查看紀錄；查詢名單不會帶入新增申請。'}</p>
        ${supervisorState.proxyView === 'records' ? renderAdminPaperEmployeePicker(data.employees, '紀錄查詢對象', [], {
            name: 'viewEmployeeIds', maxSelection: 100, selectedIds: supervisorState.recordEmployeeIds || [], inputAttributes: 'data-sp-employee'
        }) : ''}
        <div class="sp-toolbar"><div class="meal-month-controls">${spButton('month', '←', 'data-offset="-1" aria-label="上個月"')}<input type="month" data-sp-month aria-label="代辦月份" value="${supervisorState.month}" min="2000-01" max="2100-12">${spButton('month', '→', 'data-offset="1" aria-label="下個月"')}</div></div>
        <section class="sp-category-panel sp-category-${supervisorState.kind}" aria-label="${spCategoryLabel()}代辦"><div class="meal-tabs sp-kind-tabs" role="tablist" aria-label="代辦項目">${[['leave', '請假'], ['overtime', '加班'], ['meals', '午餐團膳']].map(([kind, label]) => `<button type="button" role="tab" data-action="sp-kind" data-kind="${kind}" aria-selected="${supervisorState.kind === kind}" class="sp-kind-${kind} ${supervisorState.kind === kind ? 'is-active' : ''}">${label}</button>`).join('')}</div>

        ${supervisorState.proxyView === 'records' && !supervisorState.recordEmployeeIds?.length ? '<p class="sp-empty-records">請先選擇紀錄查詢員工。</p>' : `${spCalendar(data)}${supervisorState.kind === 'meals' ? spMealDetail() : supervisorState.proxyView === 'create' ? spRequestForm() : spRequestDetail()}`}</section>`}
    </section>`;
}
function spPaint() {
    const root = spRoot();
    if (root) {
        root.outerHTML = spManagement() ? renderSupervisorAssignments() : renderSupervisorWorkspace();
        setupPaperEmployeePickerSizes();
        setupLeaveDaysEditors();
        spSyncOvertime(spRoot()?.querySelector('[data-sp-form="overtime"]'));
        if (typeof syncEmployeeReasons === "function") syncEmployeeReasons(spRoot()?.querySelector("[data-sp-form]"));
        spLoadLeaveMeals(spRoot()?.querySelector('[data-sp-form="leave"]')).catch(() => {});
    }
}
function spAssignmentPlan(fields, review) {
    const data = review ? supervisorState.routes : supervisorState.assignments;
    const staff = new Map(data.employees.map((e) => [e.id, e]));
    const employeeIds = fields.getAll(review ? 'reviewEmployeeIds' : 'assignmentEmployeeIds');
    const operation = fields.getAll(review ? 'assignmentMode' : 'mode')[0];
    const supervisorIds = operation === 'clear' ? [] : fields.getAll(review ? 'reviewSupervisorIds' : 'supervisorIds');
    const target = new Set(supervisorIds);
    const replace = operation === 'replace';
    const mode = review && replace ? fields.getAll('reviewMode')[0] : 'any';
    const required = mode === 'required' ? fields.getAll('requiredSupervisorIds') : [];
    const body = {
        employeeIds, supervisorIds, reason: fields.getAll('reason')[0] || '', confirmClear: fields.has('confirmClear'),
        revisions: Object.fromEntries(employeeIds.map((id) => [id, staff.get(id)?.revision])),
        ...(review ? { assignmentMode: operation, mode, requiredSupervisorIds: required, confirmReview: fields.has('confirmReview') }
            : { mode: operation, confirmAssignment: fields.has('confirmAssignment') })
    };
    if (!employeeIds.length || employeeIds.length > 100) return { error: '請選擇 1 至 100 位要調整的員工。' };
    if (!['add', 'remove', 'replace', 'clear'].includes(operation)) return { error: '請選擇設定模式。' };
    if (employeeIds.some((id) => !staff.has(id))) return { error: '員工名單已變更，請重新整理。' };
    if (employeeIds.some((id) => target.has(id))) return { error: '不可指定員工本人為自己的主管，請調整勾選名單。' };
    const delta = operation === 'add' || operation === 'remove';
    let error = '';
    if (operation !== 'clear' && !target.size) error = '請至少勾選一位主管。要移除全部指定，請選「清空主管」。';
    else if (mode === 'required' && !required.length) error = '請勾選至少一位必審主管。';
    const rows = employeeIds.map((id) => {
        const employee = staff.get(id);
        const before = spSupervisorIds(employee);
        const after = operation === 'add' ? [...new Set([...before, ...supervisorIds])].sort() :
            operation === 'remove' ? before.filter((s) => !target.has(s)) : [...supervisorIds];
        const oldRequired = employee.requiredSupervisorIds || [];
        const nextRequired = delta ? oldRequired.filter((s) => after.includes(s)) : required;
        const nextMode = after.length && delta ? employee.mode || 'any' : mode;
        if (after.length > 100) error = `${id} 的主管超過 100 位，請調整勾選名單。`;
        if (review && delta) {
            if (after.length && nextMode === 'required' && !nextRequired.length) error = `${id} 將失去最後一位必審主管。請用「取代全部主管」重新設定審核規則。`;
            if (before.some((s) => !staff.has(s)) || oldRequired.some((s) => !before.includes(s))) error = `${id} 的原主管已失效，請用「取代全部主管」重新設定。`;
        }
        const sameIds = (a, b) => a.length === b.length && a.every((s) => b.includes(s));
        const changed = !sameIds(before, after) || !sameIds(oldRequired, nextRequired) || (employee.mode || 'any') !== nextMode;
        const canOptIn = review && after.length > 0 && nextMode === 'any';
        return { employee, before, after, oldRequired, nextRequired, canOptIn, changed };
    });
    const changed = rows.filter((row) => row.changed).length;
    const clearing = rows.filter((row) => row.before.length && !row.after.length).length;
    if (!changed && !error) error = '所選員工的指定沒有變更，無需儲存。';
    return { rows, staff, body, error, changed, clearing, showAfter: operation === 'clear' || target.size > 0 };
}
function spAssignmentPreview(plan, review) {
    const { rows, staff, error, changed, showAfter } = plan;
    const message = error ? `<p class="sp-preview-notice">${spEscape(error)}</p>` : '';
    if (!rows) return message;
    const summary = showAfter ? `將變更 ${changed} 位 · 維持原設定 ${rows.length - changed} 位` : `已選 ${rows.length} 位員工`;
    const canOptIn = review && showAfter && !error && rows.some((r) => r.canOptIn);
    return `<span>${summary}</span>${message}
        ${canOptIn ? '<p class="sp-preview-notice">代辦時預設送主管審核。勾選自動通過後，請假仍須管理部複核，加班仍適用週六條件複核。</p>' : ''}
        <div class="sp-table-scroll"><table class="sp-table"><thead><tr><th>員工</th><th>目前主管</th><th>變更後主管</th>${review ? '<th>授權主管代辦時</th>' : ''}</tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${spEscape(r.employee.id)} ${spEscape(r.employee.name)}</td>
            <td data-label="目前主管">${spEscape(spSupervisorNames(r.before, staff, r.oldRequired))}</td>
            <td data-label="變更後主管">${!showAfter ? '待選擇' : !r.changed ? '不變' : spEscape(spSupervisorNames(r.after, staff, r.nextRequired))}
            ${review && showAfter && !r.after.length ? '<small class="sp-policy-label">本人將無法送件</small>' : ''}</td>
            ${review ? `<td data-label="主管代辦時">${!showAfter || (error && changed) ? '－' : !r.after.length ? '無法代送請假或加班' : r.canOptIn ? '兼任審核主管才可勾選自動通過' : '須人工審核'}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
}
function spSyncAssignment(form) {
    const review = form?.dataset.spForm === 'reviewers/batch';
    if (!review && form?.dataset.spForm !== 'assignments/batch') return;
    const operation = form.querySelector('[data-sp-mode]').value;
    form.querySelector('[data-sp-mode-help]').textContent = {
        add: '保留每位員工原有的主管，只加入本次勾選的人。',
        remove: '只移除下方勾選的主管，保留其他人。',
        replace: '每位員工的名單都會改成下方勾選的主管，未勾選者將移除。',
        clear: '清除所選員工的全部指定。' + (review ? '本人及代辦主管均無法送出請假或加班。' : '原主管將無法再代辦。')
    }[operation];
    form.querySelector('[data-sp-targets]').hidden = operation === 'clear';
    if (review) spSyncRequired(form, operation === 'replace');
    const plan = spAssignmentPlan(new FormData(form), review);
    form.querySelector('[data-sp-preview]').innerHTML = spAssignmentPreview(plan, review);
    form.querySelector('[data-sp-save-error]').textContent = '';
    form.querySelector('[type="submit"]').disabled = Boolean(plan.error);
    form.querySelector('[name="confirmReview"], [name="confirmAssignment"]').checked = false;
    const label = form.querySelector('[data-sp-clear-confirm]'), control = label.querySelector('input');
    label.hidden = control.disabled = Boolean(plan.error || !plan.clearing);
    control.required = !label.hidden;
    control.checked = false;
}
function spSyncRequired(form, replace) {
    const rule = form.querySelector('[name="reviewMode"]');
    form.querySelector('[data-sp-policy]').hidden = rule.disabled = !replace;
    const root = form.querySelector('[data-sp-required]');
    root.hidden = !replace || rule.value !== 'required';
    if (root.hidden) { root.innerHTML = ''; delete root.dataset.ids; return; }
    const ids = [...form.querySelectorAll('[name="reviewSupervisorIds"]:checked')].map((input) => input.value);
    if (root.dataset.ids === JSON.stringify(ids)) return;
    root.dataset.ids = JSON.stringify(ids);
    const selectedIds = [...root.querySelectorAll('[name="requiredSupervisorIds"]:checked')].map((input) => input.value);
    root.innerHTML = renderAdminPaperEmployeePicker(supervisorState.routes.employees.filter((e) => ids.includes(e.id)), '必須核准的主管', [], { name: 'requiredSupervisorIds', selectedIds, maxSelection: 100 });
    root.querySelectorAll('[data-paper-employee-field]').forEach(syncAdminPaperEmployeePicker);
}
async function spLoad() {
    const identity = supervisorState.identity, sequence = ++supervisorState.sequence, managing = spManagement();
    if (managing && ['conditional','departments'].includes(spManagementView())) return;
    supervisorState.loading = true;
    try {
        const url = managing ? spCanAssignments() ? '/api/browser/supervisors/assignments' : '/api/browser/supervisors/reviewers' : `/api/browser/employee/supervisor?${new URLSearchParams({
            month: supervisorState.month, kind: supervisorState.kind === 'meals' ? 'leave' : supervisorState.kind, page: supervisorState.page,
            ...(supervisorState.proxyView === 'records' && supervisorState.recordEmployeeIds !== null ? { employeeIds: supervisorState.recordEmployeeIds.join(',') } : supervisorState.employeeId ? { employeeId: supervisorState.employeeId } : {}), ...(supervisorState.date ? { date: supervisorState.date } : {}) })}`;
        const result = await requestJson(url, { auth: true });
        const routes = managing && spCanRoutes() ? spCanAssignments() ? (await requestJson('/api/browser/supervisors/reviewers', { auth: true })).routes : result.routes : null;
        if (identity !== supervisorState.identity || sequence !== supervisorState.sequence) return;
        if (managing) {
            supervisorState.routes = routes; supervisorState.assignments = result.assignments || null;
        } else { supervisorState.data = result.proxy; supervisorState.employeeId = result.proxy.employeeId || ''; if (supervisorState.proxyView === 'records' || supervisorState.recordEmployeeIds === null) supervisorState.recordEmployeeIds = result.proxy.employeeIds || (result.proxy.employeeId ? [result.proxy.employeeId] : []); }
        supervisorState.dirty = false; supervisorState.error = ''; spPaint(); return true;
    } catch (error) {
        if (identity !== supervisorState.identity || sequence !== supervisorState.sequence) return;
        supervisorState.error = error.message; supervisorState.data = null; supervisorState.assignments = null; supervisorState.routes = null;
        spPaint(); spMessage(error.message); return false;
    } finally { if (identity === supervisorState.identity && sequence === supervisorState.sequence) supervisorState.loading = false; }
}
const spPreviousRender = renderDashboard;
renderDashboard = function renderDashboardWithSupervisor(dashboard) {
    const identity = `${state.token}/${dashboard.role}/${dashboard.user?.id || ''}`;
    const selector = '[data-sp-form="overtime"]';
    const timing = identity === supervisorState.identity && supervisorState.dirty
        ? captureOvertimeTiming(document.querySelector?.(selector)) : null;
    if (identity !== supervisorState.identity) (document.querySelectorAll?.('.sp-reasons-dialog') || []).forEach((dialog) => { dialog.close(); dialog.remove(); });
    if (identity !== supervisorState.identity) Object.assign(supervisorState, { identity, data: null, assignments: null, routes: null, month: spToday().slice(0, 7),
        date: spToday(), employeeId: '', recordEmployeeIds: null, assignmentId: '', kind: 'leave', proxyView: 'create', managementView: 'review', page: 1, form: '', loading: false, busy: false, dirty: false, error: '', sequence: supervisorState.sequence + 1 });
    const reasons = identity === supervisorState.identity && supervisorState.dirty && typeof captureEmployeeReasons === "function" ? captureEmployeeReasons(document.querySelector?.("[data-sp-form]")) : null;
    const draft = reasons && document.querySelector('[data-sp-auto-approval]')?.closest('form');
    const savedIds = draft && spAutoApprovalIds(draft);
    const result = spPreviousRender(dashboard);
    if (reasons) {
        const form = document.querySelector('[data-sp-form]');
        if (!draft || draft.dataset.spForm === form?.dataset.spForm) {
            restoreEmployeeReasons(form, reasons);
            if (draft) spSyncProxyApproval(form, savedIds);
        }
    }
    if (timing) {
        const form = document.querySelector(selector);
        restoreOvertimeTiming(form, timing);
        spSyncOvertime(form);
    }
    return result;
};
const spPreviousItems = renderEmployeeWorkspaceItems;
renderEmployeeWorkspaceItems = function renderEmployeeItemsWithSupervisor(dashboard) {
    const items = spPreviousItems(dashboard);
    return dashboard.supervisorProxy?.count ? [...items, { id: 'supervisor', label: '主管代辦', meta: `${dashboard.supervisorProxy.count} 位員工`, html: renderSupervisorWorkspace() }] : items;
};
const spPreviousAdmin = renderAdminPermissionAwareContent;
renderAdminPermissionAwareContent = function renderAdminWithSupervisor(section, datasets) { return section === 'supervisors' ? renderSupervisorAssignments() : spPreviousAdmin(section, datasets); };
const spPreviousSystemAdmin = renderSystemAdminDashboard;
renderSystemAdminDashboard = function renderSystemAdminWithSupervisor(dashboard) { return `${spPreviousSystemAdmin(dashboard)}${renderBrowserPunchPermissions(dashboard.datasets?.browserPunchPermissions)}${renderSupervisorAssignments()}`; };
const spPreviousPostRender = postRenderSetup;
postRenderSetup = function postRenderWithSupervisor() {
    spPreviousPostRender();
    spSyncOvertime(spRoot()?.querySelector('[data-sp-form="overtime"]'));
    if (typeof syncEmployeeReasons === "function") syncEmployeeReasons(spRoot()?.querySelector("[data-sp-form]"));
    if (spRoot() && !supervisorState.loading && !supervisorState.error && (spManagement() ? spCanAssignments() ? !supervisorState.assignments : !supervisorState.routes : !supervisorState.data && spCanView())) spLoad();
    spLoadLeaveMeals(spRoot()?.querySelector('[data-sp-form="leave"]')).catch(() => {});
};
const spPreviousClick = handleDashboardClick;
handleDashboardClick = async function handleSupervisorClick(event) {
    const button = event.target.closest('[data-action]'), action = button?.dataset.action;
    if (['paper-select-visible-employees', 'paper-clear-employees'].includes(action) && button.closest('[data-paper-employee-field]')?.querySelector('[data-sp-employee]')) {
        event.preventDefault(); if (supervisorState.busy || !await spDiscard()) return;
        const field = button.closest('[data-paper-employee-field]');
        await spPreviousClick(event);
        supervisorState.recordEmployeeIds = [...field.querySelectorAll('[data-sp-employee]:checked')].map((input) => input.value);
        supervisorState.form = ''; supervisorState.dirty = false; supervisorState.page = 1;
        await spLoad(); return;
    }
    if (['paper-select-visible-employees', 'paper-clear-employees'].includes(action) && button.closest('[data-sp-form]')) {
        event.preventDefault(); if (supervisorState.busy) return;
        const field = button.closest('[data-paper-employee-field]');
        const before = [...field.querySelectorAll('[data-paper-employee-checkbox]:checked')].map((input) => input.value).join('\n');
        await spPreviousClick(event);
        const after = [...field.querySelectorAll('[data-paper-employee-checkbox]:checked')].map((input) => input.value).join('\n');
        if (before !== after) {
            supervisorState.dirty = true;
            spSyncAssignment(button.closest('[data-sp-form]'));
            spSyncProxyApproval(button.closest('[data-sp-form]'));
            spLoadLeaveMeals(button.closest('[data-sp-form]')).catch(() => {});
        }
        return;
    }
    if (!action?.startsWith('sp-')) {
        if (button && (button.dataset.action.includes('workspace') || button.dataset.action.includes('section')) && typeof cotDiscardSettings === 'function' && !cotDiscardSettings()) { event.preventDefault(); return; }
        if (supervisorState.dirty && button && (button.dataset.action.includes('workspace') || button.dataset.action.includes('section'))) {
            if (!await spDiscard()) { event.preventDefault(); return; }
            supervisorState.dirty = false; supervisorState.form = '';
        }
        if (action === 'jump-leave-routes') supervisorState.managementView = 'review';
        return spPreviousClick(event);
    }
    event.preventDefault(); if (supervisorState.busy) return;
    if (action === 'sp-list-page') { spUpdateList(button.closest('[data-sp-list]'), Number(button.dataset.page)); return; }
    if (action === 'sp-reason-preset') { const input = button.closest('[data-sp-form]').elements[button.dataset.field]; input.value = spPresets().values[Number(button.dataset.index)] || ''; input.dispatchEvent(new Event('input', { bubbles: true })); return; }
    if (action === 'sp-reason-settings') { spOpenReasons(); return; }
    if (action === 'sp-auto-overtime-break') {
        const form = button.closest('[data-sp-form="overtime"]');
        if (form) { delete form.dataset.overtimeBreakManual; spSyncOvertime(form); supervisorState.dirty = true; }
        return;
    }
    if (action === 'sp-withdraw' && !spCanWrite()) { spMessage('身份模擬無法代撤回。'); return; }
    if (action === 'sp-management-view') {
        const view = button.dataset.view;
        if (!spManagementViews().some(([id, , allowed]) => id === view && allowed) || view === spManagementView()) return;
        if (typeof cotDiscardSettings === 'function' && !cotDiscardSettings()) return;
        if (!await spDiscard()) return;
        supervisorState.dirty = false; supervisorState.managementView = view; spPaint();
        if (view === 'departments') { if (!rdSettings.data) rdLoadSettings(); }
        else if (view === 'conditional') { if (!cotSettings.data) cotLoadSettings(); }
        else if (view === 'review' ? !supervisorState.routes : !supervisorState.assignments) await spLoad();
        return;
    }
    if (action === 'sp-cancel-meal') {
        const form = spRoot()?.querySelector('[data-sp-form="meals"]');
        if (form) {
            form.querySelectorAll('[name="employeeIds"]').forEach((input) => { input.checked = false; });
            syncAdminPaperEmployeePicker(form.querySelector('[data-paper-employee-field]'));
            form.elements.eating.value = 'false'; form.elements.reason.value = '全日請假提醒：主管代確認取消餐點'; supervisorState.dirty = true; form.elements.reason.focus();
        }
        return;
    }
    if (action === 'sp-withdraw') {
        if (!await spDiscard()) return;
        supervisorState.dirty = false; supervisorState.form = `withdraw:${button.dataset.id}`; spPaint(); return;
    }
    if (!await spDiscard()) return;
    supervisorState.dirty = false; supervisorState.form = ''; supervisorState.page = 1;
    if (action === 'sp-reset-record-selection') { supervisorState.proxyView = 'records'; supervisorState.recordEmployeeIds = []; supervisorState.employeeId = ''; supervisorState.page = 1; await spLoad(); return; }
    if (action === 'sp-proxy-view') { if (!['create', 'records'].includes(button.dataset.view)) return; supervisorState.proxyView = button.dataset.view; supervisorState.page = 1; await spLoad(); return; }
    if (action === 'sp-reset-form' || action === 'sp-cancel-form') { spPaint(); return; }
    if (action === 'sp-date') supervisorState.date = button.dataset.date;
    if (action === 'sp-kind') supervisorState.kind = button.dataset.kind;
    if (action === 'sp-page') supervisorState.page = Number(button.dataset.page);
    if (action === 'sp-month') {
        const date = new Date(`${supervisorState.month}-01T00:00:00Z`); date.setUTCMonth(date.getUTCMonth() + Number(button.dataset.offset));
        supervisorState.month = date.toISOString().slice(0, 7); supervisorState.date = `${supervisorState.month}-01`;
    }
    await spLoad();
};
const spPreviousChange = handleDashboardChange;
handleDashboardChange = async function handleSupervisorChange(event) {
    const target = event.target;
    if (target.id === 'workspace-switch' && typeof cotDiscardSettings === 'function' && !cotDiscardSettings()) { target.value = state.dashboard.role; return; }
    if (target.id === 'workspace-switch' && supervisorState.dirty) {
        if (!await spDiscard()) { target.value = state.dashboard.role; return; }
        supervisorState.dirty = false;
    }
    if (target.matches('[data-sp-employee], [data-sp-month]')) {
        if (supervisorState.busy) return;
        if (!await spDiscard()) {
            if (target.hasAttribute('data-sp-month')) target.value = supervisorState.month;
            else {
                const selectedIds = supervisorState.recordEmployeeIds || [];
                const field = target.closest('[data-paper-employee-field]');
                field.querySelectorAll('[data-paper-employee-checkbox]').forEach((input) => { input.checked = selectedIds.includes(input.value); });
                syncAdminPaperEmployeePicker(field);
            }
            return;
        }
        supervisorState.dirty = false; supervisorState.form = ''; supervisorState.page = 1;
        if (target.hasAttribute('data-sp-employee')) supervisorState.recordEmployeeIds = [...target.closest('[data-paper-employee-field]').querySelectorAll('[data-sp-employee]:checked')].map((input) => input.value);
        else { supervisorState.month = target.value; supervisorState.date = `${target.value}-01`; }
        await spLoad(); return;
    }
    if (target.matches('[data-paper-employee-height]')) return;
    if (target.matches('[data-paper-employee-department]')) return spPreviousChange(event);
    if (target.closest('[data-sp-form]')) {
        spSyncOvertime(target.closest('[data-sp-form="overtime"]'), target);
        if (supervisorState.busy) return;
        if (target.matches('[data-paper-employee-checkbox]')) await spPreviousChange(event);
        if (target.name === 'employeeIds') spSyncProxyApproval(target.closest('[data-sp-form]'));
        if (target.name === 'autoApproveEmployeeIds') spResetProxyConfirmation(target.closest('[data-sp-form]'));
        if (target.matches('[data-sp-mode], [name="reviewMode"], [data-paper-employee-checkbox]')) spSyncAssignment(target.closest('[data-sp-form]'));
        if (target.matches('[data-leave-meal-choice]')) leaveMealState(target.closest('[data-sp-form]')).selected[target.dataset.leaveMealChoice] = target.checked;
        else spLoadLeaveMeals(target.closest('[data-sp-form]')).catch(() => {});
        supervisorState.dirty = true; return;
    }
    return spPreviousChange(event);
};
async function spSave(operation, body) {
    const identity = supervisorState.identity, managing = ['assignments/batch', 'reviewers/batch'].includes(operation);
    if (!managing && !spCanWrite()) throw new Error('身份模擬無法送出代辦異動，請以主管本人登入。');
    const controls = [...(spRoot()?.querySelectorAll('input, select, button') || [])].map((input) => [input, input.disabled]);
    supervisorState.busy = true; controls.forEach(([input]) => { input.disabled = true; });
    try {
        const result = await requestJson(managing ? `/api/browser/supervisors/${operation}` : `/api/browser/employee/supervisor/${operation}`, { auth: true, method: 'POST', body });
        if (identity !== supervisorState.identity) return;
        supervisorState.dirty = false; supervisorState.form = '';
        let countsStale = false;
        if (['leave', 'overtime', 'leave/withdraw'].includes(operation)) {
            // Own-session events are ignored while saving. Refresh the review counts
            // and cached calendars before releasing the form for the next request.
            if (typeof cotInvalidateInbox === 'function') cotInvalidateInbox();
            try { await reloadDashboard('', 'info', { background: true }); }
            catch { countsStale = true; }
            if (identity !== supervisorState.identity) return;
        }
        supervisorState.busy = false;
        if (operation === 'reviewers/batch' && state.dashboard?.datasets?.leave) {
            state.dashboard.datasets.leave.approvalRoutes = result.routes.employees.flatMap((e) => e.supervisorIds.map((id) => ({ employee_id: e.id, supervisor_id: id })));
        }
        if (await spLoad()) {
            if (countsStale) spMessage(result.message + ' 待審數更新失敗，請重新整理工作台，無需重送。', 'info');
            else spMessage(result.message, 'success');
        }
    } finally {
        if (identity === supervisorState.identity) { supervisorState.busy = false; controls.forEach(([input, disabled]) => { if (input.isConnected) input.disabled = disabled; }); }
    }
}
const spPreviousSubmit = handleDashboardSubmit;
handleDashboardSubmit = async function handleSupervisorSubmit(event) {
    const form = event.target.closest('[data-sp-form]'); if (!form) return spPreviousSubmit(event);
    event.preventDefault(); if (supervisorState.busy) return;
    const fields = new FormData(form), operation = form.dataset.spForm, body = Object.fromEntries(fields);
    if (!['assignments/batch', 'reviewers/batch'].includes(operation) && !spCanWrite()) { spMessage('身份模擬無法送出代辦異動，請以主管本人登入。'); return; }
    if (operation === 'assignments/batch' || operation === 'reviewers/batch') {
        const review = operation === 'reviewers/batch';
        const plan = spAssignmentPlan(fields, review);
        const error = plan.error || (!plan.body.reason.trim() ? '請填寫設定原因。' :
            !fields.has(review ? 'confirmReview' : 'confirmAssignment') ? '請先核對預覽並勾選確認。' :
            plan.clearing && !plan.body.confirmClear ? '請另外確認清空主管。' : '');
        const report = (message) => {
            const label = form.querySelector?.('[data-sp-save-error]');
            if (label) label.textContent = message;
            spMessage(message);
        };
        if (error) { report(error); return; }
        try { await spSave(operation, plan.body); } catch (error) { report(error.message); }
        return;
    } else {
        body.employeeId = operation === 'leave/withdraw' ? fields.get('employeeId') : supervisorState.employeeId;
        if (operation !== 'leave/withdraw') {
            body.employeeIds = fields.getAll('employeeIds');
            if (!body.employeeIds.length || body.employeeIds.length > 100) { spMessage('請選擇 1 至 100 位代辦員工。'); return; }
        }
        if (operation === 'meals') { body.date = supervisorState.date; body.eating = body.eating === 'true'; body.version = supervisorState.data.meals.days.find((d) => d.date === body.date).version; }
        else if (operation === 'leave/withdraw') body.updatedAt = Number(body.updatedAt);
        else {
            body.confirmApproval = fields.has('confirmApproval');
            body.autoApproveEmployeeIds = fields.getAll('autoApproveEmployeeIds');
        }
    }
    try {
        let reasonSnapshot;
        if (operation === 'leave' || operation === 'overtime') {
            const reasons = typeof collectEmployeeReasons === 'function' ? collectEmployeeReasons(form) : null;
            if (reasons) { body.employeeReasons = reasons; body.reason = reasons[body.employeeIds[0]]; }
            else body.reason = validateOnlineRequestReason(operation, body.reason, 2000);
            if (typeof collectRequestDepartments === 'function') body.requestDepartmentIds = collectRequestDepartments(form);
            if (typeof employeeReasonsSnapshot === 'function') reasonSnapshot = employeeReasonsSnapshot(form);
        }
        if (operation === 'overtime') {
            spSyncOvertime(form);
            body.durationHours = form.elements.durationHours.value;
            body.breakMinutes = form.elements.breakMinutes.value;
            if (!body.durationHours) throw new Error('請填寫有效加班起訖；休息分鐘須為 0 以上整數，且小於總分鐘。');
            const source = overtimeBreakProvenance(form.dataset.overtimeBreakManual === 'true', body.breakMinutes);
            if (source) body.breakSource = source;
            if (typeof cotReviewForm === 'function') {
                const fingerprints = await cotReviewForm(form, body, body.employeeIds, 'employeeIds');
                if (!fingerprints || !form.isConnected || supervisorState.busy) return;
                body.conditionalReviewFingerprints = fingerprints;
            }
        }
        if (operation === 'leave') {
            if (!body.leaveTypeId) throw new Error('請選擇假別。');
            Object.assign(body, collectLeaveDays(form));
            await spLoadLeaveMeals(form);
            if (!form.isConnected) return;
            const latest = { ...collectLeaveDays(form), employeeIds: [...form.querySelectorAll('[name="employeeIds"]:checked')].map((input) => input.value) };
            if (leaveMealRequestKey(latest) !== leaveMealRequestKey(body)) throw new Error('代辦對象或時段已變更，請重新確認後送出。');
            requireLeaveMealOptionsReady(form, body);
            body.mealOptOuts = collectLeaveMealChoices(form, body);
        }
        if ((operation === 'leave' || operation === 'overtime') && typeof confirmPastRequestTiming === 'function') {
            if (!form.isConnected || supervisorState.busy) return;
            const identity = supervisorState.identity;
            const token = state.token;
            const confirmation = confirmPastRequestTiming(operation, body, form);
            if (confirmation !== true) {
                if (!await confirmation || !form.isConnected || state.token !== token || supervisorState.identity !== identity || supervisorState.busy || !spCanWrite()) return;
                const current = new FormData(form);
                const latest = operation === 'leave' ? collectLeaveDays(form) : Object.fromEntries(current);
                if (JSON.stringify(requestTimingPeriods(operation, latest)) !== JSON.stringify(requestTimingPeriods(operation, body)) ||
                    JSON.stringify(current.getAll('employeeIds')) !== JSON.stringify(body.employeeIds)) throw new Error('代辦對象或時段已變更，請重新確認後送出。');
            }
        }
        if (reasonSnapshot && employeeReasonsSnapshot(form) !== reasonSnapshot) throw new Error('事由或代辦對象已變更，請重新確認後送出。');
        if (operation === 'leave' || operation === 'overtime') {
            const current = new FormData(form);
            if (body.requestDepartmentIds && JSON.stringify(body.requestDepartmentIds) !== JSON.stringify(collectRequestDepartments(form))) {
                throw new Error('申請部門已變更，請重新核對後送出。');
            }
            if (!body.confirmApproval || !current.has('confirmApproval') ||
                JSON.stringify(current.getAll('autoApproveEmployeeIds')) !== JSON.stringify(body.autoApproveEmployeeIds) ||
                JSON.stringify(current.getAll('employeeIds')) !== JSON.stringify(body.employeeIds)) {
                throw new Error('請重新核對代辦員工與審核方式，勾選確認後再送出。');
            }
        }
        if (['leave', 'overtime'].includes(operation) && typeof confirmDepartmentSubmission === 'function') {
            if (!await confirmDepartmentSubmission(form, operation, body)) return;
        }
        await spSave(operation === 'meals' ? 'meals/choice' : operation, body);
    } catch (error) { if (operation === 'overtime' && typeof cotResetForm === 'function') cotResetForm(form); spMessage(error.message); if (operation === 'leave') spLoadLeaveMeals(form, true).catch(() => {}); }
};
const spPreviousSync = handleRealtimeSyncMessage;
handleRealtimeSyncMessage = async function handleSupervisorSync(payload) {
    if (['supervisorAssignments', 'employees', 'leaveSettings'].includes(payload?.type)) {
        if (payload.self === true && (supervisorState.busy || (typeof rdSettings !== 'undefined' && rdSettings.saving))) return;
        if (typeof rdSettings !== 'undefined' && (payload.type === 'employees' || payload.type === 'leaveSettings')) {
            if (!document.getElementById('review-department-settings')) rdSettings.data = null;
            else if (!supervisorState.dirty && !rdSettings.saving) { await rdLoadSettings(); return; }
        }
        if (spRoot() && supervisorState.dirty) { spMessage('主管設定或名冊有異動，請先確認並重新整理；未儲存內容已保留。', 'info'); return; }
        supervisorState.data = null; supervisorState.assignments = null; supervisorState.routes = null; supervisorState.sequence += 1;
        if (spRoot() && !supervisorState.busy) { supervisorState.dirty = false; supervisorState.form = ''; await spLoad(); return; }
        if (payload.type === 'supervisorAssignments') return reloadDashboard('', 'info', { background: true });
    }
    if (spRoot() && ['leaveRequests', 'overtimeRequests', 'meals'].includes(payload?.type)) {
        if (payload.self === true || supervisorState.busy) return;
        if (supervisorState.dirty) { spMessage('資料有異動，請先儲存或重新整理確認。', 'info'); return; }
        await spLoad(); return;
    }
    return spPreviousSync(payload);
};
document.addEventListener('input', (event) => {
    if (event.target.matches('[data-sp-list-search]')) { spUpdateList(event.target.closest('[data-sp-list]')); return; }
    if (!supervisorState.busy && !event.target.matches('[data-paper-employee-search], [data-paper-employee-height]') && event.target.closest('[data-sp-form]')) supervisorState.dirty = true;
    if (!supervisorState.busy) spSyncOvertime(event.target.closest('[data-sp-form="overtime"]'), event.target);
    if (!supervisorState.busy) spLoadLeaveMeals(event.target.closest('[data-sp-form="leave"]')).catch(() => {});
});
document.addEventListener('click', (event) => {
    if (event.target.closest?.('[data-leave-meal-retry]')) { const form = event.target.closest('[data-sp-form="leave"]'); if (form) { event.preventDefault(); spLoadLeaveMeals(form, true).catch(() => {}); } }
});
const spPreviousLogout = handleLogout;
handleLogout = function logoutWithSupervisorCleanup(...args) {
    (document.querySelectorAll?.('.sp-reasons-dialog') || []).forEach((dialog) => { dialog.close(); dialog.remove(); });
    Object.assign(supervisorState, { identity: '', data: null, assignments: null, routes: null, dirty: false, loading: false, busy: false, error: '', sequence: supervisorState.sequence + 1 });
    return spPreviousLogout(...args);
};
function spCanView() { return Boolean(state.dashboard?.supervisorProxy?.canView || state.dashboard?.supervisorProxy?.canUse); }
function spCanWrite() { return Boolean(state.dashboard?.supervisorProxy?.canUse); }
function spPresets() { return supervisorState.data?.reasonPresets || { values: ['員工不便操作，主管代為申請', '依員工通知，主管協助登記'], revision: 0, canEdit: false }; }
function spReasonField(name) {
    return `<div class="field sp-reason-field"><div class="sp-reason-label"><label for="sp-${name}">代辦原因</label><div class="sp-reason-pills">${spPresets().values.map((value, index) => `<button type="button" class="sp-reason-pill" data-action="sp-reason-preset" data-field="${name}" data-index="${index}">${spEscape(value)}</button>`).join('')}</div>${spButton('reason-settings', '管理常用原因')}</div><input id="sp-${name}" name="${name}" type="text" maxlength="500" required></div>`;
}
function spSyncOvertime(form, target) {
    if (form?.dataset?.spForm !== 'overtime') return;
    const f = form.elements;
    if (!f?.startDate || !f.startTime || !f.endDate || !f.endTime || !f.durationHours || !f.breakMinutes) return;
    applyOvertimeDateDefaults(form, target);
    if (target === f.breakMinutes) form.dataset.overtimeBreakManual = 'true';
    if (form.dataset.overtimeBreakManual !== 'true') {
        f.breakMinutes.value = String(overtimeDefaultBreakMinutes(f.startDate.value, f.startTime.value, f.endDate.value, f.endTime.value));
    }
    const start = new Date(`${f.startDate.value}T${f.startTime.value}:00+08:00`).getTime(), end = new Date(`${f.endDate.value}T${f.endTime.value}:00+08:00`).getTime();
    const minutes = (end - start) / 60000;
    const rest = Number(f.breakMinutes.value);
    const valid = /^\d+$/.test(f.breakMinutes.value) && Number.isSafeInteger(rest) && rest >= 0 && Number.isFinite(minutes) && rest < minutes;
    f.durationHours.value = valid ? String(Math.floor((minutes - rest) * 100 / 60) / 100) : '';
    f.breakMinutes.setCustomValidity?.(valid ? '' : '休息分鐘須為 0 以上的整數，且小於加班起訖總分鐘。');
}
function spOpenReasons() {
    if (document.querySelector('.sp-reasons-dialog')) return;
    const identity = supervisorState.identity, presets = spPresets(), editable = spCanWrite() && presets.canEdit;
    const dialog = document.createElement('dialog'); dialog.className = 'sp-reasons-dialog'; dialog.setAttribute('aria-labelledby', 'sp-reasons-title');
    dialog.innerHTML = `<form><h3 id="sp-reasons-title">管理常用原因</h3><p>請設定兩個常用代辦原因。</p>${presets.values.map((value, i) => `<label class="field" for="sp-preset-${i}"><span>常用原因 ${i + 1}</span><input id="sp-preset-${i}" name="preset${i}" value="${spEscape(value)}" maxlength="500" required></label>`).join('')}<p class="inline-message" role="status" aria-live="polite"></p>${!editable ? '<p>身份模擬只能試填，無法儲存設定。</p>' : ''}<div class="inline-actions"><button type="submit" class="primary-btn" ${!editable ? 'disabled' : ''}>儲存常用原因</button><button type="button" class="outline-btn" data-close>關閉</button></div></form>`;
    let saving = false;
    const close = () => { if (!saving) { dialog.close(); dialog.remove(); } };
    dialog.querySelector('[data-close]').addEventListener('click', close);
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
    dialog.querySelector('form').addEventListener('submit', async (event) => {
        event.preventDefault(); if (saving || !editable || !spCanWrite() || identity !== supervisorState.identity) return;
        const values = [0, 1].map((i) => dialog.querySelector(`[name="preset${i}"]`).value.trim());
        const message = dialog.querySelector('[role="status"]');
        if (values.some((value) => !value)) { message.textContent = '請填寫兩個常用原因。'; return; }
        saving = true; dialog.querySelectorAll('button, input').forEach((input) => { input.disabled = true; });
        try {
            const result = await requestJson('/api/browser/employee/supervisor/reason-presets', { auth: true, method: 'POST', body: { values, revision: presets.revision } });
            if (identity !== supervisorState.identity || !dialog.isConnected) return;
            supervisorState.data.reasonPresets = result.reasonPresets;
            // Update only the pills so that application drafts and dirty state remain intact.
            spRoot()?.querySelectorAll('[data-action="sp-reason-preset"]').forEach((button) => { button.textContent = result.reasonPresets.values[Number(button.dataset.index)]; });
            saving = false; close();
        } catch (error) { if (identity === supervisorState.identity && dialog.isConnected) message.textContent = error.message; }
        finally { saving = false; if (identity === supervisorState.identity && dialog.isConnected) dialog.querySelectorAll('button, input').forEach((input) => { input.disabled = false; }); }
    });
    document.body.append(dialog); dialog.showModal();
}
