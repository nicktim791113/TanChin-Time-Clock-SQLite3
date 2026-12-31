'use strict';

// Automatic annual leave is opt-in. One committed run per employee is isolated
// by a savepoint. Preview exercises that same path and rolls the whole run back.
const { createHash, randomUUID } = require('node:crypto');
const XLSX = require('xlsx');
const { compare } = require('./annual-leave-calculator');
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = (message, statusCode = 400) => {
    throw Object.assign(new Error(message), { statusCode });
};
const systemAudit = (record) => ({ actor_id: 'annual-scheduler', role: 'system', channel: 'scheduler', ...record });
const advance = (policy) => policy?.yearGrantMode === 'january_advance';
const yyyy = (date) => Number(date.slice(0, 4));
const later = (a, b) => (a > b ? a : b);

function createAnnualLeaveAutomation({
    store,
    sql,
    today,
    now,
    staff,
    accounts,
    services,
    saveServiceAuto,
    prepareAuto,
    postGrant,
    entryAudit,
    compute,
    calculateServiceVersions,
    lotsFor,
}) {
    sql.exec(`CREATE TABLE IF NOT EXISTS annual_leave_automation(
        id INTEGER PRIMARY KEY CHECK(id=1), config TEXT NOT NULL, last_run TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS annual_leave_auto_status(
        employee_id TEXT PRIMARY KEY, hire_date TEXT, result TEXT NOT NULL);`);
    const config = () => {
        const row = sql.prepare('SELECT * FROM annual_leave_automation WHERE id=1').get();
        return row ? { ...JSON.parse(row.config), lastRun: row.last_run } : null;
    };
    const cashout = (cfg) => advance(cfg) && cfg.priorCashout === true;
    const combine = (...parts) => parts.filter(Boolean).join('；');
    function prior(person, cfg) {
        return cashout(cfg) ? store.priorPending(person, cfg.leaveTypeId, cfg.start) : {};
    }
    function scheduleIssue(cfg) {
        if (!cfg?.scheduled) return '';
        const policy = linked(cfg.leaveTypeId).filter((p) => p.effectiveFrom <= cfg.start).at(-1);
        const type = sql.prepare('SELECT enabled,deducts_balance FROM leave_types WHERE id=?').get(cfg.leaveTypeId);
        if (!cashout(cfg) || !policy || policy.id !== cfg.policyId || hash(policy) !== cfg.policyHash ||
            !type?.enabled || !type.deducts_balance)
            return '預約制度或假別已變更，未啟用。請取消預約並重新試算。';
        return '';
    }
    function status() {
        const cfg = config();
        const rows = sql.prepare('SELECT result FROM annual_leave_auto_status ORDER BY employee_id')
            .all().map((r) => JSON.parse(r.result));
        if (!cashout(cfg)) return { config: cfg, rows };
        // Pending requests may change between daily runs. Never replay yesterday's reminder.
        const priorReminders = [];
        for (const person of staff()) {
            const { warning, issue } = prior(person, cfg);
            if (warning || issue) priorReminders.push({ employeeId: person.id, warning: combine(warning, issue) });
        }
        if (cfg.scheduled) cfg.scheduleIssue = scheduleIssue(cfg);
        return { config: cfg, rows, priorReminders };
    }
    const confirmations = new Map();
    const revision = () => hash([store.revision(), config(), today()]);
    const linked = (type) => store.policies().filter((p) => p.leaveTypeId === type);
    function settings(body) {
        const old = config(),
            year = Number(body.year),
            start = year + '-01-01';
        if (!Number.isInteger(year) || year < 2018 || year > Math.min(2100, yyyy(today()) + 1))
            fail('請選擇有效的啟用年度，最晚可預覽下一年。');
        const policy = store.policies().find((p) => p.id === body.policyId);
        if (!policy || policy.effectiveFrom > start) fail('請選擇啟用年度 1 月 1 日已生效的特休制度。');
        if (
            linked(policy.leaveTypeId)
                .filter((p) => p.effectiveFrom <= start)
                .at(-1)?.id !== policy.id
        )
            fail('請選擇當年元旦有效的最新版本。');
        if (old?.scheduled) fail('已有預約，請先取消預約再變更設定。', 409);
        if (old && (old.start !== start || old.policyId !== policy.id))
            fail('啟用後不能更改起始年度或原制度。請保留既有帳務。', 409);
        const hours = String(body.dayHours || '').trim();
        if (!/^\d{1,2}(?:\.\d{1,2})?$/.test(hours) || Number(hours) < 1 || Number(hours) > 24)
            fail('正常工時請填 1 至 24。');
        if (old && old.dayHours !== String(Number(hours))) fail('已啟用的工時基準不得覆寫，異動請建立個人年資版本。');
        const ids = new Set(staff().map((e) => e.id));
        if (!Array.isArray(body.exclude) || body.exclude.some((id) => !ids.has(id)))
            fail('另行核對名單已變更，請重新整理。');
        return {
            year,
            start,
            policyId: policy.id,
            ...(advance(policy) ? { yearGrantMode: policy.yearGrantMode } : {}),
            ...(advance(policy) && (old ? old.priorCashout : body.priorCashout) === true ? { priorCashout: true } : {}),
            leaveTypeId: policy.leaveTypeId,
            dayHours: String(Number(hours)),
            exclude: [...new Set(body.exclude)].sort(),
            enabled: true,
        };
    }
    function classify(person, service, account, cfg, asOf, pending) {
        if (cfg.exclude.includes(person.id)) return '已指定另行核對，暫停自動給假';
        if (!person.name?.trim() || /^(空白|停用)$/.test(person.name.trim())) return '空白或停用工號';
        if (!person.hire_date) return '缺到職日期';
        if (person.hire_date > asOf) return '尚未到職';
        if (person.leave_date && person.leave_date < cfg.start) return '啟用前已離職';
        if (person.leave_date && person.leave_date < asOf && !account) return '已離職，請核對最後任職日及結清資料';
        if (
            service &&
            (service.reviewRequired ||
                service.hireDate !== person.hire_date ||
                (service.leaveDate || '') !== (person.leave_date || ''))
        )
            return '年資或到離職日有變更，請先核對本段任職';
        if (account && advance(account) !== advance(cfg)) return '既有權利帳的給假方式不同，請先核對原帳與結清來源';
        if (account && (!service || account.cutoverDate < cfg.start)) return '已有啟用前權利帳，請核對原帳後個別管理';
        if (!account && service && service.cutoverDate !== later(person.hire_date, cfg.start))
            return '個人年資版本的開始日不同，請另行核對';
        if (!account && service && compare(service.openingHours || '0', '0') !== 0)
            return '另有期初餘額，請透過人工給假核對';
        if (
            !account &&
            sql
                .prepare('SELECT 1 FROM leave_entitlements WHERE employee_id=? AND leave_type_id=? AND year>=?')
                .get(person.id, cfg.leaveTypeId, cfg.year)
        )
            return '啟用年度已有人工額度，請另行核對';
        if (
            !service &&
            sql.prepare('SELECT 1 FROM leave_entitlement_employee_epochs WHERE employee_id=?').get(person.id)
        )
            return '工號曾移除或重用，請先核對任職';
        if (cashout(cfg) && !account && sql.prepare(
            'SELECT 1 FROM leave_entitlements WHERE employee_id=? AND leave_type_id=? AND year<?'
        ).get(person.id, cfg.leaveTypeId, cfg.year))
            return '已有人工特休額度，請另行核對，未覆寫原帳。';
        if (advance(cfg) && !account && person.hire_date < cfg.start && (cfg.priorFullSettled || (cashout(cfg) && cfg.confirmedRoster)) &&
            !cfg.confirmedRoster?.some(r => r.employeeId === person.id && r.hireDate === person.hire_date))
            return cashout(cfg) ? '此任職段未納入舊年度折現不遞延名單，請重核後再納入。' :
                '此人未納入已核實舊年度結清名單，請重新試算並確認。';
        if (cashout(cfg)) return pending.issue || '';
        if (
            !account &&
            sql
                .prepare(
                    `SELECT 1 FROM leave_requests WHERE employee_id=? AND leave_type_id=?
            AND status IN ('pending_supervisor','pending_admin') AND start_at<?`
                )
                .get(person.id, cfg.leaveTypeId, Date.parse(cfg.start + 'T00:00:00+08:00'))
        )
            return '啟用前仍有待審特休，請先確認結清範圍';
        return '';
    }
    function runPerson(person, old, active, cfg, asOf, versions, audit, batchId, simulate) {
        const employeeId = person.id,
            cutoverDate = later(person.hire_date, cfg.start);
        const initial = versions.find((p) => p.id === cfg.policyId);
        if (!initial) fail('缺少啟用時制度。');
        const previous =
            old ||
            saveServiceAuto(
                {
                    employeeId,
                    serviceDate: person.hire_date,
                    dayHours: cfg.dayHours,
                    employmentType: 'full_time',
                    excludedPeriods: [],
                    entitlementFactor: '1',
                    cutoverDate,
                    openingHours: '0',
                    openingExpires: yyyy(cutoverDate) + '-12-31',
                    verified: true,
                    confirm: true,
                    takeoverConfirmed: true,
                    reason: '依公司啟用設定與名冊自動建立全時年資',
                    openingSource: advance(cfg) ? '元旦預給整筆接管，舊年度無遞延。' : '公司已確認前年度無另行遞延，本期按制度分攤',
                },
                audit
            ).service;
        if (!active && initial.period === 'anniversary' && person.hire_date < cfg.start) {
            const past = calculateServiceVersions(person, previous, initial, cfg.year - 1, asOf);
            if (past.sourceLots.some((l) => l.periodEndExclusive > cfg.start))
                fail('週年制有跨年舊權利，請核對期初剩餘後另行建帳。');
        }
        const asYear = yyyy(asOf),
            baseYear = yyyy(cutoverDate);
        const lastYear = person.leave_date && person.leave_date < asOf ? yyyy(person.leave_date) : asYear;
        const relevant = versions.filter((v) => v.effectiveFrom >= initial.effectiveFrom && v.effectiveFrom <= asOf);
        if (relevant.some((p) => p.period !== initial.period)) fail('制度期間已變更，請核對原帳。');
        let added = 0;
        const posted = new Set(active ? lotsFor(active.id).map((l) => l.eventKey) : []);
        for (let y = baseYear; y <= lastYear; y++) {
            for (const policy of relevant) {
                if (yyyy(policy.effectiveFrom) > y) continue;
                const next = versions.find(v => v.effectiveFrom > policy.effectiveFrom);
                if (next && (advance(policy) || advance(next)) && next.effectiveFrom <= y + '-01-01') continue;
                if (advance(policy) !== advance(cfg)) fail('給假方式已變更，請另行核對切換年度及原帳，未沿用舊啟用設定。');
                const begins = !active && y === cfg.year && policy.id === initial.id && cutoverDate === cfg.start;
                const calculation = calculateServiceVersions(person, previous, policy, y, asOf);
                if (calculation.manualConfirmationRequired)
                    fail(calculation.warnings.find((w) => w.blocking)?.message || '請確認特殊資格日期。');
                const due = calculation.sourceLots.some(
                    (l) =>
                        (advance(policy) ? l.availableFrom <= asOf : l.status === 'acquired') &&
                        !posted.has(l.eventKey) &&
                        (begins || (l.availableFrom || l.acquisitionDate) >= later(cutoverDate, policy.effectiveFrom))
                );
                if (!due && (active || added)) continue;
                const plan = prepareAuto(
                    { policyId: policy.id, employeeIds: [employeeId], year: y, asOf, reason: '年資資格自動給假',
                        priorCashout: cashout(cfg),
                        priorFullSettled: advance(cfg) && !cashout(cfg) && (simulate || cfg.priorFullSettled === true) },
                    begins ? cfg.start : null
                );
                const row = plan.rows[0];
                if (plan.blocked) fail(row.warnings.join('；'));
                if (row.status !== 'unchanged') {
                    added += postGrant(plan, batchId).addedLots;
                    for (const lot of row.lots) posted.add(lot.eventKey);
                }
            }
        }
        const current =
            active || accounts().find((a) => a.employeeId === employeeId && a.leaveTypeId === cfg.leaveTypeId);
        if (!current) fail('未建立任職權利帳，請先核對適用期間。');
        const view = compute(current);
        if (view.warnings.length) fail(view.warnings[0].message);
        const overdue = view.unfunded.filter((x) => x.date <= asOf);
        if (!active && overdue.length) fail('已到期假單超過可分配來源，請核對日期或餘額。');
        const warning = overdue.length
            ? '已用時數有不足來源，請查核'
            : view.unfunded.length
              ? '未來假單尚無已取得來源'
              : '';
        const result = { added, warning, accountId: current.id };
        if (advance(cfg)) {
            result.sources = view.lots.filter(l => l.availableFrom?.startsWith(asYear + '-'))
                .map(l => ({ availableFrom: l.availableFrom, acquisitionDate: l.acquisitionDate, eventKey: l.eventKey,
                    hours: l.statutoryHours, yearGrantMode: l.yearGrantMode }));
        }
        if (simulate) {
            const b = store.balances([employeeId], asYear, advance(cfg) ? asOf : null).find((r) => r.leave_type_id === cfg.leaveTypeId);
            if (b?.expiredHours > 0) {
                result.warning = [
                    result.warning,
                    '到期待結 ' + Number(b.expiredHours.toFixed(2)) + ' 小時，不計入可用。',
                ]
                    .filter(Boolean)
                    .join(' ');
            }
            Object.assign(result, {
                grant: b?.grantHours,
                used: b?.usedHours,
                held: b?.heldHours,
                available: b?.usableHours,
            });
        }
        return result;
    }
    const one = sql.transaction(runPerson);
    function run(cfg, asOf, audit, mode = 'periodic') {
        const simulate = mode !== 'periodic';
        const versions = linked(cfg.leaveTypeId);
        const byPerson = new Map(services().map((s) => [s.employeeId, s]));
        const active = new Map(
            accounts()
                .filter((a) => a.leaveTypeId === cfg.leaveTypeId)
                .map((a) => [a.employeeId, a])
        );
        const batchId = randomUUID(),
            rows = [], reminders = new Map();
        let addedLots = 0,
            created = 0;
        for (const person of staff()) {
            const old = byPerson.get(person.id),
                account = active.get(person.id);
            const row = {
                employeeId: person.id,
                name: person.name,
                hireDate: person.hire_date,
                department: person.department,
                status: 'review',
            };
            rows.push(row);
            const pending = prior(person, cfg);
            if (simulate && pending.warning) reminders.set(person.id, pending.warning);
            const issue = classify(person, old, account, cfg, asOf, pending);
            if (issue) {
                row.warning = issue;
                continue;
            }
            try {
                const result = one(person, old, account, cfg, asOf, versions, audit, batchId, simulate);
                Object.assign(row, result, { status: 'ready' });
                addedLots += result.added;
                if (!account) created++;
            } catch (error) {
                if (!error.statusCode && !(error instanceof RangeError) && error.name !== 'AnnualLeaveCalculationError')
                    throw error;
                row.warning = error.message;
            }
        }
        const count = rows.filter((r) => r.status === 'ready').length;
        if (simulate) rows.forEach((r) => delete r.accountId);
        if (mode !== 'preview') {
            if (addedLots || created || mode === 'confirm') {
                store.reconcile();
                const outcome = { batchId, addedLots, created, asOf, count };
                const actor = audit({}).actor_id || 'annual-scheduler';
                sql.prepare('INSERT INTO annual_leave_batches VALUES (?,?,?,?,?,?)').run(
                    batchId,
                    actor,
                    batchId,
                    hash(outcome),
                    JSON.stringify(outcome),
                    now()
                );
                entryAudit(
                    audit,
                    'annual_leave_auto_grant',
                    batchId,
                    null,
                    { ...outcome, rows: rows.filter((r) => r.added) },
                    '自動特休入帳 ' + asOf + '，新增 ' + addedLots + ' 筆資格'
                );
            }
            const save = sql.prepare('INSERT OR REPLACE INTO annual_leave_auto_status VALUES (?,?,?)');
            sql.prepare('DELETE FROM annual_leave_auto_status').run();
            for (const row of rows) save.run(row.employeeId, row.hireDate, JSON.stringify(row));
            sql.prepare('UPDATE annual_leave_automation SET last_run=? WHERE id=1').run(asOf);
        }
        // Combine only for the preview / export and confirmation audit. Status reads live reminders.
        for (const row of rows) {
            if (reminders.has(row.employeeId)) row.warning = combine(row.warning, reminders.get(row.employeeId));
        }
        return { asOf, rows, count, addedLots, created, ...(mode === 'confirm' ? { batchId } : {}) };
    }

    function preview(body, ctx) {
        const cfg = settings(body),
            asOf = later(today(), cfg.start),
            rev = revision();
        const rollback = new Error('rollback preview');
        let result;
        try {
            sql.transaction(() => {
                result = run(cfg, asOf, systemAudit, 'preview');
                throw rollback;
            })();
        } catch (error) {
            if (error !== rollback) throw error;
        }
        // Account ids are generated afresh inside the transaction. Compare financial fields only.
        const token = randomUUID();
        for (const [id, p] of confirmations) if (p.expiry < now()) confirmations.delete(id);
        if (confirmations.size >= 24) confirmations.delete(confirmations.keys().next().value);
        confirmations.set(token, { cfg, asOf, rev, expiry: now() + 900000, owner: hash(ctx), result });
        return { ...result, token, config: cfg, canConfirm: cfg.start <= today() && result.count > 0,
            canSchedule: cashout(cfg) && !config() && cfg.start > today() && result.count > 0 };
    }
    function resolve(token, ctx) {
        const p = confirmations.get(token);
        if (!p || p.owner !== hash(ctx) || p.expiry < now() || p.rev !== revision())
            fail('預覽已過期或資料已變更，請重新試算。', 409);
        return p;
    }
    function confirmedSettings(p, body) {
        if (!p.result.count) fail('本次沒有可自動建立的人員。');
        if (body.confirm !== true) fail('請明確確認本次自動給假設定。');
        if (cashout(p.cfg)) {
            if (body.priorCashout !== true)
                fail('請確認前期整筆給假、全數折現不遞延，待審另核折現，例外另行處理。');
        } else {
            if (body.settled !== true) fail('請先確認前期已結清，例外名單已分開。');
            if (advance(p.cfg) && body.priorFullSettled !== true)
                fail('請明確確認前期確已整筆給假、全部結清且無遞延，例外人員另行核對。');
        }
        if (!advance(p.cfg)) return p.cfg;
        return {
            ...p.cfg,
            ...(!cashout(p.cfg) ? { priorFullSettled: true } : {}),
            confirmedRoster: p.result.rows.filter((r) => r.status === 'ready' && r.hireDate < p.cfg.start)
                .map((r) => ({ employeeId: r.employeeId, hireDate: r.hireDate })),
        };
    }
    const saveConfig = (cfg) => sql.prepare('INSERT OR REPLACE INTO annual_leave_automation VALUES (1,?,?)')
        .run(JSON.stringify(cfg), '');
    function schedule(body, audit, ctx) {
        const result = sql.transaction(() => {
            const p = resolve(body.token, ctx);
            if (config() || !cashout(p.cfg) || p.cfg.start <= today())
                fail('僅可預約尚未啟用的未來元旦整筆預給制度。', 409);
            const reserved = {
                ...confirmedSettings(p, body),
                enabled: false,
                scheduled: true,
                scheduledAt: now(),
                scheduledBy: ctx.actorId,
                scheduleId: randomUUID(),
                policyHash: hash(store.policies().find((policy) => policy.id === p.cfg.policyId)),
            };
            const issue = scheduleIssue(reserved);
            if (issue) fail(issue, 409);
            saveConfig(reserved);
            entryAudit(audit, 'annual_leave_auto_schedule', reserved.scheduleId, null, reserved,
                '預約 ' + reserved.start + ' 依元旦預給制度自動啟用，前期折現不遞延，待審另核。尚未入帳。');
            return { scheduled: true, start: reserved.start, count: p.result.count };
        })();
        confirmations.clear();
        return result;
    }
    function cancel(body, audit) {
        sql.transaction(() => {
            const old = config();
            if (!old?.scheduled || old.enabled || body.confirm !== true || body.revision !== store.revision())
                fail('預約或名冊資料已變更，請重新整理後確認取消。', 409);
            if (today() >= old.start && !scheduleIssue(old))
                fail('已到預約生效日，請重新整理核對執行狀態。', 409);
            sql.prepare('DELETE FROM annual_leave_automation WHERE id=1').run();
            entryAudit(audit, 'annual_leave_auto_cancel', old.scheduleId, old, null,
                '取消 ' + old.start + ' 自動啟用預約，改回手動，未更動年資及額度。');
        })();
        confirmations.clear();
    }
    function confirm(body, audit, ctx) {
        const result = sql.transaction(() => {
            const p = resolve(body.token, ctx);
            if (p.cfg.start > today()) fail('尚未到啟用年度，現在只可預覽或另選預約。');
            const old = config();
            if (old?.scheduled) fail('已有預約，請先重新整理。', 409);
            const confirmed = confirmedSettings(p, body);
            if (cashout(confirmed)) confirmed.activatedOn = old?.activatedOn || today();
            saveConfig(confirmed);
            const { batchId, ...result } = run(p.cfg, p.asOf, audit, 'confirm');
            if (hash(result) !== hash(p.result)) fail('對帳結果已變更，請重新試算。', 409);
            const summary = {
                batchId,
                count: result.count,
                addedLots: result.addedLots,
                created: result.created,
                asOf: p.asOf,
            };
            entryAudit(
                audit,
                'annual_leave_auto_start',
                batchId,
                old,
                { ...confirmed, ...summary, ...(!cashout(confirmed) ? { settled: true } : {}), rows: result.rows },
                cashout(confirmed) ? '確認前期整筆給假、折現不遞延，待審另核，適用元旦預給。' :
                    advance(p.cfg) ? '確認前期整筆結清無遞延，保留原到職日，適用元旦預給。' : '確認自動給假範圍及前期結清，保留原到職日與跨年配置'
            );
            return summary;
        })();
        confirmations.delete(body.token);
        return result;
    }
    function pause(body, audit) {
        return sql.transaction(() => {
            const old = config();
            if (!old?.enabled || body.confirm !== true || body.revision !== store.revision())
                fail('請重新整理後確認暫停。', 409);
            const { lastRun, ...cfg } = old;
            cfg.enabled = false;
            sql.prepare('UPDATE annual_leave_automation SET config=? WHERE id=1').run(JSON.stringify(cfg));
            entryAudit(audit, 'annual_leave_auto_pause', '1', old, cfg, '暫停自動給假，已入帳資料不動');
        })();
    }
    // Startup, the desktop minute timer and roster updates all pass here. Lock and
    // re-read before activating so a cancelled reservation cannot be replayed.
    function tick({ daily = false } = {}) {
        const due = (cfg, day) => cfg && cfg.start <= day &&
            (cfg.scheduled || (cfg.enabled && (!daily || cfg.lastRun !== day)));
        try {
            if (!due(config(), today())) return null;
            return sql.transaction(() => {
                const cfg = config(), day = today();
                if (!due(cfg, day)) return null;
                if (!cfg.scheduled) return run(cfg, day, systemAudit);
                const issue = scheduleIssue(cfg);
                if (issue) return { error: issue };
                const { lastRun, ...active } = cfg;
                Object.assign(active, { enabled: true, scheduled: false, activatedOn: day, activatedAt: now() });
                saveConfig(active);
                // Persist only the authorized scope and settings. Recalculate all grants and charges now.
                const result = run(active, day, systemAudit);
                entryAudit(systemAudit, 'annual_leave_auto_start', cfg.scheduleId, cfg, {
                    ...active, count: result.count, addedLots: result.addedLots, created: result.created,
                }, '依預約啟用元旦預給，按現況重核名冊及假單，前期折現不遞延，待審另核。');
                return result;
            }).immediate();
        } catch (error) {
            // The timer must not break login or roll back roster updates. A failed date is retried.
            console.error('自動特休尚未完成', error.message);
            return { error: '自動給假未完成，請至啟用頁面重新核對。' };
        }
    }
    function workbook(token, ctx) {
        const { result, cfg } = resolve(token, ctx);
        const sheet = XLSX.utils.aoa_to_sheet([
            ['工號', '姓名', '原始到職日', '試算基準日', '本年入帳小時', '已核准', '待審', '可用小時', '處理', '原因', ...(advance(cfg) ? ['可用日／預給日', '法定資格日'] : [])],
            ...result.rows.map((r) => [
                r.employeeId,
                r.name,
                r.hireDate,
                result.asOf,
                r.grant,
                r.used,
                r.held,
                r.available,
                r.status === 'ready' ? '正常' : '另行核對',
                r.warning,
                ...(advance(cfg) ? [(r.sources || []).map(s => s.availableFrom).join('、'), (r.sources || []).map(s => s.acquisitionDate).join('、')] : []),
            ]),
        ]);
        sheet['!cols'] = [14, 20, 16, 16, 16, 12, 12, 14, 14, 58, 30, 30].map((wch) => ({ wch }));
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, sheet, '自動特休試算');
        return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
    }
    function qualification(employeeId) {
        const person = staff().find((p) => p.id === employeeId);
        if (!person?.hire_date) fail('名冊尚未填到職日。');
        const saved = services().find((s) => s.employeeId === employeeId);
        const asOf = person.leave_date && person.leave_date < today() ? person.leave_date : today();
        const serviceDate = saved?.serviceDate || person.hire_date;
        if (asOf < person.hire_date) fail('尚未到職。');
        const terms = saved || {
            hireDate: person.hire_date,
            serviceDate,
            dayHours: config()?.dayHours || '8',
            employmentType: 'full_time',
            entitlementFactor: '1',
            excludedPeriods: [],
            cutoverDate: person.hire_date,
        };
        const warnings = new Set(),
            events = new Map();
        const input = { period: 'anniversary', prorationBasis: 'calendar_month', rounding: 'raw' };
        const intervals = terms.excludedPeriods || [];
        const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
        const excluded = intervals.reduce(
            (n, p) => n + Math.max(0, daysBetween(p.start, p.end < asOf ? p.end : asOf)),
            0
        );
        const anchor = new Date(Date.parse(asOf) - excluded * 86400000).toISOString().slice(0, 10);
        const monthDate = (n) => {
            const [y, m, d] = serviceDate.split('-').map(Number);
            return new Date(Date.UTC(y, m - 1 + n, Math.min(d, new Date(Date.UTC(y, m + n, 0)).getUTCDate())))
                .toISOString()
                .slice(0, 10);
        };
        let m = (yyyy(anchor) - yyyy(serviceDate)) * 12 + Number(anchor.slice(5, 7)) - Number(serviceDate.slice(5, 7));
        if (monthDate(m) > anchor) m--;
        const range = 2 + Math.ceil(intervals.reduce((n, p) => n + daysBetween(p.start, p.end), 0) / 365);
        for (let y = Math.max(2017, yyyy(asOf) - range); y <= Math.min(2100, yyyy(asOf) + range); y++) {
            const value = calculateServiceVersions(person, terms, input, y, asOf);
            for (const w of value.warnings) warnings.add(w.message);
            for (const l of value.sourceLots)
                if (l.status !== 'ineligible_after_leave')
                    events.set(l.acquisitionDate, {
                        date: l.acquisitionDate,
                        days: l.statutoryDays.decimal,
                        hours: l.statutoryHours.decimal,
                    });
        }
        if (!saved) warnings.add('依名冊及預設全時工時試算，未入帳。');
        if (
            saved &&
            (saved.reviewRequired ||
                saved.hireDate !== person.hire_date ||
                (saved.leaveDate || '') !== (person.leave_date || ''))
        )
            warnings.add('年資與名冊尚待核對。');
        return {
            serviceDate,
            asOf,
            years: Math.floor(m / 12),
            months: m % 12,
            days: daysBetween(monthDate(m), anchor),
            latest: [...events.values()].filter((e) => e.date <= asOf).at(-1) || null,
            next: [...events.values()].find((e) => e.date > asOf) || null,
            warnings: [...warnings],
        };
    }
    return { preview, confirm, schedule, cancel, workbook, pause, status, tick, qualification };
}
module.exports = { createAnnualLeaveAutomation };
