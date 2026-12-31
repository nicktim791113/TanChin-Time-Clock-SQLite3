/* Employment forms keep exact amounts as rational strings. Server validation remains authoritative. */
function alEmploymentHidden(name, value) {
    return `<input type="hidden" name="${alEsc(name)}" value="${alEsc(value ?? '')}">`;
}
function alEmploymentRational(value, multiplier = '1', divide = false) {
    const parse = (raw) => {
        if (raw && typeof raw === 'object')
            raw = raw.numerator != null ? `${raw.numerator}/${raw.denominator}` : raw.decimal;
        const text = String(raw ?? '').trim();
        if (/^\d+\/\d+$/.test(text)) {
            const [n, d] = text.split('/').map(BigInt);
            if (!d) throw new Error('分母不可為 0。');
            return [n, d];
        }
        if (!/^\d+(\.\d+)?$/.test(text)) throw new Error('請填非負數或精確分數，例如 1/3。');
        const [whole, fraction = ''] = text.split('.');
        return [BigInt(whole + fraction), 10n ** BigInt(fraction.length)];
    };
    let [n, d] = parse(value),
        [m, q] = parse(multiplier);
    if (divide) {
        if (!m) throw new Error('每日工時須大於 0。');
        [m, q] = [q, m];
    }
    n *= m;
    d *= q;
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    const g = gcd(n, d);
    n /= g;
    d /= g;
    return d === 1n ? String(n) : `${n}/${d}`;
}
function alEmploymentEdge(date) {
    return /^\d{4}-\d{2}-(29|30|31)$/.test(date || '');
}
function alEmploymentHalfApplicable(d) {
    if (!(alState.data?.policies || []).some((p) => p.halfYearMode === 'full_at_acquisition_year_end')) return false;
    if (!d.serviceDate || !d.cutoverDate) return false;
    const start = new Date(`${d.serviceDate}T00:00:00Z`);
    start.setUTCMonth(start.getUTCMonth() + 6);
    return (
        start.toISOString().slice(0, 4) === d.cutoverDate.slice(0, 4) &&
        start.toISOString().slice(0, 10) < d.cutoverDate
    );
}
function alEmploymentExcluded(d) {
    const rows = String(d.excludedPeriodsText || '')
        .split(/\r?\n/)
        .filter(Boolean);
    if (!rows.length) rows.push(',,');
    return rows
        .map((line) => {
            const [start, end, ...reason] = line.split(',');
            return `<div class="al-excluded-row" data-al-excluded-row>${alField('留停起日（含）', '', start, 'date', 'data-al-excluded="start"')}${alField('復職日（不含）', '', end, 'date', 'data-al-excluded="end"')}${alField('原因', '', reason.join(','), 'text', 'data-al-excluded="reason" maxlength="500"')}<button type="button" class="outline-btn" data-al-employment="remove-period">移除此段</button></div>`;
        })
        .join('');
}
function alRenderService() {
    const d = alState.drafts.service || {},
        service = (alState.data?.services || []).find((s) => s.employeeId === d.employeeId);
    const person = alEmployees().find((p) => (p.employeeId || p.id) === d.employeeId) || {};
    const frozen = Boolean(
        service?.frozen ||
        service?.locked ||
        service?.hasGrants ||
        (alState.data?.accounts || []).some((a) => a.employeeId === d.employeeId)
    );
    const special = Boolean(
        d.excludedPeriodsText ||
        (d.employmentType && d.employmentType !== 'full_time') ||
        (d.dayHours && alEmploymentRational(d.dayHours) !== '8') ||
        (d.serviceDate && person.hire_date && d.serviceDate !== person.hire_date) ||
        d.specialAdjustments
    );
    const hours = alEmploymentRational(d.openingHours ?? '0'),
        hasOpening = !['0', '0.0', '0/1', '—', ''].includes(hours),
        readonly = frozen ? ' readonly' : '';
    const cutover = d.cutoverDate || alState.data?.today || alToday();
    const draft = { ...d, serviceDate: d.serviceDate || person.hire_date || '', cutoverDate: cutover };
    return `<section class="al-card al-employment"><h4>年資核對</h4><p><strong>年資例外時才用。</strong>自動給假已納入的一般員工不用逐人儲存。有留停、特殊工時或名冊日期衝突才選人處理。需另外核對時，請確認原到職日、正常工時及接管日，歷史版本會保留。</p>${
        !alCan('policyManage')
            ? alEmpty('目前權限僅供檢視。')
            : `<form data-al-form="service"><div class="al-form-grid">${alSelect('員工', 'employeeId', d.employeeId, alEmployeeOptions(), 'required data-al-service-person')}${alField('核對生效日／接管起日', 'cutoverDate', cutover, 'date', 'required' + readonly)}${frozen ? alField('新版本生效日', 'serviceEffectiveFrom', d.serviceEffectiveFrom, 'date', 'required') : alEmploymentHidden('serviceEffectiveFrom', d.serviceEffectiveFrom || cutover)}</div>${alFacts(
                  [
                      ['名冊到職日', person.hire_date || '請先選擇員工'],
                      ['名冊離職日', person.leave_date || '在職'],
                      ['年資起算日', draft.serviceDate || '尚未設定'],
                      ['一般工作型態', '全時・每日 8 小時'],
                  ]
              )}<details class="al-details" ${special ? 'open' : ''}><summary>特殊年資／工時調整</summary><div class="al-form-grid">${alField('認列年資起算日', 'serviceDate', draft.serviceDate, 'date', 'required')}${alSelect(
                  '工作型態',
                  'employmentType',
                  d.employmentType || 'full_time',
                  [
                      ['full_time', '全時工作'],
                      ['part_time_same_days', '部分工時：相同工作日數'],
                      ['part_time_proportional', '部分工時：比例計算'],
                  ]
              )}${alField(d.employmentType === 'part_time_proportional' ? '比例換算基準工時' : '正常每日工時', 'dayHours', d.dayHours || '8', 'text', 'required inputmode="decimal"')}${d.employmentType === 'part_time_proportional' ? alField('權利比例', 'entitlementFactor', d.entitlementFactor || '1', 'text', 'required placeholder="例如 1/2"') + alText('比例計算依據', 'factorBasis', d.factorBasis, 'required maxlength="500"') : alEmploymentHidden('entitlementFactor', '1') + alEmploymentHidden('factorBasis', d.factorBasis || '')}</div><p class="al-note">相同工作日數不再減少特休日數。比例型依基準工時換算，勿重複折減。</p><h5>不計年資的留停期間</h5><div data-al-excluded-list>${alEmploymentExcluded(d)}</div><button type="button" class="outline-btn" data-al-employment="add-period">新增一段留停</button>${alEmploymentHidden('excludedPeriodsText', d.excludedPeriodsText || '')}<p class="al-note">起日含、復職日不含；每段必須填原因。</p></details>${alEmploymentEdge(draft.serviceDate) ? `<label class="al-check"><input type="checkbox" name="edgeDateConfirmed" ${d.edgeDateConfirmed ? 'checked' : ''} required>已核對月底／2 月 29 日的資格日規則</label>` : alEmploymentHidden('edgeDateConfirmed', '')}<details class="al-details" ${hasOpening ? 'open' : ''}><summary>移轉舊假餘額${frozen ? '（已固定）' : ''}</summary><p>沒有舊假可保留 0；有餘額才填使用期限與對帳來源。接管日前權利不會重複發給。</p><div class="al-form-grid">${alSelect(
                  '餘額輸入單位',
                  'openingUnit',
                  d.openingUnit || 'hours',
                  [
                      ['hours', '精確小時'],
                      ['days', '天（依每日工時換算）'],
                  ],
                  frozen ? 'disabled' : ''
              )}${alField('移轉餘額', 'openingInput', d.openingInput ?? (d.openingUnit === 'days' ? alEmploymentRational(hours, d.dayHours || '8', true) : hours), 'text', 'required data-al-opening-input' + readonly)}${alEmploymentHidden('openingHours', hours)}${alField('舊假使用迄日', 'openingExpires', d.openingExpires, 'date', (hasOpening ? 'required' : '') + readonly)}${alText('舊帳核對來源', 'openingSource', d.openingSource, (hasOpening ? 'required ' : '') + 'maxlength="500"' + readonly)}</div><p class="al-note" data-al-opening-result>精確小時：${alEsc(hours)}；分數原值完整保留。</p>${alEmploymentHalfApplicable(draft) && hasOpening ? `<label class="al-check"><input type="checkbox" name="openingHalfYearOnly" ${d.openingHalfYearOnly ? 'checked' : ''} ${frozen ? 'disabled' : ''}>本人確認餘額全部為滿半年整筆給的剩餘假，當年 12/31 結清，未混入滿一年或其他來源</label>` : ''}</details><div class="al-form-grid">${alText('本次核對原因', 'reason', d.reason, 'required maxlength="500" placeholder="例如：核對名冊及本次接管資料"')}</div>${alEmploymentQualification(d.employeeId)}${alCheck('serviceConfirmed', hasOpening ? '本人已核對年資、留停、工時及舊帳餘額與來源，確認保存並避免重複給假' : '本人已核對年資、留停、每日工時及接管日前既有權利，確認保存', d.serviceConfirmed)}${frozen ? alWarnings(['已有入帳：接管起日與舊假餘額固定。後續修訂另建生效版本，不能覆寫歷史。']) : ''}<div class="al-actions"><button class="primary-btn" type="submit">確認儲存年資核對</button></div></form>`
    }${service?.reviewRequired ? alWarnings(['此員工異動待核對，後續給假已封鎖。', ...(service.reviewIssues || [])]) : ''}${typeof alServiceHistory === 'function' ? alServiceHistory(service?.versions || []) : ''}</section>`;
}

