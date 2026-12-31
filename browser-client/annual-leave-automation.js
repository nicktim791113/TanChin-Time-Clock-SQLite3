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
function alAutomationCashout(policy, preview, cfg) {
    if (!alIsAdvance(preview?.config || policy)) return false;
    if (preview) return preview.priorCashout === true || preview.config?.priorCashout === true;
    return cfg ? cfg.priorCashout === true : true;
}
function alAutomationView() {
    const status = alState.data.automation || {},
        cfg = status.config;
    const draft = alState.drafts.auto || {},
        preview = cfg?.scheduled ? null : draft.preview;
    const year = draft.year || cfg?.year || Math.max(Number(alState.data.today.slice(0, 4)), 2027);
    const policies = alState.data.policies || [];
    const selected =
        draft.policyId || cfg?.policyId || policies.filter((p) => p.effectiveFrom <= year + '-01-01').at(-1)?.id;
    const policy = policies.find(p => p.id === selected) || {};
    const advance = alIsAdvance(preview?.config || policy), cashout = alAutomationCashout(policy, preview, cfg), needsPrior = advance && !cashout;
    const automatic = draft.activationMode === 'automatic';
    const canStart = preview?.canConfirm === true || preview?.canSchedule === true;
    const operation = preview?.canConfirm ? 'confirm' : 'schedule';
    const future = cfg?.start > alState.data.today;
    const canCancel = cfg?.scheduled && (future || cfg.scheduleIssue);
    const statusText = !cfg ? '預設手動，尚未預約或啟用。試算不會給假。'
        : cfg.scheduleIssue ? '預約尚未成功開通：' + cfg.scheduleIssue
        : cfg.scheduled ? (future ? '已預約於 ' + cfg.start + ' 自動開通（台北時間），目前尚未入帳。'
            : '已到預約日 ' + cfg.start + '，尚未完成。請確認主機正在執行，稍後重新整理查看結果。')
        : cfg.enabled ? '已啟用自動給假' + (cfg.activatedOn ? '，實際開通日 ' + cfg.activatedOn : '')
        : '已暫停自動給假，原帳保留。';
    const choices = preview?.canSchedule
        ? [['manual', '手動，到日再啟用'], ['automatic', '自動，預約到日啟用']]
        : [['manual', '只試算，不變更設定'], ['automatic', cfg?.enabled ? '套用本次設定並補跑' : '立即啟用自動給假']];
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
        <p class="ala-status" role="status">${alEsc(statusText)}</p>${cfg?.lastRun ? '<p>上次處理 '+alEsc(cfg.lastRun)+'</p>' : ''}</div>
        ${canCancel ? '<button type="button" class="outline-btn" data-ala-action="cancel">取消預約，改為手動</button>' : ''}${cfg?.enabled ? '<button type="button" class="outline-btn" data-ala-action="pause">暫停自動給假</button>' : ''}</div>
        ${alAdvanceNote(policy)}<p class="ala-tip">從 ${alEsc(year)}/01/01 開始，年資仍從原到職日計算。${cashout ? '前期特休須確認已整筆給假，未休全數採折現、不遞延；待審另外提醒核對，不要求聲明已付款。' : advance ? '此為原公司整筆／元旦預給設定，沿用舊年全數結清且無遞延的確認。' : '前一年度已結清的餘額不再帶入，跨年分配給本年度的時數仍會保留。'}已核准及待審的本期假單會自動扣抵。</p>
        ${(status.priorReminders || []).length ? `<section class="ala-prior-reminders" aria-label="前期待審核對提醒"><h5>前期另行核對提醒</h5><p>待審只列提醒，請另行處理；不代表已付款，也不會因顯示提醒自行送出審核。</p>${status.priorReminders.map(r => '<p>'+alEsc(r.warning || r.employeeId)+'</p>').join('')}</section>` : ''}
        ${
            cfg?.scheduled ? '<p class="ala-manual-note">預約工時為每日 ' + alEsc(cfg.dayHours) + ' 小時。' +
                (canCancel ? '若要改設定，請取消預約再試算。' : '') + '主機每分鐘檢查一次，關機期間錯過的預約會在重啟時補跑。</p>' : !policies.length
                ? '<p>尚無特休制度，請先到「制度版本」確認適用方式。</p>'
                : `<form data-ala-plan>
          <div class="ala-grid">
          ${alField('啟用年度（1 月 1 日）', 'year', year, 'number', 'required min="2018" max="2100" ' + locked)}
          ${alSelect('啟用時的特休制度', 'policyId', selected, alPolicyOptions(), 'required ' + locked)}
          ${alField('全時每日正常工時', 'dayHours', draft.dayHours || cfg?.dayHours || '8', 'number', 'required min="1" max="24" step="0.01" ' + locked)}
          </div>
          <details><summary>另行核對名單（${excluded.size}）</summary>
          <p>${cashout ? '部分工時、留停、特殊年資或舊期折現安排未確定者另行核對；前期待審只列提醒，不必只因待審排除。' : '部分工時、留停、特殊年資或前期未結清者，可先勾選排除。'}此設定會持續生效，年度例外處理後可取消勾選並重新試算。</p>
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
                ? `<form data-ala-confirm data-ala-operation="${operation}">
          <p>${preview.canConfirm ? '預覽有效 15 分鐘，明確確認後才會套用本次設定。' : preview.canSchedule ? '尚未到生效元旦，可選擇手動，或明確保存到日開通的預約。預約當下不入帳。' : '目前只能預覽，請先查看逐人提醒。'}</p>
          ${cashout ? alSelect('開通方式', 'activationMode', automatic ? 'automatic' : 'manual', choices, 'data-ala-mode') : ''}
          ${cashout && !automatic ? '<p class="ala-manual-note">' + (preview.canSchedule ? '目前不預約。到生效日請重新試算，再選「立即啟用自動給假」。' : '只顯示本次試算，現有設定維持不變。') + '</p>' : ''}
          ${cashout && automatic ? '<label class="al-check"><input type="checkbox" name="priorCashout" required>確認前期特休已整筆給假，未休全數採折現、不遞延；待審另行核對。此確認不代表已付款。</label>' : needsPrior ? alPriorFullCheck(draft.priorFullSettled, true) : ''}
          ${!cashout ? alCheck('settled', '確認納入人員前期已結清，無額外遞延或待補餘額。未確認者已排除。') : ''}
          ${!cashout || automatic ? alCheck('confirm', cashout ? (operation === 'schedule' ? '確認保存自動開通預約，到指定元旦依名冊及制度處理；現在不入帳。' : '確認適用人員與工時，立即' + (cfg?.enabled ? '更新自動給假設定並補跑。' : '啟用自動給假。')) : needsPrior ? '確認適用人員、工時及元旦預給級距，授權依制度持續自動給假。' : '確認適用人員、工時及跨年分攤，授權依制度持續自動給假。') : ''}
          <button type="submit" class="primary-btn" ${canStart && (cashout ? automatic : !needsPrior || draft.priorFullSettled === true) ? '' : 'disabled'} data-ala-start>${operation === 'schedule' && preview.canSchedule ? '確認預約，於 '+alEsc(preview.config?.start || year+'-01-01')+' 自動開通' : cfg?.enabled && cashout ? '確認更新設定並補跑' : '確認啟用並建立正常人員額度'}</button>
        </form>`
                : ''
        }
    </section>`;
}
async function alAutomationAction(action, form) {
    if (alState.busy) return;
    const identity = alState.identity, token = state.token;
    const draft = (alState.drafts.auto ||= {});
    if (alState.data.automation?.config?.scheduled && ['preview','confirm','schedule'].includes(action)) throw new Error('已有預約，請先取消預約再變更設定。');
    if (action === 'filter') {
        draft.issuesOnly = !draft.issuesOnly;
        alPaint();
        return;
    }
    if (action === 'cancel' && !window.confirm('要取消預約並改為手動啟用嗎？取消不會刪除既有帳務。')) return;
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
            ...((alState.data.policies || []).some(p => p.id === (cfg?.policyId || data.get('policyId')) && alIsAdvance(p)) ? {priorCashout:true} : {}),
        };
        Object.assign(draft, body, { preview: null, issuesOnly: false, priorFullSettled: false, activationMode: 'manual' });
    } else if (action === 'pause' || action === 'cancel') {
        body = { confirm: true, revision: alState.data.revision };
    } else {
        if (!draft.preview) throw new Error('請先重新試算。');
        body = { previewToken: draft.preview.token };
        if (action === 'schedule' && !draft.preview.canSchedule) throw new Error('此預覽目前不能預約，請重新試算。');
        if (action === 'confirm' && !draft.preview.canConfirm) throw new Error('目前尚不能立即啟用，請選擇預約或到日重新試算。');
        if (action === 'confirm' || action === 'schedule') {
            const cfg = alState.data.automation?.config, policy = (alState.data.policies || []).find(p => p.id === draft.policyId || p.id === cfg?.policyId) || {};
            if (alAutomationCashout(policy, draft.preview, cfg)) {
                if (draft.activationMode !== 'automatic') throw new Error('目前選擇手動或只試算，未保存自動開通設定。');
                if (!form.elements.priorCashout?.checked || !form.elements.confirm?.checked) throw new Error('請確認前期整筆給假及折現不遞延，再明確確認自動開通。');
                Object.assign(body, {priorCashout:true,confirm:true});
            } else Object.assign(body, { settled: form.elements.settled.checked, confirm: form.elements.confirm.checked, priorFullSettled: form.elements.priorFullSettled?.checked === true });
        }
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
            if (identity !== alState.identity || token !== state.token) return;
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = '特休啟用試算-' + draft.year + '.xlsx';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1200);
            return;
        }
        const result = await requestJson(route, { method: 'POST', auth: true, body });
        if (identity !== alState.identity || token !== state.token) return;
        if (action === 'preview') {
            draft.preview = result.preview;
            alState.dirty = true;
            alPaint();
        } else {
            alState.dirty = false;
            alState.drafts = {};
            await alLoad();
            if (identity === alState.identity && token === state.token) alMessage(result.message, 'success');
        }
    } catch (error) {
        if (identity === alState.identity && token === state.token) alMessage(error.message);
    } finally {
        if (identity === alState.identity && token === state.token) {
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
    alAutomationAction(event.target.matches('[data-ala-plan]') ? 'preview' : event.target.dataset.alaOperation || 'confirm', event.target).catch((e) =>
        alMessage(e.message)
    );
});
document.addEventListener('input', (event) => {
    const form = event.target.closest('[data-ala-plan]');
    if (!form) return;
    const draft = (alState.drafts.auto ||= {});
    const data = new FormData(form);
    Object.assign(draft, Object.fromEntries(data), { exclude: data.getAll('exclude'), priorFullSettled: false, activationMode: 'manual' });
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

document.addEventListener('change', event => {
    if (!event.target.matches('[data-ala-mode]')) return;
    const draft = alState.drafts.auto ||= {};
    draft.activationMode = event.target.value === 'automatic' ? 'automatic' : 'manual';
    draft.priorFullSettled = false;
    alPaint();
});
