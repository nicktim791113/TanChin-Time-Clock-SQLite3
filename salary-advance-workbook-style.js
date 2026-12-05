'use strict';

const XLSX = require('xlsx');
const layout = require('./salary-advance-overview-layout.json');
const escapeXml = value => String(value).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');

function styleSalaryAdvanceOverview(buffer, overview) {
    const zip = XLSX.CFB.read(buffer,{type:'buffer'});
    const read = name => {
        const entry = XLSX.CFB.find(zip,'/'+name);
        if (!entry) throw new Error('Workbook part missing: ' + name);
        return Buffer.from(entry.content).toString('utf8');
    };
    const write = (name,value) => XLSX.CFB.utils.cfb_add(zip,'/'+name,Buffer.from(value,'utf8'));
    let styles = read('xl/styles.xml');
    function append(tag, children, childTag) {
        const pattern = new RegExp('<'+tag+'\\b[^>]*>([\\s\\S]*?)</'+tag+'>');
        const found = styles.match(pattern);
        if (!found) throw new Error('Workbook style collection missing: ' + tag);
        const count = (found[1].match(new RegExp('<'+childTag+'\\b','g')) || []).length;
        styles = styles.replace(pattern,()=>'<'+tag+' count="'+(count+children.length)+'">'+found[1]+children.join('')+'</'+tag+'>');
        return count;
    }
    const fontOffset = append('fonts',layout.fonts,'font');
    const fillOffset = append('fills',layout.fills,'fill');
    const borderOffset = append('borders',layout.borders,'border');
    const existingFormats = [...styles.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"/g)].map(match=>Number(match[1]));
    const formatMap = new Map();
    let nextFormat = Math.max(163,...existingFormats)+1;
    const customFormats = layout.numFmts.map(format => {
        const id = nextFormat++;
        formatMap.set(Number(format.numFmtId),id);
        return '<numFmt numFmtId="'+id+'" formatCode="'+escapeXml(format.formatCode)+'"/>';
    });
    if (customFormats.length) {
        if (/<numFmts\b/.test(styles)) append('numFmts',customFormats,'numFmt');
        else styles = styles.replace(/(<styleSheet\b[^>]*>)/,(_,opening)=>opening+'<numFmts count="'+customFormats.length+'">'+customFormats.join('')+'</numFmts>');
    }
    const remapped = layout.cellXfs.map(xf => xf
        .replace(/fontId="(\d+)"/g,(_,id)=>'fontId="'+(Number(id)+fontOffset)+'"')
        .replace(/fillId="(\d+)"/g,(_,id)=>'fillId="'+(Number(id)+fillOffset)+'"')
        .replace(/borderId="(\d+)"/g,(_,id)=>'borderId="'+(Number(id)+borderOffset)+'"')
        .replace(/numFmtId="(\d+)"/g,(_,id)=>'numFmtId="'+(formatMap.get(Number(id)) ?? id)+'"'));
    const xfOffset = append('cellXfs',remapped,'xf');
    write('xl/styles.xml',styles);

    let sheet = read('xl/worksheets/sheet1.xml');
    sheet = sheet.replace(/<sheetView\b([^>]*?)(\/?>)/,(_,attributes,end)=>
        '<sheetView'+attributes.replace(/\s+showGridLines="[^"]*"/g,'')+' showGridLines="0"'+end);
    const sheetData = sheet.match(/<sheetData>([\s\S]*?)<\/sheetData>/);
    if (!sheetData) throw new Error('Overview worksheet data missing');
    const cells = new Map([...sheetData[1].matchAll(/<c\b[^>]*\br="([A-Z]+\d+)"[^>]*(?:\/>|>[\s\S]*?<\/c>)/g)]
        .map(match=>[match[1],match[0]]));
    const rows = [];
    for (let row=1;row<=overview.totalRow;row++) {
        const role = row === 1 ? 'title' : row === 2 ? 'header' : row === overview.subtotalRow ? 'subtotal' :
            row === overview.totalRow ? 'total' : 'body';
        const height = layout.rowHeights[role] ?? layout.rowHeights.body;
        let content = '';
        for (let column=0;column<18;column++) {
            const address = XLSX.utils.encode_col(column)+row;
            const style = layout.rows[role][column]+xfOffset;
            const cell = cells.get(address);
            content += cell ? cell.replace(/^<c\b([^>]*?)(\/?\>)/,(_,attributes,end)=>
                '<c'+attributes.replace(/\s+s="\d+"/g,'')+' s="'+style+'"'+end) :
                '<c r="'+address+'" s="'+style+'"/>';
        }
        rows.push('<row r="'+row+'" ht="'+height+'" customHeight="1">'+content+'</row>');
    }
    sheet = sheet.replace(sheetData[0],()=>'<sheetData>'+rows.join('')+'</sheetData>');
    const columns = '<cols>'+layout.columnWidths.map((width,index)=>'<col min="'+(index+1)+'" max="'+(index+1)+'" width="'+width+'" customWidth="1"/>').join('')+'</cols>';
    sheet = /<cols>/.test(sheet) ? sheet.replace(/<cols>[\s\S]*?<\/cols>/,()=>columns) : sheet.replace('<sheetData>',()=>columns+'<sheetData>');
    const margins = '<pageMargins '+Object.entries(layout.pageMargins).map(([key,value])=>key+'="'+value+'"').join(' ')+'/>';
    sheet = sheet.replace(/<pageMargins\b[^>]*\/>/,'');
    sheet = sheet.replace('</worksheet>',()=>margins+'</worksheet>');
    write('xl/worksheets/sheet1.xml',sheet);
    return XLSX.CFB.write(zip,{type:'buffer',fileType:'zip',compression:true});
}

module.exports = { styleSalaryAdvanceOverview };
