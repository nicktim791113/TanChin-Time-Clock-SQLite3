'use strict';
// Pure forecast. No enrollment, grant, charge, scheduler or audit calls.
const calc = require('./annual-leave-calculator');
const exact = (value) => calc.rational(value);
const sum = (values) => values.reduce((a, b) => calc.add(a, b), exact('0'));
const unknown = () => ({ days: null, hours: null });
const pair = (days, hours) => ({ days: days == null ? null : exact(days), hours: hours == null ? null : exact(hours) });
const termSort = (a, b) =>
    String(a.effectiveFrom || a.effective_from || '').localeCompare(String(b.effectiveFrom || b.effective_from || ''));
const effective = (p) => p.effectiveFrom || p.effective_from || '';
const publicWarning = (warning) =>
    ({
        EDGE_DATE_CONFIRMATION: warning.blocking
            ? '月底或閏日暫估採同日，無同日取月底。正式給假前仍須核實。'
            : '月底或閏日依已確認的同日或月底規則計算。',
        SOURCE_BEFORE_CURRENT_HIRE: '本次任職前來源不併入新段；既有權利須另核對。',
        PRE_2017_SOURCE: '含2017年前來源，現行級距不可直接回算。',
        EXCLUDED_SERVICE_CONVENTION: '依已保存不計年資期間推遲資格日，未輸出個別期間。',
        RECOGNIZED_PRIOR_SERVICE: '採已核對認列年資起點；本次到職前來源不自動併入。',
        PART_TIME_CONVERSION_BASIS: '部分工時依已核對比例及基準工時推算。',
        ADVANCE_BEFORE_TERMINATION: '公司元旦已預給，但法定週年前已離職；年度配置保留，不能視為已取得法定權利。',
        ADVANCE_SERVICE_REVIEW: '留停或特殊年資使本年預給級距無法可靠認定，請另行核對。',
        TERMINATION_RECONCILIATION: '依已知最後在職日排除後續資格；已取得完整權利不因離職月份縮減。',
    })[warning.code] || '年資或計算規則需核對。';
