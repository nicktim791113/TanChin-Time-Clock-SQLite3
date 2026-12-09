'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const XLSX = require('xlsx');
const { DOMParser } = require('@xmldom/xmldom');
const { createSalaryAdvanceWorkbook } = require('../salary-advance-routes');

test('monthly overview sums only approved registrations, retains empty roster members and historical identities', () => {
    const roster = [
        {id:'010',name:'Ten'}, {id:'002',name:'=FORMULA()'}, {id:'001',name:'No registration',terminationDate:'2020-01-01'}
    ];
    const record = (employeeId,status,approvedAmount,extra={}) => ({
        requestId:employeeId+status+approvedAmount,employeeId,employeeName:'Historical '+employeeId,applicationMonth:'2026-11',
        status,requestedAmount:approvedAmount,approvedAmount,...extra
    });
    const rows = [
        record('002','approved',100),record('002','approved',250),
        record('002','cancelled',900),record('002','withdrawn',800),record('002','rejected',700),
        record('002','pending_admin',600),record('010','approved',500,{applicationMonth:'2026-10'}),
        record('020','approved',50),record('030','cancelled',99)
    ];
    const book = XLSX.read(createSalaryAdvanceWorkbook(rows,'2026-11',roster),{type:'buffer'});
    assert.deepEqual(book.SheetNames,['借支總覽清單','借支申請明細','總表']);
    const sheet = book.Sheets['借支總覽清單'];
    assert.equal(sheet.A1.v,'2026年11月借支總覽清單');
    assert.equal(sheet.A3.v,'001'); assert.equal(sheet.A3.t,'s');
    assert.equal(sheet.B3.v,'No registration'); assert.equal(sheet.C3,undefined);
    assert.equal(sheet.A4.v,'002'); assert.equal(sheet.C4.v,350);
    assert.equal(sheet.B4.v,'=FORMULA()'); assert.equal(sheet.B4.f,undefined);
    assert.equal(sheet.A5.v,'010'); assert.equal(sheet.C5,undefined);
    assert.equal(sheet.A6.v,'020'); assert.equal(sheet.C6.v,50);
    assert.equal(sheet.A7,undefined);
    assert.equal(sheet.C20.v,400); assert.equal(sheet.F20.v,'');
    assert.equal(sheet.O21.v,400);
    assert.match(sheet.C20.f,/COUNT\(C3:C19\)/);
    assert.equal(sheet['!ref'],'A1:R21');
    assert.equal(book.Sheets['借支申請明細']['!ref'],'A1:Q10');
    const all = XLSX.read(createSalaryAdvanceWorkbook(rows,undefined,roster),{type:'buffer'});
    assert.deepEqual(all.SheetNames,['借支申請明細','總表']);
});

test('empty monthly overview leaves all amount cells and totals blank; larger rosters flow down then across', () => {
    const empty = XLSX.read(createSalaryAdvanceWorkbook([],'2026-01',[{id:'085',name:'Only name'}]),{type:'buffer'}).Sheets['借支總覽清單'];
    assert.equal(empty.B3.v,'Only name'); assert.equal(empty.C3,undefined);
    assert.equal(empty.C20.v,''); assert.equal(empty.O21.v,'');
    const roster = Array.from({length:109},(_,index)=>({id:String(index+1).padStart(3,'0'),name:'Person '+(index+1)}));
    const sheet = XLSX.read(createSalaryAdvanceWorkbook([],'2026-11',roster),{type:'buffer'}).Sheets['借支總覽清單'];
    assert.equal(sheet['!ref'],'A1:R23');
    assert.equal(sheet.A3.v,'001'); assert.equal(sheet.A21.v,'019');
    assert.equal(sheet.D3.v,'020'); assert.equal(sheet.P16.v,'109');
    assert.equal(sheet.O23.v,'');
    assert.throws(()=>createSalaryAdvanceWorkbook([],'2026-13',roster),/月份/);
});

