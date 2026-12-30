/* Shared optional request department fields. Drafts belong to the current form/session. */
const departmentFormStates = new WeakMap();
function departmentFormsMarkup(batch, kind) {
    const label = kind === 'leave' ? '請假' : kind === 'overtime' ? '加班' : '申請';
    return `<section class="department-forms span-full" data-department-forms="${batch ? 'batch' : 'self'}"><label class="field"><span>${batch ? '本批共用' : ''}${label}部門（選填）</span><input type="search" data-department-search placeholder="搜尋部門" aria-label="搜尋申請部門"><select name="requestDepartmentId" aria-label="申請部門"><option value="">不填</option></select></label><button type="button" class="outline-btn" data-department-own>帶入${batch ? '各自所屬' : '本人'}部門</button><p>請選本次申請的實際部門，未選仍可送出，主管核准時會收到提醒。</p><p data-department-status role="status"></p><div data-department-people></div></section>`;
}
function departmentEmployeeMarkup(kind, draft) {
    return departmentFormsMarkup(false, kind).replace('data-department-forms="self"', 'data-department-forms="self" data-department-kind="' + kind + '" data-department-saved="' + escapeHtml(draft.requestDepartmentId || '') + '"').replace('name="requestDepartmentId"', 'name="requestDepartmentId" data-er-field="requestDepartmentId" data-kind="' + kind + '"');
}
function departmentFormState(form) {
    if (!departmentFormStates.has(form)) departmentFormStates.set(form, { departments: [], overrides: {}, ready: false });
    return departmentFormStates.get(form);
}
function departmentFormIds(form) { return [...form.querySelectorAll('[name="employeeIds"]:checked')].map(node => node.value); }
function resolveRequestDepartments(ids, common, overrides) {
    return Object.fromEntries(ids.map(id => [id, Object.hasOwn(overrides, id) ? overrides[id] : common]));
}
function collectRequestDepartment(form) { return form.querySelector('[name="requestDepartmentId"]')?.value || ''; }
function collectRequestDepartments(form) { return resolveRequestDepartments(departmentFormIds(form), collectRequestDepartment(form), departmentFormState(form).overrides); }
function departmentFormStaff() { return typeof supervisorState !== 'undefined' ? supervisorState.data?.employees || [] : []; }
function departmentFormOptions(rows, selected, inherit) {
    return `${inherit ? '<option value="__inherit__">沿用共用</option>' : ''}<option value="">本筆不填</option>${rows.map(row => `<option value="${escapeHtml(row.id)}"${row.id === selected ? ' selected' : ''}>${escapeHtml(row.name)}</option>`).join('')}`;
}
function syncDepartmentPeople(form) {
    const host = form?.querySelector('[data-department-forms="batch"]'); if (!host) return;
    const draft = departmentFormState(form), result = collectRequestDepartments(form);
    const ids = departmentFormIds(form);
    const slots = new Map([...form.querySelectorAll('[data-department-for]')].map(el => [el.dataset.departmentFor, el]));
    const fallback = host.querySelector('[data-department-people]');
    fallback.replaceChildren();
    for (const id of ids) {
        const employee = departmentFormStaff().find(row => row.id === id);
        const value = Object.hasOwn(draft.overrides, id) ? draft.overrides[id] : '__inherit__';
        const target = slots.get(id);
        const label = document.createElement('label');
        label.className = 'department-person';
        label.innerHTML = `${target ? '' : `<span>${escapeHtml(id)} ${escapeHtml(employee?.name || '')}</span>`}
            <select data-department-person="${escapeHtml(id)}" aria-label="${escapeHtml(id)}申請部門">${departmentFormOptions(draft.departments, value, true)}</select>
            <small>送出預覽：${escapeHtml(draft.departments.find(row => row.id === result[id])?.name || '未填')}</small>`;
        label.querySelector('select').value = value;
        if (target) target.replaceChildren(label);
        else fallback.append(label);
    }
}
async function initializeDepartmentForm(form) {
    const host = form?.querySelector('[data-department-forms]'); if (!host || host.dataset.initialized) return;
    host.dataset.initialized = 'true'; const token = state.token, draft = departmentFormState(form);
    try {
        const response = await requestJson('/api/browser/review-departments/options', { auth: true });
        if (!form.isConnected || state.token !== token) return;
        draft.departments = response.departments || response.data?.departments || []; draft.ready = true;
        const select = host.querySelector('[name="requestDepartmentId"]'), previous = host.dataset.departmentSaved || select.value;
        select.innerHTML = departmentFormOptions(draft.departments, previous, false); select.value = previous;
        host.querySelector('[data-department-status]').textContent = ''; syncDepartmentPeople(form);
    } catch { if (form.isConnected) host.querySelector('[data-department-status]').textContent = '部門清單載入失敗；可留空送出，重新整理前請保留已填內容。'; }
}
function captureDepartmentForm(form) {
    if (!form?.querySelector('[data-department-forms]')) return null;
    return { common: collectRequestDepartment(form), ...departmentFormState(form), overrides: { ...departmentFormState(form).overrides } };
}
function restoreDepartmentForm(form, saved) {
    if (!saved || !form?.querySelector('[data-department-forms]')) return;
    departmentFormStates.set(form, saved);
    const select = form.querySelector('[name="requestDepartmentId"]'); select.innerHTML = departmentFormOptions(saved.departments, saved.common, false); select.value = saved.common;
    syncDepartmentPeople(form);
}
const departmentPreviewBusy = new WeakSet();
async function confirmDepartmentSubmission(form, operation, body) {
    if (departmentPreviewBusy.has(form)) return false;
    departmentPreviewBusy.add(form);
    try { return await reviewDepartmentSubmission(form, operation, body); }
    finally { departmentPreviewBusy.delete(form); }
}
async function reviewDepartmentSubmission(form, operation, body) {
    if (!body.autoApproveEmployeeIds?.length) return true;
    const token = state.token, identity = supervisorState.identity;
    const snapshot = () => JSON.stringify({ fields: [...new FormData(form)], departments: collectRequestDepartments(form), reasons: typeof employeeReasonsSnapshot === 'function' ? employeeReasonsSnapshot(form) : null });
    const before = snapshot();
    const response = await requestJson(`/api/browser/employee/supervisor/${operation}`, { auth: true, method: 'POST', body: { ...body, previewDepartments: true } });
    const current = () => form.isConnected && state.token === token && supervisorState.identity === identity && !supervisorState.busy && spCanWrite() && before === snapshot();
    if (!current()) throw new Error('申請內容或登入身分已變更，請重新確認後送出。');
    const preview = response.data || response;
    if (preview.departmentWarnings?.length) {
        const accepted = await departmentWarningDialog(preview.departmentWarnings);
        if (!accepted) return false;
        if (!current()) throw new Error('申請內容已變更，請重新確認部門與審核方式。');
    }
    if (typeof preview.departmentConfirmation !== 'string' || !preview.departmentConfirmation) throw new Error('部門核對憑證缺少，請重新送出以核對最新設定。');
    body.departmentConfirmation = preview.departmentConfirmation;
    return true;
}
function departmentWarningDialog(warnings) {
    return new Promise(resolve => {
        const dialog = document.createElement('dialog'); dialog.className = 'department-warning-dialog'; dialog.departmentSessionToken = state.token;
        dialog.innerHTML = `<h3>自動通過前核對申請部門</h3><ul>${warnings.map(row => `<li>${escapeHtml(row.employeeId)} ${escapeHtml(row.employeeName || '')} · ${escapeHtml(row.requestDepartmentName || '未填部門')}：${escapeHtml(row.message || '')}</li>`).join('')}</ul><div class="inline-actions"><button type="button" data-department-cancel>取消，保留草稿</button><button type="button" data-department-confirm>已核對，仍要送出</button></div>`;
        let done = false; const finish = value => { if (done) return; done = true; dialog.close(); dialog.remove(); resolve(value); };
        dialog.querySelector('[data-department-cancel]').onclick = () => finish(false);
        dialog.querySelector('[data-department-confirm]').onclick = () => finish(true);
        dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
        document.body.append(dialog); dialog.showModal();
    });
}
function mountDepartmentForms() {
    document.querySelectorAll('.department-warning-dialog').forEach(dialog => { if (dialog.departmentSessionToken !== state.token) dialog.dispatchEvent(new Event('cancel', { cancelable: true })); });
    document.querySelectorAll('[data-department-forms]').forEach(host => initializeDepartmentForm(host.closest('form')));
}
if (typeof document !== 'undefined') {
    new MutationObserver(mountDepartmentForms).observe(document.documentElement, { childList: true, subtree: true });
    mountDepartmentForms();
    document.addEventListener('change', event => {
        const form = event.target.closest('form'); if (!form?.querySelector('[data-department-forms]')) return;
        if (event.target.dataset.departmentPerson) {
            const overrides = departmentFormState(form).overrides, id = event.target.dataset.departmentPerson;
            if (event.target.value === '__inherit__') delete overrides[id]; else overrides[id] = event.target.value;
        }
        if (event.target.name === 'employeeIds' || event.target.name === 'requestDepartmentId' || event.target.dataset.departmentPerson) {
            const changedId = event.target.dataset.departmentPerson;
            syncDepartmentPeople(form);
            if (changedId) [...form.querySelectorAll('[data-department-person]')].find(s => s.dataset.departmentPerson === changedId)?.focus({ preventScroll: true });
            if (typeof spResetProxyConfirmation === 'function' && form.dataset.spForm) spResetProxyConfirmation(form);
        }
    });
    document.addEventListener('input', event => {
        if (!event.target.matches('[data-department-search]')) return;
        const host = event.target.closest('[data-department-forms]'), query = event.target.value.trim().toLocaleLowerCase();
        host.querySelectorAll('[name="requestDepartmentId"] option').forEach(option => { option.hidden = !!option.value && !option.textContent.toLocaleLowerCase().includes(query); });
    });
    document.addEventListener('click', event => {
        const button = event.target.closest('[data-department-own]'); if (!button) return;
        const form = button.closest('form'), draft = departmentFormState(form), batch = form.querySelector('[data-department-forms]').dataset.departmentForms === 'batch';
        const own = employee => draft.departments.find(row => row.id === employee?.departmentId || row.name === employee?.department)?.id || '';
        if (batch) { const staff = departmentFormStaff(); departmentFormIds(form).forEach(id => { draft.overrides[id] = own(staff.find(row => row.id === id)); }); syncDepartmentPeople(form); }
        else { const select = form.querySelector('[name="requestDepartmentId"]'); select.value = own(state.dashboard?.user); select.dispatchEvent(new Event('input', { bubbles: true })); select.dispatchEvent(new Event('change', { bubbles: true })); }
        if (batch) supervisorState.dirty = true;
        if (batch && typeof spResetProxyConfirmation === 'function') spResetProxyConfirmation(form);
    });
}
if (typeof module !== 'undefined') module.exports = { resolveRequestDepartments };
