// database.js
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');
const Database = require('better-sqlite3');
const webCredentials = require('./web-credentials');
const { createMealStore } = require('./meal-management');
const { createSupervisorStore } = require('./supervisor-management');
const { createBrowserPunchPermissionStore } = require('./browser-punch-permissions');
const { createEmployeeBrowserSettingsStore } = require('./employee-browser-settings');
const { createRequestHistoryStore } = require('./request-history');
const { createReviewSupervisorStore } = require('./review-supervisors');
const { createReviewDepartmentStore } = require('./review-departments');
const { createLeaveEntitlementStore } = require('./leave-entitlements');
const { createAnnualLeaveStore } = require('./annual-leave-store');
const { recordRosterDepartureGuards } = require('./annual-leave-employment');
const { createApprovedCorrectionStore } = require('./approved-request-corrections');
const { createApprovedRequestVoidStore } = require('./approved-request-voids');
const { createApprovedChangeStore } = require('./approved-change-requests');
const { createAttendanceCalendarStore } = require('./employee-attendance');
const { createConditionalOvertimeStore } = require('./overtime-conditional-review');
const { createReviewWorkflow } = require('./review-workflow');
const { createDashboardMetricStore } = require('./dashboard-metrics');
const { createSalaryAdvanceStore } = require('./salary-advances');
const { createDeviceRecoveryStore } = require('./device-recovery-store');
const { normalizeLeavePay } = require('./leave-type-pay');
const { calculateOvertimePeriod, resolveOvertimeBreakSource } = require('./overtime-duration');
const { normalizeLeaveDateSelection, getLeaveDateSegments, EXPLICIT_DATES, EXPLICIT_SEGMENTS, LEGACY_RANGE } = require('./leave-date-selection');
let db = null;
let meals = null;
let supervisors = null;
let browserPunchPermissions = null;
let employeeBrowserSettings = null;
let requestHistory = null;
let reviewSupervisors = null;
let reviewDepartments = null;
let leaveEntitlements = null;
let annualLeave = null;
let approvedCorrections = null;
let approvedRequestVoids = null;
let approvedChanges = null;
let attendanceCalendar = null;
let conditionalOvertimeReview = null;
let reviewWorkflow = null;
let dashboardMetrics = null;
let salaryAdvances = null;
let deviceRecovery = null;
let notifications = null;
let currentDbFilePath = '';

