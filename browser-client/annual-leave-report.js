/* Read-only annual HR report. Cache is tied to login identity and token. */
const alrState = {
    identity: '',
    token: '',
    data: null,
    loading: false,
    error: '',
    sequence: 0,
    filters: null,
    unit: 'hours',
    dirty: false,
};
const alrColumns = {
    available: '目前可用',
    projected: '年度預計',
    posted: '給假入帳',
    approved: '截至日已核准',
    future: '未來已核准',
    pending: '待審',
    opening: '期初轉入',
    carry: '遞延轉入',
    adjusted: '調整',
    closed: '已結算',
    annualAcquired: '年度已取得',
    notYet: '年度未實得（含離職未成就）',
    acquired: '相關來源已取得完整權利',
    advanced: '已預給尚未實得（入帳額）',
    pendingSettlement: '到期待結算工資（未確認）',
};
const alrStatus = (v) =>
    ({
        acquired: '已取得',
        projected: '未達資格',
        ineligible_after_leave: '離職後不取得',
        approved: '已核准',
        pending_admin: '待行政核准',
        pending_supervisor: '待主管核准',
        used: '已核准扣抵',
        held: '待審預占',
        grant: '年資給假',
        opening: '期初轉入',
        carry: '遞延轉入',
        rounding: '進位加給',
        rounding_delta: '進位差額',
        usage_delta: '核准扣抵異動',
        reservation_delta: '待審預占異動',
        allocation_snapshot: '扣抵來源對照',
        carry_in: '遞延轉入',
        carry_out: '遞延轉出',
        wage_pending: '待未休工資處理',
        correction: '額度調整',
    })[v] ||
    v ||
    '';
