'use strict';

// Business events are written with the audit transaction. Tasks, on the other
// hand, always come from live eligibility and disappear when a case moves on.
const workflow = require('./notifications-workflow');
const benefits = require('./notifications-benefits');
const operations = require('./notifications-operations');
const providers = [workflow, benefits, operations];
const owner = {leave:workflow, overtime:workflow, changes:workflow, salary:benefits, meals:benefits,
    balances:benefits, attendance:operations, device:operations, assignment:operations, maintenance:operations};
const states = {approved:'已核准', rejected:'已駁回', pending_supervisor:'待主管審核', pending_admin:'待管理部終審',
    pending_additional:'待額外複核', reopened:'原已核准，現待重新複核', cancelled:'已作廢', withdrawn:'已撤回'};
const fail = (error, statusCode=400) => { throw Object.assign(new Error(error), {statusCode}); };
const defaultPreferences = {reminders:true, sound:false};
function createNotificationStore(sql, db) {
    let adminPermissions;
    sql.exec(`CREATE TABLE IF NOT EXISTS personal_notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT, recipient TEXT NOT NULL, event_key TEXT NOT NULL,
        category TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, target_json TEXT NOT NULL,
        group_key TEXT, subject_id TEXT, created_at INTEGER NOT NULL, read_at INTEGER,
        UNIQUE(recipient,event_key));
        CREATE INDEX IF NOT EXISTS notification_history ON personal_notifications(recipient,id DESC);
        CREATE INDEX IF NOT EXISTS notification_unread ON personal_notifications(recipient,id DESC) WHERE read_at IS NULL;
        CREATE INDEX IF NOT EXISTS notification_group ON personal_notifications(recipient,group_key,id DESC);
        CREATE TABLE IF NOT EXISTS notification_preferences (
            recipient TEXT PRIMARY KEY, reminders INTEGER NOT NULL, sound INTEGER NOT NULL
        );`);
    for (const provider of providers) provider.init?.(sql);
    const add = sql.prepare(`INSERT INTO personal_notifications
        (recipient,event_key,category,title,body,target_json,group_key,subject_id,created_at)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(recipient,event_key) DO NOTHING`);
    const preferences = userId => {
        const row=sql.prepare('SELECT reminders,sound FROM notification_preferences WHERE recipient=?').get(userId);
        return row ? {reminders:!!row.reminders,sound:!!row.sound} : {...defaultPreferences};
    };
    function context(options,record) {
        const now=options.now ?? Date.now();
        return {sql,db,now,...options,emit(item) {
            if (!item.recipient || !Object.hasOwn(owner,item.category) || !item.title || !item.target) return;
            const recipient=String(item.recipient);
            if (!record && (recipient!==options.userId || !item.key)) return;
            // A former paper operator must not accumulate messages while access
            // is revoked, even if their administrator role is granted again later.
            if (item.target.scope==='admin' && adminPermissions && ['leave','overtime','salary'].includes(item.category)) {
                const grants=new Set(adminPermissions({role:'admin',employeeId:recipient}));
                const can=p=>grants.has(p);
                if (item.category==='salary' ? !benefits.visible({can},item) :
                    !can(item.category==='leave'?'admin.leave.review':'admin.overtime.view')) return;
            }
            const target=JSON.stringify(item.target);
            const key=item.key || JSON.stringify([record.id,item.category,item.title,target]);
            // Only the original proxy sees a batch projection. Other roles receive individual records.
            const batch=item.target.scope==='proxy' ? item.groupKey : null;
            add.run(recipient,key,item.category,item.title,item.body || '',target,batch || null,item.subjectId || null,now);
        }};
    }
    function onAudit(record) {
        if ((record.success===false || record.success===0) && !['automation_task_result','database_backup_result'].includes(record.action)) return;
        const ctx=context({now:Number(record.timestamp)||Date.now()},record);
        for (const provider of providers) provider.onAudit(ctx,record);
    }
    const lastScheduled=new Map();
    function schedule(ctx) {
        if(ctx.role!=='employee') return;
        const last=lastScheduled.get(ctx.userId);
        if (last && ctx.now>=last && ctx.now-last<60000) return;
        sql.transaction(()=>{for (const provider of providers) provider.scheduled?.(ctx);})();
        lastScheduled.set(ctx.userId,ctx.now);
    }
    function removeEmployees(ids) {
        for(const id of ids) {
            lastScheduled.delete(id);
            sql.prepare('DELETE FROM personal_notifications WHERE recipient=?').run(id);
            sql.prepare('DELETE FROM notification_preferences WHERE recipient=?').run(id);
        }
    }
    const mapRow = row => ({id:row.id,recipient:row.recipient,category:row.category,title:row.title,body:row.body,
        target:JSON.parse(row.target_json),groupKey:row.group_key,subjectId:row.subject_id,
        createdAt:row.created_at,readAt:row.read_at});
    const visible=(ctx,item)=>item.recipient===ctx.userId && owner[item.category]?.visible(ctx,item);
    function readHistory(ctx, through=Number.MAX_SAFE_INTEGER, unreadOnly=false) {
        // A batch remains one entry. A later decision creates a new ID so a
        // stale mark-as-read never consumes a result that arrived meanwhile.
        // Bell polling and read-all do not need years of already read history.
        const rows=sql.prepare(`SELECT * FROM personal_notifications WHERE recipient=? AND id<=?
            ${unreadOnly ? 'AND read_at IS NULL' : ''} ORDER BY id DESC`).all(ctx.userId,through);
        const seen=new Set(), history=[];
        for(const row of rows) {
            if(row.group_key && seen.has(row.group_key)) continue;
            const item=mapRow(row);
            if(!visible(ctx,item)) continue;
            if(item.groupKey) seen.add(item.groupKey);
            history.push(item);
        }
        return history;
    }
    function describe(ctx,item,detail=false) {
        const {recipient,groupKey,...result}=item;
        // Preserve the historical title, but open the corrected month if a
        // manager has moved this application since the notification was sent.
        if(detail && owner[item.category]===workflow) result.target=workflow.currentTarget(ctx,item.target);
        if(groupKey) {
            const priority=m=>m.status==='rejected'?0:m.reopened?1:m.status.startsWith('pending_')?2:3;
            const members=workflow.batch(ctx,groupKey).sort((a,b)=>priority(a)-priority(b) || a.target.employeeId.localeCompare(b.target.employeeId));
            if(members.length>1) {
                const counts={};
                for(const m of members) {
                    const status=m.reopened ? 'reopened' : m.status;
                    counts[status]=(counts[status]||0)+1;
                }
                result.title='你代辦的 '+members.length+' 筆'+(item.category==='leave'?'請假':'加班')+'有新進度';
                result.body=Object.entries(counts).map(([s,n])=>(states[s]||'待確認')+' '+n+' 筆').join(' · ');
                result.batchSize=members.length;
                if(detail) result.members=members;
            }
        }
        return result;
    }
    const liveTasks=ctx=>providers.flatMap(provider=>provider.tasks(ctx));
    function task(options,key) {
        if(typeof key!=='string'||!key) fail('請指定待辦事項。');
        const current=liveTasks(context(options)).find(t=>t.key===key);
        if(!current) fail('此項目已處理或已改派，請重新整理待辦清單。',404);
        return current;
    }
    function list(options,query={}) {
        const ctx=context(options), prefs=preferences(ctx.userId);
        schedule(ctx);
        const summary=query.summary==='1';
        const history=readHistory(ctx,Number.MAX_SAFE_INTEGER,summary);
        const tasks=liveTasks(ctx).sort((a,b)=>b.createdAt-a.createdAt);
        const category=query.category||'';
        if(category && !Object.hasOwn(owner,category)) fail('請選擇有效通知類別。');
        const isTasks=query.tab==='tasks';
        const filtered=(isTasks?tasks:history).filter(r=>(!category||r.category===category) &&
            (isTasks || query.unread!=='1' || !r.readAt));
        const pageSize=15, pages=Math.max(1,Math.ceil(filtered.length/pageSize));
        const page=Math.min(pages,Math.max(1,Number.parseInt(query.page,10)||1));
        const unread=history.filter(r=>!r.readAt);
        return {preferences:prefs, unread:unread.length, taskCount:tasks.length, latest:history[0]?.id||0,
            latestUnread:unread[0]?.id||0,taskKeys:tasks.map(t=>t.key),page,pages,total:filtered.length,
            items:summary?[]:filtered.slice((page-1)*pageSize,page*pageSize).map(r=>isTasks?r:describe(ctx,r))};
    }
    function detail(options,id) {
        const ctx=context(options);
        const row=sql.prepare('SELECT * FROM personal_notifications WHERE id=? AND recipient=?').get(id,ctx.userId);
        if(!row||!visible(ctx,mapRow(row))) fail('通知不存在或已無權查看。',404);
        return describe(ctx,mapRow(row),true);
    }
    function mark(options,body) {
        const ctx=context(options), id=body?.id ?? body?.through;
        if(!Number.isSafeInteger(id)||id<1 || (body.id!=null && body.through!=null)) fail('請提供正確的通知編號。');
        return sql.transaction(()=>{
            const selected=detail(options,id);
            const items=body.through ? readHistory(ctx,id,true) : [mapRow(sql.prepare('SELECT * FROM personal_notifications WHERE id=? AND recipient=?').get(id,ctx.userId))];
            const update=sql.prepare(`UPDATE personal_notifications SET read_at=? WHERE recipient=? AND read_at IS NULL
                AND (id=? OR (group_key=? AND id<=?))`);
            for(const item of items) update.run(ctx.now,ctx.userId,item.id,item.groupKey,item.id);
            return selected;
        })();
    }
    function save(options,body) {
        if(typeof body?.sound!=='boolean'||typeof body?.reminders!=='boolean') fail('請確認提醒設定。');
        sql.prepare('INSERT OR REPLACE INTO notification_preferences(recipient,reminders,sound) VALUES(?,?,?)')
            .run(options.userId,Number(body.reminders),Number(body.sound));
        return preferences(options.userId);
    }
    return {onAudit,list,task,detail,mark,save,removeEmployees,
        setAdminPermissions(resolve) { adminPermissions=resolve; }};
}