function init(dbFilePath) {
  currentDbFilePath = path.resolve(dbFilePath);
  db = new Database(currentDbFilePath);
  meals = createMealStore(db, (entry) => addAuditLog(entry));
  console.log('[資料庫] 魔法寶庫已在路徑開啟:', dbFilePath);

  // ✨ 魔法修正：在 employees 資料表中新增 job_title 欄位
  db.exec(`
    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      name TEXT,
      gender TEXT,
      nationality TEXT,
      department TEXT,
      job_title TEXT,
      card TEXT UNIQUE,
      password TEXT,
      national_id TEXT,
      birth_date TEXT,
      hire_date TEXT,
      termination_date TEXT,
      notes TEXT,
      bank_account TEXT,
      mobile_phone TEXT,
      emergency_contact TEXT,
      emergency_phone TEXT,
      contact_address TEXT,
      registered_address TEXT,
      family_status TEXT
    );
    CREATE TABLE IF NOT EXISTS punch_records (
      id TEXT,
      timestamp INTEGER,
      type TEXT,
      shift TEXT,
      status TEXT,
      source TEXT,
      ip_address TEXT,
      user_agent TEXT,
      device_id TEXT,
      device_name TEXT,
      gps_lat REAL,
      gps_lng REAL,
      gps_accuracy REAL,
      gps_captured_at INTEGER,
      gps_status TEXT,
      risk_flags TEXT,
      PRIMARY KEY (id, timestamp)
    );
    CREATE TABLE IF NOT EXISTS shifts ( id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, start TEXT, end TEXT );
    CREATE TABLE IF NOT EXISTS greetings ( id TEXT PRIMARY KEY, type TEXT, message TEXT, employee_id TEXT );
    CREATE TABLE IF NOT EXISTS bell_schedules ( id TEXT PRIMARY KEY, title TEXT, time TEXT, days TEXT, sound TEXT, duration INTEGER, enabled INTEGER );
    CREATE TABLE IF NOT EXISTS bell_history ( timestamp INTEGER PRIMARY KEY, scheduleId TEXT, time TEXT, sound TEXT );
    CREATE TABLE IF NOT EXISTS custom_sounds ( id TEXT PRIMARY KEY, name TEXT, path TEXT );
    CREATE TABLE IF NOT EXISTS settings ( key TEXT PRIMARY KEY, value TEXT );
    CREATE TABLE IF NOT EXISTS departments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      display_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS external_api_keys (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      key_suffix TEXT,
      permissions TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_used_at INTEGER,
      last_used_ip TEXT
    );
    CREATE TABLE IF NOT EXISTS web_credentials (
      employee_id TEXT PRIMARY KEY,
      credential_json TEXT NOT NULL,
      revision TEXT NOT NULL,
      must_change_password INTEGER NOT NULL DEFAULT 1,
      privileged_access_enabled INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      updated_by TEXT
    );

    CREATE TABLE IF NOT EXISTS account_access (
      employee_id TEXT PRIMARY KEY,
      allowed_roles TEXT NOT NULL DEFAULT '["employee"]',
      admin_preset TEXT NOT NULL DEFAULT 'none',
      admin_permissions TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER,
      updated_by TEXT
    );
    CREATE TABLE IF NOT EXISTS workspace_nav_order (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role TEXT NOT NULL,
      nav_type TEXT NOT NULL DEFAULT 'main',
      scope TEXT NOT NULL DEFAULT 'global',
      employee_id TEXT NOT NULL DEFAULT '',
      order_json TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER,
      updated_by TEXT,
      UNIQUE(role, nav_type, scope, employee_id)
    );
    CREATE TABLE IF NOT EXISTS special_effects ( id TEXT PRIMARY KEY, name TEXT, prefix TEXT, suffix TEXT, start_date TEXT, end_date TEXT, enabled INTEGER );
    CREATE TABLE IF NOT EXISTS theme_schedules ( id TEXT PRIMARY KEY, name TEXT, theme_name TEXT, start_date TEXT, end_date TEXT, enabled INTEGER );
    CREATE TABLE IF NOT EXISTS automation_tasks ( id TEXT PRIMARY KEY, frequency TEXT, day TEXT, time TEXT, task_type TEXT, target TEXT, export_template TEXT, export_directory TEXT, enabled INTEGER );
    CREATE TABLE IF NOT EXISTS automation_log ( timestamp INTEGER PRIMARY KEY, message TEXT, status TEXT );
    CREATE TABLE IF NOT EXISTS custom_themes ( id TEXT PRIMARY KEY, name TEXT, styles TEXT );
    CREATE TABLE IF NOT EXISTS leave_types (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      unit TEXT,
      requires_attachment INTEGER NOT NULL DEFAULT 0,
      deducts_balance INTEGER NOT NULL DEFAULT 0,
      paid INTEGER NOT NULL DEFAULT 0,
      pay_mode TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      display_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS leave_approval_routes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      department TEXT NOT NULL UNIQUE,
      supervisor_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS leave_requests (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL,
      applicant_id TEXT,
      applicant_role TEXT,
      proxy_reason TEXT,
      leave_type_id TEXT NOT NULL,
      start_at INTEGER NOT NULL,
      end_at INTEGER NOT NULL,
      duration_hours REAL NOT NULL DEFAULT 0,
      date_selection_mode TEXT NOT NULL DEFAULT 'legacy_range',
      reason TEXT,
      status TEXT NOT NULL,
      supervisor_id TEXT,
      supervisor_decision TEXT,
      supervisor_comment TEXT,
      supervisor_decided_at INTEGER,
      admin_decision_by TEXT,
      admin_comment TEXT,
      admin_decided_at INTEGER,
      approval_mode TEXT,
      paper_no TEXT,
      paper_approved_by TEXT,
      paper_comment TEXT,
      corrected_from_request_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      withdrawn_at INTEGER,
      cancelled_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS leave_request_segments (
      request_id TEXT NOT NULL,
      id TEXT NOT NULL,
      date TEXT NOT NULL,
      start_at INTEGER NOT NULL,
      end_at INTEGER NOT NULL,
      units INTEGER NOT NULL CHECK(units > 0 AND units <= 2400),
      break_minutes INTEGER CHECK(break_minutes >= 0 AND break_minutes < 1440),
      PRIMARY KEY(request_id, id),
      UNIQUE(request_id, start_at, end_at),
      CHECK(end_at > start_at)
    );
    CREATE INDEX IF NOT EXISTS idx_leave_request_segments_period ON leave_request_segments(start_at, end_at);
    CREATE TABLE IF NOT EXISTS leave_approval_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id TEXT NOT NULL,
      step_order INTEGER NOT NULL,
      reviewer_role TEXT NOT NULL,
      reviewer_id TEXT,
      status TEXT NOT NULL,
      comment TEXT,
      decided_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS overtime_requests (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL,
      applicant_id TEXT NOT NULL,
      applicant_role TEXT,
      proxy_reason TEXT,
      start_at INTEGER NOT NULL,
      end_at INTEGER NOT NULL,
      duration_hours REAL NOT NULL DEFAULT 0,
      break_minutes INTEGER,
      break_source TEXT CHECK(break_source IN ('manual','automatic_lunch')),
      reason TEXT,
      status TEXT NOT NULL,
      supervisor_id TEXT,
      supervisor_decision TEXT,
      supervisor_comment TEXT,
      supervisor_decided_at INTEGER,
      approval_mode TEXT,
      paper_no TEXT,
      paper_approved_by TEXT,
      paper_comment TEXT,
      corrected_from_request_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      withdrawn_at INTEGER,
      cancelled_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS overtime_approval_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id TEXT NOT NULL,
      step_order INTEGER NOT NULL,
      reviewer_role TEXT NOT NULL,
      reviewer_id TEXT,
      status TEXT NOT NULL,
      comment TEXT,
      decided_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS employee_devices (
      employee_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      device_name TEXT,
      device_token_hash TEXT,
      platform TEXT,
      user_agent TEXT,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      last_ip TEXT,
      last_gps_lat REAL,
      last_gps_lng REAL,
      last_gps_accuracy REAL,
      last_gps_at INTEGER,
      status TEXT,
      PRIMARY KEY (employee_id, device_id)
    );
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp INTEGER NOT NULL,
      actor_id TEXT,
      actor_name TEXT,
      role TEXT,
      channel TEXT,
      action TEXT,
      target_type TEXT,
      target_id TEXT,
      summary TEXT,
      before_json TEXT,
      after_json TEXT,
      success INTEGER NOT NULL DEFAULT 1,
      ip_address TEXT,
      session_token_suffix TEXT
    );
    CREATE TABLE IF NOT EXISTS audit_archives (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at INTEGER NOT NULL,
      archive_batch_id TEXT,
      source_table TEXT NOT NULL,
      archive_month TEXT,
      start_timestamp INTEGER,
      end_timestamp INTEGER,
      record_count INTEGER NOT NULL DEFAULT 0,
      file_path TEXT NOT NULL,
      checksum TEXT,
      retention_days INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON audit_logs (timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_id ON audit_logs (actor_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs (action);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_target_type ON audit_logs (target_type);
    CREATE INDEX IF NOT EXISTS idx_audit_device_diagnostics ON audit_logs (target_type, timestamp DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_archives_created_at ON audit_archives (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_archives_month ON audit_archives (archive_month);
    CREATE INDEX IF NOT EXISTS idx_external_api_keys_hash ON external_api_keys (key_hash);
    CREATE INDEX IF NOT EXISTS idx_external_api_keys_enabled ON external_api_keys (enabled);
    CREATE INDEX IF NOT EXISTS idx_external_api_keys_last_used_at ON external_api_keys (last_used_at DESC);
    CREATE INDEX IF NOT EXISTS idx_employee_devices_employee_id ON employee_devices (employee_id);
    CREATE INDEX IF NOT EXISTS idx_employee_devices_last_seen_at ON employee_devices (last_seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_leave_requests_employee_id ON leave_requests (employee_id);
    CREATE INDEX IF NOT EXISTS idx_leave_requests_status ON leave_requests (status);
    CREATE INDEX IF NOT EXISTS idx_leave_requests_supervisor_id ON leave_requests (supervisor_id);
    CREATE INDEX IF NOT EXISTS idx_leave_requests_start_at ON leave_requests (start_at);
    -- ★ [3] 管理端穩定分頁排序索引，避免大量同時建立的批次申請跨頁重複或漏列。
    CREATE INDEX IF NOT EXISTS idx_leave_requests_created_at_id ON leave_requests (created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_leave_approval_steps_request_id ON leave_approval_steps (request_id);
    CREATE INDEX IF NOT EXISTS idx_overtime_requests_employee_id ON overtime_requests (employee_id);
    CREATE INDEX IF NOT EXISTS idx_overtime_requests_applicant_id ON overtime_requests (applicant_id);
    CREATE INDEX IF NOT EXISTS idx_overtime_requests_status ON overtime_requests (status);
    CREATE INDEX IF NOT EXISTS idx_overtime_requests_supervisor_id ON overtime_requests (supervisor_id);
    CREATE INDEX IF NOT EXISTS idx_overtime_requests_start_at ON overtime_requests (start_at);
    CREATE INDEX IF NOT EXISTS idx_overtime_requests_created_at_id ON overtime_requests (created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_overtime_approval_steps_request_id ON overtime_approval_steps (request_id);
    CREATE INDEX IF NOT EXISTS idx_account_access_updated_at ON account_access (updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_workspace_nav_order_scope ON workspace_nav_order (role, nav_type, scope, employee_id);
    CREATE INDEX IF NOT EXISTS idx_departments_enabled_order ON departments (enabled, display_order, name);
  `);
  
  // --- 魔法加固區：自動升級寶庫結構 ---
  try {
    db.transaction(() => {
        const credentialColumns = db.prepare('PRAGMA table_info(web_credentials)').all();
        // Existing credentials retain their previously authorized workspaces during upgrade.
        if (!credentialColumns.some((column) => column.name === 'privileged_access_enabled')) {
            run('ALTER TABLE web_credentials ADD COLUMN privileged_access_enabled INTEGER NOT NULL DEFAULT 1');
        }
        const leaveTypeColumns = db.prepare('PRAGMA table_info(leave_types)').all();
        if (!leaveTypeColumns.some((column) => column.name === 'pay_mode')) run('ALTER TABLE leave_types ADD COLUMN pay_mode TEXT');
        run("UPDATE leave_types SET pay_mode = CASE WHEN paid = 1 THEN 'full' ELSE 'unpaid' END WHERE pay_mode IS NULL");
        const bellTableInfo = db.prepare("PRAGMA table_info(bell_schedules)").all();
        if (!bellTableInfo.some(col => col.name === 'title')) {
            console.log('[資料庫] 偵測到舊版 bell_schedules 結構，正在施展升級魔法...');
            run('ALTER TABLE bell_schedules ADD COLUMN title TEXT');
            run('ALTER TABLE bell_schedules ADD COLUMN duration INTEGER');
            console.log('[資料庫] bell_schedules 升級成功！');
        }

        const empTableInfo = db.prepare("PRAGMA table_info(employees)").all();
        const empColumns = empTableInfo.map(col => col.name);
        const employeeColumnDefinitions = [
            ['national_id', 'national_id TEXT'],
            ['birth_date', 'birth_date TEXT'],
            ['hire_date', 'hire_date TEXT'],
            ['termination_date', 'termination_date TEXT'],
            ['notes', 'notes TEXT'],
            ['bank_account', 'bank_account TEXT'],
            ['mobile_phone', 'mobile_phone TEXT'],
            ['emergency_contact', 'emergency_contact TEXT'],
            ['emergency_phone', 'emergency_phone TEXT'],
            ['contact_address', 'contact_address TEXT'],
            ['registered_address', 'registered_address TEXT'],
            ['family_status', 'family_status TEXT']
        ];
        const missingEmployeeColumns = employeeColumnDefinitions.filter(([columnName]) => !empColumns.includes(columnName));
        if (missingEmployeeColumns.length) {
            console.log('[資料庫] 偵測到舊版 employees 結構，正在施展升級魔法...');
            for (const [, columnDefinition] of missingEmployeeColumns) {
                run(`ALTER TABLE employees ADD COLUMN ${columnDefinition}`);
            }
            console.log('[資料庫] employees 升級成功！');
        }
        
        // ✨ 魔法新增：檢查並升級 employees 資料表，加入 job_title
        if (!empColumns.includes('job_title')) {
            console.log('[資料庫] 偵測到舊版 employees 結構，正在為其加上「職稱」欄位...');
            run('ALTER TABLE employees ADD COLUMN job_title TEXT');
            console.log('[資料庫] employees 的 job_title 升級成功！');
        }

        const greetingsTableInfo = db.prepare("PRAGMA table_info(greetings)").all();
        const greetingsColumns = greetingsTableInfo.map(col => col.name);
        if (!greetingsColumns.includes('employee_id')) {
            console.log('[資料庫] 偵測到舊版 greetings 結構，正在施展升級魔法...');
            const oldGreetings = all('SELECT type, message FROM greetings');
            run('DROP TABLE greetings');
            run('CREATE TABLE greetings ( id TEXT PRIMARY KEY, type TEXT, message TEXT, employee_id TEXT )');
            const insert = db.prepare('INSERT INTO greetings (id, type, message, employee_id) VALUES (?, ?, ?, ?)');
            let i = 0;
            for (const greeting of oldGreetings) {
                insert.run(`greeting_${Date.now()}_${i++}`, greeting.type, greeting.message, null);
            }
            console.log('[資料庫] greetings 升級成功！');
        }
        const automationTableInfo = db.prepare("PRAGMA table_info(automation_tasks)").all();
        const automationColumns = automationTableInfo.map(col => col.name);
        if (!automationColumns.includes('export_template')) {
            console.log('[資料庫精靈] 正在為 automation_tasks 補上 export_template 欄位...');
            run('ALTER TABLE automation_tasks ADD COLUMN export_template TEXT');
            console.log('[資料庫精靈] automation_tasks 已升級完成！');
        }
        if (!automationColumns.includes('export_directory')) {
            console.log('[鞈?摨怎移? 甇???automation_tasks 鋆? export_directory 甈?...');
            run('ALTER TABLE automation_tasks ADD COLUMN export_directory TEXT');
            console.log('[鞈?摨怎移? automation_tasks export_directory 撌脣?蝝???');
        }
        const punchTableInfo = db.prepare("PRAGMA table_info(punch_records)").all();
        const punchColumns = punchTableInfo.map(col => col.name);
        const punchColumnDefinitions = [
            ['ip_address', 'ip_address TEXT'],
            ['user_agent', 'user_agent TEXT'],
            ['device_id', 'device_id TEXT'],
            ['device_name', 'device_name TEXT'],
            ['gps_lat', 'gps_lat REAL'],
            ['gps_lng', 'gps_lng REAL'],
            ['gps_accuracy', 'gps_accuracy REAL'],
            ['gps_captured_at', 'gps_captured_at INTEGER'],
            ['gps_status', 'gps_status TEXT'],
            ['risk_flags', 'risk_flags TEXT']
        ];
        const missingPunchColumns = punchColumnDefinitions.filter(([columnName]) => !punchColumns.includes(columnName));
        if (missingPunchColumns.length) {
            console.log('[資料庫] 偵測到舊版 punch_records 結構，正在補上遠端打卡安全欄位...');
            for (const [, columnDefinition] of missingPunchColumns) {
                run(`ALTER TABLE punch_records ADD COLUMN ${columnDefinition}`);
            }
            console.log('[資料庫] punch_records 安全欄位升級成功！');
        }

        const leaveSegmentColumns = db.prepare('PRAGMA table_info(leave_request_segments)').all();
        if (!leaveSegmentColumns.some((column) => column.name === 'break_minutes')) {
            // NULL means an older request has no separately recorded rest time.
            run('ALTER TABLE leave_request_segments ADD COLUMN break_minutes INTEGER CHECK(break_minutes >= 0 AND break_minutes < 1440)');
        }
        const leaveRequestTableInfo = db.prepare("PRAGMA table_info(leave_requests)").all();
        const leaveRequestColumns = leaveRequestTableInfo.map(col => col.name);
        if (!leaveRequestColumns.includes('date_selection_mode')) {
            run("ALTER TABLE leave_requests ADD COLUMN date_selection_mode TEXT NOT NULL DEFAULT 'legacy_range'");
        }
        if (!leaveRequestColumns.includes('approval_mode')) {
            console.log('[資料庫] 偵測到舊版 leave_requests 結構，正在補上 approval_mode 欄位...');
            run('ALTER TABLE leave_requests ADD COLUMN approval_mode TEXT');
            console.log('[資料庫] leave_requests approval_mode 升級成功！');
        }
        const leavePaperColumnDefinitions = [
            ['applicant_id', 'applicant_id TEXT'],
            ['applicant_role', 'applicant_role TEXT'],
            ['proxy_reason', 'proxy_reason TEXT'],
            ['paper_no', 'paper_no TEXT'],
            ['paper_approved_by', 'paper_approved_by TEXT'],
            ['paper_comment', 'paper_comment TEXT'],
            ['corrected_from_request_id', 'corrected_from_request_id TEXT']
        ];
        const missingLeavePaperColumns = leavePaperColumnDefinitions.filter(([columnName]) => !leaveRequestColumns.includes(columnName));
        if (missingLeavePaperColumns.length) {
            console.log('[資料庫] 偵測到舊版 leave_requests 結構，正在補上紙本補登欄位...');
            for (const [, columnDefinition] of missingLeavePaperColumns) {
                run(`ALTER TABLE leave_requests ADD COLUMN ${columnDefinition}`);
            }
            console.log('[資料庫] leave_requests 紙本補登欄位升級成功！');
        }

        const overtimeRequestTableInfo = db.prepare("PRAGMA table_info(overtime_requests)").all();
        const overtimeRequestColumns = overtimeRequestTableInfo.map(col => col.name);
        if (!overtimeRequestColumns.includes('break_minutes')) {
            run('ALTER TABLE overtime_requests ADD COLUMN break_minutes INTEGER');
        }
        if (!overtimeRequestColumns.includes('break_source')) {
            run("ALTER TABLE overtime_requests ADD COLUMN break_source TEXT CHECK(break_source IN ('manual','automatic_lunch'))");
        }
        if (!overtimeRequestColumns.includes('approval_mode')) {
            console.log('[資料庫] 偵測到舊版 overtime_requests 結構，正在補上 approval_mode 欄位...');
            run('ALTER TABLE overtime_requests ADD COLUMN approval_mode TEXT');
            console.log('[資料庫] overtime_requests approval_mode 升級成功！');
        }
        const overtimePaperColumnDefinitions = [
            ['proxy_reason', 'proxy_reason TEXT'],
            ['paper_no', 'paper_no TEXT'],
            ['paper_approved_by', 'paper_approved_by TEXT'],
            ['paper_comment', 'paper_comment TEXT'],
            ['corrected_from_request_id', 'corrected_from_request_id TEXT']
        ];
        const missingOvertimePaperColumns = overtimePaperColumnDefinitions.filter(([columnName]) => !overtimeRequestColumns.includes(columnName));
        if (missingOvertimePaperColumns.length) {
            console.log('[資料庫] 偵測到舊版 overtime_requests 結構，正在補上紙本補登欄位...');
            for (const [, columnDefinition] of missingOvertimePaperColumns) {
                run(`ALTER TABLE overtime_requests ADD COLUMN ${columnDefinition}`);
            }
            console.log('[資料庫] overtime_requests 紙本補登欄位升級成功！');
        }

        const employeeDevicesTableInfo = db.prepare("PRAGMA table_info(employee_devices)").all();
        const employeeDeviceColumns = employeeDevicesTableInfo.map(col => col.name);
        const employeeDeviceDefinitions = [
            ['device_token_hash', 'device_token_hash TEXT'],
            ['platform', 'platform TEXT'],
            ['user_agent', 'user_agent TEXT'],
            ['created_at', 'created_at INTEGER'],
            ['last_seen_at', 'last_seen_at INTEGER'],
            ['last_ip', 'last_ip TEXT'],
            ['last_gps_lat', 'last_gps_lat REAL'],
            ['last_gps_lng', 'last_gps_lng REAL'],
            ['last_gps_accuracy', 'last_gps_accuracy REAL'],
            ['last_gps_at', 'last_gps_at INTEGER'],
            ['status', 'status TEXT']
        ];
        const missingEmployeeDeviceColumns = employeeDeviceDefinitions.filter(([columnName]) => !employeeDeviceColumns.includes(columnName));
        if (missingEmployeeDeviceColumns.length) {
            console.log('[資料庫] 偵測到舊版 employee_devices 結構，正在補上裝置綁定欄位...');
            for (const [, columnDefinition] of missingEmployeeDeviceColumns) {
                run(`ALTER TABLE employee_devices ADD COLUMN ${columnDefinition}`);
            }
            console.log('[資料庫] employee_devices 升級成功！');
        }
    })();
  } catch(e) {
    console.error('[資料庫] 升級魔法失敗:', e.message);
  }

  console.log('[資料庫] 所有寶庫隔間 (資料表) 檢查與建立完畢！');
  seedDepartmentsFromExistingData();
  seedDefaultLeaveTypes();
  supervisors = createSupervisorStore(db, (entry) => addAuditLog(entry));
  browserPunchPermissions = createBrowserPunchPermissionStore(db, (entry) => addAuditLog(entry));
  employeeBrowserSettings = createEmployeeBrowserSettingsStore(db, (entry) => addAuditLog(entry));
  requestHistory = createRequestHistoryStore(db, (entry) => addAuditLog(entry));
  reviewSupervisors = createReviewSupervisorStore(db, (entry) => addAuditLog(entry));
  reviewDepartments = createReviewDepartmentStore(db, (entry) => addAuditLog(entry));
  leaveEntitlements = createLeaveEntitlementStore(db, (entry) => addAuditLog(entry));
  annualLeave = createAnnualLeaveStore(db, (entry) => addAuditLog(entry));
  leaveEntitlements.setAnnualProvider(annualLeave);
  const calendarStore = createAttendanceCalendarStore(db, addAuditLog);
  attendanceCalendar = {
    ...calendarStore,
    save: (body, auditEntry) => db.transaction(() => {
      const result = calendarStore.save(body, auditEntry);
      conditionalOvertimeReview.refreshAll(auditEntry);
      return result;
    })()
  };
  reviewWorkflow = createReviewWorkflow(db);
  conditionalOvertimeReview = createConditionalOvertimeStore(db, {
    queryLeave: filters => queryLeaveRequests(filters), calendar: () => attendanceCalendar.state(), addAuditLog
  });
  approvedCorrections = createApprovedCorrectionStore(db, {
    getRecord: (kind, id) => kind === 'leave' ? getLeaveRequestById(id) : getOvertimeRequestById(id),
    normalizeLeave: (next, original) => assignLeaveSegmentIds({ ...next, ...normalizeLeaveDateSelection(next) }, original),
    replaceSegments: replaceLeaveSegments, entitlements: () => leaveEntitlements, annual: () => annualLeave, audit: addAuditLog,
    wasVoided: (kind, id) => Boolean(approvedRequestVoids?.summary(kind, id)),
    recheckConditional: (kind, row, original, auditEntry) => {
      if (kind === 'overtime') conditionalOvertimeReview.refreshRequest(row.id, auditEntry);
      else conditionalOvertimeReview.refreshAll(auditEntry, [original.employee_id, row.employee_id]);
    }
  });
  approvedRequestVoids = createApprovedRequestVoidStore(db, {
    getRecord: (kind, id) => kind === 'leave' ? getLeaveRequestById(id) : getOvertimeRequestById(id),
    corrections: () => approvedCorrections, conditional: () => conditionalOvertimeReview,
    entitlements: () => leaveEntitlements, annual: () => annualLeave, addAuditLog
  });
  approvedChanges = createApprovedChangeStore(db, {
    getRecord: (kind, id) => kind === 'leave' ? getLeaveRequestById(id) : getOvertimeRequestById(id),
    corrections: () => approvedCorrections, voids: () => approvedRequestVoids,
    supervisors: () => supervisors, reviewSupervisors: () => reviewSupervisors, addAuditLog
  });
  dashboardMetrics = createDashboardMetricStore(db, (entry) => addAuditLog(entry));
  salaryAdvances = createSalaryAdvanceStore(db, (entry) => addAuditLog(entry), { removedAt: reviewWorkflow.removedAt });
  deviceRecovery = createDeviceRecoveryStore(db, (entry) => addAuditLog(entry));
  notifications = require('./notifications').createNotificationStore(db, module.exports);
  annualLeave.automation?.tick?.();
}

function close() {
  if (!db) return;
  db.close();
  db = null;
  meals = null;
  supervisors = null;
  browserPunchPermissions = null;
  requestHistory = null;
  employeeBrowserSettings = null;
  reviewSupervisors = null;
  leaveEntitlements = null;
  annualLeave = null;
  approvedCorrections = null;
  approvedRequestVoids = null;
  approvedChanges = null;
  attendanceCalendar = null;
  conditionalOvertimeReview = null;
  reviewWorkflow = null;
  dashboardMetrics = null;
  salaryAdvances = null;
  deviceRecovery = null;
  notifications = null;
  currentDbFilePath = '';
}

function run(sql, ...params) { return db.prepare(sql).run(...params); }
function get(sql, ...params) { return db.prepare(sql).get(...params); }
function all(sql, ...params) { return db.prepare(sql).all(...params); }

function getDatabasePath() {
    return currentDbFilePath;
}

function ensureDatabaseOpen() {
    if (!db || !db.open) {
        throw new Error('資料庫尚未開啟，無法執行備份或還原。');
    }
}

async function backupDatabase(destinationFilePath) {
    ensureDatabaseOpen();
    const destinationText = String(destinationFilePath || '').trim();
    if (!destinationText) {
        throw new Error('請提供資料庫備份檔案路徑。');
    }
    const resolvedDestination = path.resolve(destinationText);
    fs.mkdirSync(path.dirname(resolvedDestination), { recursive: true });
    await db.backup(resolvedDestination);
    const credentialKeyPath = webCredentials.backupKeys(currentDbFilePath, resolvedDestination,
        validateBackupDatabaseFile(resolvedDestination).credentialKeyIds);
    const stat = fs.statSync(resolvedDestination);
    return {
        filePath: resolvedDestination,
        sizeBytes: stat.size,
        credentialKeyPath
    };
}

