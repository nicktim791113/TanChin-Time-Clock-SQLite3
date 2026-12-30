// Kept outside dashboard-content so new results never replace forms or move focus.
(() => {
    const bell = document.getElementById('nc-bell'), panel = document.getElementById('nc-panel');
    const unread = document.getElementById('nc-unread'), tasks = document.getElementById('nc-tasks'), tip = document.getElementById('nc-tip');
    const root = '/api/browser/notifications', esc = escapeHtml;
    const categories = {leave:'請假',overtime:'加班',salary:'借支',changes:'更正與作廢',meals:'午餐',
        attendance:'出勤',device:'原裝置恢復',assignment:'主管指定',balances:'額度與特休',maintenance:'系統維護'};
    const enabled = d => d && ['employee','admin','developer','system_admin'].includes(d.role) && !d.impersonation?.active;
    let identity='', revision=0, actionId=0, timer, poll, toastTimer, audio, data, last, detail, batchFilter, refreshing=false;
    let tab='history', category='', onlyUnread=false, page=1, prefsOpen=false;
    const button=(action,label,attrs='')=>`<button type="button" data-nc="${action}" ${attrs}>${label}</button>`;
    const dateText=ms=>new Date(ms+28800000).toISOString().slice(0,16).replace('T',' ');
    const roleFor=t=>['mine','proxy','review'].includes(t.scope)?'employee':t.scope;
    function hide(){
        panel.hidden=true; panel.replaceChildren(); bell.setAttribute('aria-expanded','false');
        detail=null; prefsOpen=false; revision++; actionId++; refreshing=false;
    }
    function reset(){
        hide(); bell.hidden=tip.hidden=true; clearTimeout(timer); timer=null; clearInterval(poll); clearTimeout(toastTimer);
        identity=''; data=last=null; tab='history'; category=''; onlyUnread=false; page=1;
        unread.hidden=tasks.hidden=true; unread.textContent=tasks.textContent=tip.textContent='';
        bell.setAttribute('aria-label','個人通知中心'); bell.removeAttribute('title');
        if(audio){audio.close().catch(()=>{});audio=null;}
    }
    function announce(text) {
        tip.textContent=text; tip.hidden=false; clearTimeout(toastTimer);
        toastTimer=setTimeout(()=>{tip.hidden=true;},4500);
    }
    function sound() {
        if(!audio||audio.state!=='running') return;
        const tone=audio.createOscillator(),gain=audio.createGain();
        tone.frequency.value=784;gain.gain.setValueAtTime(.035,audio.currentTime);
        gain.gain.exponentialRampToValueAtTime(.0001,audio.currentTime+.23);
        tone.connect(gain).connect(audio.destination);tone.start();tone.stop(audio.currentTime+.24);
    }
    function unlock() {
        if(!(window.AudioContext||window.webkitAudioContext)) return;
        audio ||= new (window.AudioContext||window.webkitAudioContext)();
        if(audio.state==='suspended') audio.resume().catch(()=>{});
    }
    document.addEventListener('pointerdown',()=>{if(identity && last?.preferences.sound) unlock();},true);
    function counts(next) {
        unread.hidden=!next.unread; unread.textContent=next.unread>99?'99+':next.unread;
        tasks.hidden=!next.taskCount; tasks.textContent='待辦 '+next.taskCount;
        bell.title=`個人通知中心，未讀 ${next.unread} 則，待我處理 ${next.taskCount} 筆`;
        bell.setAttribute('aria-label',bell.title);
        const known = new Set(last?.taskKeys);
        if(last && (next.latestUnread>last.latestUnread || next.taskKeys.some(k=>!known.has(k)))) {
            if(next.preferences.reminders && panel.hidden) announce('通知中心有新消息，未讀 '+next.unread+' 則，待辦 '+next.taskCount+' 筆');
            if(next.preferences.sound) sound();
        }
        last=next;
    }
    function position(){
        const box=bell.getBoundingClientRect();
        panel.style.setProperty('--nc-top',Math.max(8,Math.min(box.bottom+7,innerHeight*.27))+'px');
        panel.style.setProperty('--nc-right',Math.max(10,innerWidth-box.right-54)+'px');
    }
    function render(html) {
        const focused=panel.contains(document.activeElement)?document.activeElement.dataset.nc:null;
        const before=panel.querySelector('.nc-scroll')?.scrollTop||0;
        panel.innerHTML=`<div class="nc-head"><h2>個人通知</h2>
            ${detail?.parent?button('parent','返回整批'):detail||prefsOpen?button('back','返回清單'):button('prefs','提醒設定')}
            ${button('close','×','aria-label="關閉通知中心"')}</div>${html}`;
        if(focused) [...panel.querySelectorAll('[data-nc]')].find(b=>b.dataset.nc===focused)?.focus({preventScroll:true});
        const list=panel.querySelector('.nc-scroll');if(list&&refreshing) list.scrollTop=before;
    }
    function settings(){
        const prefs=last.preferences;
        render(`<div class="nc-scroll nc-settings"><h3>個人提醒設定</h3>
            <label><input type="checkbox" name="reminders" ${prefs.reminders?'checked':''}> 新消息顯示短暫提示</label>
            <label><input type="checkbox" name="sound" ${prefs.sound?'checked':''}> 播放提示音</label>
            <p>提示音需先與頁面互動。關閉提示仍保留未讀數及待辦，設定會跟隨你的帳號。</p>
            ${button('save','儲存設定','class="nc-primary"')}</div>`);
    }
    function stateClass(title){
        return /駁回|退回|作廢|取消|故障|失敗/.test(title)?'bad':/待|重新|調整|核對|異動/.test(title)?'attention':/已核准|已完成|已複核/.test(title)?'good':'';
    }
    function list(){
        const isTask=tab==='tasks';
        const filters=Object.entries(categories).map(([k,v])=>`<option value="${k}" ${category===k?'selected':''}>${v}</option>`).join('');
        render(`<div class="nc-tabs">${button('history','與我有關 <b>'+data.unread+'</b>','aria-pressed="'+(!isTask)+'"')}
            ${button('tasks','待我處理 <b>'+data.taskCount+'</b>','aria-pressed="'+isTask+'"')}</div>
            <div class="nc-filter"><select aria-label="通知類別" data-nc="category"><option value="">全部類別</option>${filters}</select>
            ${isTask?'':button('unread','只看未讀','aria-pressed="'+onlyUnread+'"')+button('all','全部已讀',data.unread?'':'disabled')}
            ${button('refresh','↻','aria-label="重新整理通知" title="重新整理通知"')}</div>
            <div class="nc-scroll">${data.items.map((item,i)=>button('item-'+i,`
                <span class="nc-meta"><span>${!isTask&&!item.readAt?'<i aria-label="未讀"></i>':''}${esc(categories[item.category])}</span><time>${dateText(item.createdAt)}</time></span>
                <strong class="${stateClass(item.title)}">${esc(item.title)}</strong>
                <span class="nc-body">${esc(item.body)}</span>
                ${item.batchSize?'<span class="nc-link">查看整批 ›</span>':''}`,'class="nc-row '+(!isTask&&!item.readAt?'is-new':'')+'"')).join('')||
            `<p class="nc-empty">${category?'此類別目前沒有符合的項目':isTask?'目前沒有需要你處理的案件':onlyUnread?'已讀完所有通知':'目前沒有個人通知'}</p>`}</div>
            <div class="nc-footer">${button('prev','上一頁',data.page===1?'disabled':'')}<span>共 ${data.total} 筆 · ${data.page} / ${data.pages}</span>${button('next','下一頁',data.page===data.pages?'disabled':'')}</div>`);
    }
    function batch(){
        render(`<div class="nc-batch"><h3>${esc(detail.title)}</h3><p>${esc(detail.body)}</p>
            ${button('filter-batch','只看駁回','aria-pressed="'+batchFilter+'"')}</div>
            <div class="nc-scroll">${detail.members.map((m,i)=>batchFilter&&m.status!=='rejected'?'':button('member-'+i,
                `<span>${esc(m.target.employeeId)}　${esc(m.name)}</span><strong class="${stateClass(requestCalendarStatuses[m.status]||'')}">${m.reopened?'原已核准，現待重新複核':esc(requestCalendarStatuses[m.status]||'待確認')} ›</strong>`,
                'class="nc-member"')).join('')||'<p class="nc-empty">這一批沒有駁回案件</p>'}</div>`);
    }
    function error(message) {
        if(!panel.hidden) render(`<div class="nc-empty"><p role="alert">${esc(message)}</p>${button('refresh','返回並重新整理')}</div>`);
    }
    async function load(background=false,countsOnly=false) {
        if(!identity) return;
        const summary=countsOnly||panel.hidden||prefsOpen||detail!=null;
        const seq=++revision;
        const params=new URLSearchParams({tab,page,category,unread:onlyUnread?'1':'0',summary:summary?'1':'0'});
        try {
            const next=await requestJson(root+'?'+params,{auth:true});
            if(seq!==revision) return;
            counts(next);
            if(!summary&&!panel.hidden) {
                refreshing=background;data=next;page=next.page;list();refreshing=false;
            }
        } catch(e) {
            if(seq!==revision) return;
            if(e.status===403){reset();return;}
            bell.title='暫時無法同步通知，點此重試'; if(!summary) error(e.message);
        }
    }
    function sync(type) {
        if(!identity||['auditLogs','bellHistory'].includes(type)) return;
        // A burst of approvals only needs one fetch. Never repaint the workbench.
        if(timer) return;
        timer=setTimeout(()=>{timer=null;load(true);},type==='punchRecords'?3000:480);
    }
    function bind(d) {
        const key=enabled(d)&&state.token?JSON.stringify([state.token,d.role,d.user?.id,d.permissions?.admin]):'';
        if(key===identity) return;
        reset(); if(!key) return;
        identity=key;bell.hidden=false;load();
        poll=setInterval(()=>{if(!document.hidden)load(true);},60000);
    }
    function open(){
        if(!identity)return;
        if(!panel.hidden){hide();return;}
        panel.hidden=false;bell.setAttribute('aria-expanded','true');position();
        render('<p class="nc-empty">讀取通知中…</p>');load();
        panel.querySelector('[data-nc="close"]').focus();
    }
    bell.addEventListener('click',open);
    document.addEventListener('pointerdown',event=>{if(!panel.hidden&&!panel.contains(event.target)&&!bell.contains(event.target))hide();});
    document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!panel.hidden){e.preventDefault();hide();bell.focus();}});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync('resume');});
    window.addEventListener('resize',()=>{if(!panel.hidden)position();});
    panel.addEventListener('change',event=>{
        if(event.target.dataset.nc==='category'){category=event.target.value;page=1;load();}
        if(event.target.name==='sound'&&event.target.checked){unlock();sound();}
    });
    panel.addEventListener('click',async event=>{
        const b=event.target.closest('button[data-nc]');
        if(!b||b.disabled) return;
        const a=b.dataset.nc;
        const action=++actionId;
        if(a==='close'){hide();bell.focus();return;}
        if(a==='parent'){detail=detail.parent;batch();return;}
        if(a==='prefs'&&last){prefsOpen=true;revision++;settings();return;}
        if(a==='filter-batch'){batchFilter=!batchFilter;batch();return;}
        const account=identity;
        try {
            if(a==='save') {
                const body={reminders:panel.querySelector('[name=reminders]').checked,sound:panel.querySelector('[name=sound]').checked};
                b.disabled=true;
                await requestJson(root+'/preferences',{method:'POST',body,auth:true});
            } else if(a==='all') {
                b.disabled=true;
                await requestJson(root+'/read',{method:'POST',body:{through:data.latest},auth:true});
            } else if(a.startsWith('item-')||a.startsWith('member-')) {
                const index=Number(a.split('-')[1]);
                let item;
                if(a.startsWith('member-')) item=detail.members[index];
                else {
                    item=data.items[index];
                    if(item.id) {
                        b.disabled=true;
                        const result=await requestJson(root+'/read',{method:'POST',body:{id:item.id},auth:true});
                        if(account!==identity||panel.hidden||action!==actionId)return;
                        item=result.item;
                        if(item.members){detail=item;batchFilter=false;batch();load(true);return;}
                    } else if(item.key) {
                        b.disabled=true;
                        const result=await requestJson(root+'/task?key='+encodeURIComponent(item.key),{auth:true});
                        if(account!==identity||panel.hidden||action!==actionId)return;
                        item=result.item;
                    }
                }
                await navigate(item.target,Boolean(item.key),action);return;
            } else if(a==='history'||a==='tasks'){tab=a;page=1;category='';onlyUnread=false;}
            else if(a==='unread'){onlyUnread=!onlyUnread;page=1;}
            else if(a==='prev')page--;
            else if(a==='next')page++;
            if(account!==identity||panel.hidden||action!==actionId) return;
            prefsOpen=false;detail=null;load();
        } catch(e){
            if(account!==identity)return;
            if(action===actionId){error(e.message);load(true,true);}
            else if(panel.hidden) announce(e.message);
        }
    });
    const previousRender=renderDashboard, previousLogout=handleLogout;
    renderDashboard=function renderWithNotifications(d){const result=previousRender(d);bind(d);return result;};
    handleLogout=function logoutNotifications(...args){reset();return previousLogout(...args);};
    window.personalNotifications={sync};
    if(state.dashboard) bind(state.dashboard);
    async function navigate(t,isTask,action) {
        const {kind,scope,id,date}=t, role=state.dashboard.role, required=roleFor(t);
        const special=t.conditional && role==='system_admin' && scope==='admin';
        if(required!==role && !special) {
            const where=({employee:'員工',admin:'管理者',developer:'開發者'})[required];
            throw new Error('請切換至'+where+'工作台，再從通知中心開啟這筆資料。');
        }
        const month=date?.slice(0,7);
        // Result previews re-read the original through its authorized API; no
        // private notes or amounts are stored in the notification itself.
        if(!isTask && ['leave','overtime','salary'].includes(kind)) {
            const targetIdentity=identity;
            let html;
            if(kind==='salary') {
                const base=role==='admin'?'/api/browser/salary-advances':'/api/browser/employee/salary-advances';
                const result=await requestJson(base+'?applicationMonth='+encodeURIComponent(month),{auth:true});
                const row=result.requests.find(r=>r.requestId===id);
                if(!row) throw new Error('此月份已找不到這筆借支。');
                html=`<h3>借支明細 · ${esc(row.applicationMonth)}</h3><p>${esc(saRowStatus(row))}　核准不表示已發放</p>
                    <dl class="er-facts"><div><dt>申請金額</dt><dd>${esc(saMoney(row.requestedAmount))}</dd></div>
                    <div><dt>核准金額</dt><dd>${esc(saMoney(row.approvedAmount))}</dd></div></dl>
                    <p>審核說明　${esc(row.reviewNote||'—')}</p><p>${esc(row.cancellationReason||row.withdrawalReason||'')}</p><small>${esc(id)}</small>`;
            } else {
                const review=role==='employee'&&scope!=='mine'&&!(scope==='proxy'&&kind==='overtime');
                const params=new URLSearchParams({month,requestId:id,scope:review?'review':'mine'});
                if(review) params.set('status','all');
                let row;
                try {
                    const result=await requestJson(`/api/browser/${role}/${kind}/calendar?${params}`,{auth:true});
                    row=result.calendar.request;
                } catch(e) {
                    if(e.status!==404 || scope!=='proxy') throw e;
                    const q=new URLSearchParams({month,kind,employeeId:t.employeeId,date});
                    const result=await requestJson('/api/browser/employee/supervisor?'+q,{auth:true});
                    row=result.proxy.calendar.detail.records.find(r=>r.id===id);
                }
                if(!row) throw new Error('目前權限或查詢期間內已找不到原申請。');
                html=`<p class="er-note">以下為目前權限下重新讀取的原申請，所屬部門與本次申請部門分別顯示。</p>`+erFullRecord(kind,{...row,calendarActions:{}});
            }
            if(targetIdentity!==identity || panel.hidden || action!==actionId) return;
            detail={target:t,parent:detail?.members?detail:null};
            render(`<section class="nc-scroll nc-original">${html}</section>`);
            load(true);
            return;
        }
        if(dashboardSyncHasEdits() || supervisorState.dirty || mealState.dirty || alState.dirty ||
            employeeRequests.leave?.draft || employeeRequests.overtime?.draft ||
            [...document.querySelectorAll('#dashboard-content .review-comment-input')].some(input=>input.value.trim())) {
            throw new Error('目前頁面有尚未完成的編輯，請先儲存或取消，再開啟此項目。');
        }
        if(isTask && t.conditional) {hide();await cotOpenReview(id);return;}
        if(kind==='changes') {hide();await acrDetail(t.requestKind,id);return;}
        if(kind==='attendance' && !eaMonths().includes(month)) throw new Error('本日不在目前可查詢的出勤期間。');
        const section=(id,sub)=>{
            if(role==='employee') state.employeeWorkspacePanel=id;
            else {state.activeSections[role]=id; if(sub)activateWorkspaceSubsection(role,id,sub);}
        };
        hide();
        let selector=role==='employee'?'#employee-workbench-content':'.workspace-subnav-content';
        if(kind==='leave'||kind==='overtime') {
            if(role==='employee'){section('supervisor-review');requestCalendars.reviewKind=kind;}
            else section(kind,'records');
            const current=rcState(kind);
            Object.assign(current,{month,date,page:1,view:'calendar',filters:{employeeId:t.employeeId,status:role==='employee'?'pending_supervisor':'pending_admin'},
                data:null,loading:false,error:'',sequence:current.sequence+1,focusRequest:id});
            selector='#rc-'+kind;
        } else if(kind==='salary') {
            section('salaryAdvances');
            const identity=`${state.token}/${role}/${state.dashboard.user?.id||''}`;
            saReset(identity);
            Object.assign(saState,{role,month,page:'review',action:{kind:'review',requestId:id}});
            selector='#salary-advance-workspace';
        } else if(kind==='balances') {
            section('leave','balances');
            if(role==='employee'){employeeRequests.balancesOpen=true;selector='.er-balances';}
            else{alState.open=true;alState.tab=t.permission==='admin.leave.entitlements.close'?'close':'service';selector='#annual-leave-workspace';}
        } else if(kind==='meals'){
            section('meals');
            Object.assign(mealState,{month,selectedDate:date,panel:'calendar',loading:false,data:null,sequence:mealState.sequence+1});
            selector='#meal-workspace';
        } else if(kind==='attendance'){
            section('records');eaPrepare(state.dashboard);
            Object.assign(employeeAttendanceUi,{month,data:null,loading:false,view:'daily',error:'',sequence:employeeAttendanceUi.sequence+1});
            selector='#employee-attendance-workspace';
        } else if(kind==='assignment'){
            section(state.dashboard.supervisorReview?.canUse?'supervisor-review':state.dashboard.supervisorProxy?.count?'supervisor':'private');
        } else if(kind==='device') section('security','deviceRecovery');
        else if(kind==='maintenance') {
            if(t.section==='databaseBackup') section('export','databaseBackup');
            else section('automationLogs','logs');
        }
        renderDashboard(state.dashboard);
        document.querySelector(selector)?.scrollIntoView({block:'start'});
    }
})();
