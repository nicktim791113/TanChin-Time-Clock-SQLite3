'use strict';
const { fetchConfirmedReview } = require('./confirmed-review');

// Disposable loopback QA station. No production database, account or server.
async function startNotificationFixture() {
    const {startFixture}=require('./browser-server');
    const f=await startFixture();
    try {
        const db=f.db;
        db.setSetting('browserSecuritySettings',{deviceBindingEnabled:false,gpsRequiredOnPunch:false});
        db.saveAccountAccessRecord({employee_id:'D001',allowed_roles:['employee','admin','developer'],admin_preset:'complete_admin',admin_permissions:[]});
        const audit=entry=>({...entry,actor_id:'fixture',role:'system'});
        for (const employeeId of ['E001','A002']) {
            const proxy=db.getSupervisors(),review=db.getReviewSupervisors();
            proxy.saveAssignments({employeeId,supervisorIds:['A001'],reason:'QA sample',revision:proxy.assignmentsState().employees.find(r=>r.id===employeeId).revision},audit);
            review.saveBatch({employeeIds:[employeeId],supervisorIds:['A001','D001'],mode:'any',requiredSupervisorIds:[],confirmReview:true,confirmClear:false,reason:'QA sample',
                revisions:{[employeeId]:review.state().employees.find(r=>r.id===employeeId).revision}},audit);
        }
        const advances=db.getSalaryAdvances();
        advances.saveSettings({...advances.settings(),enabled:true,startDay:1,endDay:31,maxAmount:15000,maxActivePerMonth:2,deductionMonthOffset:null,reason:'QA sample'},audit);
        const date=advances.currentWindow().currentDate;
        async function call(path,token,body) {
            const res=await fetchConfirmedReview(f.url+'/api/browser'+path,{method:body?'POST':'GET',
                headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:body?JSON.stringify(body):undefined});
            return {...await res.json(),http:res.status};
        }
        async function api(...args) {
            const result=await call(...args);
            if(result.http!==200) throw new Error(args[0]+' '+result.http+' '+result.error);
            return result;
        }
        async function login(id,role='employee'){
            let r=await api('/login','',{employeeId:id,secret:id==='E001'?'employee-card':id+'-test-password',role:'account'});
            if(r.dashboard.role==='workspace') r=await api('/workspace',r.token,{role});
            return r.token;
        }
        const employee=await login('E001'), proxy=await login('A001');
        const base={employeeIds:['E001','A002'],startDate:date,endDate:date,durationHours:2,breakMinutes:0,
            reason:'測試交期安排',proxyReason:'測試員工委託',confirmApproval:true};
        const leave=await api('/employee/supervisor/leave',proxy,{...base,startTime:'09:00',endTime:'11:00',leaveTypeId:'personal',autoApproveEmployeeIds:base.employeeIds});
        const ot=await api('/employee/supervisor/overtime',proxy,{...base,startTime:'17:30',endTime:'19:30'});
        await api('/employee/overtime/request',employee,{startDate:date,endDate:date,startTime:'21:00',endTime:'22:00',
            durationHours:1,breakMinutes:0,reason:'測試本人加班'});
        const self=db.queryOvertimeRequests({employeeId:'E001',limit:null}).find(row=>row.applicant_id==='E001');
        const advance=await api('/employee/salary-advances/submit',employee,{applicationMonth:date.slice(0,7),requestedAmount:5000,note:'QA confidential',idempotencyKey:'qa-first'});
        await api('/logout',proxy,{}); await api('/logout',employee,{});
        const reviewer=await login('D001');
        await api('/employee/overtime/supervisor-decision',reviewer,{requestId:ot.requestIds[0],decision:'approved',comment:'QA confidential'});
        await api('/employee/overtime/supervisor-decision',reviewer,{requestId:ot.requestIds[1],decision:'rejected',comment:'QA confidential'});
        await api('/employee/overtime/supervisor-decision',reviewer,{requestId:self.id,decision:'approved',comment:'QA confidential'});
        await api('/logout',reviewer,{});
        const admin=await login('D001','admin');
        await api('/admin/leave/final-decision',admin,{requestId:leave.requestIds[0],decision:'rejected',comment:'QA confidential'});
        await api('/salary-advances/review',admin,{requestId:advance.request.requestId,revision:1,decision:'approved',approvedAmount:4000,reason:'QA confidential'});
        await api('/logout',admin,{});
        return {...f,api,call,login,date,leave,ot,advance,selfId:self.id};
    } catch(e){await f.close();throw e;}
}
module.exports={startNotificationFixture};

if(require.main===module) {
    if(!process.versions.electron) {
        const result=require('node:child_process').spawnSync(require('electron'),[__filename],{
            env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},stdio:'inherit',windowsHide:true});
        process.exit(result.status??1);
    }
    startNotificationFixture().then(f=>{
        console.log('QA '+f.url+'/browser/');
        let stopping=false;
        const stop=async()=>{
            if (stopping) return;
            stopping=true;
            await f.close();
            console.log('QA closed');
            process.exit(0);
        };
        process.on('SIGINT',stop);process.on('SIGTERM',stop);
        setTimeout(stop,30*60*1000);
        require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
            if (line.trim()==='quit') stop();
        });
    }).catch(e=>{console.error(e);process.exit(1);});
}