function validateBackupDatabaseFile(sourceFilePath) {
    const sourceText = String(sourceFilePath || '').trim();
    if (!sourceText) {
        throw new Error('請提供要還原的資料庫備份檔案。');
    }
    const resolvedSource = path.resolve(sourceText);
    if (!fs.existsSync(resolvedSource)) {
        throw new Error(`找不到要還原的資料庫備份檔：${resolvedSource}`);
    }
    if (!fs.statSync(resolvedSource).isFile()) {
        throw new Error('要還原的路徑不是資料庫備份檔案。');
    }

    const candidate = new Database(resolvedSource, { readonly: true, fileMustExist: true });
    let credentialKeyIds = [];
    try {
        const quickCheck = candidate.pragma('quick_check');
        const quickCheckValue = Array.isArray(quickCheck)
            ? String(Object.values(quickCheck[0] || {})[0] || '')
            : String(quickCheck || '');
        if (quickCheckValue.toLowerCase() !== 'ok') {
            throw new Error(`SQLite quick_check 未通過：${quickCheckValue || 'unknown'}`);
        }
        const employeesTable = candidate.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'employees'"
        ).get();
        const settingsTable = candidate.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settings'"
        ).get();
        if (!employeesTable || !settingsTable) {
            throw new Error('備份檔缺少必要資料表，已停止還原。');
        }
        if (candidate.prepare("SELECT name FROM sqlite_master WHERE name = 'web_credentials'").get()) {
            credentialKeyIds = [...new Set(candidate.prepare('SELECT credential_json FROM web_credentials').all()
                .map((row) => JSON.parse(row.credential_json).keyId))];
        }
    } finally {
        candidate.close();
    }
    return { filePath: resolvedSource, credentialKeyIds };
}

async function replaceDatabaseFromBackup(sourceFilePath, options = {}) {
    const { filePath: resolvedSource, credentialKeyIds } = validateBackupDatabaseFile(sourceFilePath);
    const targetPath = currentDbFilePath;
    if (!targetPath) {
        throw new Error('目前資料庫路徑不存在，無法執行還原。');
    }
    if (path.resolve(resolvedSource).toLowerCase() === path.resolve(targetPath).toLowerCase()) {
        throw new Error('還原來源不可直接指向目前正在使用的資料庫檔。');
    }

    webCredentials.prepareRestoreKeys(targetPath, resolvedSource, credentialKeyIds);
    const emergencyBackupPath = String(options.emergencyBackupPath || '').trim();
    const emergencyBackup = emergencyBackupPath
        ? await backupDatabase(emergencyBackupPath)
        : null;

    try {
        if (db?.open) {
            db.close();
        }
        db = null;
        fs.copyFileSync(resolvedSource, targetPath);
        for (const suffix of ['-wal', '-shm']) {
            const sidecarPath = `${targetPath}${suffix}`;
            if (fs.existsSync(sidecarPath)) {
                fs.unlinkSync(sidecarPath);
            }
        }
        init(targetPath);
        return {
            restoredPath: targetPath,
            sourcePath: resolvedSource,
            emergencyBackup
        };
    } catch (error) {
        if (emergencyBackup?.filePath && fs.existsSync(emergencyBackup.filePath)) {
            try {
                fs.copyFileSync(emergencyBackup.filePath, targetPath);
            } catch (rollbackError) {
                error.rollbackError = rollbackError.message;
            }
        }
        if (!db?.open) {
            init(targetPath);
        }
        throw error;
    }
}

const EMPLOYEE_TEXT_FIELDS = [
    'id', 'name', 'gender', 'nationality', 'department', 'job_title', 'card', 'password',
    'national_id', 'birth_date', 'hire_date', 'termination_date', 'notes',
    'bank_account', 'mobile_phone', 'emergency_contact', 'emergency_phone',
    'contact_address', 'registered_address', 'family_status'
];

function normalizeEmployeeForStorage(employee = {}) {
    const normalizedEmployee = {};
    for (const field of EMPLOYEE_TEXT_FIELDS) {
        normalizedEmployee[field] = String(employee[field] ?? '').trim();
    }
    return normalizedEmployee;
}

// ✨ 魔法修正：更新儲存員工資料的 SQL 語句
const saveEmployees = (employees) => {
    const insert = db.prepare(`
        INSERT OR REPLACE INTO employees (
            id, name, gender, nationality, department, job_title, card, password,
            national_id,
            birth_date, hire_date, termination_date, notes,
            bank_account, mobile_phone, emergency_contact, emergency_phone,
            contact_address, registered_address, family_status
        ) VALUES (
            @id, @name, @gender, @nationality, @department, @job_title, @card, @password,
            @national_id,
            @birth_date, @hire_date, @termination_date, @notes,
            @bank_account, @mobile_phone, @emergency_contact, @emergency_phone,
            @contact_address, @registered_address, @family_status
        )
    `);
    db.transaction(() => {
        annualLeave?.assertRoster(employees);
        const removedIds = all('SELECT id FROM employees').map((row) => row.id).filter((id) => !employees.some((e) => String(e.id ?? '').trim() === id));
        annualLeave?.removeEmployees(removedIds);
        leaveEntitlements?.removeEmployees(removedIds);
        reviewSupervisors?.removeEmployees(removedIds);
        const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
        reviewDepartments?.removeEmployees([...removedIds,
            ...all('SELECT id FROM employees WHERE termination_date <> ? AND termination_date <= ?', '', today).map(e => e.id),
            ...employees.filter(e => e.termination_date && e.termination_date <= today).map(e => String(e.id).trim())]);
        reviewWorkflow?.removeEmployees(removedIds);
        dashboardMetrics?.removeEmployees(removedIds);
        employeeBrowserSettings?.removeEmployees(removedIds);
        notifications?.removeEmployees(removedIds);
        recordRosterDepartureGuards(db, employees);
        run('DELETE FROM employees');
        for (const emp of employees) insert.run(normalizeEmployeeForStorage(emp));
        run('DELETE FROM web_credentials WHERE employee_id NOT IN (SELECT id FROM employees)');
        run('DELETE FROM supervisor_assignments WHERE employee_id NOT IN (SELECT id FROM employees) OR supervisor_id NOT IN (SELECT id FROM employees)');
        run('DELETE FROM employee_review_supervisors WHERE employee_id NOT IN (SELECT id FROM employees) OR supervisor_id <> \'\' AND supervisor_id NOT IN (SELECT id FROM employees)');
        run('DELETE FROM browser_punch_permissions WHERE employee_id NOT IN (SELECT id FROM employees)');
        run("DELETE FROM workspace_nav_order WHERE scope = 'personal' AND employee_id NOT IN (SELECT id FROM employees)");
        annualLeave?.automation?.tick?.();
    })();
};
const loadEmployees = () => all('SELECT * FROM employees ORDER BY id');
const deleteAllEmployees = () => db.transaction(() => {
    annualLeave?.removeEmployees(all('SELECT id FROM employees').map((row) => row.id));
    leaveEntitlements?.removeEmployees(all('SELECT id FROM employees').map((row) => row.id));
    reviewSupervisors?.removeEmployees(all('SELECT id FROM employees').map((row) => row.id));
    reviewDepartments?.removeEmployees(all('SELECT id FROM employees').map((row) => row.id));
    reviewWorkflow?.removeEmployees(all('SELECT id FROM employees').map((row) => row.id));
    dashboardMetrics?.removeEmployees(all('SELECT id FROM employees').map((row) => row.id));
    employeeBrowserSettings?.removeEmployees(all('SELECT id FROM employees').map((row) => row.id));
    notifications?.removeEmployees(all('SELECT id FROM employees').map((row) => row.id));
    run('DELETE FROM web_credentials');
    run('DELETE FROM supervisor_assignments');
    run('DELETE FROM employee_review_supervisors');
    run('DELETE FROM browser_punch_permissions');
    run("DELETE FROM workspace_nav_order WHERE scope = 'personal'");
    return run('DELETE FROM employees');
})();

function getWebCredential(employeeId) {
    const row = get('SELECT * FROM web_credentials WHERE employee_id = ?', employeeId);
    return row ? { ...row, credential: JSON.parse(row.credential_json) } : null;
}

function getWebCredentialKeyIds() {
    return [...new Set(all('SELECT credential_json FROM web_credentials').map((row) => JSON.parse(row.credential_json).keyId))];
}

function saveWebCredential(record, auditEntry) {
    db.transaction(() => {
        const previous = getWebCredential(record.employee_id);
        const privilegedAccessEnabled = record.privileged_access_enabled ?? previous?.privileged_access_enabled ?? false;
        run(`INSERT OR REPLACE INTO web_credentials
            (employee_id, credential_json, revision, must_change_password, privileged_access_enabled, updated_at, updated_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)`, record.employee_id, JSON.stringify(record.credential), record.revision,
            record.must_change_password ? 1 : 0, privilegedAccessEnabled ? 1 : 0, Date.now(), record.updated_by);
        addAuditLog(auditEntry);
    })();
}

function initializeWebCredential(record, auditEntry) {
    return db.transaction(() => {
        if (getWebCredential(record.employee_id)) return false;
        run(`INSERT INTO web_credentials
            (employee_id, credential_json, revision, must_change_password, privileged_access_enabled, updated_at, updated_by)
            VALUES (?, ?, ?, 0, 0, ?, ?)`, record.employee_id, JSON.stringify(record.credential), record.revision,
            Date.now(), record.updated_by);
        addAuditLog(auditEntry);
        return true;
    })();
}

function setWebCredentialPrivilegedAccess(employeeId, enabled, expectedRevision, revision, actorId, auditEntry) {
    return db.transaction(() => {
        const result = run(`UPDATE web_credentials SET privileged_access_enabled = ?, revision = ?, updated_at = ?, updated_by = ?
            WHERE employee_id = ? AND revision = ?`, enabled ? 1 : 0, revision, Date.now(), actorId, employeeId, expectedRevision);
        if (!result.changes) return false;
        addAuditLog(auditEntry);
        return true;
    })();
}

function normalizeDepartmentForStorage(department = {}, index = 0) {
    const now = Date.now();
    const name = String(department.name || department.department || '').trim();
    return {
        id: String(department.id || `dept_${now}_${index}_${Math.random().toString(16).slice(2, 8)}`).trim(),
        name,
        description: String(department.description || '').trim(),
        enabled: department.enabled === false || department.enabled === 0 || department.enabled === '0' || department.enabled === 'false' ? 0 : 1,
        display_order: Number(department.display_order ?? department.displayOrder ?? index * 10) || 0,
        created_at: Number(department.created_at ?? department.createdAt ?? now) || now,
        updated_at: Number(department.updated_at ?? department.updatedAt ?? now) || now
    };
}

