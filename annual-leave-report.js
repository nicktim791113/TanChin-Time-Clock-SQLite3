'use strict';
// Read-only report: exact rational arithmetic; no grants, reconciliation or writes.
const c = require('./annual-leave-calculator');
const q = (v) => c.rational(v == null ? '0' : v);
const sum = (vs) => q(vs.reduce((a, b) => c.add(a, b), q('0')));
const day = (n) => new Date(Number(n) + 28800000).toISOString().slice(0, 10);
const text = (v) =>
    v == null
        ? '未建帳／待核對'
        : typeof v === 'object' && v.numerator != null
          ? `${v.decimal} (${v.numerator}/${v.denominator})`
          : String(v);
const metric = (hours, days) => ({
    hours: hours == null ? null : q(hours),
    days: days == null ? null : q(days),
});
function validDate(v) {
    return (
        /^\d{4}-\d{2}-\d{2}$/.test(v) &&
        Number.isFinite(Date.parse(v + 'T00:00:00Z')) &&
        new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v
    );
}
// The workbook and the visible report use the same allowlist. Never expose
// service evidence, reasons, HR notes or whole employee snapshots in JSON.
const pickFields = (row, fields) =>
    Object.fromEntries(fields.filter((key) => Object.hasOwn(row, key)).map((key) => [key, row[key]]));
const allocationSummary = (row) =>
    pickFields(row, [
        'id',
        'accountId',
        'employeeId',
        'sourceLotId',
        'kind',
        'year',
        'availableFrom',
        'acquisitionDate',
        'yearGrantMode',
        'periodStart',
        'periodEndExclusive',
        'hours',
        'dayHours',
        'adjustedHours',
        'closedHours',
        'usedHours',
        'heldHours',
        'availableHours',
        'usability',
        'balanceDate',
        'usableAsOf',
        'usableHours',
        'endedEmployment',
        'pendingSettlementHours',
        'settlementDue',
    ]);
const closureSummary = (row) =>
    pickFields(row, ['id', 'allocationId', 'amount', 'status', 'mode', 'year', 'employeeId']);
