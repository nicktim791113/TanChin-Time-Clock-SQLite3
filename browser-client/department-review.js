/* Shared inline confirmation for supervisor decisions and leave final review. */
function renderAnnualAdvanceNotices(notices, showWarning = true) {
    const rows = (Array.isArray(notices) ? notices : [notices]).filter(n => n && typeof n === 'object' && (n.label || n.warning));
    return rows.map(row => showWarning ? row : { year: row.year, label: row.label }).map(n => `<div class="annual-advance-notice ${n.exceeded || n.insufficient || n.warning ? 'annual-advance-notice-warning' : ''}" ${n.exceeded || n.insufficient || n.warning ? 'role="alert"' : 'role="note"'}>${n.year != null ? `<span class="annual-advance-notice-year">${escapeHtml(String(n.year))} 年</span>` : ''}${n.label ? `<strong>${escapeHtml(String(n.label))}</strong>` : ''}${n.warning ? `<p>${escapeHtml(String(n.warning))}</p>` : ''}</div>`).join('');
}
let departmentReviewActive = null;
function departmentReviewIdentity() {
    return JSON.stringify([state.token, state.dashboard?.role, state.dashboard?.user?.id, Boolean(state.dashboard?.impersonation?.active)]);
}
function departmentReviewDepartments(kind, row) {
    return `<small class="department-review-departments">所屬部門：${escapeHtml(row.employeeDepartment || row.department || '未記錄')}<br>${kind === 'leave' ? '請假' : '加班'}部門：${escapeHtml(row.requestDepartmentName || '未填')}</small>`;
}
function departmentReviewNotice(notice) {
    return notice && notice.code !== 'matched' ? `<p class="department-review-notice" role="alert">${escapeHtml(notice.message || '請確認申請部門及工作內容。')}</p>` : '';
}
function departmentReviewCancel() {
    const active = departmentReviewActive;
    if (!active || active.busy) return;
    active.cancelled = true;
    (active.row || active.panel).remove();
    active.controls.forEach(control => { control.disabled = false; });
    departmentReviewActive = null;
    active.button.focus?.();
}
async function departmentReviewDecision(button, kind, role) {
    if (departmentReviewActive?.busy) return;
    departmentReviewCancel();
    const stack = button.closest('.review-action-stack');
    if (!stack) return;
    const commentInput = stack.querySelector(`[data-${kind}-review-comment]`);
    const decision = button.dataset.decision === 'approved' ? 'approved' : 'rejected';
    const comment = commentInput?.value?.trim() || '';
    if (decision === 'rejected' && !comment) {
        setMessage(ui.dashboardMessage, '駁回前請先填寫原因。', 'error'); commentInput?.focus(); return;
    }
    const path = role === 'admin' ? '/api/browser/admin/leave/final-decision' : `/api/browser/employee/${kind}/supervisor-decision`;
    const body = { requestId: button.dataset.id, decision, comment };
    const identity = departmentReviewIdentity();
    const panel = document.createElement('section');
    panel.className = 'department-review-confirmation';
    panel.setAttribute('aria-label', '確認審核決定');
    panel.setAttribute('aria-live', 'polite');
    panel.textContent = '正在核對申請及部門…';
    const parent = stack.closest?.('tr');
    let row;
    if (parent && !parent.classList.contains('rc-expanded-row')) {
        row = document.createElement('tr');
        row.className = 'department-review-row';
        const cell = row.insertCell();
        cell.colSpan = parent.cells.length;
        cell.append(panel);
        parent.after(row);
    } else {
        stack.append(panel);
    }
    const active = { panel, row, button, controls: [...stack.querySelectorAll('button')].filter(control => !panel.contains(control)), busy: false, cancelled: false };
    departmentReviewActive = active;
    active.controls.forEach(control => { control.disabled = true; });
    const live = () => departmentReviewActive === active && !active.cancelled && panel.isConnected && identity === departmentReviewIdentity();
    try {
        const response = await requestJson(path, { method: 'POST', auth: true, body: { ...body, previewDecision: true } });
        if (!live()) { if (departmentReviewActive === active) departmentReviewCancel(); return; }
        const preview = response.data?.decisionConfirmation ? response.data : response;
        if (!preview.decisionConfirmation) throw new Error('缺少最新確認資訊，請重新點選。');
        const warning = decision === 'approved' && role !== 'admin' && preview.departmentNotice?.code !== 'matched';
        panel.innerHTML = `<strong>${decision === 'approved' ? '核准' : '駁回'}前請核對</strong><p>${escapeHtml(preview.employeeId || '')} ${escapeHtml(preview.employeeName || '')}</p><p>${escapeHtml(preview.startAt || '')} 至 ${escapeHtml(preview.endAt || '')}</p><p>${kind === 'leave' ? '請假' : '加班'}部門：${escapeHtml(preview.departmentNotice?.requestDepartmentName || '未填')}</p>${warning ? departmentReviewNotice(preview.departmentNotice) : ''}${kind === 'leave' ? renderAnnualAdvanceNotices(preview.advanceNotices) : ''}<p>${escapeHtml(preview.effect || '')}</p>${comment ? `<p>備註：${escapeHtml(comment)}</p>` : ''}<div class="department-review-confirm-buttons"><button type="button" class="outline-btn" data-department-review-cancel>取消</button><button type="button" class="primary-btn" data-department-review-confirm disabled>${decision === 'rejected' ? '確認駁回' : warning ? '仍要核准' : '確認核准'}</button></div>`;
        const confirm = panel.querySelector('[data-department-review-confirm]');
        const cancel = panel.querySelector('[data-department-review-cancel]');
        panel.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        const readyAt = Date.now() + 500;
        setTimeout(() => { if (live()) confirm.disabled = false; }, 500);
        cancel.addEventListener('click', departmentReviewCancel);
        confirm.addEventListener('click', async () => {
            if (!live() || active.busy || Date.now() < readyAt) return;
            if ((commentInput?.value?.trim() || '') !== comment) {
                departmentReviewCancel(); setMessage(ui.dashboardMessage, '備註已變更，請重新點選審核決定。', 'error'); return;
            }
            active.busy = true; confirm.disabled = true; cancel.disabled = true;
            try {
                const result = await requestJson(path, { method: 'POST', auth: true, body: { ...body, decisionConfirmation: preview.decisionConfirmation } });
                if (!live()) {
                    if (departmentReviewActive === active) departmentReviewActive = null;
                    return;
                }
                departmentReviewActive = null;
                if (result.data?.dashboard) renderDashboard(result.data.dashboard);
                else await reloadDashboard('審核完成。', 'success');
                setMessage(ui.dashboardMessage, result.message || '審核完成。', 'success');
            } catch (error) {
                active.busy = false;
                if (live()) { departmentReviewCancel(); setMessage(ui.dashboardMessage, `${error.message} 請重新點選審核決定。`, 'error'); }
            }
        });
    } catch (error) {
        if (live()) { departmentReviewCancel(); setMessage(ui.dashboardMessage, error.message, 'error'); }
    }
}
document.addEventListener('keydown', event => { if (event.key === 'Escape' && departmentReviewActive) { event.preventDefault(); departmentReviewCancel(); } });