test('serialized OOXML retains template fills, borders, number formats and print geometry while original detail cells remain intact', () => {
    const rows = [{requestId:'test',employeeId:'085',employeeName:'Example',applicationMonth:'2026-11',status:'approved',
        requestedAmount:1500,approvedAmount:1200,revision:1}];
    const output = createSalaryAdvanceWorkbook(rows,'2026-11',[{id:'085',name:'Example'}]);
    const book = XLSX.read(output,{type:'buffer',cellStyles:true,cellNF:true});
    const sheet = book.Sheets['借支總覽清單'];
    assert.equal(sheet.A1.s.fgColor.rgb,'E6B9B8');
    assert.equal(sheet.O21.s.fgColor.rgb,'FDEADA');
    assert.equal(sheet.C3.v,1200);
    assert.equal(sheet['!rows'][0].hpt,25.5);
    assert.equal(sheet['!rows'][2].hpt,27.95);
    assert.ok(book.Workbook.Names.some(row=>row.Name === '_xlnm.Print_Area' && row.Ref === "'借支總覽清單'!$A$1:$R$21"));
    const zip = XLSX.CFB.read(output,{type:'buffer'});
    const read = name => Buffer.from(XLSX.CFB.find(zip,'/'+name).content).toString('utf8');
    assert.equal(zip.FullPaths.filter(path=>path.endsWith('/xl/styles.xml')).length,1);
    assert.match(read('xl/worksheets/sheet1.xml'),/showGridLines="0"/);
    assert.match(read('xl/worksheets/sheet1.xml'),/width="4.42578125"/);
    const styles = read('xl/styles.xml');
    assert.match(styles,/<borders count="20">/);
    const defined = new Set([...styles.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"/g)].map(match=>Number(match[1])));
    for (const [,id] of styles.matchAll(/<xf\b[^>]*numFmtId="(\d+)"/g)) {
        assert.ok(Number(id)<164 || defined.has(Number(id)),'custom number format must resolve');
    }
    assert.match(styles,/formatCode="000"/);
    const original = XLSX.CFB.read(createSalaryAdvanceWorkbook(rows),{type:'buffer'});
    const originalDetails = Buffer.from(XLSX.CFB.find(original,'/xl/worksheets/sheet1.xml').content).toString('utf8');
    assert.equal(read('xl/worksheets/sheet2.xml'),originalDetails);
});

test('all generated XML parts parse strictly and replacement metacharacters in names survive unchanged', () => {
    const name = "Literal $& $` $' <&> employee";
    const rows = [{requestId:'literal',employeeId:'085',employeeName:name,applicationMonth:'2026-11',status:'approved',
        requestedAmount:1500,approvedAmount:1200,revision:1}];
    const buffer = createSalaryAdvanceWorkbook(rows,'2026-11',[{id:'085',name}]);
    const zip = XLSX.CFB.read(buffer,{type:'buffer'});
    const parser = new DOMParser({errorHandler:{
        warning:message => { throw new Error(message); },
        error:message => { throw new Error(message); },
        fatalError:message => { throw new Error(message); }
    }});
    for (let i=0;i<zip.FullPaths.length;i++) {
        if (!/\.(xml|rels)$/.test(zip.FullPaths[i])) continue;
        const xml = Buffer.from(zip.FileIndex[i].content).toString('utf8');
        const document = parser.parseFromString(xml,'application/xml');
        assert.ok(document.documentElement,zip.FullPaths[i]);
    }
    const book = XLSX.read(buffer,{type:'buffer',cellStyles:true});
    assert.equal(book.Sheets['借支總覽清單'].B3.v,name);
    assert.equal(book.Sheets['借支申請明細'].E2.v,name);
    assert.equal(book.Sheets['借支總覽清單'].C3.v,1200);
    assert.equal(book.Sheets['借支總覽清單'].A1.s.fgColor.rgb,'E6B9B8');
    const styles = parser.parseFromString(Buffer.from(XLSX.CFB.find(zip,'/xl/styles.xml').content).toString('utf8'),'application/xml');
    assert.ok([...Array.from(styles.getElementsByTagName('numFmt'))].some(node =>
        node.getAttribute('formatCode') === '"總金額$"#,##0"元"'));
});

test('overview worksheet follows the schema child sequence including page margins before ignored errors', () => {
    // CT_Worksheet sequence, ISO/IEC 29500-1 A.2.
    const sequence = ['sheetPr','dimension','sheetViews','sheetFormatPr','cols','sheetData','sheetCalcPr','sheetProtection',
        'protectedRanges','scenarios','autoFilter','sortState','dataConsolidate','customSheetViews','mergeCells','phoneticPr',
        'conditionalFormatting','dataValidations','hyperlinks','printOptions','pageMargins','pageSetup','headerFooter',
        'rowBreaks','colBreaks','customProperties','cellWatches','ignoredErrors','smartTags','drawing','legacyDrawing',
        'legacyDrawingHF','picture','oleObjects','controls','webPublishItems','tableParts','extLst'];
    for (const rows of [[],[{requestId:'fixture',employeeId:'001',employeeName:'Synthetic',applicationMonth:'2026-12',
        status:'approved',requestedAmount:1200,approvedAmount:1200}]]) {
        const buffer = createSalaryAdvanceWorkbook(rows,'2026-12',[{id:'001',name:'Synthetic'}]);
        const zip = XLSX.CFB.read(buffer,{type:'buffer'});
        const xml = Buffer.from(XLSX.CFB.find(zip,'/xl/worksheets/sheet1.xml').content).toString('utf8');
        const root = new DOMParser().parseFromString(xml,'application/xml').documentElement;
        const names = Array.from(root.childNodes).filter(node=>node.nodeType === 1).map(node=>node.localName);
        assert.equal(names.filter(name=>name === 'pageMargins').length,1);
        let previous = -1;
        for (const name of names) {
            const index = sequence.indexOf(name);
            assert.ok(index >= previous && index >= 0,'schema child order at '+name+': '+names.join(','));
            previous = index;
        }
        assert.ok(names.indexOf('pageMargins') < names.indexOf('ignoredErrors'));
    }
});