function alEmploymentQualification(employeeId) {
    const preview = alState.employmentQualification;
    const valid =
        preview &&
        preview.employeeId === employeeId &&
        preview.identity === alState.identity &&
        preview.revision === alState.data?.revision;
    const q = valid ? preview.qualification : null;
    const event = (label, item) =>
        item
            ? alFacts([
                  [label + '日期', item.date],
                  [label + '完整法定日數', alExact(item.days) + ' 天'],
                  [label + '完整工時', alExact(item.hours) + ' 小時'],
              ])
            : `<p>${label}：尚無資料</p>`;
    return `<details class="al-details" ${valid ? 'open' : ''}><summary>法定年資／下次取得資格</summary><p class="al-note">依名冊或已儲存年資版本試算。表單正在編輯的內容尚未生效，請儲存後重新查看。完整法定日數不等於某一曆年的配置日數；查看不會入帳。</p><button type="button" class="outline-btn" data-al-employment="qualification" ${!employeeId || (valid && preview.loading) ? 'disabled' : ''}>${valid && preview.loading ? '試算中…' : '查看已儲存資料的資格'}</button>${
        q
            ? alFacts([
                  ['年資起算', q.serviceDate],
                  ['試算基準日', q.asOf],
                  ['法定年資', `${q.years} 年 ${q.months} 月 ${q.days} 日`],
              ]) +
              event('最近已取得資格', q.latest) +
              event('下次取得資格', q.next) +
              alWarnings(q.warnings || [])
            : ''
    }</details>`;
}
async function alLoadEmploymentQualification(employeeId) {
    if (!employeeId) throw new Error('請先選擇員工。');
    const identity = alState.identity,
        revision = alState.data?.revision,
        sequence = (alState.employmentQualificationSequence || 0) + 1;
    alState.employmentQualificationSequence = sequence;
    alState.employmentQualification = { employeeId, identity, revision, loading: true };
    alPaint();
    try {
        const result = await requestJson(
            `/api/browser/annual-leave/qualification?employeeId=${encodeURIComponent(employeeId)}`,
            { auth: true }
        );
        if (
            identity !== alState.identity ||
            revision !== alState.data?.revision ||
            sequence !== alState.employmentQualificationSequence ||
            employeeId !== alState.drafts.service?.employeeId
        )
            return;
        alState.employmentQualification = { employeeId, identity, revision, qualification: result.qualification };
        alPaint();
    } catch (error) {
        if (identity !== alState.identity || sequence !== alState.employmentQualificationSequence) return;
        alState.employmentQualification = null;
        alPaint();
        throw error;
    }
}

