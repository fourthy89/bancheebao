import React, { useState, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { supabase } from "./supabaseClient";

const EXPENSE_CATS = ["อาหาร", "เดินทาง", "ที่อยู่อาศัย", "บิล", "ช้อปปิ้ง", "ของใช้ส่วนตัว", "จุกจิก", "สุขภาพ", "ความบันเทิง", "แฟน", "การศึกษา", "การลงทุน", "อื่นๆ"];
const INCOME_CATS = ["เงินเดือน", "ฟรีแลนซ์", "ธุรกิจ", "เงินปันผล", "การลงทุน", "เงินจากครอบครัว", "อื่นๆ"];
const ADMIN_UID = "f8488495-4086-45e6-a797-ee9b965006b9";

// แผนสมาชิก: ENFORCE_LIMITS = false คือช่วงเปิดตัว ทุกคนใช้ได้ไม่จำกัด เปลี่ยนเป็น true ตอนเริ่มเก็บเงิน
// (ตอนนั้นต้องเพิ่มการตรวจฝั่ง Supabase ด้วย เพราะจำกัดแค่ในแอปถูกข้ามได้ผ่าน DevTools)
const APP_BUILD = "2569-12-30 c"; // เปลี่ยนทุกครั้งที่ส่งไฟล์ใหม่ ไว้เช็คว่าเครื่องโหลดเวอร์ชันล่าสุดแล้ว
const ENFORCE_LIMITS = false;
const FREE_LIMITS = { subscriptions: 5 }; // shortcut: ค่าสมมติ ยังไม่ได้ตัดสินใจ ตั้งจริงก่อนเปิด ENFORCE_LIMITS
function isPremiumPlan(row) {
  return row?.plan === "premium" && (!row.premium_until || new Date(row.premium_until) > new Date());
}

function fmt(n) {
  return new Intl.NumberFormat("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
}
function todayStr() {
  return new Date().toISOString().slice(0, 10);
}
function daysAgoStr(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}

const THAI_MONTHS_SHORT = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const THAI_WEEKDAYS = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];
function pad2(n) {
  return String(n).padStart(2, "0");
}
function toISODate(year, month, day) {
  return `${year}-${pad2(month + 1)}-${pad2(day)}`;
}
function addCycle(dateStr, billingType, customDays) {
  const d = new Date(dateStr + "T00:00:00");
  if (billingType === "monthly") d.setMonth(d.getMonth() + 1);
  else if (billingType === "yearly") d.setFullYear(d.getFullYear() + 1);
  else d.setDate(d.getDate() + (parseInt(customDays, 10) || 30));
  return toISODate(d.getFullYear(), d.getMonth(), d.getDate());
}
function daysUntil(dateStr) {
  const today = new Date(todayStr() + "T00:00:00");
  const target = new Date(dateStr + "T00:00:00");
  return Math.round((target - today) / 86400000);
}
function monthlyEquivalent(sub) {
  if (sub.billing_type === "monthly") return sub.amount;
  if (sub.billing_type === "yearly") return sub.amount / 12;
  return sub.amount * (30 / (sub.custom_days || 30));
}
function cycleLengthDays(sub) {
  if (sub.billing_type === "monthly") return 30;
  if (sub.billing_type === "yearly") return 365;
  return sub.custom_days || 30;
}
function fmtDMY(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}
function combineMonthWithDay(monthStr, day) {
  const [y, m] = monthStr.split("-").map(Number); // m = 1-12
  const lastDay = new Date(y, m, 0).getDate(); // วันสุดท้ายของเดือน m (Date เดือน 1-index ตรงนี้เพราะใช้ 0 = วันสุดท้ายเดือนก่อนหน้า)
  const d = Math.min(day, lastDay);
  return toISODate(y, m - 1, d);
}
function buildMonthGrid(year, month) {
  const firstDay = new Date(year, month, 1);
  const startWeekday = firstDay.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < startWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}
function fmtDateTime(isoStr) {
  if (!isoStr) return "";
  const d = new Date(isoStr);
  const datePart = d.toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
  const timePart = d.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
  return `${datePart} · ${timePart} น.`;
}
function groupLabel(dateStr, mode) {
  const d = new Date(dateStr + "T00:00:00");
  if (mode === "day") return d.toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
  if (mode === "month") return d.toLocaleDateString("th-TH", { month: "long", year: "numeric" });
  return d.toLocaleDateString("th-TH", { year: "numeric" });
}
function groupKey(dateStr, mode) {
  if (mode === "day") return dateStr;
  if (mode === "month") return dateStr.slice(0, 7);
  return dateStr.slice(0, 4);
}

// ไอคอน SVG ชุดเดียวกันทั้งแอป (สีตาม color ของข้อความรอบข้าง)
function Icon({ name, size = 22 }) {
  const paths = {
    home: <><path d="M3 11l9-8 9 8" /><path d="M5 10v10h5v-6h4v6h5V10" /></>,
    repeat: <><path d="M17 2l4 4-4 4" /><path d="M3 11V9a3 3 0 0 1 3-3h15" /><path d="M7 22l-4-4 4-4" /><path d="M21 13v2a3 3 0 0 1-3 3H3" /></>,
    more: <><circle cx="5" cy="12" r="1.3" /><circle cx="12" cy="12" r="1.3" /><circle cx="19" cy="12" r="1.3" /></>,
    calendar: <><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>,
    mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    filter: <path d="M3 5h18l-7 8v6l-4-2v-4L3 5z" />,
    chevron: <path d="M6 9l6 6 6-6" />,
    close: <path d="M6 6l12 12M18 6L6 18" />,
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
      {paths[name]}
    </svg>
  );
}

// ตัวเลือกวันที่แบบกำหนดเอง แสดงผลเป็น วัน/เดือน/ปี เสมอ ไม่ว่าเบราว์เซอร์/เครื่องจะตั้งค่าภาษาแบบไหน
// (ต่างจาก <input type="date"> ของเบราว์เซอร์ที่ถูกบังคับให้แสดงตามภาษา/ค่าเครื่องของผู้ใช้ ซึ่งคุมจากโค้ดไม่ได้ตรงๆ)
function DatePicker({ value, onChange, placeholder = "เลือกวันที่" }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => {
    const d = value ? new Date(value + "T00:00:00") : new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });

  const displayText = value
    ? (() => {
        const [y, m, d] = value.split("-").map(Number);
        return `${pad2(d)}/${pad2(m)}/${y}`;
      })()
    : placeholder;

  // ปฏิทินเด้งกลางจอ (fixed + portal ไปที่ body) เพื่อไม่ให้ล้นขอบจอมือถือ และไม่ถูก modal ตัดขอบ
  const popup = open
    ? createPortal(
        <div
          onMouseDown={() => setOpen(false)}
          style={{ position: "fixed", inset: 0, zIndex: 1100, fontFamily: "-apple-system, BlinkMacSystemFont, 'Noto Sans Thai', 'Segoe UI', Roboto, sans-serif", background: "rgba(32,48,74,0.35)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, boxSizing: "border-box" }}
        >
          <div
            onMouseDown={(e) => e.stopPropagation()}
            style={{ background: "#fff", border: "1px solid #e2d9c3", borderRadius: 12, boxShadow: "0 12px 32px rgba(32,48,74,0.25)", padding: 16, width: "100%", maxWidth: 320, boxSizing: "border-box" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <button
                type="button"
                className="et-btn"
                onClick={() => setView((v) => (v.month === 0 ? { year: v.year - 1, month: 11 } : { year: v.year, month: v.month - 1 }))}
                style={{ border: "none", background: "transparent", color: "#20304a", fontSize: 22, padding: "4px 12px" }}
              >
                ‹
              </button>
              <div style={{ fontSize: 15, fontWeight: 700, color: "#20304a" }}>
                {THAI_MONTHS_SHORT[view.month]} {view.year + 543}
              </div>
              <button
                type="button"
                className="et-btn"
                onClick={() => setView((v) => (v.month === 11 ? { year: v.year + 1, month: 0 } : { year: v.year, month: v.month + 1 }))}
                style={{ border: "none", background: "transparent", color: "#20304a", fontSize: 22, padding: "4px 12px" }}
              >
                ›
              </button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 2, marginBottom: 4 }}>
              {THAI_WEEKDAYS.map((w) => (
                <div key={w} style={{ textAlign: "center", fontSize: 12, color: "#9a8f6f", padding: "2px 0" }}>{w}</div>
              ))}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 2 }}>
              {buildMonthGrid(view.year, view.month).map((day, idx) => {
                if (day === null) return <div key={idx} />;
                const iso = toISODate(view.year, view.month, day);
                const isToday = iso === todayStr();
                const isSelected = iso === value;
                return (
                  <button
                    type="button"
                    key={idx}
                    className="et-btn"
                    onClick={() => {
                      onChange(iso);
                      setOpen(false);
                    }}
                    style={{
                      padding: "10px 0",
                      borderRadius: 8,
                      border: isToday ? "1px solid #9c7a34" : "1px solid transparent",
                      background: isSelected ? "#9c7a34" : "transparent",
                      color: isSelected ? "#fff" : "#20304a",
                      fontSize: 14,
                    }}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="et-btn"
              onClick={() => setOpen(false)}
              style={{ width: "100%", marginTop: 12, padding: "10px 0", borderRadius: 8, border: "1px solid #cbbf9e", background: "#fff", color: "#20304a", fontSize: 14 }}
            >
              ปิด
            </button>
          </div>
        </div>,
        document.body
      )
    : null;

  return (
    <div style={{ position: "relative", maxWidth: 150 }}>
      <button
        type="button"
        className="et-input et-btn"
        onClick={() => {
          if (!open) {
            const d = value ? new Date(value + "T00:00:00") : new Date();
            setView({ year: d.getFullYear(), month: d.getMonth() });
          }
          setOpen((v) => !v);
        }}
        style={{ textAlign: "left", background: "#fff", color: "#20304a" }}
      >
        {displayText}
      </button>
      {popup}
    </div>
  );
}

const UI_STATE_KEY = "bancheebao:ui-state";
function loadUiState() {
  try {
    const raw = localStorage.getItem(UI_STATE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}
function saveUiState(partial) {
  try {
    const current = loadUiState();
    localStorage.setItem(UI_STATE_KEY, JSON.stringify({ ...current, ...partial }));
  } catch (e) {}
}

export default function ExpenseTracker({ session, onLogout }) {
  const [entries, setEntries] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [type, setType] = useState(() => loadUiState().type || "expense");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState(EXPENSE_CATS[0]);
  const [note, setNote] = useState("");
  const [date, setDate] = useState(todayStr());
  const [filter, setFilter] = useState(() => loadUiState().filter || "all");
  const [groupMode, setGroupMode] = useState(() => loadUiState().groupMode || "day");
  const [selectedPeriod, setSelectedPeriod] = useState(() => loadUiState().selectedPeriod || "all");
  const [quickRange, setQuickRange] = useState(() => loadUiState().quickRange || "7d"); // "all" | "today" | "3d" | "7d"
  const [customRange, setCustomRange] = useState(() => loadUiState().customRange || null); // {start, end} | null
  const [calendarMode, setCalendarMode] = useState("single"); // "single" | "range"
  const [rangeAnchor, setRangeAnchor] = useState(null); // iso string ของวันเริ่มต้นที่กดไว้ระหว่างเลือกช่วง
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calendarView, setCalendarView] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() }; // month: 0-indexed
  });
  const calendarRef = useRef(null);
  const [catView, setCatView] = useState(() => loadUiState().catView || "expense");
  const [catCollapsed, setCatCollapsed] = useState(() => loadUiState().catCollapsed ?? (typeof window !== "undefined" && window.matchMedia("(max-width: 799px)").matches));
  // ย่อ/ขยายแต่ละบัญชีในหน้าแอดมิน: ไม่ระบุ = ย่อไว้ก่อน (ค่าเริ่มต้น), true = ย่อ, false = ขยาย
  const [adminCollapsed, setAdminCollapsed] = useState({});
  const isAdminAccountCollapsed = (email) => adminCollapsed[email] !== false;
  const [addSheetOpen, setAddSheetOpen] = useState(false); // มือถือ: ฟอร์มเพิ่มรายการเป็นแผ่นเลื่อนขึ้นจากปุ่ม +
  const [vvp, setVvp] = useState(null); // ขนาดพื้นที่มองเห็นจริงบน iOS (หักแป้นพิมพ์) ใช้จัดตำแหน่งแผ่นฟอร์มไม่ให้แป้นพิมพ์บัง
  useEffect(() => {
    if (!addSheetOpen || typeof window === "undefined" || !window.visualViewport) { setVvp(null); return; }
    const vv = window.visualViewport;
    const update = () => setVvp({ top: vv.offsetTop, height: vv.height });
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => { vv.removeEventListener("resize", update); vv.removeEventListener("scroll", update); setVvp(null); };
  }, [addSheetOpen]);
  const [filtersOpen, setFiltersOpen] = useState(false); // มือถือ: ตัวกรองพับเก็บไว้ก่อน
  const [planRow, setPlanRow] = useState(null); // แถวจาก user_plans (null = ไม่มีแถว = แผนฟรี)
  const isPremium = isPremiumPlan(planRow);
  const limitReached = (kind, count) => ENFORCE_LIMITS && !isPremium && count >= (FREE_LIMITS[kind] ?? Infinity);
  const toggleAdminAccount = (email) => setAdminCollapsed((prev) => ({ ...prev, [email]: isAdminAccountCollapsed(email) ? false : true }));
  const [categoryFilter, setCategoryFilter] = useState(() => loadUiState().categoryFilter || null);
  const [error, setError] = useState("");
  const [networkError, setNetworkError] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [pendingDeleteId, setPendingDeleteId] = useState(null);
  const [editingEntry, setEditingEntry] = useState(null); // entry object ที่กำลังแก้ไข หรือ null
  const [editType, setEditType] = useState("expense");
  const [editAmount, setEditAmount] = useState("");
  const [editCategory, setEditCategory] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editDate, setEditDate] = useState("");
  const [editError, setEditError] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  // --- ระบบแท็บ (มือถือ: แถบเมนูล่าง / เดสก์ทอป: ปุ่มบนแถบเดิม) ---
  const [activeTab, setActiveTab] = useState(() => loadUiState().activeTab || "home"); // "home" | "subscription" | "more"
  const [isMobile, setIsMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 799px)").matches);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 799px)");
    const handler = (e) => setIsMobile(e.matches);
    if (mq.addEventListener) mq.addEventListener("change", handler);
    else mq.addListener(handler);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener("change", handler);
      else mq.removeListener(handler);
    };
  }, []);

  // --- Subscription ---
  const [subscriptions, setSubscriptions] = useState([]);
  const [subsLoaded, setSubsLoaded] = useState(false);
  const [subName, setSubName] = useState("");
  const [subAmount, setSubAmount] = useState("");
  const [subBillingType, setSubBillingType] = useState("monthly"); // monthly | yearly | custom
  const [subCustomDays, setSubCustomDays] = useState("30");
  const [subStartDate, setSubStartDate] = useState(todayStr());
  const [subIsTrial, setSubIsTrial] = useState(false);
  const [subError, setSubError] = useState("");
  const [subSaving, setSubSaving] = useState(false);
  const [subDeletingId, setSubDeletingId] = useState(null);
  const [subPayingId, setSubPayingId] = useState(null);
  const [pendingPaySub, setPendingPaySub] = useState(null); // subscription ที่รอยืนยัน "จ่ายแล้ว"
  const [editingSub, setEditingSub] = useState(null); // subscription ที่กำลังแก้ไข หรือ null
  const [editSubName, setEditSubName] = useState("");
  const [editSubAmount, setEditSubAmount] = useState("");
  const [editSubBillingType, setEditSubBillingType] = useState("monthly");
  const [editSubCustomDays, setEditSubCustomDays] = useState("30");
  const [editSubStartDate, setEditSubStartDate] = useState("");
  const [editSubNextDueMonth, setEditSubNextDueMonth] = useState(""); // "YYYY-MM"
  const [editSubNextDueDay, setEditSubNextDueDay] = useState(1); // วันในเดือน คงจากค่าที่มีอยู่เดิม ไม่ให้ผู้ใช้แก้ตรงนี้ กันสับสน
  const [editSubError, setEditSubError] = useState("");
  const [editSubSaving, setEditSubSaving] = useState(false);
  const [editSubIsTrial, setEditSubIsTrial] = useState(false);

  function openEditSub(sub) {
    setEditingSub(sub);
    setEditSubName(sub.name);
    setEditSubAmount(String(sub.amount));
    setEditSubBillingType(sub.billing_type);
    setEditSubCustomDays(String(sub.custom_days || 30));
    setEditSubStartDate(sub.start_date);
    setEditSubNextDueMonth(sub.next_due_date.slice(0, 7));
    setEditSubNextDueDay(parseInt(sub.next_due_date.slice(8, 10), 10));
    setEditSubIsTrial(!!sub.is_trial);
    setEditSubError("");
  }

  function closeEditSub() {
    setEditingSub(null);
  }

  async function saveEditSub() {
    const amt = parseFloat(editSubAmount);
    if (!editSubName.trim()) {
      setEditSubError("กรอกชื่อ subscription");
      return;
    }
    if (!amt || amt <= 0) {
      setEditSubError("กรอกจำนวนเงินให้ถูกต้อง");
      return;
    }
    if (!editSubNextDueMonth) {
      setEditSubError("เลือกเดือนครบกำหนดให้ถูกต้อง");
      return;
    }
    setEditSubError("");
    setEditSubSaving(true);
    const finalNextDue = combineMonthWithDay(editSubNextDueMonth, editSubNextDueDay);
    const { data, error: updateError } = await supabase
      .from("subscriptions")
      .update({
        name: editSubName.trim(),
        amount: Math.round(amt * 100) / 100,
        billing_type: editSubBillingType,
        custom_days: editSubBillingType === "custom" ? parseInt(editSubCustomDays, 10) || 30 : null,
        start_date: editSubStartDate,
        next_due_date: finalNextDue,
        is_trial: editSubIsTrial,
      })
      .eq("id", editingSub.id)
      .select()
      .single();
    setEditSubSaving(false);
    if (updateError) {
      setEditSubError("บันทึกไม่สำเร็จ: " + updateError.message);
      return;
    }
    setSubscriptions((prev) => prev.map((s) => (s.id === data.id ? data : s)).sort((a, b) => a.next_due_date.localeCompare(b.next_due_date)));
    setEditingSub(null);
  }

  async function loadSubscriptions() {
    const { data, error: fetchError } = await supabase
      .from("subscriptions")
      .select("*")
      .eq("is_active", true)
      .order("next_due_date", { ascending: true });
    if (!fetchError) setSubscriptions(data || []);
    setSubsLoaded(true);
  }

  useEffect(() => {
    loadSubscriptions();
  }, []);

  async function loadPlan() {
    const { data, error: planError } = await supabase.from("user_plans").select("plan, premium_until").maybeSingle();
    if (!planError) setPlanRow(data); // ตารางยังไม่มี/อ่านไม่ได้ = ถือเป็นแผนฟรี ไม่แสดงข้อผิดพลาดให้ผู้ใช้
  }

  useEffect(() => {
    loadPlan();
  }, []);

  async function addSubscription() {
    const amt = parseFloat(subAmount);
    if (!subName.trim()) {
      setSubError("กรอกชื่อ subscription");
      return;
    }
    if (!amt || amt <= 0) {
      setSubError("กรอกจำนวนเงินให้ถูกต้อง");
      return;
    }
    if (limitReached("subscriptions", subscriptions.length)) {
      setSubError(`แผนฟรีเพิ่มได้สูงสุด ${FREE_LIMITS.subscriptions} รายการ`);
      return;
    }
    setSubError("");
    setSubSaving(true);
    const nextDue = addCycle(subStartDate, subBillingType, subCustomDays);
    const newSub = {
      user_id: session.user.id,
      name: subName.trim(),
      amount: Math.round(amt * 100) / 100,
      billing_type: subBillingType,
      custom_days: subBillingType === "custom" ? parseInt(subCustomDays, 10) || 30 : null,
      start_date: subStartDate,
      next_due_date: nextDue,
      is_active: true,
      is_trial: subIsTrial,
    };
    const { data, error: insertError } = await supabase
      .from("subscriptions")
      .insert(newSub)
      .select()
      .single();
    setSubSaving(false);
    if (insertError) {
      setSubError("บันทึกไม่สำเร็จ: " + insertError.message);
      return;
    }
    setSubscriptions((prev) => [...prev, data].sort((a, b) => a.next_due_date.localeCompare(b.next_due_date)));
    setSubName(""); setSubAmount(""); setSubCustomDays("30"); setSubBillingType("monthly"); setSubStartDate(todayStr()); setSubIsTrial(false);
  }

  function requestPaySubscription(sub) {
    setPendingPaySub(sub);
  }

  function cancelPaySubscription() {
    setPendingPaySub(null);
  }

  async function confirmPaySubscription() {
    const sub = pendingPaySub;
    if (!sub) return;
    setPendingPaySub(null);
    setSubPayingId(sub.id);
    const nextDue = addCycle(sub.next_due_date, sub.billing_type, sub.custom_days);
    const { data, error: updateError } = await supabase
      .from("subscriptions")
      .update({ next_due_date: nextDue, is_trial: false })
      .eq("id", sub.id)
      .select()
      .single();
    setSubPayingId(null);
    if (!updateError) {
      setSubscriptions((prev) => prev.map((s) => (s.id === sub.id ? data : s)).sort((a, b) => a.next_due_date.localeCompare(b.next_due_date)));
    }
  }

  const [pendingDeleteSub, setPendingDeleteSub] = useState(null); // subscription ที่รอยืนยันลบ

  function requestDeleteSub(sub) {
    setPendingDeleteSub(sub);
  }

  function cancelDeleteSub() {
    setPendingDeleteSub(null);
  }

  async function confirmDeleteSub() {
    const sub = pendingDeleteSub;
    if (!sub) return;
    setPendingDeleteSub(null);
    setSubDeletingId(sub.id);
    const prev = subscriptions;
    setSubscriptions((p) => p.filter((s) => s.id !== sub.id));
    const { error: deleteError } = await supabase.from("subscriptions").delete().eq("id", sub.id);
    setSubDeletingId(null);
    if (deleteError) setSubscriptions(prev);
  }

  const subMonthlyTotal = useMemo(() => subscriptions.filter((s) => !s.is_trial).reduce((sum, s) => sum + monthlyEquivalent(s), 0), [subscriptions]);

  function openEdit(entry) {
    setEditingEntry(entry);
    setEditType(entry.type);
    setEditAmount(String(entry.amount));
    setEditCategory(entry.category);
    setEditNote(entry.note || "");
    setEditDate(entry.date);
    setEditError("");
  }

  function closeEdit() {
    setEditingEntry(null);
  }

  async function saveEdit() {
    const amt = parseFloat(editAmount);
    if (!amt || amt <= 0) {
      setEditError("กรอกจำนวนเงินให้ถูกต้อง");
      return;
    }
    setEditError("");
    setEditSaving(true);
    const { data, error: updateError } = await supabase
      .from("entries")
      .update({
        type: editType,
        amount: Math.round(amt * 100) / 100,
        category: editCategory,
        note: editNote.trim(),
        date: editDate,
      })
      .eq("id", editingEntry.id)
      .select()
      .single();
    setEditSaving(false);
    if (updateError) {
      setEditError(
        isAuthError(updateError)
          ? "เซสชันหมดอายุ กรุณาออกจากระบบแล้วเข้าสู่ระบบใหม่"
          : "บันทึกการแก้ไขไม่สำเร็จ: " + updateError.message
      );
      return;
    }
    setEntries((prev) => prev.map((e) => (e.id === data.id ? data : e)));
    setEditingEntry(null);
  }
  const isAdmin = session?.user?.id === ADMIN_UID;
  const [viewMode, setViewMode] = useState(() => (isAdmin && loadUiState().viewMode === "admin" ? "admin" : "user"));
  const [adminEntries, setAdminEntries] = useState([]);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState("");
  const skipPeriodReset = useRef(true);

  async function loadAdminEntries() {
    setAdminLoading(true);
    setAdminError("");
    const { data, error: adminFetchError } = await supabase.rpc("get_admin_entries");
    if (adminFetchError) {
      setAdminError("โหลดข้อมูลแอดมินไม่สำเร็จ: " + adminFetchError.message);
    } else {
      setAdminEntries(data || []);
    }
    setAdminLoading(false);
  }

  function openAdminView() {
    setViewMode("admin");
    loadAdminEntries();
  }

  function isAuthError(err) {
    if (!err) return false;
    const msg = (err.message || "").toLowerCase();
    return err.status === 401 || msg.includes("jwt") || msg.includes("token") || msg.includes("auth");
  }

  async function loadEntries() {
    setNetworkError("");
    const { data, error: fetchError } = await supabase
      .from("entries")
      .select("*")
      .order("date", { ascending: false })
      .order("created_at", { ascending: false });
    if (fetchError) {
      setNetworkError(
        isAuthError(fetchError)
          ? "เซสชันหมดอายุ กรุณาออกจากระบบแล้วเข้าสู่ระบบใหม่"
          : "โหลดข้อมูลไม่สำเร็จ: " + fetchError.message
      );
    } else {
      setEntries(data || []);
    }
    setLoaded(true);
  }

  useEffect(() => {
    loadEntries();
  }, []);

  useEffect(() => {
    setCategory(type === "expense" ? EXPENSE_CATS[0] : INCOME_CATS[0]);
  }, [type]);

  useEffect(() => {
    if (skipPeriodReset.current) {
      skipPeriodReset.current = false;
      return;
    }
    setSelectedPeriod("all");
  }, [groupMode]);

  useEffect(() => {
    saveUiState({ type, filter, groupMode, selectedPeriod, quickRange, customRange, catView, catCollapsed, categoryFilter, activeTab, viewMode: isAdmin ? viewMode : "user" });
  }, [type, filter, groupMode, selectedPeriod, quickRange, customRange, catView, catCollapsed, categoryFilter, activeTab, viewMode, isAdmin]);

  useEffect(() => {
    if (isAdmin && viewMode === "admin") {
      loadAdminEntries();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filteredList = useMemo(() => {
    let list = [...entries];
    if (customRange) {
      list = list.filter((e) => e.date >= customRange.start && e.date <= customRange.end);
    } else if (quickRange === "today") list = list.filter((e) => e.date === todayStr());
    else if (quickRange === "3d") list = list.filter((e) => e.date >= daysAgoStr(2));
    else if (quickRange === "7d") list = list.filter((e) => e.date >= daysAgoStr(6));
    else if (selectedPeriod !== "all") list = list.filter((e) => groupKey(e.date, groupMode) === selectedPeriod);
    if (filter !== "all") list = list.filter((e) => e.type === filter);
    if (categoryFilter) list = list.filter((e) => e.type === categoryFilter.type && e.category === categoryFilter.category);
    return list;
  }, [entries, filter, groupMode, selectedPeriod, quickRange, customRange, categoryFilter]);

  const totals = useMemo(() => {
    let income = 0, expense = 0;
    for (const e of filteredList) {
      if (e.type === "income") income += e.amount;
      else expense += e.amount;
    }
    return { income, expense, balance: income - expense };
  }, [filteredList]);

  const entriesDatesSet = useMemo(() => new Set(entries.map((e) => e.date)), [entries]);

  useEffect(() => {
    if (!calendarOpen) return;
    function handleClickOutside(ev) {
      if (calendarRef.current && !calendarRef.current.contains(ev.target)) {
        setCalendarOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [calendarOpen]);

  const periodOptions = useMemo(() => {
    const map = new Map();
    for (const e of entries) {
      const key = groupKey(e.date, groupMode);
      if (!map.has(key)) map.set(key, groupLabel(e.date, groupMode));
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [entries, groupMode]);

  const grouped = useMemo(() => {
    let list = [...filteredList];
    list.sort((a, b) => (b.date + b.created_at).localeCompare(a.date + a.created_at));
    const map = new Map();
    for (const e of list) {
      const key = groupKey(e.date, groupMode);
      if (!map.has(key)) map.set(key, { key, label: groupLabel(e.date, groupMode), items: [], income: 0, expense: 0 });
      const g = map.get(key);
      g.items.push(e);
      if (e.type === "income") g.income += e.amount; else g.expense += e.amount;
    }
    return Array.from(map.values()).sort((a, b) => b.key.localeCompare(a.key));
  }, [filteredList, groupMode]);

  const pendingEntry = useMemo(
    () => entries.find((e) => e.id === pendingDeleteId) || null,
    [entries, pendingDeleteId]
  );

  const adminGrouped = useMemo(() => {
    const map = new Map();
    for (const e of adminEntries) {
      const key = e.email || e.user_id;
      if (!map.has(key)) map.set(key, { email: key, items: [], expense: 0, income: 0 });
      const g = map.get(key);
      g.items.push(e);
      if (e.type === "income") g.income += e.amount; else g.expense += e.amount;
    }
    return Array.from(map.values()).sort((a, b) => a.email.localeCompare(b.email));
  }, [adminEntries]);

  const catSummary = useMemo(() => {
    const map = new Map();
    for (const e of entries) {
      if (e.type !== catView) continue;
      map.set(e.category, (map.get(e.category) || 0) + e.amount);
    }
    const arr = Array.from(map.entries()).map(([category, amount]) => ({ category, amount }));
    arr.sort((a, b) => b.amount - a.amount);
    const max = arr.length ? arr[0].amount : 0;
    return { arr, max };
  }, [entries, catView]);

  async function addEntry() {
    const amt = parseFloat(amount);
    if (!amt || amt <= 0) {
      setError("กรอกจำนวนเงินให้ถูกต้อง");
      return;
    }
    setError("");
    setNetworkError("");
    setSaving(true);
    const newEntry = {
      user_id: session.user.id,
      type,
      amount: Math.round(amt * 100) / 100,
      category,
      note: note.trim(),
      date,
    };
    const { data, error: insertError } = await supabase
      .from("entries")
      .insert(newEntry)
      .select()
      .single();
    setSaving(false);
    if (insertError) {
      setNetworkError(
        isAuthError(insertError)
          ? "เซสชันหมดอายุ กรุณาออกจากระบบแล้วเข้าสู่ระบบใหม่"
          : "บันทึกรายการไม่สำเร็จ: " + insertError.message
      );
      return;
    }
    setEntries((prev) => [data, ...prev]);
    setAmount(""); setNote("");
    setAddSheetOpen(false);
  }

  function requestDelete(id) {
    if (deletingId) return; // กันกดลบซ้ำระหว่างที่รายการก่อนหน้ายังลบไม่เสร็จ
    setPendingDeleteId(id);
  }

  function cancelDelete() {
    setPendingDeleteId(null);
  }

  async function confirmDelete() {
    const id = pendingDeleteId;
    if (!id) return;
    setPendingDeleteId(null);
    const prevEntries = entries;
    setDeletingId(id);
    setEntries((prev) => prev.filter((e) => e.id !== id));
    setNetworkError("");
    const { error: deleteError } = await supabase.from("entries").delete().eq("id", id);
    setDeletingId(null);
    if (deleteError) {
      setNetworkError(
        isAuthError(deleteError)
          ? "เซสชันหมดอายุ กรุณาออกจากระบบแล้วเข้าสู่ระบบใหม่"
          : "ลบรายการไม่สำเร็จ: " + deleteError.message
      );
      setEntries(prevEntries);
    }
  }

  const inkColor = "#20304a";
  const paper = "#f4efe3";
  const gold = "#9c7a34";
  const catColor = catView === "expense" ? "#b0413e" : "#2f6e51";

  const renderEntryForm = (focusAmount) => (
    <>
              <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                <button className="et-btn" onClick={() => setType("expense")} style={{ flex: 1, padding: "9px 0", borderRadius: 6, border: "1px solid #cbbf9e", background: type === "expense" ? "#b0413e" : "transparent", color: type === "expense" ? "#fff" : inkColor, fontWeight: 700 }}>รายจ่าย</button>
                <button className="et-btn" onClick={() => setType("income")} style={{ flex: 1, padding: "9px 0", borderRadius: 6, border: "1px solid #cbbf9e", background: type === "income" ? "#2f6e51" : "transparent", color: type === "income" ? "#fff" : inkColor, fontWeight: 700 }}>รายรับ</button>
              </div>
              <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                <input className="et-input" type="number" inputMode="decimal" autoFocus={focusAmount} placeholder="จำนวนเงิน" value={amount} onChange={(e) => setAmount(e.target.value)} />
                <DatePicker value={date} onChange={setDate} />
              </div>
              <select className="et-select" value={category} onChange={(e) => setCategory(e.target.value)} style={{ marginBottom: 10 }}>
                {(type === "expense" ? EXPENSE_CATS : INCOME_CATS).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <input className="et-input" type="text" placeholder="โน้ต (ไม่บังคับ)" value={note} onChange={(e) => setNote(e.target.value)} style={{ marginBottom: 12 }} />
              {error && <div style={{ color: "#b0413e", fontSize: 13, marginBottom: 8 }}>{error}</div>}
              <button className="et-btn" onClick={addEntry} disabled={saving} style={{ width: "100%", padding: "11px 0", borderRadius: 6, border: "none", background: gold, color: "#fff", fontWeight: 700, fontSize: 15, opacity: saving ? 0.6 : 1, cursor: saving ? "default" : "pointer" }}>{saving ? "กำลังบันทึก..." : "บันทึกรายการ"}</button>
    </>
  );

  const periodText = (sp) => (sp.length === 10 ? fmtDMY(sp) : sp.length === 7 ? `${sp.slice(5)}/${sp.slice(0, 4)}` : sp);
  const filterSummary = [
    { today: "วันนี้", "3d": "3 วันล่าสุด", "7d": "7 วันล่าสุด" }[quickRange],
    { income: "รายรับ", expense: "รายจ่าย" }[filter],
    customRange ? `${fmtDMY(customRange.start)} - ${fmtDMY(customRange.end)}` : selectedPeriod !== "all" ? periodText(selectedPeriod) : null,
    categoryFilter ? categoryFilter.category : null,
    { day: "รายวัน", month: "รายเดือน", year: "รายปี" }[groupMode],
  ].filter(Boolean).join(" · ");

  if (!loaded) {
    return (
      <div style={{ fontFamily: "-apple-system, BlinkMacSystemFont, 'Noto Sans Thai', 'Segoe UI', Roboto, sans-serif", background: paper, minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", color: inkColor }}>
        กำลังโหลดข้อมูล...
      </div>
    );
  }

  return (
    <div style={{ fontFamily: "-apple-system, BlinkMacSystemFont, 'Noto Sans Thai', 'Segoe UI', Roboto, sans-serif", background: paper, minHeight: "100vh", padding: "20px 14px", color: inkColor, boxSizing: "border-box", WebkitFontSmoothing: "antialiased", MozOsxFontSmoothing: "grayscale" }}>
      <style>{`
        * { -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; text-rendering: optimizeLegibility; }
        .et-wrap { max-width: 980px; margin: 0 auto; }
        .et-grid { display: grid; grid-template-columns: 1fr; gap: 20px; }
        @media (min-width: 800px) {
          .et-grid { grid-template-columns: 340px 1fr; align-items: start; }
        }
        .et-input { width: 100%; padding: 10px 11px; border-radius: 6px; border: 1px solid #cbbf9e; font-family: inherit; box-sizing: border-box; font-size: 15px; }
        .et-select { width: 100%; padding: 10px 32px 10px 11px; border-radius: 6px; border: 1px solid #cbbf9e; font-family: inherit; box-sizing: border-box; font-size: 15px; appearance: none; background: #fff url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%2320304a' stroke-width='2'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E") no-repeat right 11px center; }
        .et-btn { cursor: pointer; font-family: inherit; }
        .et-bottomnav { display: none; }
        .et-fab { display: none; }
        @media (max-width: 799px) { .et-input, .et-select { font-size: 16px; } }
        @media (max-width: 799px) {
          .et-bottomnav {
            display: flex; position: fixed; left: 0; right: 0; bottom: 0; z-index: 900;
            background: #fff; border-top: 1px solid #e2d9c3; padding: 6px 4px calc(6px + env(safe-area-inset-bottom));
            box-shadow: 0 -2px 10px rgba(32,48,74,0.08);
          }
          .et-wrap { padding-bottom: 140px; }
          .et-fab {
            display: flex; position: fixed; right: 16px; bottom: calc(78px + env(safe-area-inset-bottom)); z-index: 850;
            width: 56px; height: 56px; border-radius: 50%; border: none; background: #9c7a34; color: #fff;
            align-items: center; justify-content: center; box-shadow: 0 6px 16px rgba(32,48,74,0.3); transition: transform 0.12s;
          }
          .et-fab:active { transform: scale(0.92); }
        }
        .et-navbtn { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 6px 0; border: none; background: transparent; font-family: inherit; font-size: 11px; }
        .et-sheet-overlay { position: fixed; inset: 0; background: rgba(32,48,74,0.55); display: flex; align-items: center; justify-content: center; z-index: 1000; padding: 12px; box-sizing: border-box; animation: et-fade-in 0.15s ease-out; }
        .et-sheet { background: #fff; width: 100%; max-width: 520px; border-radius: 16px; padding: 16px; box-sizing: border-box; max-height: 100%; overflow-y: auto; box-shadow: 0 8px 32px rgba(32,48,74,0.3); animation: et-slide-up 0.22s ease-out; }
        @keyframes et-slide-up { from { transform: translateY(16px) scale(0.97); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
        .et-modal-overlay { position: fixed; inset: 0; background: rgba(32,48,74,0.55); display: flex; align-items: center; justify-content: center; z-index: 1000; padding: 16px; box-sizing: border-box; animation: et-fade-in 0.15s ease-out; }
        .et-modal-card { background: #fff; border-radius: 12px; max-width: 360px; width: 100%; padding: 24px; box-sizing: border-box; box-shadow: 0 12px 32px rgba(32,48,74,0.25); animation: et-pop-in 0.18s ease-out; }
        @keyframes et-fade-in { from { opacity: 0; } to { opacity: 1; } }
        @keyframes et-pop-in { from { opacity: 0; transform: scale(0.96) translateY(4px); } to { opacity: 1; transform: scale(1) translateY(0); } }
      `}</style>
      <div className="et-wrap">
        {session && (!isMobile || viewMode === "admin") && (
          <div style={{ display: "flex", justifyContent: isMobile ? "flex-start" : "flex-end", alignItems: "center", gap: 12, marginBottom: 8, fontSize: 13 }}>
            {viewMode !== "admin" && !isMobile && (
              <button
                className="et-btn"
                onClick={() => setActiveTab(activeTab === "subscription" ? "home" : "subscription")}
                style={{ border: "1px solid #9c7a34", background: activeTab === "subscription" ? "#9c7a34" : "#fff", color: activeTab === "subscription" ? "#fff" : "#9c7a34", borderRadius: 6, padding: "5px 12px", fontSize: 13, fontWeight: 700 }}
              >
                {activeTab === "subscription" ? "กลับหน้าหลัก" : "Subscription"}
              </button>
            )}
            {isAdmin && (
              <button
                className="et-btn"
                onClick={() => (viewMode === "admin" ? setViewMode("user") : openAdminView())}
                style={{ border: "1px solid #9c7a34", background: viewMode === "admin" ? "#9c7a34" : "#fff", color: viewMode === "admin" ? "#fff" : "#9c7a34", borderRadius: 6, padding: "5px 12px", fontSize: 13, fontWeight: 700 }}
              >
                {viewMode === "admin" ? "กลับหน้าหลัก" : "มุมมองแอดมิน"}
              </button>
            )}
            {!isMobile && (
              <>
                <span style={{ color: "#5a5240" }}>{session.user?.email}</span>
                <button
                  className="et-btn"
                  onClick={onLogout}
                  style={{ border: "1px solid #cbbf9e", background: "#fff", color: inkColor, borderRadius: 6, padding: "5px 12px", fontSize: 13 }}
                >
                  ออกจากระบบ
                </button>
              </>
            )}
          </div>
        )}
        <div style={{ textAlign: "center", marginBottom: 20 }}>
          <div style={{ fontSize: 12, letterSpacing: 3, color: gold, marginBottom: 4 }}>BANCHEEBAO · สมุดบัญชี</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{viewMode === "admin" ? "มุมมองแอดมิน · ทุกรายการ" : activeTab === "subscription" ? "Subscription" : activeTab === "more" ? "เพิ่มเติม" : "บัญชีรายรับรายจ่าย"}</div>
        </div>


        {viewMode === "admin" ? (
          <div>
            {adminError && (
              <div style={{ background: "#fdecea", border: "1px solid #e19a92", color: "#b0413e", borderRadius: 8, padding: "10px 14px", marginBottom: 16, fontSize: 13 }}>
                {adminError}
              </div>
            )}
            {adminLoading && (
              <div style={{ textAlign: "center", padding: 24, color: "#9a8f6f", fontSize: 14 }}>กำลังโหลดข้อมูลทุกบัญชี...</div>
            )}
            {!adminLoading && !adminError && adminEntries.length === 0 && (
              <div style={{ background: "#fff", border: "1px solid #e2d9c3", borderRadius: 10, padding: 24, textAlign: "center", color: "#9a8f6f", fontSize: 14 }}>
                ยังไม่มีรายการในระบบ
              </div>
            )}
            {!adminLoading && adminEntries.length > 0 && adminGrouped.map((g) => {
              const collapsed = isAdminAccountCollapsed(g.email);
              return (
                <div key={g.email} style={{ marginBottom: 20 }}>
                  <div
                    style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", padding: "0 4px", marginBottom: 6, cursor: "pointer" }}
                    onClick={() => toggleAdminAccount(g.email)}
                  >
                    <span style={{ fontSize: 14, fontWeight: 700, color: inkColor, display: "flex", alignItems: "center", gap: 6 }}>
                      <span style={{ fontSize: 11, color: "#9a8f6f", transform: collapsed ? "rotate(-90deg)" : "rotate(0deg)", transition: "transform 0.15s", display: "inline-block" }}><Icon name="chevron" size={14} /></span>
                      <Icon name="mail" size={16} /> {g.email} <span style={{ fontSize: 12, color: "#9a8f6f", fontWeight: 400 }}>({g.items.length})</span>
                    </span>
                    <span style={{ fontSize: 12, color: "#7a7259" }}>
                      <span style={{ color: "#2f6e51" }}>+{fmt(g.income)}</span>{"  "}
                      <span style={{ color: "#b0413e" }}>-{fmt(g.expense)}</span>
                    </span>
                  </div>
                  {!collapsed && (
                    <div style={{ background: "#fff", border: "1px solid #e2d9c3", borderRadius: 10, overflow: "hidden" }}>
                      {g.items.map((e, i) => (
                        <div key={e.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "11px 16px", borderTop: i === 0 ? "none" : "1px dashed #e2d9c3" }}>
                          <div>
                            <div style={{ fontSize: 14, fontWeight: 700 }}>{e.category}</div>
                            <div style={{ fontSize: 12, color: "#9a8f6f" }}>{e.note} {fmtDateTime(e.created_at)}</div>
                          </div>
                          <div style={{ fontSize: 15, fontWeight: 700, color: e.type === "income" ? "#2f6e51" : "#b0413e" }}>
                            {e.type === "income" ? "+" : "-"}{fmt(e.amount)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : activeTab === "subscription" ? (
          <div>
            <div style={{ background: inkColor, color: paper, borderRadius: 10, padding: "18px 20px", marginBottom: 16 }}>
              <div style={{ fontSize: 11, opacity: 0.7 }}>ยอดรวมต่อเดือน (โดยประมาณ)</div>
              <div style={{ fontSize: 24, color: gold }}>{fmt(subMonthlyTotal)} ฿ / เดือน</div>
              <div style={{ fontSize: 11, opacity: 0.6, marginTop: 4 }}>แยกเป็นอิสระ ไม่นับรวมกับยอดรายจ่ายจริง จนกว่าจะกด "จ่ายแล้ว"</div>
            </div>

            <div style={{ background: "#fff", border: "1px solid #e2d9c3", borderRadius: 10, padding: 16, marginBottom: 16 }}>
              <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 10 }}>เพิ่ม Subscription</div>
              <input className="et-input" type="text" placeholder="ชื่อ เช่น Netflix" value={subName} onChange={(e) => setSubName(e.target.value)} style={{ marginBottom: 10 }} />
              <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                <input className="et-input" type="number" placeholder="จำนวนเงิน" value={subAmount} onChange={(e) => setSubAmount(e.target.value)} />
                <DatePicker value={subStartDate} onChange={setSubStartDate} />
              </div>
              <select className="et-select" value={subBillingType} onChange={(e) => setSubBillingType(e.target.value)} style={{ marginBottom: 10 }}>
                <option value="monthly">รายเดือน</option>
                <option value="yearly">รายปี</option>
                <option value="custom">กำหนดวันเอง</option>
              </select>
              {subBillingType === "custom" && (
                <input className="et-input" type="number" placeholder="จำนวนวันต่อรอบ เช่น 30" value={subCustomDays} onChange={(e) => setSubCustomDays(e.target.value)} style={{ marginBottom: 10 }} />
              )}
              {subError && <div style={{ color: "#b0413e", fontSize: 13, marginBottom: 8 }}>{subError}</div>}
              <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, fontSize: 13, cursor: "pointer" }}>
                <input type="checkbox" checked={subIsTrial} onChange={(e) => setSubIsTrial(e.target.checked)} />
                ทดลองใช้ฟรี (Free Trial) — ไม่นับรวมในยอดรวมต่อเดือน
              </label>
              <button className="et-btn" onClick={addSubscription} disabled={subSaving} style={{ width: "100%", padding: "11px 0", borderRadius: 6, border: "none", background: gold, color: "#fff", fontWeight: 700, fontSize: 15, opacity: subSaving ? 0.6 : 1 }}>
                {subSaving ? "กำลังบันทึก..." : "เพิ่ม Subscription"}
              </button>
            </div>

            {subsLoaded && subscriptions.length === 0 && (
              <div style={{ background: "#fff", border: "1px solid #e2d9c3", borderRadius: 10, padding: 24, textAlign: "center", color: "#9a8f6f", fontSize: 14 }}>
                ยังไม่มี subscription เริ่มเพิ่มรายการแรกได้เลย
              </div>
            )}
            {subscriptions.length > 0 && (
              <div style={{ background: "#fff", border: "1px solid #e2d9c3", borderRadius: 10, overflow: "hidden" }}>
                {subscriptions.map((s, i) => {
                  const dLeft = daysUntil(s.next_due_date);
                  const isDueToday = dLeft <= 0;
                  const isNear = dLeft > 0 && dLeft <= 3;
                  const cycleLen = cycleLengthDays(s);
                  const progressPct = Math.max(0, Math.min(100, ((cycleLen - dLeft) / cycleLen) * 100));
                  const barColor = isDueToday ? "#b0413e" : isNear ? "#9c7a34" : "#7a9b7a";
                  return (
                    <div key={s.id} style={{ padding: "14px 16px", borderTop: i === 0 ? "none" : "1px dashed #e2d9c3", background: isDueToday ? "#fdecea" : isNear ? "#fdf6e3" : "transparent" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 8 }}>
                        <div style={{ cursor: "pointer" }} onClick={() => openEditSub(s)}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <div style={{ fontSize: 14, fontWeight: 700, textDecoration: "underline", textDecorationColor: "#e2d9c3", textUnderlineOffset: 3 }}>{s.name}</div>
                            {s.is_trial && (
                              <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 6px", borderRadius: 8, background: "#e8dfc8", color: "#9c7a34" }}>ทดลองฟรี</span>
                            )}
                          </div>
                          <div style={{ fontSize: 11, color: "#b0a688", marginTop: 2 }}>
                            {s.billing_type === "monthly" ? "รายเดือน" : s.billing_type === "yearly" ? "รายปี" : `ทุก ${s.custom_days} วัน`}
                          </div>
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6 }}>
                          <div style={{ fontSize: 15, fontWeight: 700 }}>{fmt(s.amount)} ฿</div>
                          <div style={{ display: "flex", gap: 6 }}>
                            <button className="et-btn" onClick={() => requestPaySubscription(s)} disabled={subPayingId === s.id} style={{ fontSize: 12, padding: "9px 14px", borderRadius: 16, border: "1px solid #2f6e51", background: "transparent", color: "#2f6e51" }}>{s.is_trial ? "ต่ออายุ" : "จ่ายแล้ว"}</button>
                            <button className="et-btn" onClick={() => requestDeleteSub(s)} disabled={subDeletingId === s.id} aria-label="ลบ" style={{ border: "none", background: "transparent", color: "#b0a688", fontSize: 22, lineHeight: 1, minWidth: 40, minHeight: 40 }}><Icon name="close" size={18} /></button>
                          </div>
                        </div>
                      </div>
                      <div style={{ fontSize: isDueToday ? 20 : 17, fontWeight: 700, color: isDueToday ? "#b0413e" : isNear ? "#9c7a34" : inkColor, marginBottom: 4 }}>
                        {isDueToday
                          ? (dLeft === 0 ? (s.is_trial ? "วันนี้ทดลองฟรีหมดอายุ!" : "วันนี้ต้องจ่าย!") : `เลยกำหนด ${Math.abs(dLeft)} วัน`)
                          : `เหลืออีก ${dLeft} วัน${s.is_trial ? " (ทดลองฟรีจะหมดอายุ)" : ""}`}
                      </div>
                      <div style={{ height: 8, background: "#efe9d8", borderRadius: 4, overflow: "hidden", marginBottom: 4 }}>
                        <div style={{ height: "100%", width: `${progressPct}%`, background: barColor, borderRadius: 4, transition: "width 0.2s" }} />
                      </div>
                      <div style={{ fontSize: 11, color: "#9a8f6f" }}>ครบกำหนด: {fmtDMY(s.next_due_date)}</div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : activeTab === "more" ? (
          <div style={{ background: "#fff", border: "1px solid #e2d9c3", borderRadius: 10, overflow: "hidden" }}>
            <div style={{ padding: "14px 16px", borderBottom: "1px dashed #e2d9c3", fontSize: 14, color: "#5a5240" }}>
              บัญชี: {session.user?.email}
            </div>
            <div style={{ padding: "14px 16px", borderBottom: "1px dashed #e2d9c3", fontSize: 14, color: "#5a5240", display: "flex", justifyContent: "space-between", gap: 12 }}>
              <span>แผนของคุณ</span>
              <span style={{ fontWeight: 700, color: isPremium ? gold : inkColor, textAlign: "right" }}>
                {isPremium
                  ? `Premium${planRow.premium_until ? " · ถึง " + fmtDMY(planRow.premium_until.slice(0, 10)) : ""}`
                  : ENFORCE_LIMITS ? "ฟรี" : "ช่วงเปิดตัว · ใช้ได้ไม่จำกัด"}
              </span>
            </div>
            <div style={{ padding: "14px 16px", borderBottom: "1px dashed #e2d9c3", fontSize: 14, color: "#5a5240", display: "flex", justifyContent: "space-between", gap: 12 }}>
              <span>เวอร์ชันแอป</span>
              <span style={{ color: "#9a8f6f" }}>{APP_BUILD}</span>
            </div>
            {isAdmin && (
              <button className="et-btn" onClick={() => { openAdminView(); }} style={{ width: "100%", textAlign: "left", padding: "14px 16px", borderBottom: "1px dashed #e2d9c3", border: "none", background: "transparent", fontSize: 14, color: inkColor, fontWeight: 700 }}>
                มุมมองแอดมิน
              </button>
            )}
            <button className="et-btn" onClick={onLogout} style={{ width: "100%", textAlign: "left", padding: "14px 16px", border: "none", background: "transparent", fontSize: 14, color: "#b0413e", fontWeight: 700 }}>
              ออกจากระบบ
            </button>
          </div>
        ) : (
        <>
        {networkError && (
          <div style={{ background: "#fdecea", border: "1px solid #e19a92", color: "#b0413e", borderRadius: 8, padding: "10px 14px", marginBottom: 16, fontSize: 13 }}>
            {networkError}
          </div>
        )}

        <div className="et-grid">
          <div>
            <div style={{ background: inkColor, color: paper, borderRadius: 10, padding: "18px 20px", marginBottom: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <div>
                  <div style={{ fontSize: 11, opacity: 0.7 }}>รายรับ</div>
                  <div style={{ fontSize: 17, color: "#8fd19e" }}>+{fmt(totals.income)}</div>
                </div>
                <div>
                  <div style={{ fontSize: 11, opacity: 0.7, textAlign: "right" }}>รายจ่าย</div>
                  <div style={{ fontSize: 17, color: "#e19a92", textAlign: "right" }}>-{fmt(totals.expense)}</div>
                </div>
              </div>
              <div style={{ borderTop: "1px dashed rgba(244,239,227,0.3)", margin: "12px 0" }} />
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                <span style={{ fontSize: 12, opacity: 0.8 }}>ยอดคงเหลือ</span>
                <span style={{ fontSize: 24, color: gold }}>{fmt(totals.balance)} ฿</span>
              </div>
            </div>

            {!isMobile && (
              <div style={{ background: "#fff", border: "1px solid #e2d9c3", borderRadius: 10, padding: 16, marginBottom: 16 }}>
                {renderEntryForm(false)}
              </div>
            )}

            <div style={{ background: "#fff", border: "1px solid #e2d9c3", borderRadius: 10, padding: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: catCollapsed ? 0 : 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }} onClick={() => setCatCollapsed(!catCollapsed)}>
                  <span style={{ fontSize: 14, fontWeight: 700 }}>สรุปตามหมวดหมู่</span>
                  <span style={{ fontSize: 11, color: "#9a8f6f", transform: catCollapsed ? "rotate(-90deg)" : "rotate(0deg)", transition: "transform 0.15s", display: "inline-block" }}><Icon name="chevron" size={14} /></span>
                </div>
                {!catCollapsed && (
                <div style={{ display: "flex", gap: 4 }}>
                  <button className="et-btn" onClick={() => setCatView("expense")} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 14, border: "1px solid #cbbf9e", background: catView === "expense" ? "#b0413e" : "transparent", color: catView === "expense" ? "#fff" : inkColor }}>จ่าย</button>
                  <button className="et-btn" onClick={() => setCatView("income")} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 14, border: "1px solid #cbbf9e", background: catView === "income" ? "#2f6e51" : "transparent", color: catView === "income" ? "#fff" : inkColor }}>รับ</button>
                </div>
                )}
              </div>
              {!catCollapsed && <>
              {catSummary.arr.length === 0 && <div style={{ fontSize: 13, color: "#9a8f6f" }}>ยังไม่มีข้อมูล</div>}
              {catSummary.arr.map((c) => {
                const isActive = categoryFilter && categoryFilter.type === catView && categoryFilter.category === c.category;
                return (
                <div
                  key={c.category}
                  onClick={() => setCategoryFilter(isActive ? null : { type: catView, category: c.category })}
                  style={{ marginBottom: 8, cursor: "pointer", padding: "4px 6px", margin: "-4px -6px 4px -6px", borderRadius: 6, background: isActive ? "#f0e4c4" : "transparent" }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 3 }}>
                    <span style={{ fontWeight: isActive ? 700 : 400, color: isActive ? gold : inkColor }}>{isActive ? "● " : ""}{c.category}</span>
                    <span style={{ fontWeight: 700 }}>{fmt(c.amount)}</span>
                  </div>
                  <div style={{ height: 6, background: "#efe9d8", borderRadius: 3, overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${catSummary.max ? (c.amount / catSummary.max) * 100 : 0}%`, background: catColor, borderRadius: 3 }} />
                  </div>
                </div>
                );
              })}
              {categoryFilter && (
                <button
                  className="et-btn"
                  onClick={() => setCategoryFilter(null)}
                  style={{ marginTop: 4, fontSize: 12, padding: "4px 10px", borderRadius: 14, border: "1px solid #cbbf9e", background: "transparent", color: inkColor }}
                >
                  ล้างตัวกรองหมวดหมู่
                </button>
              )}
              </>}
            </div>
          </div>

          <div>
            {isMobile && (
              <button
                className="et-btn"
                onClick={() => setFiltersOpen((v) => !v)}
                aria-expanded={filtersOpen}
                style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "11px 14px", borderRadius: 10, border: "1px solid #e2d9c3", background: "#fff", color: inkColor, fontSize: 13, marginBottom: 10 }}
              >
                <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <Icon name="filter" size={16} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{filterSummary}</span>
                </span>
                <span style={{ color: "#9a8f6f", transform: filtersOpen ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.15s", display: "inline-flex" }}><Icon name="chevron" size={16} /></span>
              </button>
            )}
            {(!isMobile || filtersOpen) && (<>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
              <span style={{ fontSize: 12, color: "#9a8f6f", alignSelf: "center", marginRight: 2 }}>แสดง:</span>
              {[["today", "วันนี้"], ["3d", "3 วันล่าสุด"], ["7d", "7 วันล่าสุด"], ["all", "ทั้งหมด"]].map(([k, l]) => (
                <button key={k} className="et-btn" onClick={() => { setQuickRange(k); setSelectedPeriod("all"); setCustomRange(null); setCategoryFilter(null); }} style={{ padding: "5px 12px", borderRadius: 20, border: "1px solid #cbbf9e", background: quickRange === k ? inkColor : "transparent", color: quickRange === k ? "#fff" : inkColor, fontSize: 12 }}>{l}</button>
              ))}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
              {[["all", "ทั้งหมด"], ["income", "รายรับ"], ["expense", "รายจ่าย"]].map(([k, l]) => (
                <button key={k} className="et-btn" onClick={() => { setFilter(k); setCategoryFilter(null); }} style={{ padding: "6px 14px", borderRadius: 20, border: "1px solid #cbbf9e", background: filter === k ? inkColor : "transparent", color: filter === k ? "#fff" : inkColor, fontSize: 13 }}>{l}</button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 6, alignItems: "flex-start", flexWrap: "wrap", marginBottom: 12 }}>
                {[["day", "รายวัน"], ["month", "รายเดือน"], ["year", "รายปี"]].map(([k, l]) => (
                  <button key={k} className="et-btn" onClick={() => setGroupMode(k)} style={{ padding: "6px 14px", borderRadius: 20, border: "1px solid #cbbf9e", background: groupMode === k ? gold : "transparent", color: groupMode === k ? "#fff" : inkColor, fontSize: 13 }}>{l}</button>
                ))}
                {groupMode === "day" ? (
                  <div ref={calendarRef} style={{ position: "relative" }}>
                    <button
                      className="et-btn"
                      onClick={() => {
                        if (!calendarOpen) {
                          const anchorDate = customRange ? customRange.start : selectedPeriod !== "all" ? selectedPeriod : null;
                          if (anchorDate) {
                            const d = new Date(anchorDate + "T00:00:00");
                            setCalendarView({ year: d.getFullYear(), month: d.getMonth() });
                          }
                        }
                        setCalendarOpen((v) => !v);
                      }}
                      style={{ padding: "6px 14px", borderRadius: 20, border: "1px solid #cbbf9e", background: (selectedPeriod !== "all" || customRange) ? gold : "transparent", color: (selectedPeriod !== "all" || customRange) ? "#fff" : inkColor, fontSize: 13, display: "flex", alignItems: "center", gap: 6 }}
                    >
                      <Icon name="calendar" size={16} /> {customRange ? `${groupLabel(customRange.start, "day")} - ${groupLabel(customRange.end, "day")}` : selectedPeriod === "all" ? "ทุกวัน" : groupLabel(selectedPeriod, "day")}
                    </button>
                    {calendarOpen && (
                      <div style={{ position: "absolute", top: "calc(100% + 6px)", right: 0, zIndex: 50, background: "#fff", border: "1px solid #e2d9c3", borderRadius: 10, boxShadow: "0 8px 24px rgba(32,48,74,0.18)", padding: 14, width: 260 }}>
                        <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
                          <button className="et-btn" onClick={() => { setCalendarMode("single"); setRangeAnchor(null); }} style={{ flex: 1, padding: "5px 0", borderRadius: 6, border: "1px solid #cbbf9e", background: calendarMode === "single" ? inkColor : "transparent", color: calendarMode === "single" ? "#fff" : inkColor, fontSize: 12 }}>วันเดียว</button>
                          <button className="et-btn" onClick={() => { setCalendarMode("range"); setRangeAnchor(null); }} style={{ flex: 1, padding: "5px 0", borderRadius: 6, border: "1px solid #cbbf9e", background: calendarMode === "range" ? inkColor : "transparent", color: calendarMode === "range" ? "#fff" : inkColor, fontSize: 12 }}>ช่วงวันที่</button>
                        </div>
                        {calendarMode === "range" && (
                          <div style={{ fontSize: 11, color: "#9a8f6f", marginBottom: 8, textAlign: "center" }}>
                            {rangeAnchor ? `เลือกวันสิ้นสุด (เริ่ม ${groupLabel(rangeAnchor, "day")})` : "เลือกวันเริ่มต้น"}
                          </div>
                        )}
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                          <button className="et-btn" onClick={() => setCalendarView((v) => v.month === 0 ? { year: v.year - 1, month: 11 } : { year: v.year, month: v.month - 1 })} style={{ border: "none", background: "transparent", color: inkColor, fontSize: 16, padding: 4 }}>‹</button>
                          <div style={{ fontSize: 14, fontWeight: 700, color: inkColor }}>
                            {THAI_MONTHS_SHORT[calendarView.month]} {calendarView.year + 543}
                          </div>
                          <button className="et-btn" onClick={() => setCalendarView((v) => v.month === 11 ? { year: v.year + 1, month: 0 } : { year: v.year, month: v.month + 1 })} style={{ border: "none", background: "transparent", color: inkColor, fontSize: 16, padding: 4 }}>›</button>
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 2, marginBottom: 4 }}>
                          {THAI_WEEKDAYS.map((w) => (
                            <div key={w} style={{ textAlign: "center", fontSize: 11, color: "#9a8f6f", padding: "2px 0" }}>{w}</div>
                          ))}
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 2 }}>
                          {buildMonthGrid(calendarView.year, calendarView.month).map((day, idx) => {
                            if (day === null) return <div key={idx} />;
                            const iso = toISODate(calendarView.year, calendarView.month, day);
                            const isToday = iso === todayStr();
                            const hasEntry = entriesDatesSet.has(iso);
                            const isSingleSelected = calendarMode === "single" && selectedPeriod === iso;
                            const isRangeAnchor = calendarMode === "range" && rangeAnchor === iso;
                            const inRange = calendarMode === "range" && customRange && iso >= customRange.start && iso <= customRange.end;
                            const isRangeEdge = calendarMode === "range" && customRange && (iso === customRange.start || iso === customRange.end);
                            const isSelected = isSingleSelected || isRangeAnchor || isRangeEdge;
                            return (
                              <button
                                key={idx}
                                className="et-btn"
                                onClick={() => {
                                  if (calendarMode === "single") {
                                    setSelectedPeriod(iso);
                                    setQuickRange("all");
                                    setCustomRange(null);
                                    setCategoryFilter(null);
                                    setCalendarOpen(false);
                                  } else {
                                    if (!rangeAnchor) {
                                      setRangeAnchor(iso);
                                    } else {
                                      const start = iso < rangeAnchor ? iso : rangeAnchor;
                                      const end = iso < rangeAnchor ? rangeAnchor : iso;
                                      setCustomRange({ start, end });
                                      setQuickRange("all");
                                      setSelectedPeriod("all");
                                      setCategoryFilter(null);
                                      setRangeAnchor(null);
                                      setCalendarOpen(false);
                                    }
                                  }
                                }}
                                style={{
                                  aspectRatio: "1",
                                  border: isToday && !isSelected ? "1px solid #9c7a34" : "1px solid transparent",
                                  borderRadius: inRange && !isRangeEdge ? 0 : 6,
                                  background: isSelected ? gold : inRange ? "#f0e4c4" : "transparent",
                                  color: isSelected ? "#fff" : inkColor,
                                  fontSize: 12,
                                  position: "relative",
                                  padding: 0,
                                }}
                              >
                                {day}
                                {hasEntry && !isSelected && (
                                  <span style={{ position: "absolute", bottom: 2, left: "50%", transform: "translateX(-50%)", width: 4, height: 4, borderRadius: "50%", background: "#9c7a34" }} />
                                )}
                              </button>
                            );
                          })}
                        </div>
                        <button
                          className="et-btn"
                          onClick={() => { setSelectedPeriod("all"); setCustomRange(null); setCategoryFilter(null); setRangeAnchor(null); setCalendarOpen(false); }}
                          style={{ width: "100%", marginTop: 10, padding: "7px 0", borderRadius: 6, border: "1px solid #cbbf9e", background: "transparent", color: inkColor, fontSize: 13 }}
                        >
                          ทั้งหมด (ล้างตัวเลือก)
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <select
                    className="et-select"
                    value={selectedPeriod}
                    onChange={(e) => { setSelectedPeriod(e.target.value); setQuickRange("all"); setCustomRange(null); setCategoryFilter(null); }}
                    style={{ width: "auto", minWidth: 140, padding: "6px 30px 6px 12px", fontSize: 13 }}
                  >
                    <option value="all">ทุกช่วงเวลา</option>
                    {periodOptions.map(([key, label]) => (
                      <option key={key} value={key}>{label}</option>
                    ))}
                  </select>
                )}
              </div>
            </>)}

            {entries.length > 0 && grouped.length === 0 && (
              <div style={{ background: "#fff", border: "1px solid #e2d9c3", borderRadius: 10, padding: 24, textAlign: "center", color: "#9a8f6f", fontSize: 14, marginBottom: 16 }}>
                ไม่มีรายการในช่วงเวลาที่เลือก ลองเปลี่ยนตัวกรอง "แสดง" หรือ "ช่วงเวลา" ดูครับ
              </div>
            )}

            {entries.length === 0 && (
              <div style={{ background: "#fff", border: "1px solid #e2d9c3", borderRadius: 10, padding: 24, textAlign: "center", color: "#9a8f6f", fontSize: 14 }}>
                {isMobile ? "ยังไม่มีรายการ กดปุ่ม + มุมขวาล่างเพื่อบันทึกรายการแรก" : "ยังไม่มีรายการ เริ่มบันทึกรายการแรกได้เลย"}
              </div>
            )}

            {grouped.map((g) => (
              <div key={g.key} style={{ marginBottom: 16 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", padding: "0 4px", marginBottom: 6 }}>
                  <span style={{ fontSize: 14, fontWeight: 700, color: gold }}>{g.label}</span>
                  <span style={{ fontSize: 12, color: "#7a7259" }}>
                    <span style={{ color: "#2f6e51" }}>+{fmt(g.income)}</span>{"  "}
                    <span style={{ color: "#b0413e" }}>-{fmt(g.expense)}</span>
                  </span>
                </div>
                <div style={{ background: "#fff", border: "1px solid #e2d9c3", borderRadius: 10, overflow: "hidden" }}>
                  {g.items.map((e, i) => (
                    <div key={e.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "11px 16px", borderTop: i === 0 ? "none" : "1px dashed #e2d9c3" }}>
                      <div style={{ cursor: "pointer" }} onClick={() => openEdit(e)}>
                        <div style={{ fontSize: 14, fontWeight: 700, color: inkColor, textDecoration: "underline", textDecorationColor: "#e2d9c3", textUnderlineOffset: 3 }}>{e.category}</div>
                        <div style={{ fontSize: 12, color: "#9a8f6f" }}>{e.note}</div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <div style={{ fontSize: 15, fontWeight: 700, color: e.type === "income" ? "#2f6e51" : "#b0413e" }}>
                          {e.type === "income" ? "+" : "-"}{fmt(e.amount)}
                        </div>
                        <button className="et-btn" onClick={() => requestDelete(e.id)} disabled={deletingId !== null} aria-label="ลบรายการ" style={{ border: "none", background: "transparent", color: "#b0a688", fontSize: 22, lineHeight: 1, minWidth: 40, minHeight: 40, margin: "-8px -8px -8px 0", opacity: deletingId === e.id ? 0.4 : deletingId !== null ? 0.7 : 1, cursor: deletingId !== null ? "default" : "pointer" }}><Icon name="close" size={18} /></button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div style={{ textAlign: "center", fontSize: 11, color: "#b0a688", marginTop: 16 }}>
          ข้อมูลถูกบันทึกไว้ในระบบฐานข้อมูลของคุณโดยอัตโนมัติ
        </div>
        </>
        )}
      </div>

      {session && isMobile && viewMode !== "admin" && (
        <div className="et-bottomnav">
          <button className="et-navbtn" onClick={() => setActiveTab("home")} style={{ color: activeTab === "home" ? gold : "#9a8f6f", fontWeight: activeTab === "home" ? 700 : 400 }}>
            <Icon name="home" />
            หน้าหลัก
          </button>
          <button className="et-navbtn" onClick={() => setActiveTab("subscription")} style={{ color: activeTab === "subscription" ? gold : "#9a8f6f", fontWeight: activeTab === "subscription" ? 700 : 400 }}>
            <Icon name="repeat" />
            Subscription
          </button>
          <button className="et-navbtn" onClick={() => setActiveTab("more")} style={{ color: activeTab === "more" ? gold : "#9a8f6f", fontWeight: activeTab === "more" ? 700 : 400 }}>
            <Icon name="more" />
            เพิ่มเติม
          </button>
        </div>
      )}

      {session && isMobile && viewMode !== "admin" && activeTab === "home" && !addSheetOpen && (
        <button className="et-fab et-btn" aria-label="เพิ่มรายการ" onClick={() => { setError(""); setAddSheetOpen(true); }}>
          <Icon name="plus" size={26} />
        </button>
      )}

      {session && isMobile && viewMode !== "admin" && activeTab === "home" && addSheetOpen && (
        <div className="et-sheet-overlay" onClick={() => setAddSheetOpen(false)} style={vvp ? { top: vvp.top, bottom: "auto", height: vvp.height } : undefined}>
          <div className="et-sheet" onClick={(ev) => ev.stopPropagation()} style={vvp ? { maxHeight: vvp.height - 24, overscrollBehavior: "contain" } : undefined}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <div style={{ fontSize: 17, fontWeight: 700 }}>เพิ่มรายการ</div>
              <button className="et-btn" onClick={() => setAddSheetOpen(false)} aria-label="ปิด" style={{ border: "none", background: "transparent", color: "#9a8f6f", minWidth: 40, minHeight: 40, margin: "-8px -8px -8px 0" }}>
                <Icon name="close" size={20} />
              </button>
            </div>
            {renderEntryForm(false)}
          </div>
        </div>
      )}

      {pendingEntry && (
        <div className="et-modal-overlay" onClick={cancelDelete}>
          <div className="et-modal-card" onClick={(ev) => ev.stopPropagation()}>
            <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 8 }}>ยืนยันลบรายการ</div>
            <div style={{ fontSize: 14, color: "#5a5240", marginBottom: 4 }}>
              การลบไม่สามารถย้อนกลับได้ ต้องการลบรายการนี้ใช่ไหม?
            </div>
            <div style={{ background: paper, borderRadius: 8, padding: "10px 14px", margin: "14px 0", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 700 }}>{pendingEntry.category}</div>
                {pendingEntry.note && <div style={{ fontSize: 12, color: "#9a8f6f" }}>{pendingEntry.note}</div>}
              </div>
              <div style={{ fontSize: 15, fontWeight: 700, color: pendingEntry.type === "income" ? "#2f6e51" : "#b0413e" }}>
                {pendingEntry.type === "income" ? "+" : "-"}{fmt(pendingEntry.amount)}
              </div>
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <button className="et-btn" onClick={cancelDelete} style={{ flex: 1, padding: "10px 0", borderRadius: 6, border: "1px solid #cbbf9e", background: "transparent", color: inkColor, fontWeight: 700, fontSize: 14 }}>
                ยกเลิก
              </button>
              <button className="et-btn" onClick={confirmDelete} style={{ flex: 1, padding: "10px 0", borderRadius: 6, border: "none", background: "#b0413e", color: "#fff", fontWeight: 700, fontSize: 14 }}>
                ลบรายการ
              </button>
            </div>
          </div>
        </div>
      )}

      {editingEntry && (
        <div className="et-modal-overlay" onClick={closeEdit}>
          <div className="et-modal-card" onClick={(ev) => ev.stopPropagation()}>
            <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 12 }}>แก้ไขรายการ</div>
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <button className="et-btn" onClick={() => setEditType("expense")} style={{ flex: 1, padding: "9px 0", borderRadius: 6, border: "1px solid #cbbf9e", background: editType === "expense" ? "#b0413e" : "transparent", color: editType === "expense" ? "#fff" : inkColor, fontWeight: 700 }}>รายจ่าย</button>
              <button className="et-btn" onClick={() => setEditType("income")} style={{ flex: 1, padding: "9px 0", borderRadius: 6, border: "1px solid #cbbf9e", background: editType === "income" ? "#2f6e51" : "transparent", color: editType === "income" ? "#fff" : inkColor, fontWeight: 700 }}>รายรับ</button>
            </div>
            <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
              <input className="et-input" type="number" placeholder="จำนวนเงิน" value={editAmount} onChange={(ev) => setEditAmount(ev.target.value)} />
              <DatePicker value={editDate} onChange={setEditDate} />
            </div>
            <select className="et-select" value={editCategory} onChange={(ev) => setEditCategory(ev.target.value)} style={{ marginBottom: 10 }}>
              {(editType === "expense" ? EXPENSE_CATS : INCOME_CATS).map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <input className="et-input" type="text" placeholder="โน้ต (ไม่บังคับ)" value={editNote} onChange={(ev) => setEditNote(ev.target.value)} style={{ marginBottom: 12 }} />
            {editError && <div style={{ color: "#b0413e", fontSize: 13, marginBottom: 8 }}>{editError}</div>}
            <div style={{ display: "flex", gap: 10 }}>
              <button className="et-btn" onClick={closeEdit} style={{ flex: 1, padding: "10px 0", borderRadius: 6, border: "1px solid #cbbf9e", background: "transparent", color: inkColor, fontWeight: 700, fontSize: 14 }}>
                ยกเลิก
              </button>
              <button className="et-btn" onClick={saveEdit} disabled={editSaving} style={{ flex: 1, padding: "10px 0", borderRadius: 6, border: "none", background: gold, color: "#fff", fontWeight: 700, fontSize: 14, opacity: editSaving ? 0.6 : 1 }}>
                {editSaving ? "กำลังบันทึก..." : "บันทึกการแก้ไข"}
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingPaySub && (
        <div className="et-modal-overlay" onClick={cancelPaySubscription}>
          <div className="et-modal-card" onClick={(ev) => ev.stopPropagation()}>
            <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 8 }}>{pendingPaySub.is_trial ? "ยืนยันต่ออายุ" : "ยืนยันจ่ายแล้ว"}</div>
            <div style={{ fontSize: 14, color: "#5a5240", marginBottom: 4 }}>
              {pendingPaySub.is_trial
                ? <>ยืนยันต่ออายุ <b>{pendingPaySub.name}</b> — จะเริ่มเสียเงินจริง {fmt(pendingPaySub.amount)} ฿ ตั้งแต่รอบนี้ (ปลดสถานะทดลองฟรีออกอัตโนมัติ)</>
                : <>ยืนยันว่าจ่าย <b>{pendingPaySub.name}</b> ({fmt(pendingPaySub.amount)} ฿) รอบนี้แล้ว?</>}
            </div>
            <div style={{ background: paper, borderRadius: 8, padding: "10px 14px", margin: "14px 0", fontSize: 13 }}>
              <div>ครบกำหนดเดิม: <b>{fmtDMY(pendingPaySub.next_due_date)}</b></div>
              <div style={{ marginTop: 4 }}>จะเลื่อนเป็น: <b style={{ color: gold }}>{fmtDMY(addCycle(pendingPaySub.next_due_date, pendingPaySub.billing_type, pendingPaySub.custom_days))}</b></div>
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <button className="et-btn" onClick={cancelPaySubscription} style={{ flex: 1, padding: "10px 0", borderRadius: 6, border: "1px solid #cbbf9e", background: "transparent", color: inkColor, fontWeight: 700, fontSize: 14 }}>
                ยกเลิก
              </button>
              <button className="et-btn" onClick={confirmPaySubscription} style={{ flex: 1, padding: "10px 0", borderRadius: 6, border: "none", background: "#2f6e51", color: "#fff", fontWeight: 700, fontSize: 14 }}>
                {pendingPaySub.is_trial ? "ยืนยันต่ออายุ" : "ยืนยันจ่ายแล้ว"}
              </button>
            </div>
          </div>
        </div>
      )}

      {editingSub && (
        <div className="et-modal-overlay" onClick={closeEditSub}>
          <div className="et-modal-card" onClick={(ev) => ev.stopPropagation()}>
            <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 12 }}>แก้ไข Subscription</div>
            <input className="et-input" type="text" placeholder="ชื่อ" value={editSubName} onChange={(e) => setEditSubName(e.target.value)} style={{ marginBottom: 10 }} />
            <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
              <input className="et-input" type="number" placeholder="จำนวนเงิน" value={editSubAmount} onChange={(e) => setEditSubAmount(e.target.value)} />
              <DatePicker value={editSubStartDate} onChange={setEditSubStartDate} />
            </div>
            <select className="et-select" value={editSubBillingType} onChange={(e) => setEditSubBillingType(e.target.value)} style={{ marginBottom: 10 }}>
              <option value="monthly">รายเดือน</option>
              <option value="yearly">รายปี</option>
              <option value="custom">กำหนดวันเอง</option>
            </select>
            {editSubBillingType === "custom" && (
              <input className="et-input" type="number" placeholder="จำนวนวันต่อรอบ" value={editSubCustomDays} onChange={(e) => setEditSubCustomDays(e.target.value)} style={{ marginBottom: 10 }} />
            )}
            <label style={{ fontSize: 12, color: "#9a8f6f", display: "block", marginBottom: 4 }}>ครบกำหนดเดือนไหน (แก้ตรงนี้ได้ถ้าเลื่อนผิด — วันที่ตัดยังคงเดิม)</label>
            <input className="et-input" type="month" value={editSubNextDueMonth} onChange={(e) => setEditSubNextDueMonth(e.target.value)} style={{ marginBottom: 6 }} />
            {editSubNextDueMonth && (
              <div style={{ fontSize: 12, color: "#9a8f6f", marginBottom: 12 }}>
                = วันที่ {fmtDMY(combineMonthWithDay(editSubNextDueMonth, editSubNextDueDay))}
              </div>
            )}
            {editSubError && <div style={{ color: "#b0413e", fontSize: 13, marginBottom: 8 }}>{editSubError}</div>}
            <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, fontSize: 13, cursor: "pointer" }}>
              <input type="checkbox" checked={editSubIsTrial} onChange={(e) => setEditSubIsTrial(e.target.checked)} />
              ทดลองใช้ฟรี (Free Trial) — ไม่นับรวมในยอดรวมต่อเดือน
            </label>
            <div style={{ display: "flex", gap: 10 }}>
              <button className="et-btn" onClick={closeEditSub} style={{ flex: 1, padding: "10px 0", borderRadius: 6, border: "1px solid #cbbf9e", background: "transparent", color: inkColor, fontWeight: 700, fontSize: 14 }}>
                ยกเลิก
              </button>
              <button className="et-btn" onClick={saveEditSub} disabled={editSubSaving} style={{ flex: 1, padding: "10px 0", borderRadius: 6, border: "none", background: gold, color: "#fff", fontWeight: 700, fontSize: 14, opacity: editSubSaving ? 0.6 : 1 }}>
                {editSubSaving ? "กำลังบันทึก..." : "บันทึกการแก้ไข"}
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingDeleteSub && (
        <div className="et-modal-overlay" onClick={cancelDeleteSub}>
          <div className="et-modal-card" onClick={(ev) => ev.stopPropagation()}>
            <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 8 }}>ยืนยันลบ Subscription</div>
            <div style={{ fontSize: 14, color: "#5a5240", marginBottom: 16 }}>
              ลบ <b>{pendingDeleteSub.name}</b> ({fmt(pendingDeleteSub.amount)} ฿) ออกจากรายการ? การลบนี้ย้อนกลับไม่ได้
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <button className="et-btn" onClick={cancelDeleteSub} style={{ flex: 1, padding: "10px 0", borderRadius: 6, border: "1px solid #cbbf9e", background: "transparent", color: inkColor, fontWeight: 700, fontSize: 14 }}>
                ยกเลิก
              </button>
              <button className="et-btn" onClick={confirmDeleteSub} style={{ flex: 1, padding: "10px 0", borderRadius: 6, border: "none", background: "#b0413e", color: "#fff", fontWeight: 700, fontSize: 14 }}>
                ลบเลย
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