function reportDetails(data) {
    return {
        requests: data.requests,
        allocations: data.allocations.map(allocationSummary),
        sources: data.sources.map((row) =>
            pickFields(row, [
                'id',
                'eventKey',
                'acquisitionDate',
                'availableFrom',
                'yearGrantMode',
                'entitlementState',
                'periodStart',
                'periodEndExclusive',
                'status',
                'postingStatus',
                'statutoryHours',
                'statutoryDays',
            ]),
        ),
        closures: data.closures.map(closureSummary),
        ledger: data.ledger.map((row) =>
            pickFields(row, ['id', 'createdAt', 'action', 'requestId', 'allocationId', 'delta', 'amount']),
        ),
        history: data.history.map((h) => ({
            ...pickFields(h, [
                'id',
                'employeeId',
                'hireDate',
                'leaveDate',
                'serviceDate',
                'rehireDate',
                'settled',
            ]),
            accounts: (h.accounts || []).map((a) => ({
                account: { id: a.account?.id },
                allocations: (a.allocations || []).map(allocationSummary),
                closures: (a.closures || []).map(closureSummary),
                requestRows: (a.requestRows || []).map((r) => ({
                    requestId: r.requestId,
                    rows: (r.rows || []).map((d) =>
                        pickFields(d, ['date', 'status', 'amount', 'allocationId']),
                    ),
                })),
            })),
        })),
    };
}
function report(db, options = {}) {
    const year = Number(options.year || new Date().getFullYear());
    if (!Number.isInteger(year) || year < 2017 || year > 2100)
        throw Object.assign(new Error('年度須為 2017 至 2100。'), {
            statusCode: 400,
        });
    const s = db.getAnnualLeave().state(year),
        asOf = options.asOf || s.today;
    if (!validDate(asOf))
        throw Object.assign(new Error('截止日期不是有效日期。'), {
            statusCode: 400,
        });
    const from = `${year}-01-01`,
        end = `${year + 1}-01-01`,
        requests = db.queryLeaveRequests({ limit: false });
    const requestList = Array.isArray(requests) ? requests : requests.requests || requests.rows || [];
    const employees = s.employees.filter(
        (e) =>
            (!options.department || e.department === options.department) &&
            (!options.search ||
                `${e.id} ${e.name}`.toLocaleLowerCase().includes(String(options.search).toLocaleLowerCase())),
    );
    const rows = [];
    const snapshots =
        typeof db.getAnnualLeave().chargeSnapshots === 'function'
            ? db.getAnnualLeave().chargeSnapshots()
            : [];
    for (const e of employees) {
        const employed = (!e.hire_date || e.hire_date <= asOf) && (!e.leave_date || e.leave_date >= asOf);
        if ((options.status === 'active' && !employed) || (options.status === 'left' && employed)) continue;
        const service = s.services.find((x) => x.employeeId === e.id),
            allAccounts = s.accounts.filter((x) => x.employeeId === e.id),
            accounts = allAccounts.filter((x) => x.cutoverDate < end),
            warnings = [];
        const balanceDate =
            String(year) < s.today.slice(0, 4)
                ? `${year}-12-31`
                : String(year) > s.today.slice(0, 4)
                  ? from
                  : s.today;
        const allocations = s.allocations
            .filter(
                (a) =>
                    a.employeeId === e.id &&
                    accounts.some((x) => x.id === a.accountId || !a.accountId) &&
                    a.periodStart < end &&
                    a.periodEndExclusive > from,
            )
            .map((a) => {
                const advance = a.yearGrantMode === 'january_advance';
                const aggregate = s.balances.find(
                    (b) => b.employee_id === e.id && (!b.accountId || b.accountId === a.accountId),
                );
                const usableAsOf = advance ? aggregate?.usableAsOf || s.today : balanceDate;
                const endedEmployment = Boolean(
                    a.endedEmployment ||
                    (advance &&
                        (e.leave_date || e.termination_date) &&
                        s.today > (e.leave_date || e.termination_date)),
                );
                const expired = a.periodEndExclusive <= usableAsOf;
                const future = a.periodStart > usableAsOf;
                return {
                    ...a,
                    endedEmployment,
                    balanceDate: usableAsOf,
                    usableAsOf,
                    usableHours:
                        endedEmployment || expired || future
                            ? q('0')
                            : a.availableHours == null
                              ? null
                              : q(a.availableHours),
                    usability: endedEmployment
                        ? '任職已結束，不可使用；餘額待核對'
                        : expired
                          ? '已到期，不可使用；餘額待結清'
                          : future
                            ? '使用期間尚未開始'
                            : '使用期間內',
                };
            });
        const details = {
            history: (s.employmentHistory || []).filter((h) => h.employeeId === e.id),
            sources: [],
            allocations,
            requests: [],
            ledger: s.ledger.filter((x) => x.employeeId === e.id),
            closures: s.closures.filter((x) => x.employeeId === e.id),
        };
        const metrics = {
            acquired: metric(null, null),
            annualAcquired: metric(null, null),
            notYet: metric(null, null),
            advanced: metric(null, null),
            pendingSettlement: metric(null, null),
            projected: metric(null, null),
            posted: metric(null, null),
            opening: metric(null, null),
            carry: metric(null, null),
            adjusted: metric(null, null),
            closed: metric(null, null),
            approved: metric(null, null),
            future: metric(null, null),
            pending: metric(null, null),
            available: metric(null, null),
        };
        const annualType =
            accounts[0]?.leaveTypeId ||
            s.leaveTypes?.find((t) => t.id === 'annual' || ['特休', '特休假', '特別休假'].includes(t.name))
                ?.id ||
            'annual';
        const applicablePolicies = s.policies.filter((p) => !p.leaveTypeId || p.leaveTypeId === annualType);
        let policy =
            accounts[0]?.policy ||
            s.policies.find((p) => p.id === s.lots.find((l) => l.employeeId === e.id)?.policyId) ||
            applicablePolicies.filter((p) => p.effectiveFrom <= `${year}-12-31`).at(-1);
        const selectedPolicy = applicablePolicies.filter((p) => p.effectiveFrom <= from).at(-1) || policy;
        if (service && selectedPolicy?.yearGrantMode === 'january_advance') {
            policy = selectedPolicy;
            try {
                const versions = service.versions?.length ? service.versions : [service];
                const run = (terms) =>
                    c.calculate({
                        ...policy,
                        employeeId: e.id,
                        hireDate: service.hireDate || e.hire_date,
                        serviceDate: service.serviceDate,
                        leaveDate: e.leave_date || e.termination_date || undefined,
                        excludedPeriods: service.excludedPeriods || [],
                        year,
                        asOf,
                        edgeDateConfirmed: !!service.edgeDateConfirmed,
                        dayHours: terms.dayHours,
                        employmentType: terms.employmentType,
                        entitlementFactor: terms.entitlementFactor,
                        factorBasis: terms.factorBasis,
                    });
                const base = run(versions[0]);
                const calculated = base.sourceLots
                    .map((source) => {
                        const available = source.availableFrom || source.acquisitionDate;
                        const terms =
                            versions
                                .filter((v) => (v.effectiveFrom || service.cutoverDate) <= available)
                                .at(-1) || versions[0];
                        return run(terms).sourceLots.find(
                            (lot) =>
                                lot.eventKey === source.eventKey &&
                                lot.acquisitionDate === source.acquisitionDate,
                        );
                    })
                    .filter(
                        (lot) => lot && (lot.availableFrom || lot.acquisitionDate) >= policy.effectiveFrom,
                    );
                // A new January policy does not invent the previous policy's
                // unposted proration. Existing real lots remain immutable evidence.
                const fixed = s.lots.filter(
                    (lot) =>
                        lot.employeeId === e.id &&
                        (!lot.accountId || accounts.some((a) => a.id === lot.accountId)) &&
                        lot.periodStart < end &&
                        lot.periodEndExclusive > from,
                );
                const changedQualification = fixed.some((lot) =>
                    calculated.some(
                        (candidate) =>
                            candidate.eventKey === lot.eventKey &&
                            candidate.acquisitionDate !== lot.acquisitionDate,
                    ),
                );
                const relevant = [
                    ...new Map([...calculated, ...fixed].map((lot) => [lot.eventKey, lot])).values(),
                ].map((lot) => ({
                    ...lot,
                    status:
                        (e.leave_date || e.termination_date) &&
                        lot.acquisitionDate > (e.leave_date || e.termination_date)
                            ? 'ineligible_after_leave'
                            : lot.acquisitionDate <= asOf
                              ? 'acquired'
                              : 'projected',
                }));
                const part = (lot) =>
                    c.partitionLot(lot, {
                        year,
                        prorationBasis:
                            lot.policy?.prorationBasis || policy.prorationBasis || 'calendar_month',
                    });
                const total = (sources) => {
                    const parts = sources
                        .filter(
                            (l) =>
                                l.yearGrantMode === 'january_advance' ||
                                l.status !== 'ineligible_after_leave',
                        )
                        .map(part);
                    return metric(sum(parts.map((a) => a.rawHours)), sum(parts.map((a) => a.rawDays)));
                };
                details.sources = relevant;
                metrics.projected = total(relevant);
                const acquired = relevant.filter((l) => l.status === 'acquired');
                metrics.acquired = metric(
                    sum(acquired.map((l) => l.statutoryHours)),
                    sum(acquired.map((l) => l.statutoryDays)),
                );
                metrics.annualAcquired = total(acquired);
                metrics.notYet = total(relevant.filter((l) => l.status !== 'acquired'));
                if (accounts.length)
                    metrics.advanced = total(
                        relevant.filter(
                            (l) =>
                                l.yearGrantMode === 'january_advance' &&
                                l.status !== 'acquired' &&
                                (l.availableFrom || l.acquisitionDate) <= asOf &&
                                fixed.some(
                                    (f) =>
                                        f.eventKey === l.eventKey && f.acquisitionDate === l.acquisitionDate,
                                ),
                        ),
                    );
                warnings.push(...base.warnings.map((w) => w.message));
                warnings.push(
                    '元旦預給的可用日與法定資格日分開；預給尚未實得不加進已取得。年底未休僅列待結算工資，不代表已付款。',
                );
                if (fixed.some((l) => l.yearGrantMode !== 'january_advance')) {
                    metrics.projected = metric(null, null);
                    warnings.push(
                        '舊制已入帳來源依原快照保留；與新制混用時年度預計留空另核對，未入帳的前年度理論分攤不補加到新制。',
                    );
                }
                if (
                    relevant.some(
                        (l) => l.yearGrantMode === 'january_advance' && l.status === 'ineligible_after_leave',
                    )
                )
                    warnings.push('已預給來源於法定資格日前離職，未成就部分不是已取得法定權利，須另行核對。');
                if (changedQualification)
                    warnings.push(
                        '已入帳法定資格日與目前年資試算不同，原快照保留；資格成就與年度總額須人工核對。',
                    );
                if (base.manualConfirmationRequired || service.reviewRequired || changedQualification) {
                    metrics.projected = metric(null, null);
                    metrics.acquired = metric(null, null);
                    metrics.annualAcquired = metric(null, null);
                    metrics.notYet = metric(null, null);
                    warnings.push('新制年資或資格日待核對；未知總額留空，不以預給代替實得。');
                }
            } catch (err) {
                warnings.push('元旦預給來源待核對：' + err.message);
            }
        } else if (service && policy) {
            try {
                const input = {
                    employeeId: e.id,
                    hireDate: service.hireDate || e.hire_date,
                    serviceDate: service.serviceDate,
                    leaveDate: e.leave_date || undefined,
                    excludedPeriods: service.excludedPeriods || [],
                    year,
                    asOf,
                    edgeDateConfirmed: !!service.edgeDateConfirmed,
                    ...policy,
                };
                // Use the verified working terms effective at each acquisition date.
                const versions = service.versions?.length ? service.versions : [service],
                    results = new Map();
                const run = (v) => {
                    const key = v.id || v.effectiveFrom || 'base';
                    if (!results.has(key))
                        results.set(
                            key,
                            c.calculate({
                                ...input,
                                dayHours: v.dayHours,
                                employmentType: v.employmentType,
                                entitlementFactor: v.entitlementFactor,
                                factorBasis: v.factorBasis,
                            }),
                        );
                    return results.get(key);
                };
                const base = run(versions[0]);
                const sources = base.sourceLots
                    .map((l) => {
                        const v =
                            versions
                                .filter((v) => (v.effectiveFrom || service.cutoverDate) <= l.acquisitionDate)
                                .at(-1) || versions[0];
                        return run(v).sourceLots.find((x) => x.eventKey === l.eventKey);
                    })
                    .filter(Boolean);
                details.sources = sources;
                for (const r of results.values()) warnings.push(...r.warnings.map((w) => w.message));
                const acquired = sources.filter((l) => l.status === 'acquired');
                metrics.acquired = metric(
                    sum(acquired.map((l) => l.statutoryHours)),
                    sum(acquired.map((l) => l.statutoryDays)),
                );
                // Anniversary reports include sources intersecting the year, not just events in it.
                let relevant = sources;
                if (policy.period === 'anniversary' && year > 2017) {
                    const previous = c.calculate({
                        ...input,
                        year: year - 1,
                        dayHours: versions[0].dayHours,
                        employmentType: versions[0].employmentType,
                        entitlementFactor: versions[0].entitlementFactor,
                        factorBasis: versions[0].factorBasis,
                    });
                    relevant = [
                        ...previous.sourceLots.filter(
                            (l) => l.periodStart < end && l.periodEndExclusive > from,
                        ),
                        ...sources,
                    ];
                    relevant = [...new Map(relevant.map((l) => [l.eventKey, l])).values()];
                    details.sources = relevant;
                }
                const acquiredRelevant = relevant.filter((l) => l.status === 'acquired');
                metrics.acquired = metric(
                    sum(acquiredRelevant.map((l) => l.statutoryHours)),
                    sum(acquiredRelevant.map((l) => l.statutoryDays)),
                );
                const segments = relevant
                    .filter((l) => l.status !== 'ineligible_after_leave')
                    .map((l) =>
                        policy.period === 'calendar_year'
                            ? c.partitionLot(l, {
                                  year,
                                  prorationBasis: policy.prorationBasis || 'calendar_month',
                              })
                            : { rawHours: l.statutoryHours, rawDays: l.statutoryDays },
                    );
                metrics.projected = metric(
                    sum(segments.map((x) => x.rawHours)),
                    sum(segments.map((x) => x.rawDays)),
                );
                const annualPart = (status) => {
                    const parts = relevant
                        .filter((l) => l.status === status)
                        .map((l) =>
                            policy.period === 'calendar_year'
                                ? c.partitionLot(l, {
                                      year,
                                      prorationBasis: policy.prorationBasis || 'calendar_month',
                                  })
                                : { rawHours: l.statutoryHours, rawDays: l.statutoryDays },
                        );
                    return metric(sum(parts.map((x) => x.rawHours)), sum(parts.map((x) => x.rawDays)));
                };
                metrics.annualAcquired = annualPart('acquired');
                metrics.notYet = annualPart('projected');
                if (base.manualConfirmationRequired || service.reviewRequired)
                    warnings.push('試算含待核對資料；年度預計不可直接當可用額度。');
            } catch (err) {
                warnings.push('年資試算待核對：' + err.message);
            }
        } else warnings.push('尚無完整年資／制度資料，無法確認法定權利。');
        if (!accounts.length) warnings.push('尚未建立精確特休權利帳；空白不代表零天。');
        else {
            const total = (field, predicate = () => true) =>
                sum(allocations.filter(predicate).map((a) => a[field] || '0'));
            const days = (field, predicate = () => true) =>
                sum(allocations.filter(predicate).map((a) => c.divide(a[field] || '0', a.dayHours)));
            const m = (field, predicate) => metric(total(field, predicate), days(field, predicate));
            metrics.posted = m('hours', (a) => !['carry', 'opening'].includes(a.kind));
            if (metrics.advanced.hours == null)
                metrics.advanced = m(
                    'hours',
                    (a) =>
                        a.yearGrantMode === 'january_advance' &&
                        (a.availableFrom || a.periodStart) <= asOf &&
                        a.acquisitionDate &&
                        (a.acquisitionDate > asOf || (e.leave_date && a.acquisitionDate > e.leave_date)),
                );
            metrics.opening = m('hours', (a) => a.kind === 'opening');
            metrics.carry = m('hours', (a) => a.kind === 'carry');
            metrics.adjusted = m('adjustedHours');
            metrics.closed = m('closedHours');
            if (allocations.some((a) => a.pendingSettlementHours != null))
                metrics.pendingSettlement = m('pendingSettlementHours');
            const usage = { approved: [], future: [], pending: [] };
            for (const req of requestList.filter(
                (r) =>
                    r.employee_id === e.id &&
                    accounts.some(
                        (a) =>
                            a.leaveTypeId === r.leave_type_id &&
                            Number(r.created_at) > Number(a.employeeEpoch || 0),
                    ),
            )) {
                if (!['approved', 'pending_admin', 'pending_supervisor'].includes(req.status)) continue;
                const mapped = snapshots
                    .filter((x) => x.employeeId === e.id)
                    .flatMap((x) => x.requestRows)
                    .find((x) => x.requestId === req.id);
                let charges = mapped
                    ? mapped.rows.map((x) => ({
                          date: x.date,
                          hours: x.amount,
                          allocationId: x.allocationId,
                      }))
                    : db.getLeaveEntitlements().charges(req.id);
                if (!charges.length) {
                    const start = day(req.start_at),
                        last = day(Number(req.end_at) - 1);
                    if (start === last && Number(req.duration_hours) > 0)
                        charges = [{ date: start, hours: String(req.duration_hours) }];
                    else if (start < end && last >= from)
                        warnings.push(`請假單 ${req.id} 缺少每日分攤；不可按開始日全數歸年。`);
                }
                const relevant = charges.filter(
                    (x) => x.date >= from && x.date < end && accounts.some((a) => x.date >= a.cutoverDate),
                );
                if (!relevant.length) continue;
                details.requests.push({
                    id: req.id,
                    status: req.status,
                    start: day(req.start_at),
                    end: day(Number(req.end_at) - 1),
                    daily: relevant,
                });
                for (const charge of relevant)
                    usage[
                        req.status === 'approved' ? (charge.date <= asOf ? 'approved' : 'future') : 'pending'
                    ].push(q(typeof charge.hours === 'object' ? charge.hours : String(charge.hours)));
            }
            const dayHours = allocations[0]?.dayHours || accounts[0].dayHours,
                mixed = allocations.some((a) => c.compare(a.dayHours, dayHours) !== 0);
            for (const key of Object.keys(usage))
                metrics[key] = metric(sum(usage[key]), mixed ? null : c.divide(sum(usage[key]), dayHours));
            // Current ledger availability includes reservations and future approvals. It is not a past snapshot.
            metrics.available = m('usableHours');
            warnings.push(
                ...accounts.flatMap((a) => a.warnings || []),
                ...allocations.flatMap((a) => a.warnings || []),
            );
            const balances = s.balances.filter((b) => b.employee_id === e.id);
            if (balances.some((b) => ('usableHours' in b ? b.usableHours : b.availableHours) == null))
                metrics.available = metric(null, null);
            else if (balances.length)
                metrics.available = metric(
                    sum(
                        balances.map(
                            (b) =>
                                b.exact?.usableHours ??
                                b.usableHours ??
                                b.exact?.availableHours ??
                                String(b.availableHours),
                        ),
                    ),
                    balances.some(
                        (b) =>
                            ('usableDays' in (b.exact || {}) ? b.exact.usableDays : b.exact?.availableDays) ==
                            null,
                    )
                        ? null
                        : sum(balances.map((b) => b.exact?.usableDays ?? b.exact.availableDays)),
                );
            const expired = sum(balances.map((b) => b.exact?.expiredHours ?? b.expiredHours ?? '0'));
            if (c.compare(expired, '0') > 0)
                warnings.push(
                    `到期未清另計 ${text(expired)} 小時，不列入目前可用；可用基準日 ${[...new Set(allocations.map((a) => a.usableAsOf))].join('、') || balanceDate}。`,
                );
            if (accounts.some((a) => a.cutoverDate > from))
                warnings.push('本年度不足全年建帳；請假與餘額僅涵蓋接管日起，前段請另核對。');
            if (mixed) warnings.push('年度混合每日工時；請假天數不以單一日工時推算，請看小時及來源明細。');
        }
        if (!accounts.length && allAccounts.length)
            warnings.push('所選年度在接管起日前，屬接管前未建帳；用假與可用留白，封存舊段仍可查看。');
        details.sources = details.sources.map((l) => {
            const posted = s.lots.some(
                (p) =>
                    p.employeeId === e.id &&
                    p.eventKey === l.eventKey &&
                    p.acquisitionDate === l.acquisitionDate,
            );
            const advance =
                l.yearGrantMode === 'january_advance' &&
                l.status !== 'acquired' &&
                (l.availableFrom || l.acquisitionDate) <= asOf;
            return {
                ...l,
                entitlementState:
                    l.status === 'acquired'
                        ? 'acquired'
                        : l.status === 'ineligible_after_leave'
                          ? 'left_before_acquisition'
                          : advance && posted
                            ? 'advanced_unearned'
                            : 'not_acquired',
                postingStatus: posted
                    ? advance
                        ? '已預給入帳，尚未實得法定權利'
                        : '已入帳'
                    : l.status === 'acquired'
                      ? '已取得未入帳'
                      : '未取得未入帳',
            };
        });
        if (service?.reviewRequired) {
            metrics.acquired = metric(null, null);
            metrics.projected = metric(null, null);
            metrics.annualAcquired = metric(null, null);
            metrics.notYet = metric(null, null);
            metrics.advanced = metric(null, null);
            warnings.push('年資異動待核對，試算暫不作為確定權利。');
        }
        if (!String(asOf).startsWith(String(year) + '-'))
            warnings.push('截止日與所選年度不同：請假僅統計所選年度；年資資格以截止日判斷。');
        if (!accounts.length && service && policy)
            warnings.push('年度預計為已核對年資的參考試算，尚未入帳，不可用來請假扣抵。');
        if (details.history.length) warnings.push('同工號有封存任職段，舊段明細另列，不併入本次任職餘額。');
        const notice = s.balances.find(
            (b) => b.employee_id === e.id && b.advanceNotice?.year === year,
        )?.advanceNotice;
        const advanceNotice = notice?.label
            ? pickFields(notice, ['year', 'label', 'warning', 'exceeded', 'insufficient'])
            : null;
        rows.push({
            advanceNotice,
            employeeId: e.id,
            name: e.name,
            department: e.department || '',
            hireDate: e.hire_date || null,
            leaveDate: e.leave_date || null,
            serviceDate: service?.serviceDate || null,
            asOf,
            employmentStatus: employed ? '在職' : '離職／未到職',
            accountStatus: accounts.length ? '已建帳' : allAccounts.length ? '接管前未建帳' : '未建帳',
            metrics,
            warnings: [...new Set(warnings)],
            details: reportDetails(details),
        });
    }
    return {
        year,
        asOf,
        filters: {
            year,
            asOf,
            department: options.department || '',
            search: options.search || '',
            status: options.status || '',
        },
        generatedAt: new Date().toISOString(),
        balanceBasis: rows.some(
            (r) =>
                r.details.sources.some((l) => l.yearGrantMode === 'january_advance') ||
                r.details.allocations.some((a) => a.yearGrantMode === 'january_advance'),
        )
            ? '新制可用以目前實際系統日期為準，查過去年份也不恢復已到期或離職後的可用額；待結算工資另列。舊制仍採當年度今日、過去年份年底、未來年份年初。已扣未來核准及待審；兩制皆不是請假截止日歷史快照'
            : '可用依來源使用期間判斷，排除到期未清；已扣未來核准及待審。當年度以今日、以前年份以年底、未來年份以年初為基準，不是請假截止日歷史快照',
        projectionBasis:
            '年度預計保留精確原值，未包含新給假進位差額；不等同可用額度。可用／預給日與法定資格日分開；已預給不等於已取得。到期待結算工資尚待人工確認，wage_pending 是已確認待薪資處理，兩者都不代表已付款',
        departments: [...new Set(s.employees.map((e) => e.department).filter(Boolean))].sort(),
        rows,
    };
}
const sourceName = (key) =>
    key === 'm6'
        ? '滿半年'
        : /^y\d+$/.test(key || '')
          ? `滿${{ 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 7: '七', 8: '八', 9: '九', 10: '十' }[Number(key.slice(1))] || Number(key.slice(1))}年`
          : key || '';
