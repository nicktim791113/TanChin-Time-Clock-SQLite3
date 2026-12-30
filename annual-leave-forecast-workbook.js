'use strict';

// Only explicit display fields are exported. In particular, the roster and review
// records may contain private evidence and are never serialized to the workbook.
function forecastWorkbook({ year, today, rows }) {
    const XLSX = require('xlsx');
    const book = XLSX.utils.book_new();
    const text = (value) => ({
        t: 's',
        v: String(value ?? '').slice(0, 32000),
    });
    const amount = (value) => {
        if (value == null) return null;
        return {
            t: 'n',
            v: Number(value.numerator) / Number(value.denominator),
            z: '#,##0.00',
            c: [{ a: '精確原值', t: value.numerator + '/' + value.denominator }],
        };
    };
    const pair = (metric) => [amount(metric.days), amount(metric.hours)];
    const tier = (key) =>
        key === 'm6'
            ? '滿半年'
            : '滿' +
              (['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'][Number(key.slice(1))] || key.slice(1)) +
              '年';
    const title = (label) => [label + '（天）', label + '（小時）'];
    const overview = [];
    const details = [];
    for (const row of rows) {
        const identity = [text(row.employeeId), text(row.name), text(row.department)];
        const dates = row.sources.filter((s) => !s.prior).map((s) => s.acquisitionDate);
        overview.push([
            ...identity,
            ...pair(row.annual),
            text(dates.join('、')),
            ...pair(row.earned),
            ...pair(row.allocated),
            text(row.hireDate),
            text(row.leaveDate),
            text(row.serviceDate),
            text(row.policyLabel),
            text(row.basis),
            text(row.warnings.join(' ')),
            text(
                row.sources
                    .filter((s) => s.prior)
                    .map((s) => s.acquisitionDate)
                    .join('、')
            ),
        ]);
        for (const source of row.sources) {
            details.push([
                ...identity,
                text(source.acquisitionDate),
                text(tier(source.eventKey)),
                text(source.prior ? '前期取得，分配至本年' : '本年取得'),
                ...pair(source.full),
                ...pair(source.allocated),
                text(source.policyLabel),
                text(row.basis),
            ]);
        }
    }

    function append(name, note, headers, lines, widths) {
        const sheet = XLSX.utils.aoa_to_sheet([
            [year + ' 年｜' + name + '　　名冊基準日 ' + today + '　　僅供預估，不影響正式額度'],
            [note],
            headers,
            ...lines,
        ]);
        const last = headers.length - 1;
        sheet['!merges'] = [0, 1].map((r) => ({ s: { r, c: 0 }, e: { r, c: last } }));
        sheet['!cols'] = widths.map((wch) => ({ wch }));
        sheet['!rows'] = [{ hpt: 25 }, { hpt: 21 }, { hpt: 23 }];
        sheet['!autofilter'] = { ref: 'A3:' + XLSX.utils.encode_col(last) + (lines.length + 3) };
        XLSX.utils.book_append_sheet(book, sheet, name);
    }
    append(
        '全年特休預估',
        '全年預估含適用進位，未扣請假或待審。完整權利與本年配置不可相加。數值空白請看提醒，精確分數見註解。',
        [
            '工號',
            '姓名',
            '部門',
            ...title('全年制度預估'),
            '本年取得日期',
            ...title('本年取得完整權利'),
            ...title('本年配置原值'),
            '本次到職日',
            '最後在職日',
            '年資起算日',
            '適用制度',
            '預估依據',
            '提醒',
            '分攤到本年的前期取得日期',
        ],
        overview,
        [14, 16, 18, 21, 23, 31, 26, 28, 21, 23, 16, 16, 16, 48, 65, 78, 33]
    );
    append(
        '逐人取得日期明細',
        '按原取得日列出本次任職的各筆來源。前期來源只計入本年分攤。無來源者請看全員表的依據與提醒。',
        [
            '工號',
            '姓名',
            '部門',
            '取得日期',
            '年資門檻',
            '來源',
            ...title('該次完整權利'),
            ...title('本年配置原值'),
            '來源制度',
            '預估依據',
        ],
        details,
        [14, 16, 18, 16, 16, 26, 21, 23, 21, 23, 48, 65]
    );
    return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
}
module.exports = { forecastWorkbook };