const alrEsc = (v) =>
    String(v ?? '').replace(
        /[&<>"']/g,
        (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[x],
    );
function alrReset() {
    alForecastReset();
    alrState.sequence++;
    alrState.data = null;
    alrState.dirty = false;
    alrState.error = '';
    alrState.loading = false;
    alrState.filters = null;
    alrState.identity = alState.identity;
    alrState.token = state.token;
}
function alrGuard() {
    if (alrState.identity !== alState.identity || alrState.token !== state.token) alrReset();
}
function alrFilters() {
    return (
        alrState.filters ||
        (alrState.filters = {
            year: alState.year,
            asOf: alState.data?.today || alToday(),
            department: '',
            search: '',
            status: '',
        })
    );
}
function alrValue(v) {
    if (v == null) return '—';
    if (typeof v === 'object' && v.numerator != null) {
        let n = BigInt(v.numerator),
            d = BigInt(v.denominator),
            negative = n < 0n;
        if (negative) n = -n;
        const rounded = (n * 100n * 2n + d) / (2n * d),
            whole = rounded / 100n,
            fraction = String(rounded % 100n)
                .padStart(2, '0')
                .replace(/0+$/, '');
        return (negative && rounded ? '-' : '') + whole + (fraction ? '.' + fraction : '');
    }
    const n = Number(v);
    return Number.isFinite(n)
        ? n.toLocaleString('zh-TW', {
              maximumFractionDigits: 2,
              useGrouping: false,
          })
        : String(v);
}
const alrExact = (v) =>
    v == null
        ? '—'
        : typeof v === 'object' && v.numerator != null
          ? `${alrValue(v)}（精確 ${v.numerator}/${v.denominator}）`
          : alrValue(v);
const alrSource = (key) =>
    key === 'm6'
        ? '滿半年'
        : /^y\d+$/.test(key || '')
          ? `滿${{ 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 7: '七', 8: '八', 9: '九', 10: '十' }[Number(key.slice(1))] || Number(key.slice(1))}年`
          : key || '';
function alrEdited() {
    alrState.dirty = true;
    alrState.sequence++;
    alrState.loading = false;
    const root = document.getElementById('al-report');
    if (root) {
        root.dataset.alrDirty = 'true';
        root.querySelectorAll('[data-alr-action]').forEach((b) => (b.disabled = true));
        const notice = root.querySelector('[data-alr-stale]');
        if (notice) notice.hidden = false;
    }
}
function alReportView() {
    alrGuard();
    alForecastGuard();
    if (alfState.open) return alForecastView();
    const f = alrFilters(),
        d = alrState.data,
        u = alrState.unit;
    const field = (label, key, type = 'text') =>
        `<label><span>${label}</span><input data-alr-filter="${key}" type="${type}" value="${alrEsc(f[key])}"></label>`;
    return `<section id="al-report" class="alr" data-alr-dirty="${alrState.dirty}"><div class="alf-entry"><div><strong>想先看整年會有幾天特休？</strong><p>只選年度，查看全員取得日與全年預估；與正式帳、目前可用分開。</p></div><button type="button" data-alf-action="open">全年特休預估</button></div><header><div><h3>全公司年度特休總表</h3><p>按工號或姓名查看給假、請假和結算明細。</p></div><div class="alr-actions"><button type="button" data-alr-action="print" ${d && !alrState.dirty && !alrState.loading ? '' : 'disabled'}>列印</button><button type="button" data-alr-action="xlsx" ${d && !alrState.dirty && !alrState.loading ? '' : 'disabled'}>匯出 Excel</button></div></header><form data-alr-form class="alr-filters">${field('年度', 'year', 'number')}${field('請假截止日', 'asOf', 'date')}<label><span>部門</span><select data-alr-filter="department"><option value="">全部部門</option>${(d?.departments || []).map((x) => `<option ${x === f.department ? 'selected' : ''} value="${alrEsc(x)}">${alrEsc(x)}</option>`).join('')}</select></label>${field('工號／姓名', 'search', 'search')}<label><span>任職狀態（截止日）</span><select data-alr-filter="status"><option value="">全部人員</option><option value="active" ${f.status === 'active' ? 'selected' : ''}>在職</option><option value="left" ${f.status === 'left' ? 'selected' : ''}>離職／未到職</option></select></label><label><span>顯示單位</span><select data-alr-unit><option value="hours" ${u === 'hours' ? 'selected' : ''}>小時</option><option value="days" ${u === 'days' ? 'selected' : ''}>天</option></select></label><button type="submit" ${alrState.loading ? 'disabled' : ''}>${alrState.loading ? '查詢中…' : '查詢總表'}</button></form><p class="alr-error" data-alr-stale ${alrState.dirty ? '' : 'hidden'}>查詢條件已變更，請重新查詢後列印或匯出。</p>${alrState.error ? `<p class="alr-error" role="alert">${alrEsc(alrState.error)}</p>` : ''}${d ? alrBody(d, u) : '<p class="alr-empty">設定年度與截止日後查詢。未建帳以「—」呈現，不視為零。</p>'}</section>`;
}
function alrRowHasAdvance(row) {
    return (
        row?.yearGrantMode === 'january_advance' ||
        [
            ...(row?.sources || []),
            ...(row?.details?.sources || []),
            ...(row?.details?.allocations || []),
        ].some((source) => source.yearGrantMode === 'january_advance')
    );
}
function alrDataHasAdvance(data) {
    return (data?.rows || []).some(alrRowHasAdvance);
}
function alrAdvanceNotice(notice) {
    if (!notice?.label) return '';
    return `<span class="alr-advance-notice${notice.exceeded ? ' is-exceeded' : notice.insufficient ? ' is-insufficient' : ''}"><span>${alrEsc(notice.label)}</span>${notice.warning ? `<strong class="alr-advance-warning" role="${notice.exceeded ? 'alert' : 'note'}">${alrEsc(notice.warning)}</strong>` : ''}</span>`;
}
function alrAdvanceSourceLabel(source) {
    if (source.yearGrantMode !== 'january_advance') return '依原制度';
    if (!source.availableFrom) return '可用日待核對';
    if (source.availableFrom >= source.acquisitionDate) return '資格當日整筆給假';
    const posted =
        typeof source.posted === 'boolean'
            ? source.posted
            : source.postingStatus
              ? /已入帳|已預給入帳/.test(source.postingStatus)
              : null;
    return posted === true
        ? source.status === 'acquired'
            ? '已實際元旦預發（法定資格已成就）'
            : '已實際元旦預發（法定資格另列）'
        : posted === false
          ? '預計元旦預發（尚未入帳）'
          : '預計元旦預發（入帳狀態待核對）';
}
function alrBody(d, u) {
    const advanced = alrDataHasAdvance(d);
    const columns = Object.fromEntries(
        Object.entries(alrColumns).filter(
            ([key]) => advanced || !['advanced', 'pendingSettlement'].includes(key),
        ),
    );
    const projectionBasis = advanced
        ? d.projectionBasis
        : (d.projectionBasis || '').split('。可用／預給日')[0];
    return `<div class="alr-notes"><p>${alrEsc(d.year)} 年 · 截止 ${alrEsc(d.asOf)} · ${d.rows.length} 人 · 單位：${u === 'days' ? '天' : '小時'}</p><p>${alrEsc(d.balanceBasis)}</p><p>${alrEsc(projectionBasis)}；「已取得完整權利」為相關來源完整額度，與年度配置不同。空白「—」表示無資料或無法可靠換算。</p></div><div class="alr-scroll alr-summary"><table><thead><tr><th>工號／姓名</th><th>部門／年資起算</th>${Object.values(
        columns,
    )
        .map((v) => `<th>${v}</th>`)
        .join('')}<th>警示</th></tr></thead><tbody>${
        d.rows
            .map(
                (r, i) =>
                    `<tr><td><button type="button" class="alr-person" data-alr-detail="${i}">${alrEsc(r.employeeId)}<strong>${alrEsc(r.name)}</strong></button><small>${alrEsc(r.accountStatus)}</small></td><td>${alrEsc(r.department)}<small>${alrEsc(r.serviceDate || '未核對')}</small></td>${Object.keys(
                        columns,
                    )
                        .map(
                            (k) =>
                                `<td title="${alrEsc(r.metrics[k]?.[u]?.numerator != null ? r.metrics[k]?.[u].numerator + '/' + r.metrics[k]?.[u].denominator : '無可靠資料')}">${alrEsc(alrValue(r.metrics[k]?.[u]))}${k === 'available' ? alrAdvanceNotice(r.advanceNotice) : ''}</td>`,
                        )
                        .join('')}<td class="alr-warning">${alrEsc(r.warnings.join(' '))}</td></tr>`,
            )
            .join('') || `<tr><td colspan="${Object.keys(columns).length + 3}">沒有符合條件的人員。</td></tr>`
    }</tbody></table></div><div id="alr-detail"></div><p class="alr-foot">資料產生時間 ${alrEsc(new Date(d.generatedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }))} · 點選工號姓名可看真實來源明細。匯出保留精確分數。</p>`;
}
function alrPaint() {
    const keepYearFocus = document.activeElement?.matches?.('[data-alf-year]');
    const root = document.getElementById('al-report');
    if (root) root.outerHTML = alReportView();
    if (keepYearFocus)
        document
            .getElementById('al-report')
            ?.querySelector('[data-alf-year]')
            ?.focus?.({ preventScroll: true });
}
async function alReportLoad() {
    alrGuard();
    alForecastGuard();
    if (alfState.open) return alForecastLoad();
    const identity = alrState.identity,
        token = alrState.token,
        seq = ++alrState.sequence,
        filters = { ...alrFilters() };
    alrState.loading = true;
    alrState.dirty = true;
    alrState.error = '';
    alrPaint();
    try {
        const result = await requestJson('/api/browser/annual-leave/report?' + new URLSearchParams(filters), {
            auth: true,
        });
        if (identity !== alState.identity || token !== state.token || seq !== alrState.sequence) return;
        alrState.data = result.report;
        alrState.dirty = false;
    } catch (err) {
        if (seq === alrState.sequence) alrState.error = err.message;
    } finally {
        if (identity === alState.identity && token === state.token && seq === alrState.sequence) {
            alrState.loading = false;
            alrPaint();
        }
    }
}
function alrDetail(index) {
    const r = alrState.data?.rows[index];
    const advanced = alrRowHasAdvance(r);
    if (!r) return;
    const root = document.getElementById('alr-detail');
    if (!root) return;
    const table = (headers, rows) =>
        `<div class="alr-scroll"><table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((v) => `<td>${alrEsc(v)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${headers.length}">無紀錄</td></tr>`}</tbody></table></div>`;
    root.innerHTML = `<section class="alr-detail"><h4>${alrEsc(r.employeeId)} ${alrEsc(r.name)} · 來源明細</h4><p>到職 ${alrEsc(r.hireDate || '—')}／離職 ${alrEsc(r.leaveDate || '—')}／年資起算 ${alrEsc(r.serviceDate || '—')}</p>${advanced ? '<p class="alr-advance-note">可用／預給日代表公司給假起日；法定資格日才判斷是否實得。預給後於資格日前離職，不算已取得法定權利。到期待結算工資須人工確認；已確認的待薪資處理也不代表付款。</p>' : ''}<h5>完整權利（尚未入帳也會列示）</h5>${table(
        [
            ...(advanced ? ['可用／預給日', '法定資格日', '給假方式'] : ['資格日']),
            '來源',
            '權利期間迄日（不含）',
            '法定狀態／入帳狀態',
            '完整小時',
        ],
        r.details.sources.map((l) => [
            ...(advanced
                ? [l.availableFrom || l.acquisitionDate, l.acquisitionDate, alrAdvanceSourceLabel(l)]
                : [l.acquisitionDate]),
            alrSource(l.eventKey),
            l.periodEndExclusive,
            alrStatus(l.status) + '／' + l.postingStatus,
            alrExact(l.statutoryHours),
        ]),
    )}<h5>入帳批次</h5>${table(
        [
            '批次編號',
            '種類',
            '使用起日',
            '迄日（不含）',
            '原始小時',
            '調整',
            '已結算',
            '批次未結清餘額小時',
            '使用狀態',
            ...(advanced ? ['法定資格日', '到期待結算工資（未確認小時）'] : []),
        ],
        r.details.allocations.map((a) => [
            a.id,
            alrStatus(a.kind),
            a.periodStart,
            a.periodEndExclusive,
            alrValue(a.hours),
            alrValue(a.adjustedHours),
            alrValue(a.closedHours),
            alrExact(a.availableHours),
            a.usability || '依期間核對',
            ...(advanced ? [a.acquisitionDate || '未保存／原制', alrExact(a.pendingSettlementHours)] : []),
        ]),
    )}<h5>請假逐日分攤</h5>${table(
        ['單號', '狀態', '日期', '小時'],
        r.details.requests.flatMap((req) =>
            req.daily.map((x) => [req.id, alrStatus(req.status), x.date, alrValue(x.hours)]),
        ),
    )}<h5>封存任職段（與本次任職隔離）</h5>${table(
        ['任職段', '到職日', '離職日', '再到職日'],
        (r.details.history || []).map((h) => [h.id, h.hireDate, h.leaveDate, h.rehireDate]),
    )}${(r.details.history || [])
        .map(
            (h) =>
                '<h5>封存段 ' +
                alrEsc(h.hireDate) +
                ' ～ ' +
                alrEsc(h.leaveDate) +
                '</h5>' +
                table(
                    ['帳號', '批次', '使用起日', '迄日（不含）', '原始小時', '已休', '已結算', '帳面餘額'],
                    (h.accounts || []).flatMap((x) =>
                        (x.allocations || []).map((a) => [
                            x.account?.id,
                            a.id,
                            a.periodStart,
                            a.periodEndExclusive,
                            alrValue(a.hours),
                            alrValue(a.usedHours),
                            alrValue(a.closedHours),
                            alrValue(a.availableHours),
                        ]),
                    ),
                ) +
                table(
                    ['請假單號', '日期', '狀態', '小時', '原扣抵來源'],
                    (h.accounts || []).flatMap((x) =>
                        (x.requestRows || []).flatMap((req) =>
                            (req.rows || []).map((d) => [
                                req.requestId,
                                d.date,
                                alrStatus(d.status),
                                alrValue(d.amount),
                                d.allocationId,
                            ]),
                        ),
                    ),
                ),
        )
        .join('')}<h5>帳本異動</h5>${table(
        ['紀錄編號', '時間', '動作', '請假單號', '異動小時'],
        r.details.ledger.map((l) => [
            l.id,
            alTime(l.createdAt),
            alrStatus(l.action),
            l.requestId || '',
            alrValue(l.delta ?? l.amount),
        ]),
    )}</section>`;
}
document.addEventListener('submit', (e) => {
    if (!e.target.matches('[data-alr-form]')) return;
    e.preventDefault();
    alReportLoad();
});
document.addEventListener('change', (e) => {
    if (e.target.matches('[data-alr-filter]')) {
        alrFilters()[e.target.dataset.alrFilter] = e.target.value;
        alrEdited();
    }
    if (e.target.matches('[data-alr-unit]')) {
        alrState.unit = e.target.value;
        alrPaint();
    }
});
document.addEventListener('input', (e) => {
    if (e.target.matches('[data-alr-filter]')) {
        alrFilters()[e.target.dataset.alrFilter] = e.target.value;
        alrEdited();
    }
});
document.addEventListener('click', async (e) => {
    const detail = e.target.closest('[data-alr-detail]');
    if (detail) {
        alrDetail(Number(detail.dataset.alrDetail));
        return;
    }
    const button = e.target.closest('[data-alr-action]');
    if (!button) return;
    alrGuard();
    if (!alrState.data || alrState.dirty || alrState.loading) return;
    if (button.dataset.alrAction === 'print') {
        window.print();
        return;
    }
    button.disabled = true;
    try {
        const data = alrState.data;
        const response = await fetch(
            '/api/browser/annual-leave/report.xlsx?' +
                new URLSearchParams(data.filters || { year: data.year, asOf: data.asOf }),
            { headers: { Authorization: `Bearer ${state.token}` } },
        );
        if (!response.ok) throw new Error('匯出失敗，請重新查詢或確認權限。');
        const blob = await response.blob();
        if (alrState.token !== state.token || alrState.data !== data || alrState.dirty) return;
        const url = URL.createObjectURL(blob),
            a = document.createElement('a');
        a.href = url;
        a.download = `年度特休總表-${data.year}-${data.asOf}.xlsx`;
        a.click();
        URL.revokeObjectURL(url);
    } catch (err) {
        alrState.error = err.message;
        alrPaint();
    } finally {
        button.disabled = false;
    }
});

/* Forecast has its own year, requests and cache. It never submits ledger operations. */
const alfState = {
    open: false,
    identity: '',
    token: '',
    year: null,
    data: null,
    loading: false,
    error: '',
    stale: false,
    sequence: 0,
    exporting: false,
};
function alForecastReset() {
    if (alfState.timer) clearTimeout(alfState.timer);
    Object.assign(alfState, {
        open: false,
        identity: alState.identity,
        token: state.token,
        year: null,
        data: null,
        loading: false,
        error: '',
        stale: false,
        exporting: false,
        timer: null,
        sequence: alfState.sequence + 1,
    });
}
function alForecastGuard() {
    if (alfState.identity !== alState.identity || alfState.token !== state.token) alForecastReset();
}
function alForecastYear() {
    return alfState.year ?? (alfState.year = Number(alState.year || alToday().slice(0, 4)));
}
function alForecastPair(label, pair) {
    return `<div><dt>${alrEsc(label)}</dt><dd>${alrEsc(alrExact(pair?.days))} 天 ／ ${alrEsc(alrExact(pair?.hours))} 小時</dd></div>`;
}
function alForecastSources(row) {
    if (!alrRowHasAdvance(row)) {
        const sources = row.sources || [];
        return `<dl class="alf-facts">${alForecastPair('全年制度預估（含適用進位）', row.annual)}${alForecastPair('本年配置原值（未進位）', row.allocated)}${alForecastPair('本年取得完整權利（不含前年度取得）', row.earned)}</dl><p>${alrEsc(row.basis || '依適用制度與本次任職段試算')}<br>制度：${alrEsc(row.policyLabel || '尚待核對')}<br>到職：${alrEsc(row.hireDate || '—')} ／ 年資起算：${alrEsc(row.serviceDate || '—')} ／ 離職：${alrEsc(row.leaveDate || '未設定')}</p>${sources.length ? `<div class="alr-scroll alf-source-scroll"><table class="alf-source-table"><thead><tr><th>取得日／來源</th><th>每次完整權利</th><th>分攤到本年度原值</th></tr></thead><tbody>${sources.map((source) => `<tr><td>${alrEsc(source.acquisitionDate)}<small>${alrEsc(alrSource(source.eventKey))}${source.prior ? '・前年度取得' : '・本年度取得'}</small><small>${alrEsc(source.policyLabel || row.policyLabel || '')}</small></td><td>${alrEsc(alrExact(source.full?.days))} 天<small>${alrEsc(alrExact(source.full?.hours))} 小時</small></td><td>${alrEsc(alrExact(source.allocated?.days))} 天<small>${alrEsc(alrExact(source.allocated?.hours))} 小時</small></td></tr>`).join('')}</tbody></table></div>` : '<p>沒有可列出的資格來源；請查看提醒，空白不視為 0。</p>'}`;
    }

    const sources = row.sources || [];
    return `<dl class="alf-facts">${alForecastPair('全年制度預估（含適用進位）', row.annual)}${alForecastPair('本年配置原值（未進位）', row.allocated)}${alForecastPair('本年取得完整權利（不含前年度取得）・依年末法定資格，預給未實得不算', row.earned)}</dl><p>${alrEsc(row.basis || '依適用制度與本次任職段試算')}<br>制度：${alrEsc(row.policyLabel || '尚待核對')}<br>到職：${alrEsc(row.hireDate || '—')} ／ 年資起算：${alrEsc(row.serviceDate || '—')} ／ 離職：${alrEsc(row.leaveDate || '未設定')}</p>${sources.length ? `<div class="alr-scroll alf-source-scroll"><table class="alf-source-table"><thead><tr><th>可用／預給日</th><th>法定資格日／來源（所選年末狀態）</th><th>每次完整權利</th><th>配置到本年度原值（新制整筆）</th></tr></thead><tbody>${sources.map((source) => `<tr><td>${alrEsc(source.availableFrom || source.acquisitionDate)}<small>${alrEsc(alrAdvanceSourceLabel(source))}</small></td><td>${alrEsc(source.acquisitionDate)}<small>${alrEsc(alrSource(source.eventKey))}${source.prior ? '・前年度來源' : '・本年度資格'}${source.status === 'ineligible_after_leave' ? '・離職前未成就' : ''}</small><small>年末法定：${alrEsc(alrStatus(source.status) || '尚待核對')}／${source.posted === true ? '真實已入帳' : source.posted === false ? '未入帳預估' : '入帳狀態待核對'}</small><small>${alrEsc(source.policyLabel || row.policyLabel || '')}</small></td><td>${alrEsc(alrExact(source.full?.days))} 天<small>${alrEsc(alrExact(source.full?.hours))} 小時</small></td><td>${alrEsc(alrExact(source.allocated?.days))} 天<small>${alrEsc(alrExact(source.allocated?.hours))} 小時</small></td></tr>`).join('')}</tbody></table></div>` : '<p>沒有可列出的資格來源；請查看提醒，空白不視為 0。</p>'}`;
}
function alForecastDates(row, advance) {
    return (row.sources || []).map((source) => {
        const day = alrEsc(source.acquisitionDate || '—');
        const tier = alrEsc(alrSource(source.eventKey)) + (source.prior ? '・前年度取得，分攤到本年' : '');
        return advance
            ? `<div class="alf-date"><span><b>可用</b> ${alrEsc(source.availableFrom || source.acquisitionDate || '—')}<small>${alrEsc(alrAdvanceSourceLabel(source))}</small></span><span><b>法定資格</b> ${day}<small>${tier}</small></span></div>`
            : `<div class="alf-date"><time>${day}</time><span>${tier}</span></div>`;
    }).join('') || '—';
}
function alForecastWarnings(row) {
    return (row.warnings || []).length
        ? `<div class="alr-warning" role="note">${row.warnings.map(alrEsc).join('　')}</div>` : '';
}
function alForecastBody(data) {
    const advance = alrDataHasAdvance(data);
    const note = advance ? '<p class="alr-advance-note">可用／預給日與法定資格日分開；全年預估含未來資格，不能與實得相加。新制整筆配置，未休年底僅待結算工資；離職前未成就不計實得。</p>' : '';
    const count = `<p class="alf-count">${alrEsc(data.year)} 年・全員 ${data.rows.length} 人・依 ${alrEsc(data.today)} 的名冊及制度預估</p>`;
    if (!data.rows.length) return note + count + '<p class="alr-empty">此年度沒有可列出的員工。</p>';
    const dates = advance ? '可用／預給日與法定資格日' : '取得日與年資';
    return note + count + `<div class="alr-scroll alf-summary"><table>
        <thead><tr><th>工號／姓名</th><th>${dates}</th><th>全年預估天數</th><th>全年預估小時</th><th>依據與提醒</th><th>明細</th></tr></thead>
        <tbody>${data.rows.map((row, i) => `<tr data-alf-row="${i}">
            <td data-label="員工"><strong>${alrEsc(row.employeeId)} ${alrEsc(row.name)}</strong><small>${alrEsc(row.department || '未分部門')}</small></td>
            <td data-label="${dates}">${alForecastDates(row, advance)}</td>
            <td data-label="全年預估天數" class="alf-total" title="${alrEsc(alrExact(row.annual?.days))}">${alrEsc(alrValue(row.annual?.days))} 天</td>
            <td data-label="全年預估小時" class="alf-total" title="${alrEsc(alrExact(row.annual?.hours))}">${alrEsc(alrValue(row.annual?.hours))} 小時</td>
            <td class="alf-note">${alForecastWarnings(row) || '—'}</td>
            <td class="alf-view"><button type="button" data-alf-action="detail" aria-haspopup="dialog" aria-label="查看 ${alrEsc(row.employeeId)} ${alrEsc(row.name)} 年度分攤">年度分攤</button></td>
        </tr>`).join('')}</tbody></table></div>
        <dialog class="alf-dialog" aria-modal="true" aria-labelledby="alf-detail-title"></dialog>`;
}
function alForecastDetailContent(row, year) {
    return `<header><div><span>全年特休預估 · ${alrEsc(year)} 年</span>
        <h3 id="alf-detail-title">${alrEsc(row.employeeId)} ${alrEsc(row.name)} · 年度分攤</h3>
        <small>${alrEsc(row.department || '未分部門')}</small></div>
        <button type="button" autofocus data-alf-action="close">關閉</button></header>
        <div class="alf-dialog-body">${alForecastWarnings(row)}${alForecastSources(row)}</div>`;
}
function alForecastDetail(tr) {
    const dialog = tr.closest('#al-report')?.querySelector('.alf-dialog');
    const row = alfState.data?.rows[Number(tr.dataset.alfRow)];
    if (!row || !dialog || dialog.open || !alfState.open || alfState.stale) return;
    const trigger = tr.querySelector('button');
    dialog.innerHTML = alForecastDetailContent(row, alfState.data.year);
    const table = dialog.querySelector('.alf-source-table');
    if (table) {
        const headers = table.tHead.rows[0].cells;
        for (const tr of table.tBodies[0].rows) {
            for (const cell of tr.cells) cell.dataset.label = headers[cell.cellIndex].textContent;
        }
    }
    dialog.onclick = (event) => {
        if (event.target === dialog || event.target.closest('[data-alf-action="close"]')) dialog.close();
    };
    dialog.onclose = () => {
        dialog.replaceChildren();
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
    dialog.showModal();
}
function alForecastView() {
    const data = alfState.data,
        year = alForecastYear();
    const advance = alrDataHasAdvance(data);
    const ready =
        data && !alfState.loading && !alfState.stale && !alfState.error && Number(data.year) === Number(year);
    return `<section id="al-report" class="alr alf" data-alf-view><header><div><span class="alf-badge">預估・不入帳</span><h3>全年特休預估</h3><p>只選年度，看全員取得日與全年特休預估。這裡不會入帳，也不代表目前可用餘額。</p></div><div class="alr-actions"><button type="button" data-alf-action="back">返回正式帳總表</button><button type="button" data-alf-action="xlsx" ${ready && !alfState.exporting ? '' : 'disabled'}>${alfState.exporting ? '下載中…' : '匯出預估 Excel'}</button></div></header><div class="alf-controls"><label><span>預估年度</span><input type="number" data-alf-year min="2017" max="2100" step="1" value="${alrEsc(year)}" aria-label="預估年度"></label><button type="button" data-alf-action="refresh" ${alfState.loading ? 'disabled' : ''}>重新查詢</button></div><div class="alr-notes"><p>${advance ? '點選員工整列，查看可用／預給日、法定資格日與各次完整權利。舊制按原規則列年度分攤；元旦預給制整筆配置，不補加未入帳的舊制理論分攤。天數、小時及精確原值都會保留。' : '點選員工整列，查看各次完整權利與分攤到本年度的份額，也包含前年度取得的來源。天數、小時及精確原值都會保留。'}</p><p>一般全時依名冊暫估，缺少必要資料才會顯示「—」，不當成 0。年度預估含適用進位，年度分攤原值未進位。查詢與下載不會給假或修改帳務。</p></div>${alfState.stale ? '<p class="alr-error" role="status">名冊或制度資料已異動，請重新查詢後下載。</p>' : ''}${alfState.error ? `<p class="alr-error" role="alert">${alrEsc(alfState.error)}</p>` : ''}${alfState.loading ? '<p class="alr-empty" role="status" aria-live="polite">正在查詢全年特休預估…</p>' : ready ? alForecastBody(data) : '<p class="alr-empty">選擇有效年度即可自動查詢；查詢失敗可按重新查詢。</p>'}</section>`;
}
function alForecastCurrent(identity, token, sequence, year) {
    return (
        identity === alState.identity &&
        token === state.token &&
        sequence === alfState.sequence &&
        Number(year) === Number(alfState.year) &&
        alfState.open
    );
}
async function alForecastLoad() {
    if (alfState.timer) {
        clearTimeout(alfState.timer);
        alfState.timer = null;
    }
    alForecastGuard();
    const identity = alfState.identity,
        token = alfState.token,
        year = Number(alForecastYear()),
        sequence = ++alfState.sequence;
    alfState.data = null;
    alfState.error = '';
    alfState.stale = false;
    alfState.exporting = false;
    if (!Number.isInteger(year) || year < 2017 || year > 2100) {
        alfState.loading = false;
        alfState.error = '預估年度請填 2017 至 2100 的整數。';
        alrPaint();
        return;
    }
    alfState.loading = true;
    alrPaint();
    try {
        const result = await requestJson(`/api/browser/annual-leave/forecast?year=${year}`, { auth: true });
        if (!alForecastCurrent(identity, token, sequence, year)) return;
        if (
            !result.forecast ||
            Number(result.forecast.year) !== year ||
            !Array.isArray(result.forecast.rows) ||
            !result.forecast.digest
        )
            throw new Error('預估資料不完整，請重新查詢。');
        alfState.data = result.forecast;
    } catch (error) {
        if (alForecastCurrent(identity, token, sequence, year))
            alfState.error = error.message || '查詢失敗，請重新查詢。';
    } finally {
        if (alForecastCurrent(identity, token, sequence, year)) {
            alfState.loading = false;
            alrPaint();
        }
    }
}
async function alForecastExport() {
    alForecastGuard();
    if (
        !alfState.open ||
        !alfState.data ||
        alfState.loading ||
        alfState.stale ||
        alfState.error ||
        alfState.exporting
    )
        return;
    const data = alfState.data,
        year = Number(alfState.year),
        identity = alfState.identity,
        token = alfState.token,
        sequence = alfState.sequence;
    if (Number(data.year) !== year) return;
    alfState.exporting = true;
    alrPaint();
    try {
        const response = await fetch(
            '/api/browser/annual-leave/forecast.xlsx?' +
                new URLSearchParams({ year: String(year), digest: data.digest }),
            { headers: { Authorization: `Bearer ${token}` } },
        );
        if (!alForecastCurrent(identity, token, sequence, year) || alfState.data !== data) return;
        if (response.status === 409) {
            alfState.stale = true;
            alfState.data = null;
            throw new Error('預估資料已變更，請重新查詢後匯出。');
        }
        if (!response.ok) throw new Error('下載失敗，請重新查詢或確認權限。');
        const blob = await response.blob();
        if (!alForecastCurrent(identity, token, sequence, year) || alfState.data !== data || alfState.stale)
            return;
        const url = URL.createObjectURL(blob),
            link = document.createElement('a');
        try {
            link.href = url;
            link.download = `全年特休預估-${year}.xlsx`;
            link.click();
        } finally {
            URL.revokeObjectURL(url);
        }
    } catch (error) {
        if (alForecastCurrent(identity, token, sequence, year)) alfState.error = error.message;
    } finally {
        if (alForecastCurrent(identity, token, sequence, year)) {
            alfState.exporting = false;
            alrPaint();
        }
    }
}
document.addEventListener('click', async (event) => {
    const tr = event.target.closest('#al-report [data-alf-row]');
    if (tr) {
        alrGuard();
        alForecastGuard();
        if (event.target.closest('button') || !window.getSelection?.()?.toString()) alForecastDetail(tr);
        return;
    }
    const button = event.target.closest('[data-alf-action]');
    if (!button) return;
    const action = button.dataset.alfAction;
    alrGuard();
    alForecastGuard();
    if (action === 'open') {
        alfState.open = true;
        alForecastYear();
        await alForecastLoad();
    }
    if (action === 'back') {
        alfState.sequence++;
        alfState.open = false;
        alfState.loading = false;
        alfState.exporting = false;
        alrPaint();
    }
    if (action === 'refresh') await alForecastLoad();
    if (action === 'xlsx') await alForecastExport();
});
document.addEventListener('change', (event) => {
    if (!event.target.matches('[data-alf-year]')) return;
    alForecastGuard();
    alfState.year = Number(event.target.value);
    alForecastLoad();
});
document.addEventListener('input', (event) => {
    if (!event.target.matches('[data-alf-year]')) return;
    alForecastGuard();
    alfState.sequence++;
    alfState.year = Number(event.target.value);
    alfState.data = null;
    alfState.loading = false;
    alfState.exporting = false;
    const root = document.getElementById('al-report');
    root?.querySelector('[data-alf-action="xlsx"]')?.setAttribute('disabled', '');
    root?.querySelector('.alf-summary')?.remove();
    root?.querySelector('.alf-count')?.remove();
    if (alfState.timer) clearTimeout(alfState.timer);
    const year = alfState.year,
        identity = alfState.identity,
        token = alfState.token;
    if (Number.isInteger(year) && year >= 2017 && year <= 2100)
        alfState.timer = setTimeout(() => {
            alfState.timer = null;
            if (
                identity === alState.identity &&
                token === state.token &&
                alfState.open &&
                year === alfState.year
            )
                alForecastLoad();
        }, 350);
});
if (typeof handleRealtimeSyncMessage === 'function') {
    const alfPreviousSync = handleRealtimeSyncMessage;
    handleRealtimeSyncMessage = async function syncAnnualForecast(payload) {
        if (
            ['employees', 'leaveEntitlements', 'leaveRequests', 'leaveSettings', 'annualLeave'].includes(
                payload?.type,
            )
        ) {
            alfState.sequence++;
            alfState.data = null;
            alfState.loading = false;
            alfState.exporting = false;
            alfState.stale = true;
            if (alfState.open) alrPaint();
        }
        return alfPreviousSync(payload);
    };
}