function alEmploymentHistories(employeeId) {
    const all = alState.data?.employmentHistory || [];
    return (Array.isArray(all) ? all : all[employeeId] || []).filter(
        (row) => !row.employeeId || row.employeeId === employeeId
    );
}
function alEmploymentHistoryDetails(history) {
    return history
        .map(
            (h) =>
                `<details class="al-details"><summary>${alEsc(h.hireDate)} ～ ${alEsc(h.leaveDate)}：年資與帳務核對紀錄</summary>${alFacts(
                    [
                        ['年資起算', h.serviceDate || h.serviceSnapshot?.serviceDate || h.hireDate],
                        ['封存原因', h.reason || '—'],
                        ['封存帳務', h.settled === true ? '已結清' : '需再次核對'],
                    ]
                )}${alWarnings((h.serviceSnapshot?.excludedPeriods || []).map((p) => `不計年資 ${p.start} ～ ${p.end}（復職日不含）：${p.reason}`))}${
                    (h.accounts || [])
                        .map(
                            (a) =>
                                `<h5>${alEsc(a.account?.year || a.account?.leaveTypeId || '歷史帳務')}</h5>${(a.lots || []).map((lot) => `<details class="al-details"><summary>${alEsc(lot.acquisitionDate || lot.eventDate || lot.id)} 取得資格與年資計算</summary>${typeof alRenderCalculation === 'function' ? alRenderCalculation(lot.calculation || lot.snapshot || lot) : ''}</details>`).join('')}${alFacts(
                                    [
                                        ['權利批次', (a.allocations || []).length],
                                        ['結算紀錄', (a.closures || []).length],
                                        ['未覆蓋請假', (a.unfunded || []).length],
                                        ['帳務警示', (a.warnings || []).length],
                                    ]
                                )}`
                        )
                        .join('') || '<p>此段無特休入帳紀錄；年資依封存起算日與留停紀錄核對。</p>'
                }</details>`
        )
        .join('');
}
function alRenderRehire() {
    const d = alState.drafts.rehire || {},
        history = alEmploymentHistories(d.employeeId);
    const person = alEmployees().find((p) => (p.employeeId || p.id) === d.employeeId),
        service = (alState.data?.services || []).find((s) => s.employeeId === d.employeeId);
    const outstanding = (alState.data?.allocations || [])
        .filter((a) => a.employeeId === d.employeeId)
        .some((a) => {
            try {
                return (
                    alEmploymentRational(a.exact?.availableHours ?? a.availableHours ?? '0') !== '0' ||
                    alEmploymentRational(a.heldHours ?? '0') !== '0' ||
                    (a.warnings || []).length
                );
            } catch (_) {
                return true;
            }
        });
    const blocked = Boolean(
        (person && !person.leave_date) ||
        service?.reviewRequired ||
        outstanding ||
        history.some((h) => h.canRehire === false || h.settled === false || h.settlementStatus === 'pending')
    );
    const current = person
        ? alFacts([
              ['目前段到職日', person.hire_date || '—'],
              ['目前段離職日', person.leave_date || '尚未離職'],
              ['目前段年資起算', service?.serviceDate || person.hire_date || '—'],
              [
                  '目前段帳務核對',
                  outstanding
                      ? '仍有餘額／待審／異常，須先結清'
                      : service?.reviewRequired
                        ? '年資異動待核對'
                        : '提交時核對全部年度帳務',
              ],
          ])
        : '';
    return `<section class="al-card al-employment"><h4>重新入職</h4><p>沿用原工號，另建新受僱段。舊段到離職日、年資與假帳完整保留；離職帳務未結清前不能重入。</p><form data-al-rehire><div class="al-form-grid">${alSelect('原工號／員工', 'employeeId', d.employeeId, alEmployeeOptions(), 'required data-al-rehire-person')}</div>${current}${person?.leave_date && (alState.data?.allocations || []).some(a => a.employeeId === d.employeeId && a.needsDepartureReview) ? `<section class="al-advance-review"><h5>舊任職預給差額核對</h5><p>已用完的預給仍須確認當時法定資格及已休差額，系統不自動追扣。</p>${alCheck('advanceReviewed', '已另行核對前段預給、已休與結清紀錄', d.advanceReviewed)}${alText('人工核對依據', 'advanceEvidence', d.advanceEvidence, 'maxlength="500" required')}</section>` : ''}${history.length ? `<div class="al-table-wrap"><table class="al-table"><thead><tr><th>到職～離職</th><th>年資起算</th><th>年資</th><th>帳務核對</th></tr></thead><tbody>${history.map((h) => `<tr><td>${alEsc(h.hireDate || '—')} ～ ${alEsc(h.leaveDate || '在職')}</td><td>${alEsc(h.serviceDate || h.hireDate || '—')}</td><td>${alEsc(h.serviceYears ?? h.years ?? '見計算明細')}</td><td>${alEsc(h.settlementStatusLabel || (h.settled === false || h.canRehire === false || h.settlementStatus === 'pending' ? '未結清，禁止重新入職' : h.settled === true ? '已結清' : '由伺服器再次核對'))}</td></tr>`).join('')}</tbody></table></div>` : alEmpty('選擇員工後查看歷史受僱段。')}${alEmploymentHistoryDetails(history)}${blocked ? alWarnings([person && !person.leave_date ? '此員工尚未登記離職，不能重新入職。' : '離職年資或帳務尚未結清，請先完成舊段核對與結算。']) : ''}<div class="al-form-grid">${alField('新到職日', 'hireDate', d.hireDate, 'date', 'required')}${alField('新段年資起算日', 'serviceDate', d.serviceDate || d.hireDate, 'date', 'required')}${alText('重新入職原因', 'reason', d.reason, 'required maxlength="500"')}</div><p class="al-note">預設全時、每日 8 小時；特殊工時可於新段年資核對再修訂。</p>${alCheck('confirm', '本人確認舊段帳務已結清，保留歷史並建立新受僱段', d.confirm)}<div class="al-actions"><button class="primary-btn" type="submit" ${blocked ? 'disabled' : ''}>確認重新入職</button></div></form></section>`;
}
function alEmploymentSyncOpening(form) {
    const e = form.elements;
    const hours = alEmploymentRational(e.openingInput.value || '0');
    const exact =
        e.openingUnit.value === 'days'
            ? alEmploymentRational(e.openingInput.value || '0', e.dayHours.value || '8')
            : hours;
    e.openingHours.value = exact;
    const positive = exact !== '0';
    e.openingExpires.required = positive;
    e.openingSource.required = positive;
    form.querySelector('[data-al-opening-result]').textContent = `精確小時：${exact}；分數原值完整保留。`;
}
document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-al-employment]');
    if (!button) return;
    const form = button.closest('form');
    if (button.dataset.alEmployment === 'qualification') {
        alDraft(form);
        alLoadEmploymentQualification(form.elements.employeeId.value).catch((error) => alMessage(error.message));
        return;
    }
    if (button.dataset.alEmployment === 'add-period')
        form.querySelector('[data-al-excluded-list]').insertAdjacentHTML('beforeend', alEmploymentExcluded({}));
    if (button.dataset.alEmployment === 'remove-period') {
        button.closest('[data-al-excluded-row]').remove();
        alEmploymentSyncPeriods(form);
    }
});
function alEmploymentSyncPeriods(form) {
    form.elements.excludedPeriodsText.value = [...form.querySelectorAll('[data-al-excluded-row]')]
        .map((row) =>
            ['start', 'end', 'reason']
                .map((name) => row.querySelector(`[data-al-excluded="${name}"]`).value.trim())
                .join(',')
        )
        .filter((line) => line !== ',,')
        .join('\n');
    alDraft(form);
    alState.dirty = true;
}
document.addEventListener('change', (event) => {
    const input = event.target,
        rehire = input.closest('[data-al-rehire]');
    if (rehire) {
        const old = alState.drafts.rehire || {},
            next = Object.fromEntries(new FormData(rehire));
        next.confirm = rehire.elements.confirm.checked;
        next.advanceReviewed = rehire.elements.advanceReviewed?.checked === true;
        if (input.name === 'hireDate' && (!old.serviceDate || old.serviceDate === old.hireDate)) {
            next.serviceDate = next.hireDate;
            rehire.elements.serviceDate.value = next.hireDate;
        }
        if (input.matches('[data-al-rehire-person]')) {
            // Looking at a different employee must never transfer the prior employee's draft.
            alState.drafts.rehire = { employeeId: next.employeeId };
            alState.dirty = false;
            alPaint();
        } else {
            alState.drafts.rehire = next;
            alState.dirty = true;
        }
        return;
    }
    const form = input.closest('[data-al-form="service"]');
    if (!form) return;
    if (input.matches('[data-al-excluded]')) alEmploymentSyncPeriods(form);
    if (input.name === 'cutoverDate' && form.elements.serviceEffectiveFrom.type === 'hidden')
        form.elements.serviceEffectiveFrom.value = input.value;
    if (input.name === 'openingUnit') {
        try {
            form.elements.openingInput.value = alEmploymentRational(
                form.elements.openingHours.value || '0',
                input.value === 'days' ? form.elements.dayHours.value || '8' : '1',
                input.value === 'days'
            );
        } catch (error) {
            input.setCustomValidity(error.message);
            return;
        }
    }
    if (['openingInput', 'openingUnit', 'dayHours'].includes(input.name)) {
        try {
            input.setCustomValidity('');
            alEmploymentSyncOpening(form);
            alDraft(form);
        } catch (error) {
            input.setCustomValidity(error.message);
            input.reportValidity();
            return;
        }
    }
    if (['serviceDate', 'cutoverDate', 'openingInput', 'openingUnit'].includes(input.name)) {
        alDraft(form);
        alPaint();
    }
});
document.addEventListener('submit', (event) => {
    const form = event.target.closest('[data-al-rehire]');
    if (!form) return;
    event.preventDefault();
    alSubmitRehire(form).catch((error) => alMessage(error.message));
});
async function alSubmitRehire(form) {
    if (alState.busy || !form.reportValidity()) return;
    const d = Object.fromEntries(new FormData(form));
    if (!form.elements.confirm.checked) throw new Error('請先核對並確認重新入職。');
    const identity = alState.identity;
    alState.busy = true;
    alSetBusy(true);
    try {
        const result = await requestJson('/api/browser/annual-leave/rehire', {
            method: 'POST',
            auth: true,
            body: {
                revision: alState.data?.revision,
                employeeId: d.employeeId,
                hireDate: d.hireDate,
                serviceDate: d.serviceDate || d.hireDate,
                reason: d.reason,
                confirm: true,
                dayHours: '8',
                employmentType: 'full_time',
                advanceReviewed: form.elements.advanceReviewed?.checked === true,
                advanceEvidence: d.advanceEvidence || '',
            },
        });
        if (identity !== alState.identity) return;
        alState.dirty = false;
        delete alState.drafts.rehire;
        await alLoad();
        if (identity === alState.identity) alMessage(result.message || '已建立新受僱段，歷史資料保留。', 'success');
    } finally {
        if (identity === alState.identity) {
            alState.busy = false;
            alSetBusy(false);
        }
    }
}
