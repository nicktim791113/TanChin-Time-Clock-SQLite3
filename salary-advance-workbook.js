'use strict';

const XLSX = require('xlsx');
const layout = require('./salary-advance-overview-layout.json');

function addSalaryAdvanceOverview(book, rows, applicationMonth, roster = []) {
    if (!applicationMonth) return null;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(applicationMonth)) {
        throw Object.assign(new Error('登記月份須為有效的 YYYY-MM。'), { statusCode:400 });
    }
    const people = new Map(roster.map(person => [person.id, { id:person.id, name:person.name || '' }]));
    const amounts = new Map();
    for (const row of rows) {
        if (row.applicationMonth !== applicationMonth || row.status !== 'approved') continue;
        if (!people.has(row.employeeId)) people.set(row.employeeId,{ id:row.employeeId,name:row.employeeName || '' });
        amounts.set(row.employeeId,(amounts.get(row.employeeId) || 0) + row.approvedAmount);
    }
    const employees = [...people.values()].sort((a,b) =>
        a.id.localeCompare(b.id,'en',{numeric:true}) || a.id.localeCompare(b.id,'en'));
    const rowCount = Math.max(17,Math.ceil(employees.length / 6));
    const subtotalRow = rowCount + 3, totalRow = subtotalRow + 1;
    const [year,month] = applicationMonth.split('-');
    const sheet = XLSX.utils.aoa_to_sheet([[`${year}年${Number(month)}月借支總覽清單`]]);
    const merges = [{s:{r:0,c:0},e:{r:0,c:17}}];
    const subtotals = [];
    for (let group=0;group<6;group++) {
        const column = group * 3;
        XLSX.utils.sheet_add_aoa(sheet,[['序','姓     名','金     額']],{origin:{r:1,c:column}});
        const groupAmounts = [];
        for (let index=0;index<rowCount;index++) {
            const person = employees[group * rowCount + index];
            if (!person) continue;
            const amount = amounts.get(person.id);
            XLSX.utils.sheet_add_aoa(sheet,[[person.id,person.name,amount]],{origin:{r:index+2,c:column}});
            if (amount !== undefined) groupAmounts.push(amount);
        }
        const letter = XLSX.utils.encode_col(column+2);
        const subtotal = groupAmounts.length ? groupAmounts.reduce((a,b)=>a+b,0) : undefined;
        subtotals.push(subtotal);
        XLSX.utils.sheet_add_aoa(sheet,[['小        計']],{origin:{r:subtotalRow-1,c:column}});
        merges.push({s:{r:subtotalRow-1,c:column},e:{r:subtotalRow-1,c:column+1}});
        sheet[`${letter}${subtotalRow}`] = { t:subtotal === undefined ? 'str' : 'n', v:subtotal ?? '',
            f:`IF(COUNT(${letter}3:${letter}${subtotalRow-1})=0,"",SUM(${letter}3:${letter}${subtotalRow-1}))` };
    }
    XLSX.utils.sheet_add_aoa(sheet,[['總      計']],{origin:{r:totalRow-1,c:0}});
    merges.push({s:{r:totalRow-1,c:0},e:{r:totalRow-1,c:1}},{s:{r:totalRow-1,c:14},e:{r:totalRow-1,c:17}});
    const subtotalCells = [2,5,8,11,14,17].map(c=>XLSX.utils.encode_col(c)+subtotalRow).join(',');
    sheet['O'+totalRow] = { t:subtotals.every(value=>value === undefined) ? 'str' : 'n',
        v:subtotals.some(value=>value !== undefined) ? subtotals.reduce((sum,value)=>sum+(value ?? 0),0) : '',
        f:`IF(COUNT(${subtotalCells})=0,"",SUM(${subtotalCells}))` };
    sheet['!merges'] = merges;
    sheet['!cols'] = Array.from({length:18},(_,index)=>({ width:index % 3 === 0 ? 4.42578125 :
        index % 3 === 2 ? 11.7109375 : index === 10 ? 9.42578125 : 8 }));
    sheet['!ref'] = 'A1:R'+totalRow;
    sheet['!margins'] = { ...layout.pageMargins };
    XLSX.utils.book_append_sheet(book,sheet,'借支總覽清單');
    return {rowCount,subtotalRow,totalRow};
}

module.exports = { addSalaryAdvanceOverview };