function mapDepartmentRow(row) {
    return {
        ...row,
        enabled: row.enabled === 1,
        displayOrder: row.display_order,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

const loadDepartments = () => all('SELECT * FROM departments ORDER BY display_order, name').map(mapDepartmentRow);

function seedDepartmentsFromExistingData() {
    const departmentNames = new Set();
    all('SELECT DISTINCT department FROM employees')
        .map((row) => String(row.department || '').trim())
        .filter(Boolean)
        .forEach((name) => departmentNames.add(name));
    all('SELECT DISTINCT department FROM leave_approval_routes')
        .map((row) => String(row.department || '').trim())
        .filter((name) => name && !['*', '全部', '預設'].includes(name))
        .forEach((name) => departmentNames.add(name));

    if (!departmentNames.size) return;
    const existingNames = new Set(loadDepartments().map((department) => department.name));
    const insert = db.prepare(`
        INSERT INTO departments (id, name, description, enabled, display_order, created_at, updated_at)
        VALUES (@id, @name, @description, @enabled, @display_order, @created_at, @updated_at)
    `);
    const now = Date.now();
    db.transaction(() => {
        Array.from(departmentNames)
            .sort((left, right) => left.localeCompare(right, 'zh-Hant'))
            .forEach((name, index) => {
                if (existingNames.has(name)) return;
                insert.run({
                    id: `dept_seed_${now}_${index}`,
                    name,
                    description: '由既有人員或主管路徑資料自動建立。',
                    enabled: 1,
                    display_order: (existingNames.size + index + 1) * 10,
                    created_at: now,
                    updated_at: now
                });
            });
    })();
}

const saveDepartments = (departments = []) => {
    const previousDepartments = loadDepartments();
    const previousById = new Map(previousDepartments.map((department) => [department.id, department]));
    const normalizedDepartments = [];
    const seenNames = new Set();
    departments.forEach((department, index) => {
        const normalized = normalizeDepartmentForStorage(department, index);
        if (!normalized.name) return;
        const key = normalized.name.toLowerCase();
        if (seenNames.has(key)) return;
        seenNames.add(key);
        const previous = previousById.get(normalized.id);
        normalizedDepartments.push({
            ...normalized,
            created_at: previous?.created_at || normalized.created_at,
            updated_at: Date.now()
        });
    });

    const nextIds = new Set(normalizedDepartments.map((department) => department.id));
    const nextById = new Map(normalizedDepartments.map((department) => [department.id, department]));
    const employeeDepartments = new Set(loadEmployees().map((employee) => String(employee.department || '').trim()).filter(Boolean));
    const routeDepartments = new Set(loadLeaveApprovalRoutes()
        .map((route) => String(route.department || '').trim())
        .filter((name) => name && !['*', '全部', '預設'].includes(name)));
    const usedDepartments = new Set([...employeeDepartments, ...routeDepartments]);

    previousDepartments.forEach((previous) => {
        const next = nextById.get(previous.id);
        const isUsed = usedDepartments.has(previous.name);
        if (!next && isUsed) {
            throw new Error(`部門「${previous.name}」仍被員工或主管審核路徑使用，不能刪除。`);
        }
        if (next && next.enabled !== 1 && isUsed) {
            throw new Error(`部門「${previous.name}」仍被員工或主管審核路徑使用，不能停用。`);
        }
    });

    const insert = db.prepare(`
        INSERT OR REPLACE INTO departments (
            id, name, description, enabled, display_order, created_at, updated_at
        ) VALUES (
            @id, @name, @description, @enabled, @display_order, @created_at, @updated_at
        )
    `);
    db.transaction(() => {
        previousDepartments.forEach((previous) => {
            const next = nextById.get(previous.id);
            if (next && previous.name !== next.name) {
                run('UPDATE employees SET department = ? WHERE department = ?', next.name, previous.name);
                run('UPDATE leave_approval_routes SET department = ? WHERE department = ?', next.name, previous.name);
            }
        });
        run('DELETE FROM departments');
        normalizedDepartments.forEach((department) => insert.run(department));
    })();
};

function safeParseJsonValue(value) {
    if (value == null || value === '') return null;
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

const DEFAULT_LEAVE_TYPES = [
    { id: 'personal', name: '事假', description: '一般私人事務請假。', unit: 'hour', requires_attachment: false, deducts_balance: false, paid: false, enabled: true, display_order: 10 },
    { id: 'annual', name: '特休', description: '年度特別休假，第一版先以人工額度控管為主。', unit: 'hour', requires_attachment: false, deducts_balance: true, paid: true, enabled: true, display_order: 20 },
    { id: 'sick', name: '病假', description: '因疾病或健康因素請假，可依公司規則要求附件。', unit: 'hour', requires_attachment: false, deducts_balance: false, paid: false, enabled: true, display_order: 30 },
    { id: 'marriage', name: '婚假', description: '婚假，可依公司與法規規則調整。', unit: 'day', requires_attachment: false, deducts_balance: false, paid: true, enabled: true, display_order: 40 },
    { id: 'bereavement', name: '喪假', description: '喪假，可依親等與公司規則調整。', unit: 'day', requires_attachment: false, deducts_balance: false, paid: true, enabled: true, display_order: 50 },
    { id: 'official', name: '公假', description: '公務或法定公假。', unit: 'hour', requires_attachment: false, deducts_balance: false, paid: true, enabled: true, display_order: 60 },
    { id: 'other', name: '其他', description: '保留給臨時或公司自訂假別。', unit: 'hour', requires_attachment: false, deducts_balance: false, paid: false, enabled: true, display_order: 99 }
];

function normalizeBooleanForDb(value) {
    return value === true || value === 1 || value === '1' || value === 'true' ? 1 : 0;
}

function normalizeLeaveTypeForStorage(type = {}, previous = {}) {
    const id = String(type.id || type.name || `leave_${Date.now()}`).trim();
    const pay = normalizeLeavePay(type, previous);
    return {
        id,
        name: String(type.name || id).trim(),
        description: String(type.description || '').trim(),
        unit: String(type.unit || 'hour').trim(),
        requires_attachment: normalizeBooleanForDb(type.requires_attachment ?? type.requiresAttachment),
        deducts_balance: normalizeBooleanForDb(type.deducts_balance ?? type.deductsBalance),
        pay_mode: pay.pay_mode,
        paid: normalizeBooleanForDb(pay.paid),
        enabled: type.enabled === false || type.enabled === 0 || type.enabled === '0' || type.enabled === 'false' ? 0 : 1,
        display_order: Number(type.display_order ?? type.displayOrder ?? 0) || 0
    };
}

function mapLeaveTypeRow(row) {
    return {
        ...row,
        requires_attachment: row.requires_attachment === 1,
        requiresAttachment: row.requires_attachment === 1,
        deducts_balance: row.deducts_balance === 1,
        deductsBalance: row.deducts_balance === 1,
        ...normalizeLeavePay(row),
        enabled: row.enabled === 1
    };
}

function seedDefaultLeaveTypes() {
    const row = get('SELECT COUNT(*) AS total FROM leave_types');
    if (Number(row?.total || 0) > 0) return;
    const insert = db.prepare(`
        INSERT INTO leave_types (
            id, name, description, unit, requires_attachment,
            deducts_balance, paid, pay_mode, enabled, display_order
        ) VALUES (
            @id, @name, @description, @unit, @requires_attachment,
            @deducts_balance, @paid, @pay_mode, @enabled, @display_order
        )
    `);
    db.transaction(() => {
        for (const type of DEFAULT_LEAVE_TYPES) {
            insert.run(normalizeLeaveTypeForStorage(type));
        }
    })();
}

const loadLeaveTypes = () => all('SELECT * FROM leave_types ORDER BY display_order, name').map(mapLeaveTypeRow);

const saveLeaveTypes = (types = []) => {
    const insert = db.prepare(`
        INSERT OR REPLACE INTO leave_types (
            id, name, description, unit, requires_attachment,
            deducts_balance, paid, pay_mode, enabled, display_order
        ) VALUES (
            @id, @name, @description, @unit, @requires_attachment,
            @deducts_balance, @paid, @pay_mode, @enabled, @display_order
        )
    `);
    db.transaction(() => {
        const previousTypes = new Map(loadLeaveTypes().map((type) => [type.id, type]));
        run('DELETE FROM leave_types');
        for (const type of types) {
            const normalized = normalizeLeaveTypeForStorage(type, previousTypes.get(type.id));
            if (normalized.id && normalized.name) insert.run(normalized);
        }
    })();
};

function normalizeLeaveApprovalRouteForStorage(route = {}) {
    return {
        id: Number(route.id) || null,
        department: String(route.department || '').trim(),
        supervisor_id: String(route.supervisor_id ?? route.supervisorId ?? '').trim(),
        enabled: route.enabled === false || route.enabled === 0 || route.enabled === '0' || route.enabled === 'false' ? 0 : 1
    };
}

function mapLeaveApprovalRouteRow(row) {
    return {
        ...row,
        supervisorId: row.supervisor_id,
        enabled: row.enabled === 1
    };
}

const loadLeaveApprovalRoutes = () => all('SELECT * FROM leave_approval_routes ORDER BY department').map(mapLeaveApprovalRouteRow);

const saveLeaveApprovalRoutes = (routes = []) => {
    const insert = db.prepare(`
        INSERT OR REPLACE INTO leave_approval_routes (id, department, supervisor_id, enabled)
        VALUES (@id, @department, @supervisor_id, @enabled)
    `);
    db.transaction(() => {
        run('DELETE FROM leave_approval_routes');
        for (const route of routes) {
            const normalized = normalizeLeaveApprovalRouteForStorage(route);
            if (normalized.department && normalized.supervisor_id) insert.run(normalized);
        }
        reviewSupervisors?.importLegacy(loadLeaveApprovalRoutes());
    })();
};

function mapLeaveRequestRow(row) {
    return {
        ...row,
        requestDepartmentId: row.request_department_id || '',
        requestDepartmentName: row.request_department_name || '',
        duration_hours: Number(row.duration_hours || 0),
        date_selection_mode: row.date_selection_mode || LEGACY_RANGE,
        daily_hours: [EXPLICIT_DATES, EXPLICIT_SEGMENTS].includes(row.date_selection_mode) ? leaveEntitlements.charges(row.id) : [],
        ...(row.date_selection_mode === EXPLICIT_SEGMENTS ? { leave_segments: all(
            'SELECT id, date, start_at AS startAt, end_at AS endAt, units, break_minutes FROM leave_request_segments WHERE request_id = ? ORDER BY start_at, end_at, id', row.id
        ).map(({ units, break_minutes, ...segment }) => ({ ...segment, hours: units / 100, ...(break_minutes == null ? {} : { breakMinutes: break_minutes }) })) } : {})
    };
}

function assignLeaveSegmentIds(request, original = null, creating = false) {
    if (request.date_selection_mode !== EXPLICIT_SEGMENTS) return request;
    const existingIds = new Set((original?.leave_segments || []).map((segment) => segment.id));
    return { ...request, leave_segments: request.leave_segments.map((segment) => {
        if (!creating && segment.id && !existingIds.has(segment.id)) {
            throw Object.assign(new Error('請假時段已變更或識別碼不屬於此單，請重新整理。'), { statusCode: 409 });
        }
        const previous = original?.leave_segments?.find((row) => row.id === segment.id);
        // Cached clients may omit this newer optional field even on a note-only
        // correction. Keep known rest only when that exact period is unchanged.
        const preservedRest = !Object.hasOwn(segment, 'breakMinutes') && previous?.breakMinutes != null &&
            previous.startAt === segment.startAt && previous.endAt === segment.endAt && previous.hours === segment.hours
            ? { breakMinutes: previous.breakMinutes } : {};
        return { ...segment, ...preservedRest, id: creating || !segment.id ? `segment_${randomUUID()}` : segment.id };
    }) };
}

function replaceLeaveSegments(request) {
    run('DELETE FROM leave_request_segments WHERE request_id = ?', request.id);
    if (request.date_selection_mode !== EXPLICIT_SEGMENTS) return;
    const insert = db.prepare('INSERT INTO leave_request_segments (request_id, id, date, start_at, end_at, units, break_minutes) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const segment of request.leave_segments) insert.run(request.id, segment.id, segment.date, segment.startAt, segment.endAt, Math.round(segment.hours * 100), segment.breakMinutes ?? null);
}

const createLeaveRequest = (request) => {
    const departmentSnapshot = reviewDepartments.resolve(request.requestDepartmentId ?? request.request_department_id);
    request = { ...request, request_department_id: departmentSnapshot.requestDepartmentId, request_department_name: departmentSnapshot.requestDepartmentName };
    request = assignLeaveSegmentIds({ ...request, ...normalizeLeaveDateSelection(request) }, null, true);
    const charges = Object.hasOwn(request, 'explicit_duration_hours') || request.daily_hours ?
        leaveEntitlements.allocation(request, request.daily_hours, request.explicit_duration_hours ?? request.duration_hours) : [];
    const insertRequest = db.prepare(`
        INSERT INTO leave_requests (
            id, employee_id, applicant_id, applicant_role, proxy_reason, leave_type_id, start_at, end_at, duration_hours, date_selection_mode,
            reason, status, supervisor_id, supervisor_decision, supervisor_comment,
            supervisor_decided_at, admin_decision_by, admin_comment, admin_decided_at,
            approval_mode, paper_no, paper_approved_by, paper_comment,
            corrected_from_request_id, created_at, updated_at, request_department_id, request_department_name
        ) VALUES (
            @id, @employee_id, @applicant_id, @applicant_role, @proxy_reason, @leave_type_id, @start_at, @end_at, @duration_hours, @date_selection_mode,
            @reason, @status, @supervisor_id, @supervisor_decision, @supervisor_comment,
            @supervisor_decided_at, @admin_decision_by, @admin_comment, @admin_decided_at,
            @approval_mode, @paper_no, @paper_approved_by, @paper_comment,
            @corrected_from_request_id, @created_at, @updated_at, @request_department_id, @request_department_name
        )
    `);
    const insertStep = db.prepare(`
        INSERT INTO leave_approval_steps (
            request_id, step_order, reviewer_role, reviewer_id, status, comment,
            decided_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const isApproved = request.status === 'approved';
    const supervisorApproved = isApproved || (request.status === 'pending_admin' && request.supervisor_decision === 'approved');
    const requestForDb = {
        ...request,
        applicant_id: request.applicant_id || request.employee_id,
        applicant_role: request.applicant_role || 'self',
        proxy_reason: request.proxy_reason || null,
        supervisor_decision: request.supervisor_decision || null,
        supervisor_comment: request.supervisor_comment || null,
        supervisor_decided_at: request.supervisor_decided_at || null,
        admin_decision_by: request.admin_decision_by || null,
        admin_comment: request.admin_comment || null,
        admin_decided_at: request.admin_decided_at || null,
        approval_mode: request.approval_mode || 'employee_request',
        paper_no: request.paper_no ?? null,
        paper_approved_by: request.paper_approved_by ?? null,
        paper_comment: request.paper_comment ?? null,
        corrected_from_request_id: request.corrected_from_request_id ?? null
    };
    return db.transaction(() => {
        insertRequest.run(requestForDb);
        replaceLeaveSegments(request);
        if (request.status === 'pending_supervisor') reviewWorkflow.snapshot('leave', request, request.review_policy);
        leaveEntitlements.replaceCharges(request.id, charges);
        insertStep.run(
            request.id,
            1,
            'supervisor',
            request.supervisor_id || null,
            supervisorApproved ? 'approved' : 'pending',
            supervisorApproved ? (request.supervisor_comment || '紙本核准補登') : null,
            supervisorApproved ? (request.supervisor_decided_at || request.created_at) : null,
            request.created_at
        );
        insertStep.run(
            request.id,
            2,
            'admin',
            request.admin_decision_by || null,
            isApproved ? 'approved' : supervisorApproved ? 'pending' : 'waiting',
            isApproved ? (request.admin_comment || '管理者紙本核准補登') : null,
            isApproved ? (request.admin_decided_at || request.created_at) : null,
            request.created_at
        );
        return getLeaveRequestById(request.id);
    })();
};

const getLeaveRequestById = (requestId) => {
    const row = get('SELECT * FROM leave_requests WHERE id = ?', requestId);
    return row ? mapLeaveRequestRow(row) : null;
};

// ★ [1] 請假管理查詢共用條件：讓畫面分頁、總筆數與既有查詢使用完全相同的篩選規則。
const buildLeaveRequestWhere = (filters = {}) => {
    const clauses = filters.currentEmployeeOnly ? [reviewWorkflow.currentSubject('leave_requests')] : [];
    const params = [];
    if (filters.employeeId) {
        clauses.push('employee_id = ?');
        params.push(String(filters.employeeId));
    }
    if (Array.isArray(filters.employeeIds)) {
        const employeeIds = [...new Set(filters.employeeIds.map((value) => String(value || '').trim()).filter(Boolean))];
        if (employeeIds.length) {
            clauses.push(`employee_id IN (${employeeIds.map(() => '?').join(',')})`);
            params.push(...employeeIds);
        } else {
            clauses.push('1 = 0');
        }
    }
    if (filters.leaveTypeId) {
        clauses.push('leave_type_id = ?');
        params.push(String(filters.leaveTypeId));
    }
    if (filters.supervisorId) {
        const review = reviewWorkflow.filter('leave', String(filters.supervisorId));
        clauses.push(review.sql);
        params.push(...review.params);
    }
    if (filters.status) {
        if (Array.isArray(filters.status)) {
            const values = filters.status.map((value) => String(value || '').trim()).filter(Boolean);
            if (values.length) {
                clauses.push(`status IN (${values.map(() => '?').join(',')})`);
                params.push(...values);
            }
        } else {
            clauses.push('status = ?');
            params.push(String(filters.status));
        }
    }
    if (filters.overlapStartAt !== undefined && filters.overlapEndAt !== undefined) {
        clauses.push('start_at <= ? AND end_at > ?');
        params.push(Number(filters.overlapEndAt) || 0, Number(filters.overlapStartAt) || 0);
        clauses.push(`(date_selection_mode <> 'explicit_segments' OR EXISTS (
            SELECT 1 FROM leave_request_segments s WHERE s.request_id = leave_requests.id
            AND s.start_at <= ? AND s.end_at > ?))`);
        params.push(Number(filters.overlapEndAt) || 0, Number(filters.overlapStartAt) || 0);
        // Coarse request bounds keep the existing index useful. The correlated
        // date filter runs before LIMIT/OFFSET and is shared by count queries.
        clauses.push(`(date_selection_mode <> 'explicit_dates' OR EXISTS (
            SELECT 1 FROM leave_entitlement_charges c WHERE c.request_id = leave_requests.id AND c.units > 0
            AND MAX(leave_requests.start_at, CAST(strftime('%s', c.date || ' 00:00:00') AS INTEGER) * 1000 - 28800000) <= ?
            AND MIN(leave_requests.end_at, CAST(strftime('%s', c.date || ' 00:00:00') AS INTEGER) * 1000 + 57600000) > ?))`);
        params.push(Number(filters.overlapEndAt) || 0, Number(filters.overlapStartAt) || 0);
    }
    if (filters.endAfterAt !== undefined) {
        clauses.push('end_at > ?');
        params.push(Number(filters.endAfterAt));
        clauses.push(`(date_selection_mode <> 'explicit_segments' OR EXISTS (
            SELECT 1 FROM leave_request_segments s WHERE s.request_id = leave_requests.id AND s.end_at > ?))`);
        params.push(Number(filters.endAfterAt));
        clauses.push(`(date_selection_mode <> 'explicit_dates' OR EXISTS (
            SELECT 1 FROM leave_entitlement_charges c WHERE c.request_id = leave_requests.id AND c.units > 0
            AND MIN(leave_requests.end_at, CAST(strftime('%s', c.date || ' 00:00:00') AS INTEGER) * 1000 + 57600000) > ?))`);
        params.push(Number(filters.endAfterAt));
    }
    if (Number.isFinite(Number(filters.snapshotCreatedAt)) && filters.snapshotId) {
        // ★ [3] 固定在首次查詢的最新資料上界，讓 OFFSET 翻頁不受後續新申請插入影響。
        clauses.push('(created_at < ? OR (created_at = ? AND id <= ?))');
        params.push(
            Number(filters.snapshotCreatedAt),
            Number(filters.snapshotCreatedAt),
            String(filters.snapshotId)
        );
    }
    return {
        whereSql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
        params
    };
};

const queryLeaveRequests = (filters = {}) => {
    const { whereSql, params } = buildLeaveRequestWhere(filters);
    const shouldLimit = filters.limit !== null && filters.limit !== false && filters.limit !== 'all';
    const maxLimit = Math.max(1, Number(filters.maxLimit) || 500);
    const limit = shouldLimit ? Math.max(1, Math.min(Number(filters.limit) || 100, maxLimit)) : null;
    const offset = shouldLimit ? Math.max(0, Number(filters.offset) || 0) : 0;
    const limitSql = shouldLimit ? ' LIMIT ? OFFSET ?' : '';
    const queryParams = shouldLimit ? [...params, limit, offset] : params;
    return all(`SELECT * FROM leave_requests ${whereSql} ORDER BY created_at DESC, id DESC${limitSql}`, ...queryParams).map(mapLeaveRequestRow);
};

const countLeaveRequests = (filters = {}) => {
    const { whereSql, params } = buildLeaveRequestWhere(filters);
    const row = get(`SELECT COUNT(*) AS total FROM leave_requests ${whereSql}`, ...params);
    return Number(row?.total || 0);
};
// ★ [1] 結束。

const hasOverlappingLeaveRequest = (employeeId, startAt, endAt, excludeId = '', selection = {}) => {
    const candidate = { ...selection, start_at: Number(startAt), end_at: Number(endAt) };
    const segments = getLeaveDateSegments(candidate);
    if (!segments.length) return false;
    const rows = all(
        `SELECT * FROM leave_requests
         WHERE employee_id = ?
           AND status IN ('pending_supervisor', 'pending_admin', 'approved')
           AND start_at < ?
           AND end_at > ?`,
        employeeId,
        segments[segments.length - 1].endAt,
        segments[0].startAt
    );
    return rows.some((row) => {
        if (row.id === excludeId) return false;
        const existing = getLeaveDateSegments(mapLeaveRequestRow(row));
        let index = 0;
        // Both lists are chronological. Read each saved allocation once even
        // for a long selection whose first matching date is near its end.
        for (const segment of segments) {
            while (index < existing.length && existing[index].endAt <= segment.startAt) index++;
            if (index < existing.length && existing[index].startAt < segment.endAt) return true;
        }
        return false;
    });
};

const updateLeaveRequestSupervisorDecision = ({ requestId, decision, comment, decidedAt, reviewerId }) => {
    db.transaction(() => {
        if (reviewerId) decision = reviewWorkflow.vote('leave', getLeaveRequestById(requestId), reviewerId, decision, comment, decidedAt);
        else if (reviewWorkflow.state('leave', requestId)) throw new Error('多主管案件必須記錄實際審核人。');
        const nextStatus = decision === 'approved' ? 'pending_admin' : decision === 'pending' ? 'pending_supervisor' : 'rejected';
        run(
            `UPDATE leave_requests
             SET status = ?, supervisor_decision = ?, supervisor_comment = ?,
                 supervisor_decided_at = ?, updated_at = ?
             WHERE id = ?`,
            nextStatus,
            decision === 'pending' ? null : decision,
            comment || '',
            decision === 'pending' ? null : decidedAt,
            decidedAt,
            requestId
        );
        run(
            `UPDATE leave_approval_steps
             SET status = ?, comment = ?, decided_at = ?, reviewer_id = COALESCE(?, reviewer_id)
             WHERE request_id = ? AND reviewer_role = 'supervisor'`,
            decision,
            comment || '',
            decision === 'pending' ? null : decidedAt,
            decision === 'pending' ? null : reviewerId || null,
            requestId
        );
        run(
            `UPDATE leave_approval_steps
             SET status = ?
             WHERE request_id = ? AND reviewer_role = 'admin'`,
            decision === 'approved' ? 'pending' : decision === 'pending' ? 'waiting' : 'cancelled',
            requestId
        );
    })();
};

const updateLeaveRequestAdminDecision = ({ requestId, decision, adminId, comment, decidedAt }) => {
    const nextStatus = decision === 'approved' ? 'approved' : 'rejected';
    db.transaction(() => {
        run(
            `UPDATE leave_requests
             SET status = ?, admin_decision_by = ?, admin_comment = ?,
                 admin_decided_at = ?, updated_at = ?
             WHERE id = ?`,
            nextStatus,
            adminId || '',
            comment || '',
            decidedAt,
            decidedAt,
            requestId
        );
        run(
            `UPDATE leave_approval_steps
             SET reviewer_id = ?, status = ?, comment = ?, decided_at = ?
             WHERE request_id = ? AND reviewer_role = 'admin'`,
            adminId || '',
            decision,
            comment || '',
            decidedAt,
            requestId
        );
    })();
};

const withdrawLeaveRequest = ({ requestId, withdrawnAt }) => run(
    `UPDATE leave_requests
     SET status = 'withdrawn', withdrawn_at = ?, updated_at = ?
     WHERE id = ?`,
    withdrawnAt,
    withdrawnAt,
    requestId
);

const cancelPaperLeaveRequestRow = ({ requestId, cancelledAt }) => run(
    `UPDATE leave_requests
     SET status = 'cancelled', cancelled_at = ?, updated_at = ?
     WHERE id = ?
       AND approval_mode = 'admin_paper_approved'
       AND status = 'approved'`,
    cancelledAt,
    cancelledAt,
    requestId
);

const cancelPaperLeaveRequest = ({ requestId, cancelledAt, auditLog = null }) => db.transaction(() => {
    const result = cancelPaperLeaveRequestRow({ requestId, cancelledAt });
    if (result.changes === 1 && auditLog) addAuditLog(auditLog);
    return result;
})();

const updatePaperLeaveRequest = ({ requestId, updates, auditLog }) => db.transaction(() => {
    if (!auditLog) {
        throw new Error('修正紙本請假補登時必須同時寫入稽核紀錄。');
    }
    const original = getLeaveRequestById(requestId);
    if (original?.date_selection_mode === EXPLICIT_DATES && updates.date_selection_mode != null && ![EXPLICIT_DATES, EXPLICIT_SEGMENTS].includes(updates.date_selection_mode)) {
        throw Object.assign(new Error('逐日請假單不可改回連續區間；請保留逐日選擇並核對日期。'), { statusCode: 400 });
    }
    if (original?.date_selection_mode === EXPLICIT_SEGMENTS && updates.date_selection_mode != null && updates.date_selection_mode !== EXPLICIT_SEGMENTS) {
        throw Object.assign(new Error('多時段請假單不可改回其他日期模式；請保留各段實際起訖時間。'), { statusCode: 400 });
    }
    const nextMode = updates.date_selection_mode ?? original?.date_selection_mode ?? LEGACY_RANGE;
    if ([EXPLICIT_DATES, EXPLICIT_SEGMENTS].includes(nextMode)) {
        updates = { ...updates, ...normalizeLeaveDateSelection({ ...original, ...updates, date_selection_mode: nextMode,
            daily_hours: updates.daily_hours ?? original?.daily_hours,
            leave_segments: updates.leave_segments ?? updates.leaveSegments ?? original?.leave_segments }) };
        updates = assignLeaveSegmentIds(updates, original);
    } else {
        updates = { ...updates, date_selection_mode: normalizeLeaveDateSelection({ ...updates, date_selection_mode: nextMode }).date_selection_mode };
    }
    const changed = !original || ['employee_id', 'leave_type_id', 'start_at', 'end_at', 'duration_hours'].some((key) => updates[key] !== original[key]);
    const hasDailyHours = Array.isArray(updates.daily_hours) ? updates.daily_hours.length > 0 : typeof updates.daily_hours === 'string' ? Boolean(updates.daily_hours.trim()) : updates.daily_hours != null;
    const charges = changed || hasDailyHours ? leaveEntitlements.allocation({ ...original, ...updates }, updates.daily_hours, updates.explicit_duration_hours ?? updates.duration_hours) : null;
    const result = run(
        `UPDATE leave_requests
         SET employee_id = ?, leave_type_id = ?, start_at = ?, end_at = ?, duration_hours = ?, date_selection_mode = ?,
             reason = ?, supervisor_id = ?, supervisor_decision = ?, supervisor_comment = ?,
             supervisor_decided_at = ?, admin_decision_by = ?, admin_comment = ?,
             admin_decided_at = ?, paper_no = ?, paper_approved_by = ?, paper_comment = ?,
             updated_at = ?
         WHERE id = ?
           AND approval_mode = 'admin_paper_approved'
           AND status = 'approved'`,
        updates.employee_id,
        updates.leave_type_id,
        updates.start_at,
        updates.end_at,
        updates.duration_hours,
        updates.date_selection_mode,
        updates.reason || '',
        updates.supervisor_id || '',
        updates.supervisor_decision || 'approved',
        updates.supervisor_comment || '',
        updates.supervisor_decided_at || null,
        updates.admin_decision_by || '',
        updates.admin_comment || '',
        updates.admin_decided_at || null,
        updates.paper_no ?? null,
        updates.paper_approved_by ?? null,
        updates.paper_comment ?? null,
        updates.updated_at,
        requestId
    );
    if (result.changes !== 1) {
        const error = new Error('紙本請假補登狀態已變更，無法完成修正。');
        error.code = 'PAPER_REQUEST_STATE_CHANGED';
        throw error;
    }
    run(
        `UPDATE leave_approval_steps
         SET reviewer_id = ?, status = 'approved', comment = ?, decided_at = ?
         WHERE request_id = ? AND reviewer_role = 'supervisor'`,
        updates.supervisor_id || null,
        updates.supervisor_comment || '',
        updates.supervisor_decided_at || null,
        requestId
    );
    run(
        `UPDATE leave_approval_steps
         SET reviewer_id = ?, status = 'approved', comment = ?, decided_at = ?
         WHERE request_id = ? AND reviewer_role = 'admin'`,
        updates.admin_decision_by || null,
        updates.admin_comment || '',
        updates.admin_decided_at || null,
        requestId
    );
    if (charges) leaveEntitlements.replaceCharges(requestId, charges);
    replaceLeaveSegments({ ...updates, id: requestId });
    const saved = getLeaveRequestById(requestId);
    addAuditLog(nextMode === EXPLICIT_SEGMENTS ? { ...auditLog, after_data: { ...auditLog.after_data, ...saved } } : auditLog);
    return saved;
})();

function mapOvertimeRequestRow(row) {
    return {
        ...row,
        requestDepartmentId: row.request_department_id || '',
        requestDepartmentName: row.request_department_name || '',
        duration_hours: Number(row.duration_hours || 0),
        break_minutes: row.break_minutes == null ? null : Number(row.break_minutes),
        additionalReview: conditionalOvertimeReview?.detail(row.id) ?? null
    };
}

const createOvertimeRequest = (request) => {
    const departmentSnapshot = reviewDepartments.resolve(request.requestDepartmentId ?? request.request_department_id);
    request = { ...request, request_department_id: departmentSnapshot.requestDepartmentId, request_department_name: departmentSnapshot.requestDepartmentName };
    const breakSource = resolveOvertimeBreakSource(request.start_at, request.end_at, request.break_minutes, request.break_source);
    if (request.break_minutes != null) {
        const calculated = calculateOvertimePeriod(request.start_at, request.end_at, { breakMinutes: request.break_minutes });
        if (Number(request.duration_hours) !== calculated.duration_hours) throw Object.assign(new Error('加班淨時數與起訖扣除休息後的計算不一致。'), { status: 400, statusCode: 400 });
    }
    const insertRequest = db.prepare(`
        INSERT INTO overtime_requests (
            id, employee_id, applicant_id, applicant_role, proxy_reason, start_at, end_at,
            duration_hours, break_minutes, break_source, reason, status, supervisor_id, supervisor_decision,
            supervisor_comment, supervisor_decided_at, approval_mode, paper_no,
            paper_approved_by, paper_comment, corrected_from_request_id, created_at,
            updated_at, request_department_id, request_department_name
        ) VALUES (
            @id, @employee_id, @applicant_id, @applicant_role, @proxy_reason, @start_at, @end_at,
            @duration_hours, @break_minutes, @break_source, @reason, @status, @supervisor_id, @supervisor_decision,
            @supervisor_comment, @supervisor_decided_at, @approval_mode, @paper_no,
            @paper_approved_by, @paper_comment, @corrected_from_request_id, @created_at,
            @updated_at, @request_department_id, @request_department_name
        )
    `);
    const insertStep = db.prepare(`
        INSERT INTO overtime_approval_steps (
            request_id, step_order, reviewer_role, reviewer_id, status, comment,
            decided_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const isAutoApproved = request.status === 'approved';
    db.transaction(() => {
        const needsPreviewCheck = conditionalOvertimeReview.state().enabled || request.conditional_review_fingerprint !== undefined;
        const preview = needsPreviewCheck ? conditionalOvertimeReview.checkSubmission(request) : null;
        insertRequest.run({
            ...request,
            break_minutes: request.break_minutes ?? null,
            break_source: breakSource,
            proxy_reason: request.proxy_reason || null,
            supervisor_decision: request.supervisor_decision || null,
            supervisor_comment: request.supervisor_comment || null,
            supervisor_decided_at: request.supervisor_decided_at || null,
            approval_mode: request.approval_mode || 'self_request',
            paper_no: request.paper_no ?? null,
            paper_approved_by: request.paper_approved_by ?? null,
            paper_comment: request.paper_comment ?? null,
            corrected_from_request_id: request.corrected_from_request_id ?? null
        });
        insertStep.run(
            request.id,
            1,
            'supervisor',
            request.supervisor_id || null,
            isAutoApproved ? 'approved' : 'pending',
            isAutoApproved ? (request.supervisor_comment || '主管代申請自動核准') : null,
            isAutoApproved ? (request.supervisor_decided_at || request.created_at) : null,
            request.created_at
        );
        if (request.status === 'pending_supervisor') reviewWorkflow.snapshot('overtime', request, request.review_policy);
        if (preview?.required) conditionalOvertimeReview.refreshRequest(request.id, undefined, { preview, newApproval: true, actorId: request.applicant_id });
    })();
};

const getOvertimeRequestById = (requestId) => {
    const row = get('SELECT * FROM overtime_requests WHERE id = ?', requestId);
    return row ? mapOvertimeRequestRow(row) : null;
};

// ★ [2] 加班管理查詢共用條件：支援部門員工集合、正確總筆數與資料庫端分頁。
const buildOvertimeRequestWhere = (filters = {}) => {
    const clauses = filters.currentEmployeeOnly ? [reviewWorkflow.currentSubject('overtime_requests')] : [];
    const params = [];
    if (filters.employeeId) {
        clauses.push('employee_id = ?');
        params.push(String(filters.employeeId));
    }
    if (Array.isArray(filters.employeeIds)) {
        const employeeIds = [...new Set(filters.employeeIds.map((value) => String(value || '').trim()).filter(Boolean))];
        if (employeeIds.length) {
            clauses.push(`employee_id IN (${employeeIds.map(() => '?').join(',')})`);
            params.push(...employeeIds);
        } else {
            clauses.push('1 = 0');
        }
    }
    if (filters.applicantId) {
        clauses.push('applicant_id = ?');
        params.push(String(filters.applicantId));
    }
    if (filters.employeeOrApplicantId) {
        const personal = reviewWorkflow.personalFilter('overtime', String(filters.employeeOrApplicantId));
        clauses.push(personal.sql);
        params.push(...personal.params);
    }
    if (filters.supervisorId) {
        const review = reviewWorkflow.filter('overtime', String(filters.supervisorId));
        clauses.push(review.sql);
        params.push(...review.params);
    }
    if (filters.additionalReviewerId) {
        const actor = String(filters.additionalReviewerId);
        const stages = filters.includeWaitingSupervisor ?
          "(overtime_requests.status='pending_additional' AND json_extract(r.data_json,'$.status')='pending' OR overtime_requests.status='pending_supervisor' AND json_extract(r.data_json,'$.status')='waiting_supervisor')" :
          "(overtime_requests.status='pending_additional' AND json_extract(r.data_json,'$.status')='pending')";
        const candidates = `
          SELECT reviewers.value FROM overtime_additional_reviews r, json_each(r.data_json,'$.reviewerIds') reviewers
          WHERE r.request_id=overtime_requests.id AND ${stages}
            AND reviewers.value<>overtime_requests.employee_id AND reviewers.value<>COALESCE(overtime_requests.applicant_id,'')
            AND COALESCE((SELECT after_at FROM request_review_epochs WHERE employee_id=reviewers.value),-1)<json_extract(r.data_json,'$.assignedAt')
            AND EXISTS (SELECT 1 FROM employees WHERE id=reviewers.value)
            AND NOT EXISTS (SELECT 1 FROM request_review_votes v WHERE v.kind='overtime' AND v.request_id=overtime_requests.id AND v.reviewer_id=reviewers.value AND v.decision='approved')
            AND NOT EXISTS (SELECT 1 FROM overtime_approval_steps s WHERE s.request_id=overtime_requests.id AND s.reviewer_role='supervisor' AND s.reviewer_id=reviewers.value AND s.status='approved')
            AND (COALESCE(overtime_requests.supervisor_decision,'')<>'approved'
              OR reviewers.value<>COALESCE(overtime_requests.supervisor_id,'')
              OR EXISTS (SELECT 1 FROM request_review_votes v WHERE v.kind='overtime' AND v.request_id=overtime_requests.id AND v.decision='approved')
              OR EXISTS (SELECT 1 FROM overtime_approval_steps s WHERE s.request_id=overtime_requests.id AND s.reviewer_role='supervisor' AND s.status='approved'))
          ORDER BY CAST(reviewers.key AS INTEGER)`;
        clauses.push(filters.includeBackupReviewers ? `? IN (${candidates})` : `? = (${candidates} LIMIT 1)`);
        params.push(actor);
    }
    if (filters.status) {
        if (Array.isArray(filters.status)) {
            const values = filters.status.map((value) => String(value || '').trim()).filter(Boolean);
            if (values.length) {
                clauses.push(`status IN (${values.map(() => '?').join(',')})`);
                params.push(...values);
            }
        } else {
            clauses.push('status = ?');
            params.push(String(filters.status));
        }
    }
    if (filters.overlapStartAt !== undefined && filters.overlapEndAt !== undefined) {
        clauses.push('start_at <= ? AND end_at > ?');
        params.push(Number(filters.overlapEndAt) || 0, Number(filters.overlapStartAt) || 0);
    }
    if (filters.endAfterAt !== undefined) {
        clauses.push('end_at > ?');
        params.push(Number(filters.endAfterAt));
    }
    if (Number.isFinite(Number(filters.snapshotCreatedAt)) && filters.snapshotId) {
        // ★ [3] 請假與加班分頁共用同一種快照上界語意。
        clauses.push('(created_at < ? OR (created_at = ? AND id <= ?))');
        params.push(
            Number(filters.snapshotCreatedAt),
            Number(filters.snapshotCreatedAt),
            String(filters.snapshotId)
        );
    }
    return {
        whereSql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
        params
    };
};

const queryOvertimeRequests = (filters = {}) => {
    const { whereSql, params } = buildOvertimeRequestWhere(filters);
    const shouldLimit = filters.limit !== null && filters.limit !== false && filters.limit !== 'all';
    const maxLimit = Math.max(1, Number(filters.maxLimit) || 500);
    const limit = shouldLimit ? Math.max(1, Math.min(Number(filters.limit) || 100, maxLimit)) : null;
    const offset = shouldLimit ? Math.max(0, Number(filters.offset) || 0) : 0;
    const limitSql = shouldLimit ? ' LIMIT ? OFFSET ?' : '';
    const queryParams = shouldLimit ? [...params, limit, offset] : params;
    return all(`SELECT * FROM overtime_requests ${whereSql} ORDER BY created_at DESC, id DESC${limitSql}`, ...queryParams).map(mapOvertimeRequestRow);
};

const countOvertimeRequests = (filters = {}) => {
    const { whereSql, params } = buildOvertimeRequestWhere(filters);
    const row = get(`SELECT COUNT(*) AS total FROM overtime_requests ${whereSql}`, ...params);
    return Number(row?.total || 0);
};
// ★ [2] 結束。

const hasOverlappingOvertimeRequest = (employeeId, startAt, endAt, excludeId = '') => {
    const rows = all(
        `SELECT id FROM overtime_requests
         WHERE employee_id = ?
           AND status IN ('pending_supervisor', 'pending_additional', 'approved')
           AND start_at < ?
           AND end_at > ?`,
        employeeId,
        Number(endAt) || 0,
        Number(startAt) || 0
    );
    return rows.some((row) => row.id !== excludeId);
};

const updateOvertimeRequestSupervisorDecision = ({ requestId, decision, comment, decidedAt, reviewerId }) => {
    db.transaction(() => {
        if (reviewerId) decision = reviewWorkflow.vote('overtime', getOvertimeRequestById(requestId), reviewerId, decision, comment, decidedAt);
        else if (reviewWorkflow.state('overtime', requestId)) throw new Error('多主管案件必須記錄實際審核人。');
        const nextStatus = decision === 'pending' ? 'pending_supervisor' : decision === 'approved' ? 'approved' : 'rejected';
        run(
            `UPDATE overtime_requests
             SET status = ?, supervisor_decision = ?, supervisor_comment = ?,
                 supervisor_decided_at = ?, updated_at = ?
             WHERE id = ?`,
            nextStatus,
            decision === 'pending' ? null : decision,
            comment || '',
            decision === 'pending' ? null : decidedAt,
            decidedAt,
            requestId
        );
        run(
            `UPDATE overtime_approval_steps
             SET status = ?, comment = ?, decided_at = ?, reviewer_id = COALESCE(?, reviewer_id)
             WHERE request_id = ? AND reviewer_role = 'supervisor'`,
            decision,
            comment || '',
            decision === 'pending' ? null : decidedAt,
            decision === 'pending' ? null : reviewerId || null,
            requestId
        );
        if (decision !== 'pending') conditionalOvertimeReview.refreshRequest(requestId, undefined, { newApproval: true, actorId: reviewerId });
    })();
};

const withdrawOvertimeRequest = ({ requestId, withdrawnAt, actorId }) => db.transaction(() => {
    const result = run(
        `UPDATE overtime_requests SET status='withdrawn', withdrawn_at=?, updated_at=?
         WHERE id=? AND status IN ('pending_supervisor','pending_additional')`,
        withdrawnAt, withdrawnAt, requestId
    );
    if (result.changes === 1) conditionalOvertimeReview.refreshRequest(requestId, undefined, { actorId });
    return result;
})();

const cancelPaperOvertimeRequestRow = ({ requestId, cancelledAt }) => run(
    `UPDATE overtime_requests
     SET status = 'cancelled', cancelled_at = ?, updated_at = ?
     WHERE id = ?
       AND approval_mode = 'admin_paper_approved'
       AND status IN ('approved','pending_additional')`,
    cancelledAt,
    cancelledAt,
    requestId
);

const cancelPaperOvertimeRequest = ({ requestId, cancelledAt, auditLog = null }) => db.transaction(() => {
    const result = cancelPaperOvertimeRequestRow({ requestId, cancelledAt });
    if (result.changes === 1) {
        conditionalOvertimeReview.refreshRequest(requestId, auditLog ? entry => ({ ...auditLog, ...entry }) : undefined);
        if (auditLog) addAuditLog(auditLog);
    }
    return result;
})();

const updatePaperOvertimeRequest = ({ requestId, updates, auditLog }) => db.transaction(() => {
    if (!auditLog) {
        throw new Error('修正紙本加班補登時必須同時寫入稽核紀錄。');
    }
    const original = getOvertimeRequestById(requestId);
    const breakMinutes = Object.hasOwn(updates, 'break_minutes') ? updates.break_minutes : original?.break_minutes ?? null;
    const timingChanged = updates.start_at !== original?.start_at || updates.end_at !== original?.end_at || breakMinutes !== original?.break_minutes;
    const breakSource = timingChanged ? null : original?.break_source ?? null;
    if (original?.break_minutes != null && breakMinutes == null) throw Object.assign(new Error('已記錄的加班休息分鐘不可清除。'), { statusCode: 400 });
    if (breakMinutes != null) {
        const period = calculateOvertimePeriod(updates.start_at, updates.end_at, { breakMinutes });
        if (Number(updates.duration_hours) !== period.duration_hours) throw Object.assign(new Error('加班淨時數與起訖扣除休息後的計算不一致。'), { statusCode: 400 });
    }
    const result = run(
        `UPDATE overtime_requests
         SET employee_id = ?, applicant_id = ?, applicant_role = ?, start_at = ?, end_at = ?,
             duration_hours = ?, break_minutes = ?, break_source = ?, reason = ?, supervisor_id = ?, supervisor_decision = ?,
             supervisor_comment = ?, supervisor_decided_at = ?, paper_no = ?,
             paper_approved_by = ?, paper_comment = ?, updated_at = ?
         WHERE id = ?
           AND approval_mode = 'admin_paper_approved'
           AND status = 'approved'`,
        updates.employee_id,
        updates.applicant_id,
        updates.applicant_role || 'admin_paper_proxy',
        updates.start_at,
        updates.end_at,
        updates.duration_hours,
        breakMinutes,
        breakSource,
        updates.reason || '',
        updates.supervisor_id || '',
        updates.supervisor_decision || 'approved',
        updates.supervisor_comment || '',
        updates.supervisor_decided_at || null,
        updates.paper_no ?? null,
        updates.paper_approved_by ?? null,
        updates.paper_comment ?? null,
        updates.updated_at,
        requestId
    );
    if (result.changes !== 1) {
        const error = new Error('紙本加班補登狀態已變更，無法完成修正。');
        error.code = 'PAPER_REQUEST_STATE_CHANGED';
        throw error;
    }
    const additional = conditionalOvertimeReview.refreshRequest(requestId, entry => ({ ...auditLog, ...entry }));
    if (!additional) run(
        `UPDATE overtime_approval_steps
         SET reviewer_id = ?, status = 'approved', comment = ?, decided_at = ?
         WHERE request_id = ? AND reviewer_role = 'supervisor'`,
        updates.supervisor_id || null,
        updates.supervisor_comment || '',
        updates.supervisor_decided_at || null,
        requestId
    );
    const saved = getOvertimeRequestById(requestId);
    addAuditLog({ ...auditLog, after_data: { ...auditLog.after_data, status: saved.status, break_source: saved.break_source } });
    return saved;
})();

const addPunchRecord = (record) => run(
    `INSERT INTO punch_records (
        id, timestamp, type, shift, status, source,
        ip_address, user_agent, device_id, device_name,
        gps_lat, gps_lng, gps_accuracy, gps_captured_at,
        gps_status, risk_flags
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    record.id,
    record.timestamp,
    record.type,
    record.shift,
    record.status,
    record.source,
    record.ip_address || null,
    record.user_agent || null,
    record.device_id || null,
    record.device_name || null,
    record.gps_lat ?? null,
    record.gps_lng ?? null,
    record.gps_accuracy ?? null,
    record.gps_captured_at ?? null,
    record.gps_status || null,
    record.risk_flags == null
        ? null
        : Array.isArray(record.risk_flags) || typeof record.risk_flags === 'object'
            ? JSON.stringify(record.risk_flags)
            : String(record.risk_flags || '')
);
const loadPunchRecords = () => all('SELECT * FROM punch_records ORDER BY timestamp DESC').map((row) => ({
    ...row,
    risk_flags: safeParseJsonValue(row.risk_flags) || []
}));
const deletePunchRecordsByDateRange = (startTime, endTime) => run('DELETE FROM punch_records WHERE timestamp >= ? AND timestamp <= ?', startTime, endTime);
const deletePunchRecordsBySource = (source) => run('DELETE FROM punch_records WHERE source = ?', source);

const saveShifts = (shifts) => {
    const insert = db.prepare('INSERT INTO shifts (name, start, end) VALUES (@name, @start, @end)');
    db.transaction(() => {
        run('DELETE FROM shifts');
        for (const shift of shifts) {
            if (shift.name && shift.start && shift.end) insert.run(shift);
        }
    })();
};
const loadShifts = () => all('SELECT * FROM shifts ORDER BY start');

const saveGreetings = (greetings) => {
    const insert = db.prepare('INSERT OR REPLACE INTO greetings (id, type, message, employee_id) VALUES (@id, @type, @message, @employee_id)');
    db.transaction(() => {
        run('DELETE FROM greetings');
        for (const greeting of greetings) {
            insert.run(greeting);
        }
    })();
};
const loadGreetings = () => {
    return all('SELECT * FROM greetings');
};

const saveBellSchedules = (schedules) => {
    const insert = db.prepare('INSERT OR REPLACE INTO bell_schedules (id, title, time, days, sound, duration, enabled) VALUES (@id, @title, @time, @days, @sound, @duration, @enabled)');
    db.transaction(() => {
        run('DELETE FROM bell_schedules');
        for (const schedule of schedules) {
            const scheduleForDb = { 
                ...schedule, 
                duration: schedule.duration || 5,
                enabled: schedule.enabled ? 1 : 0 
            };
            insert.run(scheduleForDb);
        }
    })();
};

const loadBellSchedules = () => {
    const schedules = all('SELECT * FROM bell_schedules ORDER BY time');
    return schedules.map(s => ({ ...s, enabled: s.enabled === 1 }));
};

const addBellHistory = (record) => run('INSERT INTO bell_history (timestamp, scheduleId, time, sound) VALUES (?, ?, ?, ?)', record.timestamp, record.scheduleId, record.time, record.sound);
const hasBellHistorySince = (scheduleId, sinceTimestamp) => Boolean(
    get('SELECT 1 FROM bell_history WHERE scheduleId = ? AND timestamp > ? LIMIT 1', scheduleId, sinceTimestamp)
);
const loadBellHistory = () => all('SELECT * FROM bell_history ORDER BY timestamp DESC');
const clearBellHistory = () => run('DELETE FROM bell_history');

const saveCustomSounds = (sounds) => {
    const insert = db.prepare('INSERT OR REPLACE INTO custom_sounds (id, name, path) VALUES (@id, @name, @path)');
     db.transaction(() => {
        run('DELETE FROM custom_sounds');
        for (const sound of sounds) insert.run(sound);
    })();
};
const loadCustomSounds = () => all('SELECT * FROM custom_sounds');

const setSetting = (key, value) => run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', key, JSON.stringify(value));
const getSetting = (key) => {
    const row = get('SELECT value FROM settings WHERE key = ?', key);
    return row ? JSON.parse(row.value) : null;
};

function safeParseArray(value, fallback = []) {
    if (Array.isArray(value)) return value;
    if (!value) return fallback;
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : fallback;
    } catch (error) {
        return fallback;
    }
}

function normalizeStringList(values = []) {
    return [...new Set((Array.isArray(values) ? values : [])
        .map((value) => String(value || '').trim())
        .filter(Boolean))];
}

function mapExternalApiKeyRow(row = {}) {
    return {
        id: String(row.id || '').trim(),
        name: String(row.name || '').trim(),
        key_hash: String(row.key_hash || '').trim(),
        keyHash: String(row.key_hash || '').trim(),
        key_suffix: String(row.key_suffix || '').trim(),
        keySuffix: String(row.key_suffix || '').trim(),
        permissions: normalizeStringList(safeParseArray(row.permissions, [])),
        enabled: row.enabled === 1,
        notes: String(row.notes || '').trim(),
        created_at: Number(row.created_at) || 0,
        createdAt: Number(row.created_at) || 0,
        updated_at: Number(row.updated_at) || 0,
        updatedAt: Number(row.updated_at) || 0,
        last_used_at: Number(row.last_used_at) || 0,
        lastUsedAt: Number(row.last_used_at) || 0,
        last_used_ip: String(row.last_used_ip || '').trim(),
        lastUsedIp: String(row.last_used_ip || '').trim()
    };
}

function normalizeExternalApiKeyForStorage(record = {}) {
    const now = Date.now();
    return {
        id: String(record.id || record.keyId || `api_key_${now}`).trim(),
        name: String(record.name || '').trim(),
        key_hash: String(record.key_hash || record.keyHash || '').trim(),
        key_suffix: String(record.key_suffix || record.keySuffix || '').trim(),
        permissions: JSON.stringify(normalizeStringList(record.permissions)),
        enabled: record.enabled === false || record.enabled === 0 || record.enabled === '0' || record.enabled === 'false' ? 0 : 1,
        notes: String(record.notes || '').trim(),
        created_at: Number(record.created_at || record.createdAt) || now,
        updated_at: Number(record.updated_at || record.updatedAt) || now,
        last_used_at: Number(record.last_used_at || record.lastUsedAt) || null,
        last_used_ip: String(record.last_used_ip || record.lastUsedIp || '').trim()
    };
}

const loadExternalApiKeys = () => all('SELECT * FROM external_api_keys ORDER BY created_at DESC').map(mapExternalApiKeyRow);
const getExternalApiKeyById = (keyId) => {
    const row = get('SELECT * FROM external_api_keys WHERE id = ?', String(keyId || '').trim());
    return row ? mapExternalApiKeyRow(row) : null;
};
const getExternalApiKeyByHash = (keyHash) => {
    const row = get('SELECT * FROM external_api_keys WHERE key_hash = ?', String(keyHash || '').trim());
    return row ? mapExternalApiKeyRow(row) : null;
};
const saveExternalApiKey = (record = {}) => {
    const normalized = normalizeExternalApiKeyForStorage(record);
    if (!normalized.id || !normalized.name || !normalized.key_hash) {
        throw new Error('外部 API Key 資料不完整，無法儲存。');
    }
    run(
        `INSERT OR REPLACE INTO external_api_keys (
            id, name, key_hash, key_suffix, permissions, enabled, notes,
            created_at, updated_at, last_used_at, last_used_ip
        ) VALUES (
            @id, @name, @key_hash, @key_suffix, @permissions, @enabled, @notes,
            @created_at, @updated_at, @last_used_at, @last_used_ip
        )`,
        normalized
    );
    return getExternalApiKeyById(normalized.id);
};
const deleteExternalApiKey = (keyId) => run('DELETE FROM external_api_keys WHERE id = ?', String(keyId || '').trim());
const updateExternalApiKeyUsage = ({ keyId, usedAt = Date.now(), ipAddress = '' } = {}) => run(
    'UPDATE external_api_keys SET last_used_at = ?, last_used_ip = ? WHERE id = ?',
    Number(usedAt) || Date.now(),
    String(ipAddress || '').trim(),
    String(keyId || '').trim()
);

function mapAccountAccessRow(row = {}) {
    return {
        employee_id: String(row.employee_id || '').trim(),
        allowed_roles: normalizeStringList(safeParseArray(row.allowed_roles, ['employee'])),
        admin_preset: String(row.admin_preset || 'none').trim() || 'none',
        admin_permissions: normalizeStringList(safeParseArray(row.admin_permissions, [])),
        updated_at: Number(row.updated_at) || 0,
        updated_by: String(row.updated_by || '').trim()
    };
}

function normalizeAccountAccessForStorage(record = {}) {
    return {
        employee_id: String(record.employee_id || record.employeeId || '').trim(),
        allowed_roles: JSON.stringify(normalizeStringList(record.allowed_roles || record.allowedRoles || ['employee'])),
        admin_preset: String(record.admin_preset || record.adminPreset || 'none').trim() || 'none',
        admin_permissions: JSON.stringify(normalizeStringList(record.admin_permissions || record.adminPermissions || [])),
        updated_at: Number(record.updated_at || record.updatedAt) || Date.now(),
        updated_by: String(record.updated_by || record.updatedBy || '').trim()
    };
}

const countAccountAccessRecords = () => Number(get('SELECT COUNT(*) AS total FROM account_access')?.total || 0);
const loadAccountAccessRecords = () => all('SELECT * FROM account_access ORDER BY employee_id').map(mapAccountAccessRow);
const getAccountAccessRecord = (employeeId) => {
    const row = get('SELECT * FROM account_access WHERE employee_id = ?', String(employeeId || '').trim());
    return row ? mapAccountAccessRow(row) : null;
};

const saveAccountAccessRecords = (records = []) => {
    const insert = db.prepare(`
        INSERT OR REPLACE INTO account_access (
            employee_id, allowed_roles, admin_preset, admin_permissions, updated_at, updated_by
        ) VALUES (
            @employee_id, @allowed_roles, @admin_preset, @admin_permissions, @updated_at, @updated_by
        )
    `);
    const normalizedRecords = (Array.isArray(records) ? records : [])
        .map(normalizeAccountAccessForStorage)
        .filter((record) => record.employee_id);
    db.transaction(() => {
        run('DELETE FROM account_access');
        for (const record of normalizedRecords) insert.run(record);
    })();
};

const saveAccountAccessRecord = (record = {}) => {
    const normalized = normalizeAccountAccessForStorage(record);
    if (!normalized.employee_id) return;
    run(
        `INSERT OR REPLACE INTO account_access (
            employee_id, allowed_roles, admin_preset, admin_permissions, updated_at, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        normalized.employee_id,
        normalized.allowed_roles,
        normalized.admin_preset,
        normalized.admin_permissions,
        normalized.updated_at,
        normalized.updated_by
    );
};

const deleteAccountAccessByEmployee = (employeeId) => run(
    'DELETE FROM account_access WHERE employee_id = ?',
    String(employeeId || '').trim()
);

function mapWorkspaceNavOrderRow(row = {}) {
    return {
        id: Number(row.id) || 0,
        role: String(row.role || '').trim(),
        nav_type: String(row.nav_type || 'main').trim() || 'main',
        scope: String(row.scope || 'global').trim() || 'global',
        employee_id: String(row.employee_id || '').trim(),
        order: normalizeStringList(safeParseArray(row.order_json, [])),
        updated_at: Number(row.updated_at) || 0,
        updated_by: String(row.updated_by || '').trim()
    };
}

function normalizeWorkspaceNavOrderForStorage(record = {}) {
    return {
        role: String(record.role || '').trim(),
        nav_type: String(record.nav_type || record.navType || 'main').trim() || 'main',
        scope: String(record.scope || 'global').trim() || 'global',
        employee_id: String(record.employee_id || record.employeeId || '').trim(),
        order_json: JSON.stringify(normalizeStringList(record.order || record.order_json || record.orderJson || [])),
        updated_at: Number(record.updated_at || record.updatedAt) || Date.now(),
        updated_by: String(record.updated_by || record.updatedBy || '').trim()
    };
}

const loadWorkspaceNavOrderRecords = () => all(
    'SELECT * FROM workspace_nav_order ORDER BY role, nav_type, scope, employee_id'
).map(mapWorkspaceNavOrderRow);

const getWorkspaceNavOrderRecord = (role, navType = 'main', scope = 'global', employeeId = '') => {
    const row = get(
        'SELECT * FROM workspace_nav_order WHERE role = ? AND nav_type = ? AND scope = ? AND employee_id = ?',
        String(role || '').trim(),
        String(navType || 'main').trim() || 'main',
        String(scope || 'global').trim() || 'global',
        String(employeeId || '').trim()
    );
    return row ? mapWorkspaceNavOrderRow(row) : null;
};

const saveWorkspaceNavOrderRecord = (record = {}) => {
    const normalized = normalizeWorkspaceNavOrderForStorage(record);
    if (!normalized.role) return;
    run(
        `INSERT OR REPLACE INTO workspace_nav_order (
            role, nav_type, scope, employee_id, order_json, updated_at, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        normalized.role,
        normalized.nav_type,
        normalized.scope,
        normalized.employee_id,
        normalized.order_json,
        normalized.updated_at,
        normalized.updated_by
    );
};

const deleteWorkspaceNavOrderRecord = (role, navType = 'main', scope = 'global', employeeId = '') => run(
    'DELETE FROM workspace_nav_order WHERE role = ? AND nav_type = ? AND scope = ? AND employee_id = ?',
    String(role || '').trim(),
    String(navType || 'main').trim() || 'main',
    String(scope || 'global').trim() || 'global',
    String(employeeId || '').trim()
);

function mapEmployeeDeviceRow(row) {
    return {
        ...row,
        created_at: Number(row.created_at) || 0,
        last_seen_at: Number(row.last_seen_at) || 0,
        last_gps_lat: row.last_gps_lat == null ? null : Number(row.last_gps_lat),
        last_gps_lng: row.last_gps_lng == null ? null : Number(row.last_gps_lng),
        last_gps_accuracy: row.last_gps_accuracy == null ? null : Number(row.last_gps_accuracy),
        last_gps_at: row.last_gps_at == null ? null : Number(row.last_gps_at),
        status: row.status || 'active'
    };
}

const loadEmployeeDevices = (employeeId = '') => {
    const normalizedEmployeeId = String(employeeId || '').trim();
    const rows = normalizedEmployeeId
        ? all('SELECT * FROM employee_devices WHERE employee_id = ? ORDER BY last_seen_at DESC', normalizedEmployeeId)
        : all('SELECT * FROM employee_devices ORDER BY last_seen_at DESC');
    return rows.map(mapEmployeeDeviceRow);
};

const getEmployeeDevice = (employeeId, deviceId) => {
    const row = get(
        'SELECT * FROM employee_devices WHERE employee_id = ? AND device_id = ?',
        String(employeeId || '').trim(),
        String(deviceId || '').trim()
    );
    return row ? mapEmployeeDeviceRow(row) : null;
};

const saveEmployeeDevice = (device) => run(
    `INSERT OR REPLACE INTO employee_devices (
        employee_id, device_id, device_name, device_token_hash,
        platform, user_agent, created_at, last_seen_at, last_ip,
        last_gps_lat, last_gps_lng, last_gps_accuracy, last_gps_at, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    String(device.employee_id || '').trim(),
    String(device.device_id || '').trim(),
    String(device.device_name || '').trim() || null,
    String(device.device_token_hash || '').trim() || null,
    String(device.platform || '').trim() || null,
    String(device.user_agent || '').trim() || null,
    Number(device.created_at) || Date.now(),
    Number(device.last_seen_at) || Date.now(),
    String(device.last_ip || '').trim() || null,
    device.last_gps_lat ?? null,
    device.last_gps_lng ?? null,
    device.last_gps_accuracy ?? null,
    device.last_gps_at ?? null,
    String(device.status || 'active').trim() || 'active'
);

const deleteEmployeeDevice = (employeeId, deviceId) => run(
    'DELETE FROM employee_devices WHERE employee_id = ? AND device_id = ?',
    String(employeeId || '').trim(),
    String(deviceId || '').trim()
);

const deleteEmployeeDevicesByEmployee = (employeeId) => run(
    'DELETE FROM employee_devices WHERE employee_id = ?',
    String(employeeId || '').trim()
);

const saveSpecialEffects = (effects) => {
    const insert = db.prepare('INSERT OR REPLACE INTO special_effects (id, name, prefix, suffix, start_date, end_date, enabled) VALUES (@id, @name, @prefix, @suffix, @start_date, @end_date, @enabled)');
    db.transaction(() => {
        run('DELETE FROM special_effects');
        for (const effect of effects) {
            const effectForDb = { ...effect, enabled: effect.enabled ? 1 : 0 };
            insert.run(effectForDb);
        }
    })();
};
const loadSpecialEffects = () => {
    const effects = all('SELECT * FROM special_effects ORDER BY start_date');
    return effects.map(e => ({ ...e, enabled: e.enabled === 1 }));
};

const saveThemeSchedules = (schedules) => {
    const insert = db.prepare('INSERT OR REPLACE INTO theme_schedules (id, name, theme_name, start_date, end_date, enabled) VALUES (@id, @name, @theme_name, @start_date, @end_date, @enabled)');
    db.transaction(() => {
        run('DELETE FROM theme_schedules');
        for (const schedule of schedules) {
            const scheduleForDb = { ...schedule, enabled: schedule.enabled ? 1 : 0 };
            insert.run(scheduleForDb);
        }
    })();
};
const loadThemeSchedules = () => {
    const schedules = all('SELECT * FROM theme_schedules ORDER BY start_date');
    return schedules.map(s => ({ ...s, enabled: s.enabled === 1 }));
};

const saveCustomThemes = (themes) => {
    const insert = db.prepare('INSERT OR REPLACE INTO custom_themes (id, name, styles) VALUES (@id, @name, @styles)');
    db.transaction(() => {
        run('DELETE FROM custom_themes');
        for (const theme of themes) {
            const themeForDb = { ...theme, styles: JSON.stringify(theme.styles) };
            insert.run(themeForDb);
        }
    })();
};
const loadCustomThemes = () => {
    const themes = all('SELECT * FROM custom_themes ORDER BY name');
    return themes.map(t => ({ ...t, styles: JSON.parse(t.styles) }));
};

const saveAutomationTasks = (tasks) => {
    const insert = db.prepare('INSERT OR REPLACE INTO automation_tasks (id, frequency, day, time, task_type, target, export_template, export_directory, enabled) VALUES (@id, @frequency, @day, @time, @task_type, @target, @export_template, @export_directory, @enabled)');
    db.transaction(() => {
        run('DELETE FROM automation_tasks');
        for (const task of tasks) {
            const taskForDb = {
                ...task,
                export_template: task.export_template || 'full',
                export_directory: String(task.export_directory || '').trim(),
                enabled: task.enabled ? 1 : 0
            };
            insert.run(taskForDb);
        }
    })();
};
const loadAutomationTasks = () => {
    const tasks = all('SELECT * FROM automation_tasks ORDER BY time');
    return tasks.map(t => ({
        ...t,
        export_template: t.export_template || 'full',
        export_directory: String(t.export_directory || '').trim(),
        enabled: t.enabled === 1
    }));
};
const addAutomationLog = (record) => db.transaction(() => {
    const result = run('INSERT INTO automation_log (timestamp, message, status) VALUES (?, ?, ?)', record.timestamp, record.message, record.status);
    if (record.taskId) notifications?.onAudit({ action:'automation_task_result', timestamp:record.timestamp,
        after_data:{ taskId:record.taskId, status:record.status } });
    return result;
})();
const loadAutomationLog = () => all('SELECT * FROM automation_log ORDER BY timestamp DESC');
const clearAutomationLog = () => run('DELETE FROM automation_log');

function safeParseAuditJson(value) {
    if (!value) return null;
    try {
        return JSON.parse(value);
    } catch (error) {
        return null;
    }
}

function buildAuditLogWhere(filters = {}) {
    const clauses = [];
    const params = [];

    // Numeric bounds let diagnostics use Taiwan calendar days on any server timezone.
    for (const [key, operator] of [['startTimestamp', '>='], ['endTimestamp', '<']]) {
        if (typeof filters[key] === 'number' && Number.isFinite(filters[key])) {
            clauses.push(`timestamp ${operator} ?`);
            params.push(filters[key]);
        }
    }

    const startDate = String(filters.startDate || '').trim();
    if (startDate) {
        const timestamp = new Date(`${startDate}T00:00:00`).getTime();
        if (!Number.isNaN(timestamp)) {
            clauses.push('timestamp >= ?');
            params.push(timestamp);
        }
    }

    const endDate = String(filters.endDate || '').trim();
    if (endDate) {
        const timestamp = new Date(`${endDate}T23:59:59.999`).getTime();
        if (!Number.isNaN(timestamp)) {
            clauses.push('timestamp <= ?');
            params.push(timestamp);
        }
    }

    const actorId = String(filters.actorId || '').trim();
    if (actorId) {
        clauses.push('actor_id = ?');
        params.push(actorId);
    }

    const role = String(filters.role || '').trim();
    if (role) {
        clauses.push('role = ?');
        params.push(role);
    }

    const action = String(filters.action || '').trim();
    if (action) {
        clauses.push('action = ?');
        params.push(action);
    }

    const targetType = String(filters.targetType || '').trim();
    if (targetType) {
        clauses.push('target_type = ?');
        params.push(targetType);
    }

    const successFilter = String(filters.success || '').trim().toLowerCase();
    if (['1', 'true', 'success', 'succeeded', 'ok'].includes(successFilter)) {
        clauses.push('success = 1');
    } else if (['0', 'false', 'failure', 'failed', 'error'].includes(successFilter)) {
        clauses.push('success = 0');
    }

    const keyword = String(filters.query || '').trim();
    if (keyword) {
        const likeValue = `%${keyword}%`;
        clauses.push('(actor_id LIKE ? OR actor_name LIKE ? OR summary LIKE ? OR target_id LIKE ? OR before_json LIKE ? OR after_json LIKE ?)');
        params.push(likeValue, likeValue, likeValue, likeValue, likeValue, likeValue);
    }

    return {
        whereSql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
        params
    };
}

function mapAuditLogRow(row) {
    return {
        ...row,
        success: row.success === 1,
        before_data: safeParseAuditJson(row.before_json),
        after_data: safeParseAuditJson(row.after_json)
    };
}

const insertAuditLog = (record) => run(
    `INSERT INTO audit_logs (
        timestamp, actor_id, actor_name, role, channel, action,
        target_type, target_id, summary, before_json, after_json,
        success, ip_address, session_token_suffix
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    Number(record.timestamp) || Date.now(),
    record.actor_id || null,
    record.actor_name || null,
    record.role || null,
    record.channel || null,
    record.action || null,
    record.target_type || null,
    record.target_id || null,
    record.summary || null,
    record.before_data == null ? null : JSON.stringify(record.before_data),
    record.after_data == null ? null : JSON.stringify(record.after_data),
    record.success === false ? 0 : 1,
    record.ip_address || null,
    record.session_token_suffix || null
);

function addAuditLog(record) {
    const write = () => {
        const result = insertAuditLog(record);
        notifications?.onAudit({ ...record, id: Number(result.lastInsertRowid) });
        return result;
    };
    return db.inTransaction ? write() : db.transaction(write)();
}

const getAuditLogsForArchive = (cutoffTimestamp, limit = 2000) => {
    const normalizedLimit = Math.max(1, Math.min(Number(limit) || 2000, 5000));
    const rows = all(
        'SELECT * FROM audit_logs WHERE timestamp < ? ORDER BY timestamp ASC LIMIT ?',
        Number(cutoffTimestamp) || 0,
        normalizedLimit
    );
    return rows.map(mapAuditLogRow);
};

const deleteAuditLogsByIds = (ids = []) => {
    const normalizedIds = [...new Set((Array.isArray(ids) ? ids : [])
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value > 0))];
    if (!normalizedIds.length) return { changes: 0 };

    let changes = 0;
    db.transaction(() => {
        for (let index = 0; index < normalizedIds.length; index += 400) {
            const chunk = normalizedIds.slice(index, index + 400);
            const placeholders = chunk.map(() => '?').join(', ');
            changes += run(`DELETE FROM audit_logs WHERE id IN (${placeholders})`, ...chunk).changes;
        }
    })();
    return { changes };
};

const addAuditArchive = (record) => run(
    `INSERT INTO audit_archives (
        created_at, archive_batch_id, source_table, archive_month,
        start_timestamp, end_timestamp, record_count, file_path,
        checksum, retention_days
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    Number(record.created_at) || Date.now(),
    record.archive_batch_id || null,
    record.source_table || 'audit_logs',
    record.archive_month || null,
    Number(record.start_timestamp) || null,
    Number(record.end_timestamp) || null,
    Number(record.record_count) || 0,
    record.file_path || '',
    record.checksum || null,
    Number(record.retention_days) || null
);

const loadAuditArchives = (limit = 20) => {
    const normalizedLimit = Math.max(1, Math.min(Number(limit) || 20, 200));
    return all('SELECT * FROM audit_archives ORDER BY created_at DESC LIMIT ?', normalizedLimit);
};

const countAuditArchives = () => {
    const row = get('SELECT COUNT(*) AS total FROM audit_archives');
    return Number(row?.total || 0);
};

const queryAuditLogs = (filters = {}) => {
    const { whereSql, params } = buildAuditLogWhere(filters);
    const requestedLimit = Number(filters.limit) || 100;
    const limit = Math.max(1, Math.min(requestedLimit, 200));
    const rows = all(`SELECT * FROM audit_logs ${whereSql} ORDER BY timestamp DESC LIMIT ?`, ...params, limit);
    return rows.map(mapAuditLogRow);
};

const queryDeviceLoginDiagnostics = ({ employeeId = '', startAt, endAt, result = 'all', page = 1, pageSize = 50 }) => {
    const clauses = ["target_type = 'device_login'", 'timestamp >= ?', 'timestamp < ?'];
    const params = [startAt, endAt];
    if (employeeId) {
        clauses.push("(target_id = ? OR (json_valid(after_json) AND json_extract(after_json, '$.submittedAccount') = ?))");
        params.push(employeeId, employeeId);
    }
    if (result !== 'all') clauses.push(result === 'success' ? 'success = 1' : 'success = 0');
    const where = clauses.join(' AND ');
    const total = get(`SELECT COUNT(*) total FROM audit_logs WHERE ${where}`, ...params).total;
    const records = all(`SELECT * FROM audit_logs WHERE ${where} ORDER BY timestamp DESC, id DESC LIMIT ? OFFSET ?`,
        ...params, pageSize, (page - 1) * pageSize).map(mapAuditLogRow);
    return { records, total };
};

const countAuditLogs = (filters = {}) => {
    const { whereSql, params } = buildAuditLogWhere(filters);
    const row = get(`SELECT COUNT(*) AS total FROM audit_logs ${whereSql}`, ...params);
    return Number(row?.total || 0);
};

const countPunchFailureAuditLogsSince = (startTimestamp, excludedFailureCodes = []) => {
    const rows = all(
        `SELECT summary, after_json FROM audit_logs
         WHERE timestamp >= ?
           AND action = 'punch'
           AND target_type = 'punch_record'
           AND success = 0`,
        Number(startTimestamp) || 0
    );
    const excludedCodes = new Set((Array.isArray(excludedFailureCodes) ? excludedFailureCodes : [])
        .map((code) => String(code || '').trim())
        .filter(Boolean));

    return rows.filter((row) => {
        const afterData = safeParseAuditJson(row.after_json) || {};
        const failureCode = String(afterData.failure_code || '').trim();
        if (failureCode && excludedCodes.has(failureCode)) return false;
        if (!failureCode && String(row.summary || '').includes('重複打卡')) return false;
        return true;
    }).length;
};


// Reconcile exact source allocations in the same transaction as each request mutation.
// Existing caller transactions and strict audit logs remain the outer atomic boundary.
const withAnnualLeave = (callback) => (...args) => db.transaction(() => {
    const previous = args[0]?.requestId ? getLeaveRequestById(args[0].requestId) : null;
    const result = callback(...args);
    annualLeave?.reconcile();
    const current = args[0]?.requestId ? getLeaveRequestById(args[0].requestId) : result;
    const employees = [...new Set([previous?.employee_id, current?.employee_id].filter(Boolean))];
    if (employees.length) conditionalOvertimeReview.refreshAll(undefined, employees);
    return result;
})();

module.exports = {
  queryBusinessRecords: query => require('./external-readonly').queryPage(db, query),
  getSupervisors: () => supervisors,
  getEmployeeBrowserSettings: () => employeeBrowserSettings,
  getBrowserPunchPermissions: () => browserPunchPermissions,
  getRequestHistory: () => requestHistory,
  getReviewSupervisors: () => reviewSupervisors,
  getReviewDepartments: () => reviewDepartments,
  get reviewDepartments() { return reviewDepartments; },
  getLeaveEntitlements: () => leaveEntitlements,
  getAnnualLeave: () => annualLeave,
  getApprovedCorrections: () => approvedCorrections,
  getApprovedRequestVoids: () => approvedRequestVoids,
  getApprovedChanges: () => approvedChanges,
  getAttendanceCalendar: () => attendanceCalendar,
  getConditionalOvertimeReview: () => conditionalOvertimeReview,
  queryEmployeeAttendancePunches: (employeeId, startAt, endAt) => all(
    'SELECT timestamp,type,status,source,risk_flags FROM punch_records WHERE id=? AND timestamp>=? AND timestamp<=? ORDER BY timestamp',
    employeeId, startAt, endAt
  ).map(row => ({ ...row, risk_flags: safeParseJsonValue(row.risk_flags) || [] })),
  getReviewWorkflow: () => reviewWorkflow,
  getDashboardMetrics: () => dashboardMetrics,
  getSalaryAdvances: () => salaryAdvances,
  getDeviceRecovery: () => deviceRecovery,
  getNotifications: () => notifications,
  queryDeviceLoginDiagnostics,
  getMeals: () => meals,
  init, close,
  getDatabasePath, backupDatabase, validateBackupDatabaseFile, replaceDatabaseFromBackup,
  saveEmployees, loadEmployees, deleteAllEmployees,
  getWebCredential, getWebCredentialKeyIds, saveWebCredential, initializeWebCredential, setWebCredentialPrivilegedAccess,
  loadDepartments, saveDepartments,
  addPunchRecord, loadPunchRecords,
  deletePunchRecordsByDateRange, deletePunchRecordsBySource,
  saveShifts, loadShifts,
  saveGreetings, loadGreetings,
  saveBellSchedules, loadBellSchedules,
  addBellHistory, hasBellHistorySince, loadBellHistory, clearBellHistory,
  saveCustomSounds, loadCustomSounds,
  setSetting, getSetting,
  loadExternalApiKeys, getExternalApiKeyById, getExternalApiKeyByHash,
  saveExternalApiKey, deleteExternalApiKey, updateExternalApiKeyUsage,
  countAccountAccessRecords, loadAccountAccessRecords, getAccountAccessRecord,
  saveAccountAccessRecords, saveAccountAccessRecord, deleteAccountAccessByEmployee,
  loadWorkspaceNavOrderRecords, getWorkspaceNavOrderRecord,
  saveWorkspaceNavOrderRecord, deleteWorkspaceNavOrderRecord,
  loadEmployeeDevices, getEmployeeDevice, saveEmployeeDevice,
  deleteEmployeeDevice, deleteEmployeeDevicesByEmployee,
  saveSpecialEffects, loadSpecialEffects,
  saveThemeSchedules, loadThemeSchedules,
  saveCustomThemes, loadCustomThemes,
  loadLeaveTypes, saveLeaveTypes,
  loadLeaveApprovalRoutes, saveLeaveApprovalRoutes,
  createLeaveRequest: withAnnualLeave(createLeaveRequest), getLeaveRequestById, queryLeaveRequests, countLeaveRequests,
  hasOverlappingLeaveRequest, updateLeaveRequestSupervisorDecision: withAnnualLeave(updateLeaveRequestSupervisorDecision),
  updateLeaveRequestAdminDecision: withAnnualLeave(updateLeaveRequestAdminDecision), withdrawLeaveRequest: withAnnualLeave(withdrawLeaveRequest),
  cancelPaperLeaveRequest: withAnnualLeave(cancelPaperLeaveRequest), updatePaperLeaveRequest: withAnnualLeave(updatePaperLeaveRequest),
  createOvertimeRequest, getOvertimeRequestById, queryOvertimeRequests, countOvertimeRequests,
  hasOverlappingOvertimeRequest, updateOvertimeRequestSupervisorDecision,
  withdrawOvertimeRequest, cancelPaperOvertimeRequest, updatePaperOvertimeRequest,
  saveAutomationTasks, loadAutomationTasks,
  addAutomationLog, loadAutomationLog, clearAutomationLog,
  addAuditLog, getAuditLogsForArchive, deleteAuditLogsByIds,
  addAuditArchive, loadAuditArchives, countAuditArchives,
  queryAuditLogs, countAuditLogs, countPunchFailureAuditLogsSince
};