function attachNotificationRoutes(server,{db,requireSession,validateDevice,permissions,notify}) {
    db.getNotifications?.()?.setAdminPermissions?.(permissions);
    const root='/api/browser/notifications';
    function handler(fn) {
        return (req,res)=>{
            res.set('Cache-Control','private, no-store');
            try {
                const session=req.browserSession, {employeeId:userId,role}=session;
                if(!userId || session.impersonation?.active || (session.realEmployeeId && session.realEmployeeId!==userId) ||
                    !['employee','admin','developer','system_admin'].includes(role)) fail('請以本人身分使用通知中心。',403);
                if(role==='employee') validateDevice(session);
                const allowed=new Set(role==='admin'?permissions(session):[]);
                const opts={session,userId,role,can:p=>allowed.has(p)};
                const result=fn(db.getNotifications(),opts,req);
                if(req.method==='POST') notify(req);
                res.json({success:true,...result});
            } catch(error) {
                if(!error.statusCode) console.error('[通知中心]',error.message);
                res.status(error.statusCode || 500).json({success:false,error:error.statusCode?error.message:'暫時無法讀取通知，請稍後重試。'});
            }
        };
    }
    server.get(root,requireSession,handler((store,opts,req)=>store.list(opts,req.query)));
    server.get(root+'/task',requireSession,handler((store,opts,req)=>({item:store.task(opts,req.query.key)})));
    server.post(root+'/read',requireSession,handler((store,opts,req)=>({item:store.mark(opts,req.body)})));
    server.post(root+'/preferences',requireSession,handler((store,opts,req)=>({preferences:store.save(opts,req.body)})));
}
module.exports={createNotificationStore,attachNotificationRoutes};
