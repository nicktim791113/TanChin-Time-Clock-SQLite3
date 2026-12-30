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
    notYet: '年度未達資格',
    acquired: '相關來源已取得完整權利',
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
        (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[x]
    );
function alrReset() {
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
    return Number.isFinite(n) ? n.toLocaleString('zh-TW', { maximumFractionDigits: 2, useGrouping: false }) : String(v);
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
    const f = alrFilters(),
        d = alrState.data,
        u = alrState.unit;
    const field = (label, key, type = 'text') =>
        `<label><span>${label}</span><input data-alr-filter="${key}" type="${type}" value="${alrEsc(f[key])}"></label>`;
    return `<section id="al-report" class="alr" data-alr-dirty="${alrState.dirty}"><header><div><h3>全公司年度特休總表</h3><p>按工號或姓名查看給假、請假和結算明細。</p></div><div class="alr-actions"><button type="button" data-alr-action="print" ${d && !alrState.dirty && !alrState.loading ? '' : 'disabled'}>列印</button><button type="button" data-alr-action="xlsx" ${d && !alrState.dirty && !alrState.loading ? '' : 'disabled'}>匯出 Excel</button></div></header><form data-alr-form class="alr-filters">${field('年度', 'year', 'number')}${field('請假截止日', 'asOf', 'date')}<label><span>部門</span><select data-alr-filter="department"><option value="">全部部門</option>${(d?.departments || []).map((x) => `<option ${x === f.department ? 'selected' : ''} value="${alrEsc(x)}">${alrEsc(x)}</option>`).join('')}</select></label>${field('工號／姓名', 'search', 'search')}<label><span>任職狀態（截止日）</span><select data-alr-filter="status"><option value="">全部人員</option><option value="active" ${f.status === 'active' ? 'selected' : ''}>在職</option><option value="left" ${f.status === 'left' ? 'selected' : ''}>離職／未到職</option></select></label><label><span>顯示單位</span><select data-alr-unit><option value="hours" ${u === 'hours' ? 'selected' : ''}>小時</option><option value="days" ${u === 'days' ? 'selected' : ''}>天</option></select></label><button type="submit" ${alrState.loading ? 'disabled' : ''}>${alrState.loading ? '查詢中…' : '查詢總表'}</button></form><p class="alr-error" data-alr-stale ${alrState.dirty ? '' : 'hidden'}>查詢條件已變更，請重新查詢後列印或匯出。</p>${alrState.error ? `<p class="alr-error" role="alert">${alrEsc(alrState.error)}</p>` : ''}${d ? alrBody(d, u) : '<p class="alr-empty">設定年度與截止日後查詢。未建帳以「—」呈現，不視為零。</p>'}</section>`;
}
function alrBody(d, u) {
    return `<div class="alr-notes"><p>${alrEsc(d.year)} 年 · 截止 ${alrEsc(d.asOf)} · ${d.rows.length} 人 · 單位：${u === 'days' ? '天' : '小時'}</p><p>${alrEsc(d.balanceBasis)}</p><p>${alrEsc(d.projectionBasis)}；「已取得完整權利」為相關來源完整額度，與年度配置不同。空白「—」表示無資料或無法可靠換算。</p></div><div class="alr-scroll alr-summary"><table><thead><tr><th>工號／姓名</th><th>部門／年資起算</th>${Object.values(
        alrColumns
    )
        .map((v) => `<th>${v}</th>`)
        .join('')}<th>警示</th></tr></thead><tbody>${
        d.rows
            .map(
                (r, i) =>
                    `<tr><td><button type="button" class="alr-person" data-alr-detail="${i}">${alrEsc(r.employeeId)}<strong>${alrEsc(r.name)}</strong></button><small>${alrEsc(r.accountStatus)}</small></td><td>${alrEsc(r.department)}<small>${alrEsc(r.serviceDate || '未核對')}</small></td>${Object.keys(
                        alrColumns
                    )
                        .map(
                            (k) =>
                                `<td title="${alrEsc(r.metrics[k][u]?.numerator != null ? r.metrics[k][u].numerator + '/' + r.metrics[k][u].denominator : '無可靠資料')}">${alrEsc(alrValue(r.metrics[k][u]))}</td>`
                        )
                        .join('')}<td class="alr-warning">${alrEsc(r.warnings.join(' '))}</td></tr>`
            )
            .join('') || '<tr><td colspan="16">沒有符合條件的人員。</td></tr>'
    }</tbody></table></div><div id="alr-detail"></div><p class="alr-foot">資料產生時間 ${alrEsc(new Date(d.generatedAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}))} · 點選工號姓名可看真實來源明細。匯出保留精確分數。</p>`;
}
function alrPaint() {
    const root = document.getElementById('al-report');
    if (root) root.outerHTML = alReportView();
}
async function alReportLoad() {
    alrGuard();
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
    if (!r) return;
    const root = document.getElementById('alr-detail');
    if (!root) return;
    const table = (headers, rows) =>
        `<div class="alr-scroll"><table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((v) => `<td>${alrEsc(v)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${headers.length}">無紀錄</td></tr>`}</tbody></table></div>`;
    root.innerHTML = `<section class="alr-detail"><h4>${alrEsc(r.employeeId)} ${alrEsc(r.name)} · 來源明細</h4><p>到職 ${alrEsc(r.hireDate || '—')}／離職 ${alrEsc(r.leaveDate || '—')}／年資起算 ${alrEsc(r.serviceDate || '—')}</p><h5>完整權利（尚未入帳也會列示）</h5>${table(
        ['資格日', '來源', '權利期間迄日（不含）', '狀態', '完整小時'],
        r.details.sources.map((l) => [
            l.acquisitionDate,
            alrSource(l.eventKey),
            l.periodEndExclusive,
            alrStatus(l.status) + '／' + l.postingStatus,
            alrExact(l.statutoryHours),
        ])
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
        ])
    )}<h5>請假逐日分攤</h5>${table(
        ['單號', '狀態', '日期', '小時'],
        r.details.requests.flatMap((req) =>
            req.daily.map((x) => [req.id, alrStatus(req.status), x.date, alrValue(x.hours)])
        )
    )}<h5>封存任職段（與本次任職隔離）</h5>${table(
        ['任職段', '到職日', '離職日', '再到職日'],
        (r.details.history || []).map((h) => [h.id, h.hireDate, h.leaveDate, h.rehireDate])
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
                        ])
                    )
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
                            ])
                        )
                    )
                )
        )
        .join('')}<h5>帳本異動</h5>${table(
        ['紀錄編號', '時間', '動作', '請假單號', '異動小時'],
        r.details.ledger.map((l) => [
            l.id,
            alTime(l.createdAt),
            alrStatus(l.action),
            l.requestId || '',
            alrValue(l.delta ?? l.amount),
        ])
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
            { headers: { Authorization: `Bearer ${state.token}` } }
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