function forecast(db, { year } = {}) {
    year = Number(year);
    if (!Number.isInteger(year) || year < 2017 || year > 2100)
        throw Object.assign(new Error('預估年度須為2017至2100。'), { statusCode: 400 });
    const store = db.getAnnualLeave(),
        s = store.forecastInputs(),
        from = `${year}-01-01`,
        end = `${year + 1}-01-01`,
        asOf = `${year}-12-31`;
    const policies = (s.policies || []).filter((p) => effective(p) < end).sort(termSort),
        rows = [];
    for (const employee of s.employees || []) {
        const row = {
            employeeId: employee.id || employee.employeeId,
            name: employee.name || '',
            department: employee.department || '',
            hireDate: employee.hire_date || null,
            leaveDate: employee.leave_date || employee.termination_date || null,
            serviceDate: null,
            policyLabel: '未設定制度',
            basis: '本次任職，未扣假單。',
            warnings: [],
            annual: unknown(),
            allocated: unknown(),
            earned: unknown(),
            sources: [],
        };
        rows.push(row);
        const warn = (message) => {
            if (!row.warnings.includes(message)) row.warnings.push(message);
        };
        try {
            const service = (s.services || []).find((x) => x.employeeId === row.employeeId);
            if (!row.hireDate) {
                warn('缺少本次到職日，無法可靠預估。');
                continue;
            }
            if (
                service &&
                (service.reviewRequired ||
                    (service.hireDate && service.hireDate !== row.hireDate) ||
                    (service.leaveDate || '') !== (row.leaveDate || ''))
            ) {
                warn('年資或到離職日有待核對異動，本人預估暫留空。');
                continue;
            }
            row.serviceDate = service?.serviceDate || row.hireDate;
            const versions = (
                service?.versions?.length
                    ? service.versions
                    : [
                          service || {
                              dayHours: '8',
                              employmentType: 'full_time',
                              entitlementFactor: '1',
                              effectiveFrom: row.hireDate,
                          },
                      ]
            )
                .slice()
                .sort(termSort);
            if (!service) {
                warn('依名冊暫估，每日8小時。');
                row.basis += ' 按名冊到職日、全時每日 8 小時、無留停估算。';
            } else row.basis += ' 採已核實的年資及工時版本。';
            if ((s.employmentHistory || []).some((h) => h.employeeId === row.employeeId))
                warn('同工號有前段任職；本表只算本次任職，不混入封存舊段。');
            const accounts = (s.accounts || []).filter((a) => a.employeeId === row.employeeId);
            const types = new Set(accounts.map((a) => a.leaveTypeId));
            if (!types.size) for (const p of policies) types.add(p.leaveTypeId || 'annual');
            if (types.size > 1) {
                warn('有多個特休假別制度，需先確認本人的適用制度，年度預估留空。');
                continue;
            }
            const type = [...types][0],
                availablePolicies = policies.filter((p) => (p.leaveTypeId || 'annual') === type && effective(p) < end);
            const starting = availablePolicies.filter((p) => effective(p) <= from).at(-1) || availablePolicies[0];
            row.policyLabel = starting?.name || starting?.label || '未設定制度（法定週年參考）';
            const januaryAdvance = starting?.yearGrantMode === 'january_advance';
            if (starting) row.basis += januaryAdvance
                ? ' 元旦預給按可用日選工時版本，法定資格日另列，已入帳依快照。'
                : ' 依年度適用制度推估；各來源按資格取得日選版本，已固定來源例外。';
            const fixed = (s.lots || []).filter(
                (l) =>
                    l.employeeId === row.employeeId &&
                    (!l.accountId || accounts.some((a) => a.id === l.accountId)) &&
                    l.acquisitionDate >= row.hireDate
            );
            const base = {
                employeeId: row.employeeId,
                hireDate: row.hireDate,
                serviceDate: row.serviceDate,
                excludedPeriods: service?.excludedPeriods || [],
                leaveDate: row.leaveDate || undefined,
                asOf,
                edgeDateConfirmed: !!service?.edgeDateConfirmed,
            };
            const termsAt = (date) => versions.filter((v) => effective(v) <= date).at(-1) || versions[0];
            const run = (y, p, terms) =>
                calc.calculate({
                    ...base,
                    ...p,
                    year: y,
                    period: p.period || 'anniversary',
                    prorationBasis: p.prorationBasis || 'calendar_month',
                    rounding: p.rounding || 'raw',
                    halfYearMode: p.halfYearMode || 'prorated',
                    dayHours: terms.dayHours,
                    employmentType: terms.employmentType || 'full_time',
                    entitlementFactor: terms.entitlementFactor ?? '1',
                    factorBasis: terms.factorBasis || '',
                });
            const checkWarnings = (result) => {
                for (const w of result.warnings) {
                    warn(publicWarning(w));
                    // Date conventions are estimates only. Never set edgeDateConfirmed or waive a posting check.
                    // The calculator already excludes events before hire. Preserve later verified milestones.
                    if (w.blocking && !['EDGE_DATE_CONFIRMATION', 'SOURCE_BEFORE_CURRENT_HIRE'].includes(w.code))
                        throw Object.assign(new Error(), { forecastBlocked: true });
                }
            };
            const seeds = [];
            for (const y of [Math.max(2017, year - 1), year]) {
                const result = run(y, { period: 'anniversary', rounding: 'raw' }, versions[0]);
                checkWarnings(result);
                seeds.push(...result.sourceLots);
            }
            if (row.hireDate >= end || (row.leaveDate && row.leaveDate < from)) {
                warn('所選年度不在本次任職期間內，未計入其他任職段。');
                row.annual = pair('0', '0');
                row.allocated = pair('0', '0');
                row.earned = pair('0', '0');
                continue;
            }
            // Long exclusions can move an entire milestone out of this year, leaving no candidate to validate.
            if (januaryAdvance) checkWarnings(run(year, starting, termsAt(from)));
            const candidates = [...new Map([...seeds, ...fixed].map((l) => [l.eventKey, l])).values()]
                .filter(
                    (l) =>
                        l.acquisitionDate < end &&
                        l.acquisitionDate >= row.hireDate &&
                        (!row.leaveDate ||
                            l.acquisitionDate <= row.leaveDate ||
                            (januaryAdvance && row.leaveDate >= from))
                )
                .sort((a, b) => a.acquisitionDate.localeCompare(b.acquisitionDate));
            const internals = [];
            for (const candidate of candidates) {
                const pinned = fixed.find((l) => l.eventKey === candidate.eventKey);
                let policy =
                    pinned?.policy ||
                    (januaryAdvance && /^y\d+$/.test(candidate.eventKey) && Number(candidate.eventKey.slice(1)) >= 2
                        ? starting
                        : availablePolicies.filter((p) => effective(p) <= candidate.acquisitionDate).at(-1));
                const assumed = !policy && starting;
                if (assumed) policy = starting;
                if (januaryAdvance && candidate.acquisitionDate < from && !pinned) continue;
                const terms = termsAt(candidate.acquisitionDate),
                    fallback = { period: 'anniversary', rounding: 'raw' };
                let result = pinned
                    ? null
                    : run(Number(candidate.acquisitionDate.slice(0, 4)), policy || fallback, terms);
                if (result) checkWarnings(result);
                let lot = pinned || result.sourceLots.find((l) => l.eventKey === candidate.eventKey);
                if (!pinned && lot?.yearGrantMode === 'january_advance') {
                    const grantTerms = termsAt(lot.availableFrom);
                    if (grantTerms !== terms) {
                        warn('可用日與法定取得日適用不同工時／比例，預估保留可用日凍結額，須人工核對。');
                        result = run(Number(lot.acquisitionDate.slice(0, 4)), policy, grantTerms);
                        checkWarnings(result);
                        lot = result.sourceLots.find((l) => l.eventKey === candidate.eventKey);
                    }
                    if (lot && effective(policy) > lot.availableFrom) {
                        warn('元旦預給制度在可用日尚未生效，不能回溯預給；請另核適用版本。');
                        throw Object.assign(new Error(), { forecastBlocked: true });
                    }
                }
                if (
                    !lot ||
                    lot.acquisitionDate >= end ||
                    lot.acquisitionDate < row.hireDate ||
                    (row.leaveDate &&
                        lot.acquisitionDate > row.leaveDate &&
                        !(lot.yearGrantMode === 'january_advance' && lot.availableFrom <= row.leaveDate))
                )
                    continue;
                const period = policy?.period || 'anniversary',
                    prior = lot.acquisitionDate < from;
                if (period === 'anniversary' && prior) continue;
                const partition = policy
                    ? period === 'calendar_year'
                        ? calc.partitionLot(lot, { year, prorationBasis: policy.prorationBasis || 'calendar_month' })
                        : { rawDays: lot.statutoryDays, rawHours: lot.statutoryHours }
                    : null;
                if (policy && !partition) continue;
                if (assumed)
                    warn(prior ? '跨年來源依年度起始適用制度推估。' : '取得日早於首版制度，暫依首版制度估算。');
                const full = pair(lot.statutoryDays, lot.statutoryHours);
                row.sources.push({
                    eventKey: lot.eventKey,
                    acquisitionDate: lot.acquisitionDate,
                    availableFrom: lot.availableFrom || lot.acquisitionDate,
                    yearGrantMode: lot.yearGrantMode || policy?.yearGrantMode || 'standard',
                    status:
                        (lot.yearGrantMode !== 'january_advance' && lot.status) ||
                        (row.leaveDate && lot.acquisitionDate > row.leaveDate
                            ? 'ineligible_after_leave'
                            : lot.acquisitionDate <= (lot.yearGrantMode === 'january_advance' ? s.today : asOf)
                              ? 'acquired'
                              : 'projected'),
                    posted: !!pinned,
                    full,
                    allocated: partition ? pair(partition.rawDays, partition.rawHours) : unknown(),
                    prior,
                    policyLabel: policy?.name || policy?.label || '法定週年參考',
                });
                internals.push({
                    period,
                    rounding: policy?.rounding || 'raw',
                    dayHours:
                        full.days && calc.compare(full.days, '0') !== 0
                            ? calc.divide(full.hours, full.days)
                            : terms.dayHours,
                    known: !!policy,
                });
                if (pinned) warn('已入帳來源依固定快照，不以後續制度或工時重算。');
            }
            row.earned = pair(
                sum(
                    row.sources.filter((l) => !l.prior && l.status !== 'ineligible_after_leave').map((l) => l.full.days)
                ),
                sum(
                    row.sources
                        .filter((l) => !l.prior && l.status !== 'ineligible_after_leave')
                        .map((l) => l.full.hours)
                )
            );
            if (!starting && internals.every((i) => !i.known)) {
                warn('尚無適用制度；僅提供本年法定週年完整權利參考，年度配置與制度預估留空。');
                continue;
            }
            if (internals.some((i) => !i.known)) {
                warn('部分來源缺適用制度，年度合計留空。');
                continue;
            }
            row.allocated = pair(
                sum(row.sources.map((l) => l.allocated.days)),
                sum(row.sources.map((l) => l.allocated.hours))
            );
            if (januaryAdvance && row.sources.some((l) => l.prior && l.yearGrantMode !== 'january_advance')) {
                warn('含真實舊制跨年入帳來源，須另核舊帳與元旦預給，不混加為新制年度額度。');
                row.annual = unknown();
                continue;
            }
            const periods = new Set(internals.map((i) => i.period)),
                roundings = new Set(internals.map((i) => i.rounding));
            if (periods.size > 1 || roundings.size > 1) {
                warn('年度來源混用期間或進位規則；原值逐來源保留，制度總額須另核對。');
                continue;
            }
            const rounding = internals[0]?.rounding || starting?.rounding || 'raw';
            const days = rounding === 'ceil_1_decimal' ? calc.ceil1(row.allocated.days) : row.allocated.days,
                delta = calc.subtract(days, row.allocated.days);
            const hoursSet = new Set(
                internals.map((i) => `${exact(i.dayHours).numerator}/${exact(i.dayHours).denominator}`)
            );
            row.annual = pair(
                days,
                hoursSet.size > 1 && calc.compare(delta, '0') !== 0
                    ? null
                    : calc.add(
                          row.allocated.hours,
                          calc.multiply(delta, internals[0]?.dayHours || versions[0].dayHours)
                      )
            );
            if (row.annual.hours == null) warn('同年度工時不同，進位差額小時無可靠換算；原值仍逐來源保存。');
            if (rounding === 'ceil_1_decimal')
                warn('年度配置先合計，再依制度無條件進位至小數第1位；不是各批分別進位。');
        } catch (error) {
            row.annual = unknown();
            row.allocated = unknown();
            row.earned = unknown();
            row.sources = [];
            warn(
                error.forecastBlocked
                    ? '資格或來源仍需人工核對，預估留空。'
                    : '日期、工時或來源資料不完整／不合法，請先核對此員工。'
            );
        }
    }
    return { year, today: s.today, rows };
}
module.exports = { forecast };
