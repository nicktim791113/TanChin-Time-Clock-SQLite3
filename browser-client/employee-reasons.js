const employeeReasonDrafts = new WeakMap();
function employeeReasonIds(form) {
    return [...form.querySelectorAll('[name="employeeIds"]:checked')].map(input => input.value);
}
function employeeReasonState(form) {
    if (!employeeReasonDrafts.has(form)) employeeReasonDrafts.set(form, new Map());
    return employeeReasonDrafts.get(form);
}
function employeeReasonValid(value, online) {
    return online ? [...value.trim().replace(/\s/gu, '')].length >= 5 : Boolean(value.trim());
}
function syncEmployeeReasons(form) {
    const host = form?.querySelector('[data-employee-reasons]');
    if (!host) return;
    const ids = employeeReasonIds(form), multi = ids.length > 1 && !form.dataset.correctionRequestId;
    const common = form.elements.namedItem('reason');
    const online = host.dataset.employeeReasons === 'online';
    const drafts = employeeReasonState(form);
    const previous = JSON.parse(host.dataset.previousIds || '[]');
    if (previous.length === 1) drafts.set(previous[0], common.value);
    if (ids.length === 1 && drafts.has(ids[0])) common.value = drafts.get(ids[0]);
    host.dataset.previousIds = JSON.stringify(ids);
    const label = common.closest('label')?.querySelector('span');
    if (label) {
        host.dataset.originalLabel ||= label.innerHTML;
        if (multi) label.textContent = '共用事由（選填，套用至下方）';
        else label.innerHTML = host.dataset.originalLabel;
    }
    common.required = online && !multi;
    if (online) common.minLength = multi ? 0 : 5;
    host.hidden = !multi;
    if (!multi) {
        host.replaceChildren();
        if (online && typeof syncDepartmentPeople === 'function') syncDepartmentPeople(form);
        return;
    }
    const staff = state.dashboard?.role === 'employee' ? supervisorState.data?.employees || [] : state.dashboard?.datasets?.employees || [];
    const filled = ids.filter(id => employeeReasonValid(drafts.get(id) || '', online)).length;
    host.innerHTML = `<div class="employee-reason-toolbar"><strong>每人事由 · 已填 ${filled}／${ids.length} · 待填 ${ids.length - filled}</strong><button type="button" class="outline-btn" data-employee-reason-apply>套用到尚未填寫的人員</button></div>
        <div class="employee-reason-list">${ids.map(id => `<div class="employee-reason-item"><label class="employee-reason-row"><span>${escapeHtml(id)} ${escapeHtml(staff.find(row => row.id === id)?.name || '')}</span><textarea data-employee-reason-id="${escapeHtml(id)}" rows="2" ${online ? 'maxlength="2000"' : ''} aria-label="${escapeHtml(id)}事由" placeholder="${online ? '至少 5 個非空白字元' : '請填寫事由'}">${escapeHtml(drafts.get(id) || '')}</textarea><small data-employee-reason-error></small></label>${online ? `<div data-department-for="${escapeHtml(id)}"></div>` : ''}</div>`).join('')}</div>`;
    if (online && typeof syncDepartmentPeople === 'function') syncDepartmentPeople(form);
}
function collectEmployeeReasons(form) {
    const host = form?.querySelector('[data-employee-reasons]');
    if (!host) return null;
    const ids = employeeReasonIds(form);
    if (ids.length < 2 || form.dataset.correctionRequestId) return null;
    const drafts = employeeReasonState(form), reasons = {};
    let first;
    for (const id of ids) {
        const value = host.dataset.employeeReasons === 'online' ? (drafts.get(id) || '').trim().slice(0, 2000) : (drafts.get(id) || '').trim();
        const error = employeeReasonValid(value, host.dataset.employeeReasons === 'online') ? '' :
            host.dataset.employeeReasons === 'online' ? '請填至少 5 個非空白字元。' : '請填寫此人的事由。';
        const input = [...host.querySelectorAll('[data-employee-reason-id]')].find(node => node.dataset.employeeReasonId === id);
        if (input) { input.setAttribute('aria-invalid', String(Boolean(error))); input.closest('label').querySelector('small').textContent = error; }
        if (error) first ||= input || true;
        reasons[id] = value;
    }
    if (first) { first.focus?.(); throw new Error('請核對每位員工的事由，逐人欄位已標示待修正內容。'); }
    return reasons;
}
function employeeReasonsSnapshot(form) {
    return JSON.stringify({ ids: employeeReasonIds(form), reasons: collectEmployeeReasons(form), common: form.elements.namedItem('reason').value,
        proxyReason: form.elements.namedItem('proxyReason')?.value });
}
function employeeReasonsMarkup(mode) { return `<section data-employee-reasons="${mode}" class="employee-reasons span-full paper-span-12" hidden></section>`; }
function captureEmployeeReasons(form) {
    if (!form?.querySelector('[data-employee-reasons]')) return null;
    const ids = employeeReasonIds(form);
    if (ids.length === 1) employeeReasonState(form).set(ids[0], form.elements.namedItem('reason').value);
    return { ids, common: form.elements.namedItem('reason').value, drafts: [...employeeReasonState(form)], departments: typeof captureDepartmentForm === 'function' ? captureDepartmentForm(form) : null };
}
function restoreEmployeeReasons(form, saved) {
    if (!form || !saved) return;
    form.querySelectorAll('[name="employeeIds"]').forEach(input => { input.checked = saved.ids.includes(input.value); });
    form.elements.namedItem('reason').value = saved.common;
    employeeReasonDrafts.set(form, new Map(saved.drafts));
    syncEmployeeReasons(form);
    if (typeof restoreDepartmentForm === 'function') restoreDepartmentForm(form, saved.departments);
}
document.addEventListener('input', event => {
    const input = event.target, id = input.dataset.employeeReasonId;
    if (!id) {
        if (['reason', 'proxyReason'].includes(input.name) && input.closest('form')?.querySelector('[data-employee-reasons]') && typeof cotResetForm === 'function') cotResetForm(input.closest('form'));
        return;
    }
    const form = input.closest('form');
    employeeReasonState(form).set(id, input.value);
    input.removeAttribute('aria-invalid');
    input.closest('label').querySelector('small').textContent = '';
    const host = form.querySelector('[data-employee-reasons]'), ids = employeeReasonIds(form);
    const filled = ids.filter(key => employeeReasonValid(employeeReasonState(form).get(key) || '', host.dataset.employeeReasons === 'online')).length;
    host.querySelector('strong').textContent = `每人事由 · 已填 ${filled}／${ids.length} · 待填 ${ids.length - filled}`;
    if (typeof cotResetForm === 'function') cotResetForm(form);
});
document.addEventListener('change', event => {
    if (event.target.name === 'employeeIds') syncEmployeeReasons(event.target.closest('form'));
});
document.addEventListener('click', event => {
    const apply = event.target.closest?.('[data-employee-reason-apply]');
    if (apply) {
        const form = apply.closest('form'), drafts = employeeReasonState(form), common = form.elements.namedItem('reason').value;
        employeeReasonIds(form).forEach(id => { if (!(drafts.get(id) || '').trim()) drafts.set(id, common); });
        syncEmployeeReasons(form);
        if (typeof cotResetForm === 'function') cotResetForm(form);
    }
    const picker = event.target.closest?.('[data-action="paper-select-visible-employees"],[data-action="paper-clear-employees"]');
    if (picker) queueMicrotask(() => syncEmployeeReasons(picker.closest('form')));
});
