/* Enrollment is a separate, explicit decision. No writes on navigation. */
function renderAnnualReportPanel() {
    const canStart =
        !state.dashboard?.impersonation?.active &&
        hasCurrentAdminPermission('admin.leave.entitlements.grant') &&
        hasCurrentAdminPermission('admin.leave.entitlements.policy.manage');
    return `<section class="al-workspace" data-al-direct>
        ${canStart ? '<div class="ala-direct"><span>首次使用可先預覽全公司，確認後才會入帳。</span><button type="button" class="outline-btn" data-ala-open>自動給假設定</button></div>' : ''}
        ${alReportView()}</section>`;
}
function alAutomationView() {
    const status = alState.data.automation || {},
        cfg = status.config;
    const draft = alState.drafts.auto || {},
        preview = draft.preview;
    const year = draft.year || cfg?.year || Math.max(Number(alState.data.today.slice(0, 4)), 2027);
    const policies = alState.data.policies || [];
    const selected =
        draft.policyId || cfg?.policyId || policies.filter((p) => p.effectiveFrom <= year + '-01-01').at(-1)?.id;
    const policy = policies.find(p => p.id === selected) || {};
    const advance = alIsAdvance(preview?.config || policy), needsPrior = advance;
    const excluded = new Set(draft.exclude || cfg?.exclude || []);
    const locked = cfg ? 'disabled' : '';
    const rows = preview?.rows || status.rows || [];
    const issues = rows.filter((r) => r.status !== 'ready' || r.warning);
    const shown = draft.issuesOnly ? issues : rows;
    const display = (n) => (n == null ? '—' : Number(n).toLocaleString('zh-TW', { maximumFractionDigits: 2 }));
    const renderRow = (r) => `<tr><td>${alEsc(r.employeeId)} ${alEsc(r.name)}</td><td>${alEsc(r.hireDate || '—')}</td>
        <td class="${r.status === 'ready' ? 'ala-ok' : 'ala-review'}">${r.status === 'ready' ? '正常' : '另行核對'}</td>
        ${preview ? [r.grant, r.used, r.held, r.available].map((n) => '<td>' + display(n) + '</td>').join('') : ''}
        <td class="al-wrap">${alEsc(r.warning || '—')}${(r.sources || []).map(source => '<div class="al-auto-source">'+alEsc(source.eventKey === 'm6' ? '滿半年' : source.eventKey)+'：可用／預給 '+alEsc(source.availableFrom || source.acquisitionDate)+'；法定取得 '+alEsc(source.acquisitionDate)+'；'+alEsc(alExact(source.hours))+' 小時</div>').join('')}</td></tr>`;
    return `<section class="ala">
        <div class="ala-title"><div><h4>${cfg ? '自動給假設定' : '首次啟用特休管理'}</h4>
        <p>${cfg ? '上次處理 ' + alEsc(cfg.lastRun) + ' · ' + (cfg.enabled ? '已啟用，到期自動入帳' : '已暫停，確認後恢復') : '先試算所有員工。正常人員可一次建立，例外另列。'}</p></div>
        ${cfg?.enabled ? '<button type="button" class="outline-btn" data-ala-action="pause">暫停自動給假</button>' : ''}</div>
        ${alAdvanceNote(policy)}<p class="ala-tip">從 ${alEsc(year)}/01/01 開始，年資仍從原到職日計算。${advance ? '此為公司整筆／元旦預給，舊年須確已整筆給、全數結清且無遞延。' : '前一年度已結清的餘額不再帶入，跨年分配給本年度的時數仍會保留。'}已核准及待審的本期假單會自動扣抵。</p>
        ${
            !policies.length
                ? '<p>尚無特休制度，請先到「制度版本」確認適用方式。</p>'
                : `<form data-ala-plan>
          <div class="ala-grid">
          ${alField('啟用年度（1 月 1 日）', 'year', year, 'number', 'required min="2018" max="2100" ' + locked)}
          ${alSelect('啟用時的特休制度', 'policyId', selected, alPolicyOptions(), 'required ' + locked)}
          ${alField('全時每日正常工時', 'dayHours', draft.dayHours || cfg?.dayHours || '8', 'number', 'required min="1" max="24" step="0.01" ' + locked)}
          </div>
          <details><summary>另行核對名單（${excluded.size}）</summary>
          <p>部分工時、留停、特殊年資或前期未結清者，可先勾選排除。此設定會持續生效，年度例外處理後可取消勾選並重新試算。</p>
          <div class="ala-exclude">${alEmployees()
              .map(
                  (e) =>
                      `<label><input type="checkbox" name="exclude" value="${alEsc(e.id)}" ${excluded.has(e.id) ? 'checked' : ''}> ${alEsc(alPerson(e.id))}</label>`
              )
              .join('')}</div></details>
          <button type="submit" class="primary-btn">全公司試算</button>
        </form>`
        }
        ${
            rows.length
                ? `<div class="ala-title"><h4>${preview ? '試算至 ' + alEsc(preview.asOf) + '（小時）' : '上次處理結果'} · ${rows.filter((r) => r.status === 'ready').length} 人正常 / ${rows.filter((r) => r.status !== 'ready').length} 人另核</h4>
        <div class="al-actions"><button type="button" class="outline-btn" data-ala-action="filter">${draft.issuesOnly ? '顯示全部' : '只看提醒（' + issues.length + '）'}</button>
        ${preview ? '<button type="button" class="outline-btn" data-ala-action="export">匯出試算 Excel</button>' : ''}</div></div>
        <div class="al-table-wrap"><table class="al-table"><thead><tr><th>工號與姓名</th><th>到職日</th><th>處理</th>${preview ? '<th>本年入帳</th><th>已核准</th><th>待審</th><th>可用</th>' : ''}<th>說明</th></tr></thead>
        <tbody>${shown.map(renderRow).join('')}</tbody></table>${shown.length ? '' : '<p>目前沒有提醒。</p>'}</div>`
                : ''
        }
        ${
            preview
                ? `<form data-ala-confirm>
          <p>${preview.canConfirm ? '試算有效 15 分鐘。核准後會依名冊自動處理到期資格與新進人員。' : '尚未到啟用日或沒有正常人員，目前只能預覽。'}</p>
          ${needsPrior ? alPriorFullCheck(draft.priorFullSettled, true) + '<p class="al-note">可先不勾試算；未明確確認舊年整筆已給且全數結清、無遞延，不能啟用。</p>' : ''}${alCheck('settled', '確認納入人員前期已結清，無額外遞延或待補餘額。未確認者已排除。')}
          ${alCheck('confirm', needsPrior ? '確認適用人員、工時及元旦預給級距，授權依制度持續自動給假。' : '確認適用人員、工時及跨年分攤，授權依制度持續自動給假。')}
          <button type="submit" class="primary-btn" ${preview.canConfirm && (!needsPrior || draft.priorFullSettled === true) ? '' : 'disabled'} data-ala-start>確認啟用並建立正常人員額度</button>
        </form>`
                : ''
        }
    </section>`;
}
async function alAutomationAction(action, form) {
    if (alState.busy) return;
    const identity = alState.identity;
    const draft = (alState.drafts.auto ||= {});
    if (action === 'filter') {
        draft.issuesOnly = !draft.issuesOnly;
        alPaint();
        return;
    }
    if (action === 'pause' && !window.confirm('暫停後不會自動新增給假，已有額度與扣抵保留。確定暫停？')) return;
    let body = {};
    if (action === 'preview') {
        const data = new FormData(form);
        const cfg = alState.data.automation?.config;
        body = {
            year: Number(cfg?.year || data.get('year')),
            policyId: cfg?.policyId || data.get('policyId'),
            dayHours: cfg?.dayHours || data.get('dayHours'),
            exclude: data.getAll('exclude'),
        };
        Object.assign(draft, body, { preview: null, issuesOnly: false, priorFullSettled: false });
    } else if (action === 'pause') {
        body = { confirm: true, revision: alState.data.revision };
    } else {
        if (!draft.preview) throw new Error('請先重新試算。');
        body = { previewToken: draft.preview.token };
        if (action === 'confirm')
            Object.assign(body, { settled: form.elements.settled.checked, confirm: form.elements.confirm.checked, priorFullSettled: form.elements.priorFullSettled?.checked === true });
    }
    alState.busy = true;
    alSetBusy(true);
    alMessage('', 'info');
    try {
        const route = '/api/browser/annual-leave/automation-' + action;
        if (action === 'export') {
            const res = await fetch(route, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) throw new Error((await res.json()).error || '匯出失敗');
            const blob = await res.blob();
            if (identity !== alState.identity) return;
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = '特休啟用試算-' + draft.year + '.xlsx';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1200);
            return;
        }
        const result = await requestJson(route, { method: 'POST', auth: true, body });
        if (identity !== alState.identity) return;
        if (action === 'preview') {
            draft.preview = result.preview;
            alState.dirty = true;
            alPaint();
        } else {
            alState.dirty = false;
            alState.drafts = {};
            await alLoad();
            if (identity === alState.identity) alMessage(result.message, 'success');
        }
    } catch (error) {
        if (identity === alState.identity) alMessage(error.message);
    } finally {
        if (identity === alState.identity) {
            alState.busy = false;
            alSetBusy(false);
        }
    }
}
document.addEventListener('click', (event) => {
    if (event.target.closest('[data-ala-open]')) {
        alState.open = true;
        alState.tab = 'automation';
        alState.data = null;
        activateWorkspaceSubsection('admin', 'leave', 'balances');
        renderDashboard(state.dashboard);
        return;
    }
    const button = event.target.closest('[data-ala-action]');
    if (button) alAutomationAction(button.dataset.alaAction).catch((e) => alMessage(e.message));
});
document.addEventListener('submit', (event) => {
    if (!event.target.matches('[data-ala-plan],[data-ala-confirm]')) return;
    event.preventDefault();
    alAutomationAction(event.target.matches('[data-ala-plan]') ? 'preview' : 'confirm', event.target).catch((e) =>
        alMessage(e.message)
    );
});
document.addEventListener('input', (event) => {
    const form = event.target.closest('[data-ala-plan]');
    if (!form) return;
    const draft = (alState.drafts.auto ||= {});
    const data = new FormData(form);
    Object.assign(draft, Object.fromEntries(data), { exclude: data.getAll('exclude'), priorFullSettled: false });
    alState.dirty = true;
    if (draft.preview) {
        draft.preview = null;
        document.querySelector('[data-ala-confirm]')?.remove();
        document.querySelector('[data-ala-action="export"]')?.remove();
        form.parentElement.querySelector('.al-table-wrap')?.remove();
        alMessage('設定已更改，請重新試算。', 'info');
    }
});

document.addEventListener('change', (event) => {
    if (event.target.name !== 'priorFullSettled' || !event.target.closest('[data-ala-confirm]')) return;
    const draft = alState.drafts.auto ||= {};
    draft.priorFullSettled = event.target.checked;
    const button = event.target.closest('form').querySelector('[data-ala-start]');
    if (button) button.disabled = !draft.preview?.canConfirm || !event.target.checked;
});