const columns = {
    available: '目前可用',
    projected: '年度預計原值',
    posted: '給假入帳',
    approved: '截至日已核准',
    future: '截止日後已核准',
    pending: '待審',
    opening: '期初轉入',
    carry: '遞延轉入',
    adjusted: '調整',
    closed: '已結算',
    annualAcquired: '年度配置已取得原值',
    notYet: '年度配置未實得原值（含離職未成就）',
    acquired: '相關來源已取得完整權利',
    advanced: '已預給尚未實得（入帳額）',
    pendingSettlement: '到期待結算工資（未確認）',
};
function workbook(data) {
    const XLSX = require('xlsx'),
        book = XLSX.utils.book_new();
    const noticeColumns = data.rows.some((row) => row.advanceNotice?.label)
        ? ['元旦預發提示', '預發申請警示']
        : [];
    const header = [
        '工號',
        '姓名',
        '部門',
        '到職日',
        '離職日',
        '年資起算日',
        '截止日',
        '建帳狀態',
        ...Object.values(columns).flatMap((x) => [x + '（天）', x + '（小時）']),
        '警示',
        ...noticeColumns,
    ];
    const rows = data.rows.map((r) => [
        r.employeeId,
        r.name,
        r.department,
        r.hireDate,
        r.leaveDate,
        r.serviceDate,
        r.asOf,
        r.accountStatus,
        ...Object.keys(columns).flatMap((k) => [
            r.metrics[k].days == null
                ? null
                : Number(r.metrics[k].days.numerator) / Number(r.metrics[k].days.denominator),
            r.metrics[k].hours == null
                ? null
                : Number(r.metrics[k].hours.numerator) / Number(r.metrics[k].hours.denominator),
        ]),
        r.warnings.join(' '),
        ...(noticeColumns.length ? [r.advanceNotice?.label || '', r.advanceNotice?.warning || ''] : []),
    ]);
    const safeRows = (values) =>
        values.map((row) =>
            row.map((value) =>
                typeof value === 'string' && value.length > 32000
                    ? value.slice(0, 31980) + '…（內容過長，已截短）'
                    : value,
            ),
        );
    const sheet = XLSX.utils.aoa_to_sheet(
        safeRows([
            ['全公司年度特休總表', data.year, data.asOf],
            [data.balanceBasis],
            [data.projectionBasis],
            header,
            ...rows,
        ]),
    );
    sheet['!autofilter'] = {
        ref: `A4:${XLSX.utils.encode_col(header.length - 1)}${rows.length + 4}`,
    };
    sheet['!cols'] = header.map((_, i) => ({
        wch: i === header.length - 1 ? 65 : i < 8 ? 16 : 23,
    }));
    for (let ri = 0; ri < data.rows.length; ri++)
        for (let ki = 0; ki < Object.keys(columns).length; ki++)
            for (let ui = 0; ui < 2; ui++) {
                const key = Object.keys(columns)[ki],
                    unit = ui ? 'hours' : 'days',
                    v = data.rows[ri].metrics[key][unit],
                    cell = sheet[XLSX.utils.encode_cell({ r: ri + 4, c: 8 + ki * 2 + ui })];
                if (cell && v) {
                    cell.z = '#,##0.00';
                    cell.c = [{ a: '精確原值', t: `${v.numerator}/${v.denominator}` }];
                }
            }
    XLSX.utils.book_append_sheet(book, sheet, '年度總表');
    const statusName = (v) =>
        ({
            acquired: '已取得',
            projected: '未達資格',
            ineligible_after_leave: '離職後不取得',
            approved: '已核准',
            pending_admin: '待行政核准',
            pending_supervisor: '待主管核准',
            used: '已核准扣抵',
            held: '待審預占',
            wage_pending: '待未休工資處理',
            carried: '已遞延',
        })[v] ||
        v ||
        '';
    const kindName = (v) =>
        ({
            grant: '年資給假',
            opening: '期初轉入',
            carry: '遞延轉入',
            rounding: '進位加給',
            rounding_delta: '進位差額',
        })[v] ||
        v ||
        '';
    // Excel stores the numeric value; comments retain the exact fraction.
    // A snapshot has no movement amount and must stay blank, never a missing grant.
    const hoursCell = (value) => {
        if (value == null) return null;
        const v = q(value);
        return {
            t: 'n',
            v: Number(v.numerator) / Number(v.denominator),
            z: '#,##0.00',
            c: [{ a: '精確原值', t: v.numerator + '/' + v.denominator }],
        };
    };
    const details = [
        [
            '工號',
            '姓名',
            '任職段',
            '類別',
            '編號',
            '起日／異動時間',
            '迄日（不含）',
            '狀態／種類',
            '原始小時',
            '調整小時',
            '結算小時',
            '已核准扣抵小時',
            '待審小時',
            '批次有效可用小時',
            '原扣抵來源',
            '批次帳面餘額小時',
            '到期待結小時',
            '可用／預給日',
            '法定資格日',
            '年度給假方式',
            '到期待結算工資（未確認小時）',
            '是否已到結算期',
        ],
    ];
    const addAllocation = (r, a, segment, archived = false) => {
        const expired = !archived && a.periodEndExclusive <= a.balanceDate;
        const unavailable = archived || a.endedEmployment || expired || a.periodStart > a.balanceDate;
        const pending = expired && a.availableHours != null && c.compare(a.availableHours, '0') > 0;
        details.push([
            r.employeeId,
            r.name,
            segment,
            '入帳批次',
            a.id,
            a.periodStart,
            a.periodEndExclusive,
            kindName(a.kind) + (a.usability ? '／' + a.usability : ''),
            hoursCell(a.hours),
            hoursCell(a.adjustedHours),
            hoursCell(a.closedHours),
            hoursCell(a.usedHours),
            hoursCell(a.heldHours),
            hoursCell(unavailable ? '0' : (a.usableHours ?? a.availableHours)),
            a.sourceLotId || '',
            hoursCell(a.availableHours),
            hoursCell(pending ? a.availableHours : '0'),
            a.availableFrom || a.periodStart,
            a.acquisitionDate || '',
            a.yearGrantMode !== 'january_advance' ? '原制／依原快照'
                : a.availableFrom < a.acquisitionDate ? '元旦預給（不跨年分攤）' : '資格當日整筆給假',
            hoursCell(a.pendingSettlementHours),
            a.settlementDue == null ? '未知／原制' : a.settlementDue ? '是，待人工確認' : '否',
        ]);
    };
    for (const r of data.rows) {
        const segment = (r.hireDate || '未填到職日') + ' 起（本次）';
        for (const a of r.details.allocations) addAllocation(r, a, segment);
        for (const req of r.details.requests)
            for (const d of req.daily)
                details.push([
                    r.employeeId,
                    r.name,
                    segment,
                    '請假每日分攤',
                    req.id,
                    d.date,
                    '',
                    statusName(req.status),
                    hoursCell(d.hours),
                    '',
                    '',
                    '',
                    '',
                    '',
                    d.allocationId || '',
                ]);
        for (const l of r.details.sources)
            details.push([
                r.employeeId,
                r.name,
                segment,
                '完整年資權利',
                sourceName(l.eventKey),
                l.acquisitionDate,
                l.periodEndExclusive,
                statusName(l.status) + '／' + l.postingStatus,
                hoursCell(l.statutoryHours),
                '',
                '',
                '',
                '',
                '',
                '',
                '',
                '',
                l.availableFrom || l.acquisitionDate,
                l.acquisitionDate,
                l.yearGrantMode !== 'january_advance' ? '原制／依原快照'
                    : l.availableFrom < l.acquisitionDate ? '元旦預給（可用不等於實得）' : '資格當日整筆給假',
            ]);
        for (const h of r.details.history || []) {
            const oldSegment = (h.hireDate || '') + ' ～ ' + (h.leaveDate || '') + '（封存）';
            details.push([
                r.employeeId,
                r.name,
                oldSegment,
                '封存任職段',
                h.id,
                h.hireDate,
                h.leaveDate,
                '再到職：' + (h.rehireDate || ''),
            ]);
            for (const account of h.accounts || []) {
                for (const a of account.allocations || []) addAllocation(r, a, oldSegment, true);
                for (const req of account.requestRows || [])
                    for (const d of req.rows || [])
                        details.push([
                            r.employeeId,
                            r.name,
                            oldSegment,
                            '封存請假每日分攤',
                            req.requestId,
                            d.date,
                            '',
                            statusName(d.status),
                            hoursCell(d.amount),
                            '',
                            '',
                            '',
                            '',
                            '',
                            d.allocationId || '',
                        ]);
                for (const cl of account.closures || [])
                    details.push([
                        r.employeeId,
                        r.name,
                        oldSegment,
                        '封存結算',
                        cl.id,
                        '',
                        '',
                        statusName(cl.status),
                        '',
                        '',
                        hoursCell(cl.amount),
                        '',
                        '',
                        '',
                        cl.allocationId || '',
                    ]);
            }
        }
        for (const l of r.details.ledger)
            details.push([
                r.employeeId,
                r.name,
                segment,
                '帳本異動',
                l.id,
                new Date(l.createdAt).toISOString(),
                ' ',
                {
                    usage_delta: '核准扣抵異動',
                    reservation_delta: '待審預占異動',
                    allocation_snapshot: '扣抵來源對照',
                    grant: '給假入帳',
                    carry_in: '遞延轉入',
                    carry_out: '遞延轉出',
                    wage_pending: '待未休工資處理',
                    rounding_delta: '進位差額',
                    correction: '額度調整',
                }[l.action] || l.action,
                hoursCell(l.delta ?? l.amount),
                '',
                '',
                '',
                '',
                '',
                l.allocationId || '',
            ]);
        for (const cl of r.details.closures)
            details.push([
                r.employeeId,
                r.name,
                segment,
                '結算',
                cl.id,
                '',
                '',
                statusName(cl.status),
                '',
                '',
                hoursCell(cl.amount),
                '',
                '',
                '',
                cl.allocationId || '',
            ]);
    }
    // Explicit export columns only: never dump snapshots, evidence, reasons or JSON.
    const expandedDetails = data.rows.some(
        (r) =>
            r.details.sources.some((l) => l.yearGrantMode === 'january_advance') ||
            r.details.allocations.some(
                (a) => a.yearGrantMode === 'january_advance' || a.pendingSettlementHours != null,
            ),
    );
    const visibleDetails = expandedDetails ? details : details.map((row) => row.slice(0, 17));
    const detailSheet = XLSX.utils.aoa_to_sheet(safeRows(visibleDetails));
    detailSheet['!cols'] = visibleDetails[0].map((_, i) => ({
        wch: i === 2 ? 34 : i === 4 || i === 14 ? 38 : 22,
    }));
    detailSheet['!autofilter'] = {
        ref: 'A1:' + XLSX.utils.encode_col(visibleDetails[0].length - 1) + details.length,
    };
    XLSX.utils.book_append_sheet(book, detailSheet, '逐人來源明細');
    return XLSX.write(book, { bookType: 'xlsx', type: 'buffer' });
}
module.exports = { report, workbook, columns };
