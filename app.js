/* 轻盈计划 · 减脂健身追踪台 — 前端逻辑 v3（无外部依赖，离线可用） */
'use strict';
const APP_VERSION = 'v3.0';
console.log('%c轻盈计划 ' + APP_VERSION, 'color:#2c5a3f;font-weight:bold');
/* 手机快照模式：页面由 snapshot.js 生成、数据内嵌（window.__SNAPSHOT_DATA__），只读 */
let SNAPSHOT = typeof window !== 'undefined' && !!window.__SNAPSHOT_DATA__;
/* 静态托管模式（GitHub Pages 手机版）：boot 探测后置 true，写操作引导走微信 */
let STATIC_MODE = false;

const MEALS = ['早餐', '午餐', '晚餐', '加餐', '零食'];
const VIEW_TITLES = { dash: '每日总览', body: '身体趋势', diet: '饮食营养', train: '训练与作息', review: '每周复盘', settings: '设置' };
const S = {
  settings: null, foods: [], weights: [], exercises: [], sleeps: [], days: {},
  pendingImport: 0, view: 'dash', date: todayStr(), meal: guessMeal()
};

function todayStr(d) {
  const t = d || new Date();
  const p = n => String(n).padStart(2, '0');
  return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate());
}
function guessMeal() {
  const h = new Date().getHours();
  return h < 10 ? '早餐' : h < 14 ? '午餐' : h < 21 ? '晚餐' : '加餐';
}
function dayOf(date) {
  if (!S.days[date]) S.days[date] = { records: [], photos: [] };
  const d = S.days[date];
  if (!Array.isArray(d.records)) d.records = [];
  if (!Array.isArray(d.photos)) d.photos = [];
  if (typeof d.water !== 'number') d.water = 0;   // 迁移：旧数据无 water 字段时补 0
  return d;
}
/* ★2026-10-16修正：r.kcal 缺失时回退库值计算（跑批 auto 记录只对直存项写 kcal，
   鸡蛋/菠菜/酸奶等走库值的记录若不补字段会被 dayKcal 整条漏算——实测少算 440kcal/天） */
function dayKcal(date) { return Math.round(dayOf(date).records.reduce((s, r) => {
  const direct = +r.kcal || 0;
  if (direct) return s + direct;
  const f = findFood(r.name);
  return s + (f ? recKcal(f, r.grams) : 0);
}, 0)); }
/* ★2026-10-16：运动分钟折算——华为活动卡只给热量不给分钟（10-13/10-16 中招，
   首页圆环/督促/周复盘只累加 minutes 导致显示 0）。
   缺 minutes 时按步行 MET3.5×当前体重把热量折成等效分钟；仅展示层折算，不写回数据。 */
function exMinutes(e, w) {
  const m = +e.minutes || 0;
  if (m) return m;
  const kc = +e.calories || +e.kcal || 0;
  if (!kc) return 0;
  const wt = +w || latestWeight() || 80;
  return Math.round(kc / (3.5 * wt / 60));
}
/* 饮水：单位毫升。陛下口述「喝水300」=300ml（数字后不写单位默认毫升） */
function dayWater(date) { return +dayOf(date).water || 0; }
function waterTarget() { return +S.settings.waterTarget || 2000; }
/* 饮水明细（可选，用于「今日饮水」卡点击查看各次记录） */
function waterLogs(date) { return Array.isArray(dayOf(date).waterLogs) ? dayOf(date).waterLogs : []; }
/* 微量营养素字段（per100g），用于营养目标实际摄入自动累加。cholesterol 2026-10-16 补入：让「膳食胆固醇」红线科目可自动统计 */
const NUTRI_FIELDS = ['satFat', 'sugar', 'epaDha', 'transFat', 'cholesterol', 'vitC', 'vitD', 'folate', 'b12', 'k2', 'calcium', 'magnesium', 'potassium', 'sodium', 'selenium', 'zinc', 'iron', 'choline', 'betaGlucan', 'phytosterol', 'anthocyanin', 'ala'];
/* 记录名 → 库内食物：四级匹配（精确 → 别名表 → 去括号基名相等 → 双向包含）。
   2026-10-15 修：跑批写入的记录名带后缀（"脱脂牛奶(1碗)"、"农科院即食燕麦片(单袋·冲泡)"），
   旧精确匹配 13/14 条落空 → 微量营养素全按 0 计，营养卡满屏 0。 */
const FOOD_ALIAS = { '蔬菜沙拉': '绿叶蔬菜(混合)' };
function baseName(n) { return String(n || '').replace(/[（(].*$/, '').trim(); }
function recNutri(rec, field) {
  if (rec[field] != null) return +rec[field] || 0;
  const f = findFood(rec.name);
  return f ? (+f[field] || 0) * rec.grams / 100 : 0;
}
/* ★添加糖口径（陛下2026-10-16钦定）：只计加工/烹调外加糖；牛奶乳糖、水果果糖等天然糖（sugarType=natural）不计入 */
function recAddedSugar(rec) {
  if (rec.sugar != null) {
    /* ★2026-10-16修正：直存值也分天然/外加——标注 sugarType='natural' 的直存糖不计入添加糖（否则全麦粉/洋葱/燕麦等天然糖被误计为添加糖） */
    if (rec.sugarType === 'natural') return 0;
    return +rec.sugar || 0;
  }
  const f = findFood(rec.name);
  if (!f || f.sugarType === 'natural') return 0;
  return (+f.sugar || 0) * rec.grams / 100;
}
/* ★食物归因：某科目今日各项记录贡献明细，按贡献降序（跑批汇报/卡片折叠明细用） */
function nutriTrace(key, date) {
  const out = [];
  for (const r of dayOf(date).records) {
    const v = key === 'sugar' ? recAddedSugar(r) : recNutri(r, key);
    if (v > 0.001) out.push({ meal: r.meal, name: r.name, grams: r.grams, val: Math.round(v * 100) / 100 });
  }
  return out.sort((a, b) => b.val - a.val);
}
function dayMacros(date) {
  const acc = { protein: 0, carb: 0, fat: 0, fiber: 0 };
  NUTRI_FIELDS.forEach(f => acc[f] = 0);
  let totG = 0, missG = 0; /* 当日记录总重与「库内查无此物」的重量（用于覆盖率判断） */
  for (const r of dayOf(date).records) {
    totG += +r.grams || 0;
    const f = findFood(r.name);
    if (!f && !NUTRI_FIELDS.some(k => r[k] != null)) missG += +r.grams || 0;
    if (r.protein != null) {
      acc.protein += +r.protein || 0; acc.carb += +r.carb || 0; acc.fat += +r.fat || 0;
      if (r.fiber != null) acc.fiber += +r.fiber || 0;
      else if (f) acc.fiber += (+f.fiber || 0) * r.grams / 100;
    } else if (f) {
      acc.protein += (+f.protein || 0) * r.grams / 100; acc.carb += (+f.carb || 0) * r.grams / 100; acc.fat += (+f.fat || 0) * r.grams / 100; acc.fiber += (+f.fiber || 0) * r.grams / 100;
    }
    NUTRI_FIELDS.forEach(fl => acc[fl] += (fl === 'sugar' ? recAddedSugar(r) : recNutri(r, fl)));
  }
  acc.protein = Math.round(acc.protein);
  acc.carb = Math.round(acc.carb);
  acc.fat = Math.round(acc.fat);
  acc.fiber = Math.round(acc.fiber * 10) / 10;
  NUTRI_FIELDS.forEach(f => acc[f] = Math.round(acc[f] * 10) / 10);
  acc._totG = totG; acc._missG = missG;
  return acc;
}
/* ---------- 精准营养目标监控（对照 data/nutrition_targets.json，2026-10-15 钦定全量监控） ---------- */
function nutriTargetAll() { const n = S.nutri || S.nutrition_targets; return (n && n.groups) ? n.groups : []; }
/* 已在别处显示的科目，营养卡与周复盘表内一律不再重复：
   上方「今日能量」卡已含 能量/蛋白/碳水/脂肪/纤维；右侧「今日饮水」卡已含 饮水/总水分 */
const NUTRI_SKIP = ['energy', 'protein', 'carb', 'fat', 'fiber', 'waterPlain', 'waterTotal'];
function nutriSkipKeys() {
  const n = S.nutri || S.nutrition_targets;
  const k = (n && n.meta && n.meta.skipKeys) || [];
  return k.length ? k : NUTRI_SKIP;
}
function nutriGroupsFiltered() {
  const sk = nutriSkipKeys();
  return nutriTargetAll()
    .map(g => ({ cat: g.cat, items: g.items.filter(it => !sk.includes(it.key)) }))
    .filter(g => g.items.length);
}
function nutriVal(key, date) {
  if (key === 'energy') return dayKcal(date);
  if (key === 'waterPlain') return Math.round(dayWater(date));
  if (key === 'waterTotal') return null;
  const m = dayMacros(date);
  /* 当日未收录食物（外卖/新菜/补剂）按重量占比 >30% 时，微量估算失真，宁可显示「—」不报错数 */
  if (m._totG > 0 && m._missG / m._totG > 0.3) return null;
  return (key in m) ? m[key] : null;
}
function nutriStatus(item, val) {
  if (item.dir === 'redline') return '';
  if (val == null) return '';
  if (item.min != null && item.max != null) return (val >= item.min && val <= item.max) ? 'good' : 'bad';
  if (item.min != null) return val >= item.min ? 'good' : 'bad';
  if (item.max != null) return val <= item.max ? 'good' : 'bad';
  return '';
}
function nutriFmt(item, val) {
  if (val == null) return '—';
  if (item.unit === 'ml/天') return Math.round(val) + ' ml';
  if (item.unit === '') return (val > 0 ? '有' : '无');
  return Math.round(val * 10) / 10 + ' ' + item.unit.replace('/天', '').replace('mg/d', 'mg');
}
/* 进度条宽度：上限型对 max，下限/区间型对（max ?? min）取比例 */
function nutriBarW(item, val) {
  if (val == null || val <= 0) return 0;
  const cap = item.max != null ? +item.max : (item.min != null ? +item.min : 0);
  if (!cap) return 0;
  return Math.min(100, Math.round(val / cap * 1000) / 10);
}
function renderNutriCard(date) {
  const groups = nutriGroupsFiltered();
  /* ★2026-10-18：总览可翻看历史日期，「今日」字样随 date 走，回看日不误导 */
  const isToday = date === todayStr();
  const dayWord = isToday ? '今日' : '该日';
  /* 当日尚未记账时，实际摄入一律显示「—」且不标红：不是吃得不对，是根本没记 */
  const noLog = !dayOf(date).records.length;
  const blocks = groups.map(g => {
    const rows = g.items.map(it => {
      const val = nutriVal(it.key, date);
      const st = (noLog || val == null) ? '' : nutriStatus(it, val);
      /* ★2026-10-18 陛下钦定：配色参考上方能量卡——达标绿、不足黄(gold)、超标橙红(orange)。
         不用全局 .bad/.good 类（.bad 会把整块含明细 marker 一起染橙，曾致「全是红的」），
         改用专用 .under/.over，只染数值与进度条 */
      const cls = st === 'bad' ? ((it.min != null && val < it.min) ? ' under' : ' over') : '';
      const valTxt = noLog ? '—' : (it.dir === 'redline' ? (val > 0 ? dayWord + '有记录' : '—') : nutriFmt(it, val));
      const barW = (noLog || it.dir === 'redline' || val == null) ? 0 : nutriBarW(it, val);
      /* ★超标/不足科目折叠明细：直接列出当天哪些食物贡献了多少（陛下2026-10-16要求） */
      const trace = (!noLog && st === 'bad' && it.dir !== 'redline') ? nutriTrace(it.key, date) : [];
      const unit = (it.unit || '').replace('/天', '');
      const traceHtml = trace.length ? `<details class="nutri-trace"><summary>明细（${trace.length} 项）：${trace.slice(0, 4).map(t => `${t.name} ${t.val}`).join('、')}${trace.length > 4 ? '…' : ''}</summary>
        ${trace.map(t => `<div class="t-row">${t.meal} · ${t.name}（${t.grams}g）→ <b>${t.val}</b>${unit ? ' ' + unit : ''}</div>`).join('')}
        ${it.key === 'sugar' ? '<div class="t-note">仅计添加糖；牛奶乳糖/水果果糖等天然糖不计入。</div>' : ''}</details>` : '';
      return `<div class="nutri-item${cls}">
        <div class="nutri-row"><b>${it.name}</b><span class="nv">${valTxt}<em> / ${it.target}</em></span></div>
        ${it.dir === 'redline' ? '' : `<div class="bar"><i style="width:${barW}%"></i></div>`}
        ${traceHtml}
      </div>`;
    }).join('');
    return `<div class="nutri-group"><div class="nutri-gtitle">${g.cat}</div>${rows}</div>`;
  }).join('');
  /* 未收录食物提示：估算不全时如实说明，不让陛下误读「—」为「真没吃」 */
  const m0 = dayMacros(date);
  const missPct = m0._totG > 0 ? Math.round(m0._missG / m0._totG * 100) : 0;
  const missNote = (!noLog && missPct >= 15)
    ? `<div class="muted" style="margin-top:10px">${dayWord}约 ${missPct}% 重量的食物未收录进食物库（外卖/新菜/补剂），上表为低估；新食物入库后自动算入。</div>` : '';
  return `
  <div class="nutri-list">${blocks}</div>${missNote}`;
}
/* 膳食纤维每日目标（克）：读规则库，兜底 25g（《中国居民膳食指南》2022 成人推荐量） */
function fiberTarget() { return +((S.rules && S.rules.fiber && S.rules.fiber.targetG)) || 25; }
function latestWeight() { return S.weights.length ? +S.weights[S.weights.length - 1].kg : +S.settings.weight || 100; }
function avg7() {
  const ws = S.weights.slice(-7).map(w => +w.kg);
  return ws.length ? (ws.reduce((a, b) => a + b, 0) / ws.length).toFixed(1) : latestWeight().toFixed(1);
}
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ============ API ============ */
async function api(path, body) {
  if ((SNAPSHOT || STATIC_MODE) && body) { toast('手机版为只读 · 记录请发微信「文件传输助手」，晚上自动整理入账'); return { ok: true }; }
  const opt = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
  const r = await fetch(path, opt);
  const j = await r.json().catch(() => ({ ok: false, error: '响应解析失败' }));
  if (!j.ok) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}
async function saveDay(date) {
  const d = dayOf(date);
  /* water/waterLogs 必须一起传，否则 /api/day 落盘时会把饮水清零 */
  await api('/api/day', { date, records: d.records, photos: d.photos, water: +d.water || 0, waterLogs: waterLogs(date) });
}
const saveFile = (name, data) => api('/api/save', { file: name, data });
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(t._tm); t._tm = setTimeout(() => t.classList.add('hidden'), 2600);
}

/* ============ 计算 / 解析 / 组合 ============ */
function calcBMR(st) {
  const base = 10 * (+st.weight) + 6.25 * (+st.height) - 5 * (+st.age);
  return Math.round(st.gender === 'female' ? base - 161 : base + 5);
}
const tdee = () => Math.round(calcBMR(S.settings) * (+S.settings.activity || 1.35));
/* ★kcal 字段兜底（2026-10-16 修）：食物库新旧字段名不一（旧 kcal100 / 新 kcal），
   只读 kcal100 会让亚麻籽/鱼油等 12 种食物在手动添加或改克数时热量被算成 0。
   自检脚本 self_check.js 会持续把关两字段名的一致性。 */
function recKcal(food, grams) { const k = food ? (+food.kcal100 || +food.kcal || 0) : 0; return Math.round(k * grams / 100); }
/* 记录名 → 库内食物（2026-10-15 增强）：跑批写入的记录名带后缀（"脱脂牛奶(1碗)"），
   旧版仅双向 includes 大量落空 → 微量营养素全按 0 计。现四级：精确 → 别名表 → 基名相等 → 双向包含。 */
function findFood(name) {
  const n = String(name || '').trim();
  if (!n) return null;
  let f = S.foods.find(x => x.name === n);
  if (f) return f;
  const b = baseName(n);
  if (FOOD_ALIAS[b]) { f = S.foods.find(x => x.name === FOOD_ALIAS[b]); if (f) return f; }
  f = S.foods.find(x => x.name === b);
  if (f) return f;
  f = S.foods.find(x => baseName(x.name) === b);
  if (f) return f;
  if (b.length >= 2) f = S.foods.find(x => { const xb = baseName(x.name); return xb.length >= 2 && (b.includes(xb) || xb.includes(b)); });
  return f || null;
}
function addRecord(name, grams, meal, source, extra) {
  if (SNAPSHOT) { toast('手机快照为只读 · 记录请发微信「文件传输助手」，晚上自动整理入账'); return null; }
  const food = findFood(name);
  const rec = {
    id: Date.now() + '_' + Math.random().toString(36).slice(2, 7),
    meal: meal || S.meal, name: food ? food.name : name.trim(),
    grams: Math.round(grams), kcal: recKcal(food, grams), source: source || 'text'
  };
  if (extra) Object.assign(rec, extra);
  dayOf(S.date).records.push(rec);
  saveDay(S.date).catch(e => toast('保存失败：' + e.message));
  return rec;
}

/* ============ 饮水 ============ */
function renderWaterCard(date) {
  const ml = dayWater(date), tg = waterTarget();
  const pct = Math.min(100, ml / tg * 100);
  const left = tg - ml;
  const logs = waterLogs(date);
  const quick = [200, 300, 500];
  return `
    <div class="water-top">
      <div class="water-big"><span class="have">${ml}<small>ml 已饮</small></span></div>
      <div class="water-big"><span class="goal">${tg}<small>ml 目标</small></span></div>
    </div>
    <div class="macro m-water"><div class="m-head"><b>饮水进度</b><span>${ml} / ${tg} ml</span></div><div class="bar"><i style="width:${pct}%"></i></div></div>
    <div class="water-quick">
      ${quick.map(v => `<button class="chip water-add" data-ml="${v}">+${v}ml</button>`).join('')}
      <input id="waterCustom" type="number" placeholder="自定义 ml" style="width:88px">
      <button class="btn" id="waterCustomAdd">记录</button>
    </div>
    <div class="ana"><div class="ana-title">饮水分析</div>
      ${ml === 0 ? '<div class="ana-line">今天还没记饮水。口述「喝水300」或点上方按钮即可；夜间自动整理也会把微信报水一并入账。</div>'
        : left > 0 ? `<div class="ana-line">还差 <b>${left}</b> ml 达标（约 ${Math.ceil(left / 200)} 杯 · 马克杯 200ml）。</div>`
        : '<div class="ana-line">✅ 已达标，good。</div>'}
      ${logs.length ? `<div class="ana-line">记录：${logs.map(l => (l.time ? l.time + ' ' : '') + l.ml + 'ml').join('、')}</div>` : ''}
    </div>`;
}
async function addWater(date, ml, time, note) {
  const d = dayOf(date);
  const v = Math.max(0, Math.round(+ml || 0));
  if (!v) { toast('请输入毫升数'); return; }
  if (!Array.isArray(d.waterLogs)) d.waterLogs = [];
  d.waterLogs.push({ ml: v, time: time || nowHM(), note: note || '' });
  d.water = (+d.water || 0) + v;
  await saveDay(date);
  renderView();
  toast(`已记 ${v}ml · ${date === todayStr() ? '今日' : date} ${d.water}ml`);
}
function setWater(date, ml) {
  const d = dayOf(date);
  d.water = Math.max(0, Math.round(+ml || 0));
  d.waterLogs = [];
  saveDay(date).catch(e => toast('保存失败：' + e.message));
  renderView();
}
function nowHM() { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function bindWaterEvents(el) {
  el.querySelectorAll('.water-add').forEach(b => b.onclick = () => addWater(S.date, +b.dataset.ml));
  const wc = el.querySelector('#waterCustom');
  const wcAdd = el.querySelector('#waterCustomAdd');
  if (wc && wcAdd) wcAdd.onclick = () => { addWater(S.date, +wc.value); };
}

/* ============ 健康科目（血压/心率/腰围 + 化验复查，2026-10-15 全量监控） ============
 * 科目与标准出自 data/labs.json targets + data/health_rules.json（2026-09 仁济体检定制）：
 * 血压<130/85 · 腰围<90cm · LDL<2.6 · TC<5.2 · TG<1.7 · HDL≥1.0 · 尿酸<420 · ALT<50 · 体重75kg
 * 家庭日测（血压/心率/腰围）落 data/metrics.json；化验复查并入 data/labs.json records。 */
const LAB_KEYS = [
  { k: 'ldl', name: 'LDL-C', unit: 'mmol/L', dir: 'low' },
  { k: 'tc', name: '总胆固醇', unit: 'mmol/L', dir: 'low' },
  { k: 'tg', name: '甘油三酯', unit: 'mmol/L', dir: 'low' },
  { k: 'hdl', name: 'HDL-C', unit: 'mmol/L', dir: 'high' },
  { k: 'uric', name: '尿酸', unit: 'µmol/L', dir: 'low' },
  { k: 'alt', name: 'ALT', unit: 'U/L', dir: 'low' },
  { k: 'fbg', name: '空腹血糖', unit: 'mmol/L', dir: 'low' }
];
function labsTargets() {
  const l = S.labs;
  const t = (l && !Array.isArray(l) && l.targets) ? l.targets : {};
  const out = Object.assign({ sbp: 130, dbp: 85, waist: 90, fbg: 5.6, hdl: 1.0 }, t);
  if (t.hdl_min && !t.hdl) out.hdl = t.hdl_min;   // labs.json 里 HDL 目标字段叫 hdl_min
  return out;
}
function latestLab(k) {
  const l = S.labs;
  const recs = (l && !Array.isArray(l) && Array.isArray(l.records)) ? l.records : (Array.isArray(l) ? l : []);
  for (let i = recs.length - 1; i >= 0; i--) if (recs[i][k] != null) return { v: +recs[i][k], date: recs[i].date };
  return null;
}
function labStatus(k, v) {
  const t = labsTargets()[k];
  if (!t || v == null) return '';
  const key = LAB_KEYS.find(x => x.k === k);
  const ok = key && key.dir === 'high' ? v >= t : v < t;
  return ok ? 'good' : 'bad';
}
function metricsOf(date) { return (S.metrics || []).filter(m => m.date === date); }
/* 呼吸治疗报告卡（瑞迈特呼吸机 / 华为睡眠呼吸治疗报告卡）：从 note 文本解析结构化字段。
   note 格式各日略有差异（氧气量/漏气量、AHI 下标有无），故逐项宽松正则，取不到返回 null。 */
function respRows() {
  const grab = (s, re) => { const m = s.match(re); return m ? +m[1] : null; };
  return (S.metrics || []).filter(m => /呼吸治疗|呼吸机|AHI/.test(m.note || ''))
    .map(m => {
      const n = m.note || '';
      /* AI/HI/CAI 只在「AHI值（AIx/HIy/CAIz）」括号内抓，避免误匹配「AHI20/20」满分指标的子串 HI20 */
      const seg = (n.match(/AHI\s*[0-9.]+\s*[（(]([^）)]*)[）)]/) || [])[1] || '';
      return {
        date: m.date,
        score: grab(n, /评分\s*(\d+)\s*\/\s*100/),
        useMin: grab(n, /使用时间\s*(\d+)\s*\/\s*60/),
        ahi: grab(n, /AHI\s*([0-9.]+)\s*[（(]/),
        ai: grab(seg, /AI\s*([0-9.]+)/),
        hi: grab(seg, /HI\s*([0-9.]+)/),
        cai: grab(seg, /CAI\s*([0-9.]+)/),
        ipap: grab(n, /吸气压力(?:95)?\s*(?:=\s*)?([0-9.]+)/),
        epap: grab(n, /呼气压力(?:95)?\s*(?:=\s*)?([0-9.]+)/),
        leak: grab(n, /平均漏气(?:量)?\s*([0-9.]+)/),
        spo2: grab(n, /平均血氧饱和度\s*(\d+)/)
      };
    })
    .sort((a, b) => a.date < b.date ? -1 : 1);
}
function latestMetric(date) {
  const arr = (S.metrics || []).filter(m => m.date <= date && (m.sbp || m.waist || m.hr));
  return arr.length ? arr[arr.length - 1] : null;
}
function bpGrade(sbp, dbp) {
  if (sbp == null) return '';
  if (sbp >= 140 || dbp >= 90) return 'bad';   // 就诊线
  if (sbp >= 130 || dbp >= 85) return 'warn';  // 目标线
  return 'good';
}
function renderSubjectCard(date) {
  const t = labsTargets();
  const today = metricsOf(date).find(x => x.sbp || x.waist || x.hr) || null;
  const recent = latestMetric(date) || {};
  const shown = today || recent;
  const g = bpGrade(shown && shown.sbp, shown && shown.dbp);
  const bpTxt = shown && shown.sbp ? `${shown.sbp}/${shown.dbp}` : null;
  const bpCls = g === 'good' ? 'good' : g === 'bad' ? 'bad' : 'warn';
  const waist = shown && shown.waist ? +shown.waist : null;
  const hr = shown && shown.hr ? +shown.hr : null;
  const line = [];
  if (bpTxt) line.push(`血压 <b class="${bpCls}">${bpTxt}</b> mmHg（目标 <130/85${g === 'bad' ? ' · 已超就诊线，连续≥140/90 请就医' : g === 'warn' ? ' · 正常高值，限盐+快走压下来' : ' · 达标 ✓'}）`);
  if (hr) line.push(`静息心率 <b>${hr}</b> 次/分`);
  if (waist) line.push(`腰围 <b class="${waist >= (t.waist || 90) ? 'bad' : 'good'}">${waist}</b> cm（目标 <${t.waist || 90}）`);
  return `
  <div class="form-grid subj-grid">
    <div class="form-item"><label>收缩压</label><input id="sbpIn" type="number" placeholder="mmHg" value="${today && today.sbp || ''}"></div>
    <div class="form-item"><label>舒张压</label><input id="dbpIn" type="number" placeholder="mmHg" value="${today && today.dbp || ''}"></div>
    <div class="form-item"><label>心率</label><input id="hrIn" type="number" placeholder="次/分" value="${today && today.hr || ''}"></div>
    <div class="form-item"><label>腰围 cm</label><input id="waistIn" type="number" step="0.5" placeholder="cm" value="${today && today.waist || ''}"></div>
  </div>
  <div class="row"><button class="btn" id="subjAdd">记录今日科目</button><span class="muted">留空的项不记录 · 同日重复记以最新为准</span></div>
  <div class="ana"><div class="ana-title">科目状态</div>
    ${line.length ? line.map(x => `<div class="ana-line">${x}</div>`).join('') : '<div class="ana-line">今天还没录血压/腰围。晨起静息 5 分钟后测血压最准；腰围脐上一周量一次即可。</div>'}
  </div>
  <details style="margin-top:6px">
    <summary style="cursor:pointer;font-weight:600">🧪 化验复查录入（血脂/尿酸/ALT/血糖）</summary>
    <div class="form-grid subj-grid" style="margin-top:8px">
      <div class="form-item"><label>项目</label><select id="labKey">${LAB_KEYS.map(x => `<option value="${x.k}">${x.name}</option>`).join('')}</select></div>
      <div class="form-item"><label>数值</label><input id="labVal" type="number" step="0.01" placeholder="${LAB_KEYS[0].unit}"></div>
      <div class="form-item"><label>日期</label><input id="labDate" type="date" value="${date}"></div>
      <div class="form-item"><label>&nbsp;</label><button class="btn" id="labAdd">录入</button></div>
    </div>
    <div class="muted">化验结果出来随手录一笔，值并入 labs.json 复查档案，周复盘自动对照目标。</div>
  </details>`;
}
function bindSubjectEvents(el) {
  const add = el.querySelector('#subjAdd');
  if (add) add.onclick = async () => {
    const g = id => el.querySelector('#' + id).value;
    const sbp = +g('sbpIn') || null, dbp = +g('dbpIn') || null, hr = +g('hrIn') || null, waist = +g('waistIn') || null;
    if (!sbp && !dbp && !hr && !waist) return toast('请至少填一项');
    if ((sbp || dbp) && !(sbp && dbp)) return toast('血压要收缩压和舒张压一起填');
    S.metrics = Array.isArray(S.metrics) ? S.metrics : [];
    let e = S.metrics.find(x => x.date === S.date);
    if (!e) { e = { date: S.date }; S.metrics.push(e); S.metrics.sort((a, b) => a.date < b.date ? -1 : 1); }
    if (sbp) e.sbp = sbp; if (dbp) e.dbp = dbp; if (hr) e.hr = hr; if (waist) e.waist = waist;
    await saveFile('metrics', S.metrics);
    toast('健康科目已记录'); renderView();
  };
  const labAdd = el.querySelector('#labAdd');
  if (labAdd) labAdd.onclick = async () => {
    const k = el.querySelector('#labKey').value;
    const v = parseFloat(el.querySelector('#labVal').value);
    const dt = el.querySelector('#labDate').value || todayStr();
    if (!v || !k) return toast('请选项目并填数值');
    const labs = (S.labs && !Array.isArray(S.labs) && typeof S.labs === 'object') ? S.labs : { targets: {} };
    if (!Array.isArray(labs.records)) labs.records = [];
    let rec = labs.records.find(r => r.date === dt);
    if (!rec) { rec = { date: dt, source: '家庭复查录入' }; labs.records.push(rec); }
    rec[k] = v;
    await saveFile('labs', labs);
    toast('化验值已录入 ' + dt); renderView();
  };
}

function parseText(input) {
  const segs = input.replace(/^.*?(吃了|吃的|今天|晚上|中午|早上)/, '').split(/[、，,;；\n]+/).map(s => s.trim()).filter(Boolean);
  const items = [];
  for (const seg of segs) {
    /* ★饮水优先识别（2026-10-06 陛下钦定）：喝水300 / 喝水600ml / 早上300毫升 / 300ml
       一律走饮水通道，不入饮食记录。数字后不写单位默认毫升。 */
    const wt = seg.match(/^(?:喝水|饮水量|喝|白开水|开水|气泡水|矿泉水)?\s*(\d+(?:\.\d+)?(?:\/[0-9]+)?)\s*(毫升|ml|ML|Ml|升|L|l)?$/);
    if (wt && !/[个只颗枚片根杯盒勺碗]/.test(seg)) {
      const q = wt[1].includes('/') ? (Number(wt[1].split('/')[0]) / Number(wt[1].split('/')[1])) : Number(wt[1]);
      const u = wt[2] ? (wt[2].toLowerCase() === 'l' || wt[2] === '升' ? '升' : '毫升') : '毫升';
      const ml = u === '升' ? q * 1000 : q;
      if (ml > 0) items.push({ kind: 'water', ml: Math.round(ml) });
      continue;
    }
    let name = seg, grams = null, count = null;
    const m = seg.match(/^(\d+(?:\.\d+)?)(克|g|毫升|ml|ML|Gr)?\s*(.+)$/);
    if (m && m[3]) {
      if (m[2]) { grams = parseFloat(m[1]); name = m[3].trim(); }
      else { count = parseFloat(m[1]); name = m[3].trim(); }
    }
    if (name) name = name.replace(/^[个只颗枚片根杯盒勺]/, '').trim();
    if (grams === null && count === null) {
      const m2 = name.match(/^(.+?)\s*(\d+(?:\.\d+)?)(克|g|毫升|ml)$/);
      if (m2) { name = m2[1].trim(); grams = parseFloat(m2[2]); }
      else {
        const m3 = name.match(/^(.+?)\s*(\d+(?:\.\d+)?)\s*(个|只|颗|枚|片|根|杯|盒|勺|碗|把)$/);
        if (m3) { name = m3[1].trim(); count = parseFloat(m3[2]); }
      }
    }
    const food = findFood(name);
    const g = grams !== null ? grams : count !== null ? (food && food.unitGrams ? food.unitGrams : 50) * count : (food ? food.defaultGrams : 0);
    items.push({ name: food ? food.name : name, grams: g, kcal: recKcal(food, g), ok: !!food });
  }
  return items;
}
const COMBOS = [
  { label: '🌅 早餐组合', meal: '早餐', items: [['牛奶', 250], ['燕麦(干)', 40], ['鸡蛋', 50], ['蓝莓', 50], ['核桃仁', 10], ['黑芝麻', 5]] },
  { label: '🥝 加餐组合', meal: '加餐', items: [['无糖希腊酸奶', 150], ['猕猴桃', 100]] }
];

/* ============ 照片 ============ */
async function compressImage(fileOrBlob) {
  const img = await new Promise((ok, err) => {
    const fr = new FileReader();
    fr.onload = () => { const i = new Image(); i.onload = () => ok(i); i.onerror = err; i.src = fr.result; };
    fr.onerror = err; fr.readAsDataURL(fileOrBlob);
  });
  const max = 1280, scale = Math.min(1, max / Math.max(img.width, img.height));
  const cv = document.createElement('canvas');
  cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', 0.72).split(',')[1];
}
async function uploadPhotos(files) {
  for (const f of files) {
    if (!/^image\//.test(f.type)) continue;
    try {
      const b64 = await compressImage(f);
      const r = await api('/api/photo', { date: S.date, filename: f.name, imageBase64: b64 });
      dayOf(S.date).photos.push({ file: r.file, meal: S.meal });
    } catch (e) { toast('照片保存失败：' + e.message); }
  }
  await saveDay(S.date).catch(() => {});
  renderView();
}
async function aiRecognize(photo, el) {
  const b64 = await fetch('photos/' + S.date + '/' + encodeURIComponent(photo.file)).then(r => r.blob()).then(compressImage);
  el.textContent = '识别中…';
  try {
    const r = await api('/api/ai-vision', { imageBase64: b64 });
    showAiModal(r.content, photo);
    el.textContent = 'AI识别';
  } catch (e) { el.textContent = 'AI识别'; toast('识别失败：' + e.message); }
}
function showAiModal(content, photo) {
  let items;
  try {
    const m = String(content).match(/\[[\s\S]*\]/);
    if (!m) throw new Error('AI 未返回有效 JSON');
    items = JSON.parse(m[0]).map(x => ({ name: String(x.name || '未知'), grams: Math.round(+x.grams || 0), kcal: Math.round(+x.kcal || 0), protein: x.protein != null ? Math.round(+x.protein) : null, carb: x.carb != null ? Math.round(+x.carb) : null, fat: x.fat != null ? Math.round(+x.fat) : null }));
  } catch (e) { return toast('AI 返回无法解析，请手动记录'); }
  const box = document.getElementById('modalBox');
  box.innerHTML = '<h4>AI 识别结果（可修改后加入）</h4>' +
    items.map(it => `
      <div class="record-row">
        <span class="name">${esc(it.name)}</span>
        <span class="muted">克</span><input class="g" type="number" value="${it.grams}">
        <span class="muted">kcal</span><input class="k" type="number" value="${it.kcal}">
        <input type="checkbox" class="pick" checked>
      </div>`).join('') +
    `<div class="row" style="margin-top:14px;justify-content:flex-end">
       <button class="btn ghost" id="aiCancel">取消</button>
       <button class="btn orange" id="aiAdd">加入「${esc(photo.meal)}」</button></div>`;
  document.getElementById('modalMask').classList.remove('hidden');
  document.getElementById('aiCancel').onclick = closeModal;
  document.getElementById('aiAdd').onclick = () => {
    box.querySelectorAll('.record-row').forEach(row => {
      if (!row.querySelector('.pick').checked) return;
      const name = row.querySelector('.name').textContent;
      const grams = +row.querySelector('.g').value || 0, kcal = +row.querySelector('.k').value || 0;
      const food = findFood(name);
      dayOf(S.date).records.push({
        id: Date.now() + '_' + Math.random().toString(36).slice(2, 7), meal: photo.meal,
        name: food ? food.name : name, grams, kcal, source: 'photo'
      });
    });
    closeModal(); saveDay(S.date).then(renderView);
  };
}
function closeModal() { document.getElementById('modalMask').classList.add('hidden'); }

/* ============ 简易图表 ============ */
function prepCanvas(cv, w, h) {
  const dpr = window.devicePixelRatio || 1;
  cv.width = w * dpr; cv.height = h * dpr;
  cv.style.width = Math.min(w, cv.parentElement.clientWidth - 4) + 'px';
  cv.style.height = h + 'px';
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  return ctx;
}
function barChart(cv, labels, values, goal) {
  const W = Math.max(labels.length * 46, 320), H = 200;
  const ctx = prepCanvas(cv, W, H);
  const padL = 34, padB = 22, padT = 14;
  const maxV = Math.max(goal, ...values) * 1.15 || 100;
  const plotW = W - padL - 8, plotH = H - padT - padB;
  ctx.font = '11px sans-serif';
  for (let i = 0; i <= 4; i++) {
    const y = padT + plotH - plotH * i / 4;
    ctx.fillStyle = '#8a917f'; ctx.fillText(Math.round(maxV * i / 4), 2, y + 4);
    ctx.strokeStyle = '#efe9dc'; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - 8, y); ctx.stroke();
  }
  const bw = Math.min(30, plotW / labels.length * 0.6);
  labels.forEach((lb, i) => {
    const x = padL + plotW / labels.length * (i + 0.5);
    const h = plotH * (values[i] || 0) / maxV;
    ctx.fillStyle = (values[i] || 0) > goal ? '#e8663c' : '#2c5a3f';
    ctx.beginPath(); ctx.roundRect(x - bw / 2, padT + plotH - h, bw, h, 4); ctx.fill();
    ctx.fillStyle = '#8a917f'; ctx.textAlign = 'center';
    ctx.fillText(lb.slice(5), x, H - 6);
  });
  const gy = padT + plotH - plotH * goal / maxV;
  ctx.strokeStyle = '#e8663c'; ctx.setLineDash([5, 4]);
  ctx.beginPath(); ctx.moveTo(padL, gy); ctx.lineTo(W - 8, gy); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = '#e8663c'; ctx.textAlign = 'left'; ctx.fillText('目标' + goal, padL + 2, gy - 4);
}
function lineChart(cv, points, target) {
  const W = Math.max(points.length * 46, 320), H = 200;
  const ctx = prepCanvas(cv, W, H);
  if (points.length < 2) { ctx.fillStyle = '#8a917f'; ctx.font = '13px sans-serif'; ctx.fillText('记录 2 次以上显示曲线', 20, 100); return; }
  const padL = 38, padB = 22, padT = 14;
  const vals = points.map(p => p.v);
  const min = Math.min(...vals, target || Infinity) - 1, max = Math.max(...vals) + 1;
  const plotW = W - padL - 10, plotH = H - padT - padB;
  const X = i => padL + plotW * i / (points.length - 1);
  const Y = v => padT + plotH - plotH * (v - min) / (max - min || 1);
  ctx.font = '11px sans-serif';
  for (let i = 0; i <= 4; i++) {
    const v = min + (max - min) * i / 4, y = Y(v);
    ctx.fillStyle = '#8a917f'; ctx.textAlign = 'left'; ctx.fillText(v.toFixed(1), 2, y + 4);
    ctx.strokeStyle = '#efe9dc'; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - 10, y); ctx.stroke();
  }
  ctx.strokeStyle = '#2c5a3f'; ctx.lineWidth = 2; ctx.beginPath();
  points.forEach((p, i) => i ? ctx.lineTo(X(i), Y(p.v)) : ctx.moveTo(X(i), Y(p.v)));
  ctx.stroke(); ctx.lineWidth = 1;
  points.forEach((p, i) => {
    ctx.fillStyle = '#2c5a3f'; ctx.beginPath(); ctx.arc(X(i), Y(p.v), 3, 0, 7); ctx.fill();
    if (i % Math.ceil(points.length / 8) === 0) { ctx.fillStyle = '#8a917f'; ctx.textAlign = 'center'; ctx.fillText(p.label.slice(5), X(i), H - 6); }
  });
  if (target) {
    const ty = Y(target);
    ctx.strokeStyle = '#e8663c'; ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(padL, ty); ctx.lineTo(W - 10, ty); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#e8663c'; ctx.textAlign = 'left'; ctx.fillText('目标' + target + 'kg', padL + 2, ty - 4);
  }
}
function ringSvg(pct, color) {
  const r = 45, c = 2 * Math.PI * r, p = Math.min(100, Math.max(0, pct));
  return `<svg width="110" height="110" viewBox="0 0 110 110">
    <circle cx="55" cy="55" r="${r}" fill="none" stroke="#efe9dc" stroke-width="9"/>
    <circle cx="55" cy="55" r="${r}" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round"
      stroke-dasharray="${(c * p / 100).toFixed(1)} ${c.toFixed(1)}"/></svg>`;
}

/* ============ 每日激励（按日期轮换，2026-10-03 陛下钦定） ============ */
const MOTI = [
  { f: 'm1.jpg', t: '今天举起的哑铃，就是明年的线条。' },
  { f: 'm2.jpg', t: '腿蹬起来，体重就掉下来。' },
  { f: 'm3.jpg', t: '自律的人，不用别人催。' },
  { f: 'm4.jpg', t: '先动起来，状态自己会跟上。' },
];
function motiOf(date) {
  const idx = Math.floor(new Date(date + 'T00:00:00').getTime() / 86400000);
  return MOTI[((idx % MOTI.length) + MOTI.length) % MOTI.length];
}

/* ============ 每日摄入维度分析（总览页能量卡 & 简报共用逻辑） ============ */
/* 运动消耗估算：MET × 体重(kg) × 小时（Compendium of Physical Activities 常用值） */
const EX_MET = {
  '骑自行车': 5.5, '跑步': 8, '快走': 4.3, '游泳': 6, '跳绳': 10, '力量训练': 4, '瑜伽': 3,
  '椭圆机': 5, '羽毛球': 5.5, '步行': 3.5, '户外步行': 4.0, '爬楼梯': 8, '爬山': 6.5,
  '球类运动': 7, '舞蹈': 5, '拉伸': 2.3, '家务': 3.0, '通勤步行': 3.5
};
function exBurnKcal(date) {
  const w = latestWeight() || 70;
  let s = 0;
  S.exercises.filter(e => e.date === date).forEach(e => {
    const kc = +e.calories || +e.kcal || 0;
    if (kc) { s += kc; return; }   /* 手环卡直存热量（已按6折口径）优先于 MET 重算 */
    const met = EX_MET[e.type] || 4;
    s += met * w * ((+e.minutes || 0) / 60);
  });
  return Math.round(s);
}
function macroAnalysis(kcal, mac, st, goal, exKcal) {
  const pT = +st.proteinTarget || 120, cT = +st.carbTarget || 215, fT = +st.fatTarget || 57;
  const out = [];
  if (!kcal) return ['今天还没记录，吃了东西随手记一下即可。'];
  const t = tdee();
  const realDeficit = t + (exKcal || 0) - kcal;
  out.push(exKcal > 0
    ? `摄入 ${kcal} kcal，运动燃烧约 ${exKcal} kcal → 实际缺口约 ${realDeficit} kcal${realDeficit < 0 ? '（今天超标，明天回归即可）' : ''}`
    : (kcal > goal ? `热量已超参考值 ${kcal - goal} kcal——一天超了不要紧，明天自然回归即可` : `热量余 ${goal - kcal} kcal，总量节奏正常`));
  if (mac.protein < pT * 0.8) out.push(`蛋白质缺口较大（差 ${pT - mac.protein}g）：下一餐加鸡蛋/鱼虾/瘦肉/无糖酸奶补上`);
  else if (mac.protein >= pT) out.push(`蛋白质已达标（${mac.protein}g），保肌肉的关键做对了`);
  else out.push(`蛋白质接近达标（差 ${pT - mac.protein}g），下一餐补一点`);
  if (mac.carb < cT * 0.5) out.push(`碳水偏低（${mac.carb}/${cT}g）：长期过低会乏力、掉发，主食别省——米饭/荞麦面/薯类都行`);
  else if (mac.carb > cT) out.push(`碳水超出 ${mac.carb - cT}g：下一餐主食减半即可`);
  else out.push(`碳水在轨道内（${mac.carb}/${cT}g）`);
  if (mac.fat > fT * 1.15) out.push(`脂肪已超 ${mac.fat - fT}g：今天剩的几餐避开油炸、肥肉和浓汤底`);
  else if (mac.fat > fT) out.push(`脂肪略超（+${mac.fat - fT}g），问题不大`);
  else out.push(`脂肪在轨道内（${mac.fat}/${fT}g）`);
  const fiberT = fiberTarget();
  if (mac.fiber < fiberT * 0.6) out.push(`膳食纤维缺口大（${mac.fiber}/${fiberT}g）：早餐换燕麦、主食留一半杂粮、蔬菜吃到 500g——可溶性纤维正是降 LDL 5.04 的利器`);
  else if (mac.fiber < fiberT * 0.8) out.push(`膳食纤维偏少（${mac.fiber}/${fiberT}g）：下午加餐来个苹果/猕猴桃，或一小把鹰嘴豆`);
  else if (mac.fiber >= fiberT) out.push(`膳食纤维已达标（${mac.fiber}/${fiberT}g）✓ 降脂稳糖护肠道`);
  else out.push(`膳食纤维接近达标（${mac.fiber}/${fiberT}g），再添一份杂粮/蔬菜即可`);
  return out;
}

/* ============ 健康督促规则（读 data/health_rules.json，按 2026 体检定制） ============ */
function dietZones(records) {
  const rules = S.rules && S.rules.diet;
  if (!rules || !records) return { red: [], yellow: [] };
  const RED = rules.red.keywords || [], YEL = (rules.yellow && rules.yellow.keywords) || [];
  const red = [], yellow = [];
  (records || []).forEach(r => {
    const n = String(r.name || '');
    if (RED.some(k => n.includes(k))) { if (!red.includes(n)) red.push(n); }
    else if (YEL.some(k => n.includes(k))) { if (!yellow.includes(n)) yellow.push(n); }
  });
  return { red, yellow };
}
function healthTips(date) {
  const rules = S.rules;
  if (!rules) return [];
  const out = [];
  const day = dayOf(date);
  const { red, yellow } = dietZones(day.records);
  if (red.length) out.push({ lv: 'red', text: `🍺 红区餐提醒：今日含「${red.join('、')}」。高嘌呤／高饱和脂肪／果糖／酒精会直接推高 LDL 5.04、尿酸 539、脂肪肝与血压——下一餐用蔬菜＋豆腐/鱼虾＋杂粮补偿，多饮水。` });
  else if (yellow.length) out.push({ lv: 'warn', text: `🟡 黄区提示：今日含「${yellow.join('、')}」（精制碳水／高果糖／坚果）。不是不能吃，控量即可——主食留一半给杂粮。` });
  const fiberT = fiberTarget();
  const fib = dayMacros(date).fiber;
  if (fib > 0 && fib < fiberT * 0.6) out.push({ lv: 'warn', text: `🥬 今日膳食纤维仅 ${fib}g（目标 ${fiberT}g）：早餐换燕麦、主食掺一半杂粮、蔬菜吃够 500g——可溶性纤维降 LDL，不可溶性稳血糖增饱腹。` });
  else if (fib > 0 && fib < fiberT) out.push({ lv: 'warn', text: `🥬 膳食纤维 ${fib}/${fiberT}g，还差 ${Math.round(fiberT - fib)}g：加餐来个水果或一小把鹰嘴豆即可补齐。` });
  else if (fib >= fiberT) out.push({ lv: 'ok', text: `🥬 膳食纤维 ${fib}g 已达标 ✓ 降脂稳糖护肠道。` });
  const exToday = (S.exercises || []).filter(e => e.date === date);
  const exMin = exToday.reduce((s, e) => s + exMinutes(e), 0);
  const exTarget = +((S.settings || {}).activityMinutesTarget) || 30;
  const avoid = (rules.exercise && rules.exercise.avoid) || [];
  const hi = exToday.find(e => avoid.some(k => String(e.name || '').includes(k)));
  if (hi) out.push({ lv: 'red', text: `⚠️ 记录到高强度运动「${hi.name}」——按当前指标（冠脉钙化＋尿酸高）建议换低冲击：快走／游泳／骑行，量力而行。` });
  else if (exMin === 0) out.push({ lv: 'warn', text: '🏃 今天还没动：晚上抽 20–30 分钟快走（能说话的强度即可）——降脂、护肝、稳尿酸都靠它。' });
  else if (exMin < exTarget) out.push({ lv: 'warn', text: `🏃 今日活动 ${exMin}/${exTarget} 分钟——睡前再补 ${exTarget - exMin} 分钟快走即达标。` });
  else out.push({ lv: 'ok', text: `✅ 今日活动 ${exMin} 分钟已达标，低冲击有氧正是冠脉钙化＋尿酸高的对症运动。` });
  /* 血压/腰围科目督促（metrics.json 当日值） */
  const mToday = metricsOf(date).find(x => x.sbp || x.waist);
  if (mToday) {
    const bg = bpGrade(mToday.sbp, mToday.dbp);
    if (mToday.sbp && bg === 'bad') out.push({ lv: 'red', text: `🩺 今日血压 ${mToday.sbp}/${mToday.dbp}，已过就诊线：安静 5 分钟后复测；家庭自测连续 ≥140/90 请心内科随诊。` });
    else if (mToday.sbp && bg === 'warn') out.push({ lv: 'warn', text: `🩺 今日血压 ${mToday.sbp}/${mToday.dbp}，正常高值：今天限盐、晚上快走 30 分钟，明早复测。` });
    else if (mToday.sbp) out.push({ lv: 'ok', text: `🩺 今日血压 ${mToday.sbp}/${mToday.dbp} 达标 ✓` });
    if (mToday.waist && mToday.waist >= 90) out.push({ lv: 'warn', text: `📐 今日腰围 ${mToday.waist}cm（目标 <90）：内脏脂肪的主指标，减重是最直接的解药。` });
  }
  const sleeps = (S.sleeps || []).slice(-7);
  if (sleeps.length) {
    const avg = sleeps.reduce((s, x) => s + (+x.hours || 0), 0) / sleeps.length;
    if (avg < 6.5) out.push({ lv: 'red', text: `🌙 近 7 日睡眠均 ${avg.toFixed(1)}h——熬夜当晚食欲激素波动≈多吃一顿，红区餐风险翻倍。今晚 23:00 前躺平。` });
    else if (avg < 7.5) out.push({ lv: 'warn', text: `🌙 近 7 日睡眠均 ${avg.toFixed(1)}h，目标 7.5h+。今晚提前 30 分钟放下手机。` });
  }
  return out;
}

/* ============ 视图：每日总览 ============ */
function renderDash(el) {
  const st = S.settings, goal = +st.goalCalories || 1900;
  const kcal = dayKcal(S.date), mac = dayMacros(S.date);
  const w = latestWeight();
  const exMin = S.exercises.filter(e => e.date === S.date).reduce((s, e) => s + exMinutes(e), 0);
  const exKcal = exBurnKcal(S.date);
  const exDerived = S.exercises.some(e => e.date === S.date && !(+e.minutes) && (+e.calories || +e.kcal));
  const exTarget = +st.activityMinutesTarget || 30;
  const startDate = S.weights.length ? S.weights[0].date : S.date;
  const planDays = Math.max(1, Math.round((new Date(S.date) - new Date(startDate)) / 86400000) + 1);
  const hour = new Date().getHours();
  const hello = hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  /* ★2026-10-18：总览支持翻看历史日期——isToday/prev/next/wd 全按 S.date 算，不再默认今天 */
  const isToday = S.date === todayStr();
  const base = new Date(S.date + 'T00:00:00');
  const prev = todayStr(new Date(base.getTime() - 86400000));
  const next = todayStr(new Date(base.getTime() + 86400000));
  const wd = '日一二三四五六'[base.getDay()];

  let tipTitle, tipBody, tipBtn, tipView;
  if (S.pendingImport > 0) {
    tipTitle = '有新照片待整理'; tipBody = `微信自动采集了 ${S.pendingImport} 张照片，夜间将自动整理。也可现在手动补录。`;
    tipBtn = '查看照片'; tipView = 'diet';
  } else if (!S.weights.some(x => x.date === S.date)) {
    tipTitle = isToday ? '补记晨间体重，趋势会更清楚' : '该日未记体重'; tipBody = '每天固定时间称一次（建议晨起空腹），趋势最准。';
    tipBtn = '记录体重'; tipView = 'body';
  } else if (kcal === 0) {
    tipTitle = isToday ? '今天还没记录饮食' : '该日没有饮食记录'; tipBody = '点几个常用食物按钮，或在「饮食营养」页拖入照片，10 秒搞定。';
    tipBtn = '去记录'; tipView = 'diet';
  } else {
    tipTitle = isToday ? '今天按节奏推进中' : '该日摄入回顾'; tipBody = `已摄入 ${kcal} kcal，距目标还余 ${Math.max(0, goal - kcal)} kcal。饮水 ${dayWater(S.date)} ml。`;
    tipBtn = '查看饮食'; tipView = 'diet';
  }

  el.innerHTML = `
  ${SNAPSHOT ? '<div class="todo-strip">📱 手机快照 · 生成于 ' + esc((typeof window !== 'undefined' && window.__SNAPSHOT_TIME__) || '') + ' · 数据截至昨晚跑批。今日记录请发微信「文件传输助手」，晚上自动整理入账。</div>' : ''}
  ${STATIC_MODE ? '<div class="todo-strip" style="background:#f3ead6">📱 手机版（只读）· 数据截至前一晚自动整理。白天记录请发微信「文件传输助手」，晚上电脑自动入账。</div>' : ''}
  ${S.pendingImport > 0 ? `<div class="todo-strip">📥 已自动采集 <b>${S.pendingImport}</b> 张微信照片，今晚 22:30 将自动整理归档；您也可以随时去「饮食营养」页手动补录。</div>` : ''}
  <div class="date-nav">
    <button id="dPrev" title="前一天">‹</button><input type="date" id="dDate" value="${S.date}" max="${todayStr()}"><button id="dNext" title="后一天">›</button>
    <span class="muted">${isToday ? '今天' : esc(S.date)} · 当日总览${isToday ? '' : '（回看）'}</span>
    ${isToday ? '' : '<button class="btn ghost small" id="dashToday">回到今天</button>'}
  </div>
  <div class="hero">
    <div class="hero-left">
      <div class="hi">${hello} · 陛下</div>
      <h1>陛下，${isToday ? '今天' : '这一天'}也按<br>自己的节奏来。</h1>
      <div class="date">${S.date} · 星期${wd}</div>
      <div class="hero-chips"><span>计划第 ${planDays} 天</span><span>距目标 ${Math.max(0, (w - (+st.targetWeight || 75))).toFixed(1)} kg</span><span>数据在本机 · 不上传</span></div>
    </div>
    <div class="hero-right">
      <div class="tip-title">${tipTitle}</div>
      <div class="tip-body">${tipBody}</div>
      <button class="hero-btn" id="heroGo">${tipBtn}</button>
    </div>
    <div class="hero-moti" id="motiBox">
      <img src="photos/motivation/${motiOf(S.date).f}" alt="今日激励" onerror="document.getElementById('motiBox').classList.add('noimg')">
      <div class="moti-cap">${motiOf(S.date).t}</div>
    </div>
  </div>

  <div class="dash-grid">
    <div>
      <div class="card">
        <h3>当日能量 <span class="link" data-go="diet">调整可在饮食页 ›</span></h3>
        <div class="energy-top">
          <div class="energy-big"><span class="have">${kcal}<small>kcal 已摄入</small></span></div>
          <div class="energy-big"><span class="goal">${goal}<small>kcal 新参考值</small></span></div>
        </div>
        <div class="macro m-kcal"><div class="m-head"><b>热量</b><span>${kcal} / ${goal} kcal</span></div><div class="bar"><i style="width:${Math.min(100, kcal / goal * 100)}%"></i></div><div class="m-scale"><span>0</span><span>${goal} kcal</span></div></div>
        <div class="macro m-protein"><div class="m-head"><b>蛋白质</b><span>${mac.protein} / ${st.proteinTarget}g</span></div><div class="bar"><i style="width:${Math.min(100, mac.protein / (+st.proteinTarget || 120) * 100)}%"></i></div><div class="m-scale"><span>0</span><span>${st.proteinTarget} g</span></div></div>
        <div class="macro m-carb"><div class="m-head"><b>碳水</b><span>${mac.carb} / ${st.carbTarget}g</span></div><div class="bar"><i style="width:${Math.min(100, mac.carb / (+st.carbTarget || 215) * 100)}%"></i></div><div class="m-scale"><span>0</span><span>${st.carbTarget} g</span></div></div>
        <div class="macro m-fat"><div class="m-head"><b>脂肪</b><span>${mac.fat} / ${st.fatTarget}g</span></div><div class="bar"><i style="width:${Math.min(100, mac.fat / (+st.fatTarget || 57) * 100)}%"></i></div><div class="m-scale"><span>0</span><span>${st.fatTarget} g</span></div></div>
        <div class="macro m-fiber"><div class="m-head"><b>膳食纤维</b><span>${mac.fiber} / ${fiberTarget()}g</span></div><div class="bar"><i style="width:${Math.min(100, mac.fiber / fiberTarget() * 100)}%"></i></div><div class="m-scale"><span>0</span><span>${fiberTarget()} g</span></div></div>
      </div>
      <div class="card">
        <h3>🥗 精准营养目标监控 <span class="link" style="cursor:default">每日目标</span></h3>
        ${renderNutriCard(S.date)}
      </div>
    </div>
    <div>
      <div class="card">
        <h3>当日饮水 <span class="link" data-go="settings">目标可在设置页调整 ›</span></h3>
        ${renderWaterCard(S.date)}
      </div>
      <div class="card">
        <h3>身体趋势 <span class="link" data-go="body">查看 ›</span></h3>
        <div class="body-num"><span class="v">${w.toFixed(1)}</span><span class="u">kg 当前体重</span></div>
        <div class="body-sub">
          <div class="pill"><div class="k">7 日均衡</div><div class="v">${avg7()}<em> kg</em></div></div>
          <div class="pill"><div class="k">距目标</div><div class="v">${Math.max(0, w - (+st.targetWeight || 75)).toFixed(1)}<em> kg</em></div></div>
        </div>
      </div>
      ${renderRespCard()}
      <div class="card">
        <h3>当日活动 <span class="link" data-go="train">记录 ›</span></h3>
        <div class="ring-wrap">
          <div class="ring">${ringSvg(exMin / exTarget * 100, '#e8663c')}
            <div class="ring-txt"><span class="v">${Math.min(100, Math.round(exMin / exTarget * 100))}%</span><span class="k">达成</span></div>
          </div>
          <div class="ring-side">
            <div class="big">${exMin}<small> / ${exTarget} 分钟</small></div>
            <div class="sub">${exMin >= exTarget ? (isToday ? '今日活动达标 ✓' : '当日活动达标 ✓') : 'BMI≥32 起步建议：快走 / 游泳等低冲击'}${exDerived ? '（手环活动卡折算）' : ''}${exKcal ? ` · 消耗约 ${exKcal} 千卡` : ''}</div>
          </div>
        </div>
      </div>
      <div class="card">
        <h3>当日照片 <span class="link" data-go="diet">整理 ›</span></h3>
        <div class="photo-grid">${dayOf(S.date).photos.slice(-6).map(p => `<div class="photo-item"><img src="photos/${S.date}/${encodeURIComponent(p.file)}" data-open="photos/${S.date}/${encodeURIComponent(p.file)}" onerror="this.style.display='none';this.parentNode.classList.add('fail')"></div>`).join('') || '<div class="muted">白天微信拍的照片，会自动出现在这里</div>'}</div>
      </div>
    </div>
  </div>`;

  el.querySelector('#heroGo').onclick = () => { S.view = tipView || 'diet'; renderView(); };
  /* ★2026-10-18：总览日期翻看（与饮食页 date-nav 同模式，S.date 全局共享） */
  el.querySelector('#dPrev').onclick = () => { S.date = prev; renderView(); };
  el.querySelector('#dNext').onclick = () => { if (S.date < todayStr()) { S.date = next; renderView(); } };
  el.querySelector('#dDate').onchange = e => { S.date = e.target.value || S.date; renderView(); };
  const dashToday = el.querySelector('#dashToday');
  if (dashToday) dashToday.onclick = () => { S.date = todayStr(); renderView(); };
  el.querySelectorAll('.link[data-go]').forEach(a => a.onclick = () => { S.view = a.dataset.go; renderView(); });
  bindWaterEvents(el);
  bindSubjectEvents(el);
  el.querySelectorAll('img[data-open]').forEach(im => im.onclick = () => window.open(im.dataset.open, '_blank'));
}

/* ============ 视图：饮食营养 ============ */
function renderDiet(el) {
  const d = dayOf(S.date);
  const kcal = dayKcal(S.date), goal = +S.settings.goalCalories || 1900;
  const base = new Date(S.date + 'T00:00:00');
  const prev = todayStr(new Date(base.getTime() - 86400000));
  const next = todayStr(new Date(base.getTime() + 86400000));
  el.innerHTML = `
  <div class="date-nav">
    <button id="dPrev">‹</button><input type="date" id="dDate" value="${S.date}"><button id="dNext">›</button>
    ${S.days[prev] && S.days[prev].records.length ? '<button class="btn ghost small" id="copyPrev">📋 重复前一天</button>' : ''}
    <span class="muted">${S.date === todayStr() ? '今天' : esc(S.date)} · 已摄入 ${kcal} / ${goal} kcal</span>
  </div>
  <div class="card">
    <h3>快速记录</h3>
    <div class="meal-tabs">${MEALS.map(m => `<button class="meal-tab ${m === S.meal ? 'active' : ''}" data-meal="${m}">${m}</button>`).join('')}</div>
    <div class="row" style="margin-bottom:10px">${COMBOS.map((c, i) => `<button class="combo-btn" data-combo="${i}">${c.label}</button>`).join('')}</div>
    <div class="chips">${S.foods.map((f, i) => `<button class="chip" data-food="${i}">${esc(f.name)} <span class="muted">${f.defaultGrams}克</span></button>`).join('')}</div>
    <div class="text-input-row">
      <input id="txtInput" placeholder="文字记录，如：250克菠菜、80克水浸金枪鱼、2个鸡蛋">
      <button class="btn" id="txtAdd">解析</button>
    </div>
  </div>
  <div class="card">
    <h3>照片（白天微信拍的会自动进来，也可手动拖入）</h3>
    <div class="dropzone" id="dropzone">从微信窗口把照片拖到这里，或点击选择文件<br><span class="muted">建议白天用微信「文件传输助手」以「文件」方式发照片，系统每 2 分钟自动采集一次</span></div>
    <input type="file" id="fileInput" accept="image/*" multiple class="hidden">
    <div class="photo-grid" id="photoGrid"></div>
  </div>
  <div class="card"><h3>当日明细</h3><div id="recList"></div></div>`;

  el.querySelector('#dPrev').onclick = () => { S.date = prev; renderView(); };
  el.querySelector('#dNext').onclick = () => { if (S.date < todayStr()) { S.date = next; renderView(); } };
  el.querySelector('#dDate').onchange = e => { S.date = e.target.value || S.date; renderView(); };
  el.querySelectorAll('.meal-tab').forEach(b => b.onclick = () => { S.meal = b.dataset.meal; renderDiet(el); });
  el.querySelectorAll('.chip').forEach(b => b.onclick = () => {
    const f = S.foods[+b.dataset.food];
    addRecord(f.name, f.defaultGrams); toast(`已记录 ${f.name}`); renderDiet(el);
  });
  el.querySelectorAll('.combo-btn').forEach(b => b.onclick = () => {
    const c = COMBOS[+b.dataset.combo];
    c.items.forEach(([n, g]) => addRecord(n, g, c.meal, 'combo'));
    toast('已记录' + c.label); renderDiet(el);
  });
  const cp = el.querySelector('#copyPrev');
  if (cp) cp.onclick = () => {
    dayOf(prev).records.forEach(r => d.records.push({ ...r, id: r.id + '_c' + Math.random().toString(36).slice(2, 5) }));
    saveDay(S.date).then(() => { toast('已复制前一日记录'); renderView(); });
  };
  const txtAdd = () => {
    const v = el.querySelector('#txtInput').value.trim(); if (!v) return;
    const items = parseText(v);
    const foods = items.filter(i => i.kind !== 'water');
    const waters = items.filter(i => i.kind === 'water');
    foods.forEach(it => addRecord(it.name, it.grams));
    const wml = waters.reduce((s, i) => s + i.ml, 0);
    if (wml) { const d = dayOf(S.date); d.water = (+d.water || 0) + wml; if (!Array.isArray(d.waterLogs)) d.waterLogs = []; d.waterLogs.push({ ml: wml, time: nowHM(), note: '文字记录' }); }
    const miss = foods.filter(i => !i.ok).length;
    toast(`已记录 ${foods.length} 项` + (wml ? ` · 饮水 ${wml}ml` : '') + (miss ? `（${miss} 项不在食物库，热量为 0，请手动补）` : ''));
    el.querySelector('#txtInput').value = '';
    saveDay(S.date).then(renderView);
  };
  el.querySelector('#txtAdd').onclick = txtAdd;
  el.querySelector('#txtInput').onkeydown = e => { if (e.key === 'Enter') txtAdd(); };

  const dz = el.querySelector('#dropzone'), fi = el.querySelector('#fileInput');
  dz.onclick = () => fi.click();
  fi.onchange = () => { uploadPhotos([...fi.files]); fi.value = ''; };
  ['dragover', 'dragenter'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
  dz.addEventListener('drop', e => uploadPhotos([...e.dataTransfer.files]));

  const pg = el.querySelector('#photoGrid');
  pg.innerHTML = d.photos.map((p, i) => `
    <div class="photo-item">
      <img src="photos/${S.date}/${encodeURIComponent(p.file)}" data-open="photos/${S.date}/${encodeURIComponent(p.file)}" onerror="this.style.display='none';this.parentNode.classList.add('fail')">
      <select data-i="${i}">${MEALS.map(m => `<option ${m === p.meal ? 'selected' : ''}>${m}</option>`).join('')}</select>
      ${S.settings.aiKey ? `<button class="ai-btn" data-i="${i}">AI识别</button>` : ''}
    </div>`).join('') || '<div class="muted">本日还没有照片</div>';
  pg.querySelectorAll('select').forEach(s => s.onchange = () => { d.photos[+s.dataset.i].meal = s.value; saveDay(S.date).then(() => { toast('照片餐次已改为「' + s.value + '」'); renderView(); }); });
  pg.querySelectorAll('img').forEach(im => im.onclick = () => window.open(im.dataset.open, '_blank'));
  pg.querySelectorAll('.ai-btn').forEach(b => b.onclick = () => aiRecognize(d.photos[+b.dataset.i], b));

  /* 明细列表 */
  const box = el.querySelector('#recList');
  let html = '', grand = 0;
  for (const m of MEALS) {
    const recs = d.records.filter(r => r.meal === m);
    if (!recs.length) continue;
    const sub = recs.reduce((s, r) => s + (+r.kcal || 0), 0); grand += sub;
    html += `<div class="meal-title">${m}<span class="sub">${sub} kcal</span></div>` +
      recs.map(r => `<div class="record-row" data-id="${esc(r.id)}">
        <input class="rname" value="${esc(r.name)}" title="可修改菜名">
        <input class="grams" type="number" value="${r.grams}"><span class="muted">克</span>
        <span class="kcal">${r.kcal || 0}</span><button class="del">✕</button></div>`).join('');
  }
  box.innerHTML = html || '<div class="muted" style="padding:8px 0">本日还没有记录</div>';
  if (grand) box.insertAdjacentHTML('beforeend', `<div class="meal-title" style="text-align:right">合计：${grand} kcal</div>`);
  box.querySelectorAll('.record-row').forEach(row => {
    const rec = d.records.find(r => r.id === row.dataset.id); if (!rec) return;
    row.querySelector('.rname').onchange = e => {
      rec.name = e.target.value.trim() || rec.name;
      const food = findFood(rec.name);
      if (food) rec.kcal = recKcal(food, rec.grams);
      saveDay(S.date).then(renderView);
    };
    row.querySelector('.grams').onchange = e => {
      rec.grams = +e.target.value || 0;
      const food = findFood(rec.name);
      rec.kcal = food ? recKcal(food, rec.grams) : rec.kcal;
      saveDay(S.date).then(renderView);
    };
    row.querySelector('.del').onclick = () => {
      d.records = d.records.filter(r => r.id !== rec.id);
      saveDay(S.date).then(renderView);
    };
  });
}

/* ============ 视图：身体趋势 ============ */
function renderBody(el) {
  const w = latestWeight();
  el.innerHTML = `
  <div class="card">
    <h3>⚖️ 体重打卡</h3>
    <div class="row">
      <input type="date" id="wDate" value="${todayStr()}" style="border:1px solid var(--line);border-radius:10px;padding:8px">
      <input type="number" step="0.1" id="wKg" placeholder="kg" style="width:90px;border:1px solid var(--line);border-radius:10px;padding:8px">
      <button class="btn orange" id="wAdd">记录</button>
      <span class="muted">当前 ${w.toFixed(1)}kg · 目标 ${S.settings.targetWeight}kg · 还差 ${(w - (+S.settings.targetWeight || 75)).toFixed(1)}kg</span>
    </div>
    <div class="chart-box" style="margin-top:12px"><canvas id="chartW"></canvas></div>
  </div>
  <div class="card">
    <h3>历史记录</h3>
    ${S.weights.length ? `<table><tr><th>日期</th><th>体重 kg</th><th>较上次</th></tr>
      ${S.weights.slice(-15).reverse().map((x, i, arr) => {
        const prev = arr[i + 1];
        const diff = prev ? (x.kg - prev.kg) : null;
        return `<tr><td>${esc(x.date)}</td><td class="num">${(+x.kg).toFixed(1)}</td>
        <td class="num ${diff == null ? 'muted' : diff <= 0 ? 'good' : 'bad'}">${diff == null ? '—' : (diff > 0 ? '+' : '') + diff.toFixed(1)}</td></tr>`;
      }).join('')}</table>` : '<div class="muted">还没有体重记录</div>'}
  </div>
  <div class="card"><h3>💡 提示</h3><div class="muted" style="line-height:1.9">
    · 建议每天<strong>晨起空腹、同一时间</strong>称重，波动 1–2kg 属正常（水分/肠道内容物）。<br>
    · 看趋势比看单日更重要：连续 2 周不降再启动平台期分析。<br>
    · BMI≥32：运动前建议先做体检（血压/血糖/血脂/关节），本工具不提供医疗建议。
  </div></div>`;
  lineChart(el.querySelector('#chartW'), S.weights.slice(-30).map(x => ({ label: x.date, v: +x.kg })), +S.settings.targetWeight || null);
  el.querySelector('#wAdd').onclick = () => {
    const kg = parseFloat(el.querySelector('#wKg').value);
    if (!kg) return toast('请输入体重');
    const date = el.querySelector('#wDate').value || todayStr();
    S.weights = S.weights.filter(x => x.date !== date);
    S.weights.push({ date, kg }); S.weights.sort((a, b) => a.date < b.date ? -1 : 1);
    S.settings.weight = kg;
    saveFile('weights', S.weights).then(() => saveFile('settings', S.settings)).then(() => { toast('体重已记录'); renderView(); });
  };
}

/* ============ 视图：训练与作息 ============ */
function renderTrain(el) {
  el.innerHTML = `
  <div class="card">
    <h3>🏃 运动打卡</h3>
    <div class="row">
      <select id="eType" style="border:1px solid var(--line);border-radius:10px;padding:8px">
        <option>快走</option><option>游泳</option><option>力量训练</option><option>骑行</option><option>拉伸/瑜伽</option><option>其他</option>
      </select>
      <input type="number" id="eMin" placeholder="分钟" style="width:90px;border:1px solid var(--line);border-radius:10px;padding:8px">
      <input type="date" id="eDate" value="${todayStr()}" style="border:1px solid var(--line);border-radius:10px;padding:8px">
      <button class="btn" id="eAdd">记录</button>
    </div>
    ${tableRecent(S.exercises.slice(-10).reverse(), 'type')}
  </div>
  <div class="card">
    <h3>😴 睡眠打卡</h3>
    <div class="row">
      <input type="number" step="0.5" id="sH" placeholder="小时" style="width:90px;border:1px solid var(--line);border-radius:10px;padding:8px">
      <select id="sQ" style="border:1px solid var(--line);border-radius:10px;padding:8px">
        <option value="5">很好</option><option value="4">较好</option><option value="3" selected>一般</option><option value="2">较差</option><option value="1">很差</option>
      </select>
      <input type="date" id="sDate" value="${todayStr()}" style="border:1px solid var(--line);border-radius:10px;padding:8px">
      <button class="btn" id="sAdd">记录</button>
    </div>
    ${tableRecent(S.sleeps.slice(-10).reverse(), 'sleep')}
    ${huaweiSleepPanel(S.sleeps)}
  </div>
  <div class="card"><h3>💡 起步阶段建议（BMI≥32 适用）</h3><div class="muted" style="line-height:1.9">
    · 以<strong>快走、游泳、椭圆机</strong>等低冲击运动为主，保护膝踝关节，从每次 20–30 分钟开始。<br>
    · 睡眠目标 7–9 小时；睡前 90 分钟少糖少屏。<br>
    · 如有头晕、心慌、关节疼痛，立即停止并咨询医生。
  </div></div>`;
  el.querySelector('#eAdd').onclick = () => {
    const min = parseInt(el.querySelector('#eMin').value);
    if (!min) return toast('请输入时长');
    S.exercises.push({ date: el.querySelector('#eDate').value || todayStr(), type: el.querySelector('#eType').value, minutes: min });
    saveFile('exercises', S.exercises).then(() => { toast('运动已记录'); renderView(); });
  };
  el.querySelector('#sAdd').onclick = () => {
    const h = parseFloat(el.querySelector('#sH').value);
    if (!h) return toast('请输入时长');
    S.sleeps.push({ date: el.querySelector('#sDate').value || todayStr(), hours: h, quality: +el.querySelector('#sQ').value });
    saveFile('sleeps', S.sleeps).then(() => { toast('睡眠已记录'); renderView(); });
  };
}
function tableRecent(rows, kind) {
  if (!rows.length) return '<div class="muted" style="margin-top:8px">还没有记录</div>';
  const Q = { 5: '很好', 4: '较好', 3: '一般', 2: '较差', 1: '很差' };
  return `<table style="margin-top:10px"><tr><th>日期</th><th>${kind === 'type' ? '类型' : '时长(h)'}</th><th>${kind === 'type' ? '分钟' : '质量'}</th></tr>` +
    rows.map(r => `<tr><td>${esc(r.date)}</td><td class="num">${esc(kind === 'type' ? r.type : r.hours)}</td><td class="num">${esc(kind === 'type' ? r.minutes : (Q[r.quality] || r.quality))}</td></tr>`).join('') + '</table>';
}

/* ============ 华为手环睡眠详情（由夜间整理从睡眠长图读取写入） ============ */
function huaweiSleepPanel(sleeps) {
  const withDetail = (sleeps || []).filter(s => s.score || s.hrv || s.spo2);
  if (!withDetail.length) {
    return `<div class="muted" style="margin-top:12px">⌚️ 华为手环睡眠详情：暂未读到。<br>
    <span style="font-size:12px">提示：睡眠长图请用「文件」方式发到文件传输助手（jpg 明文可读）；发「照片」是微信压缩格式，读不出内容。</span></div>`;
  }
  const s = withDetail[withDetail.length - 1];
  const mm = v => v == null ? '—' : `${Math.floor(v / 60)}时${String(v % 60).padStart(2, '0')}分`;
  const grade = (v, good, bad) => v == null ? '' : (v >= good ? 'good' : v <= bad ? 'bad' : 'warn');
  return `
  <div style="margin-top:16px;padding:14px;border:1px solid var(--line);border-radius:14px;background:var(--cream,#fdfbf6)">
    <div style="font-weight:600;margin-bottom:4px">⌚️ 华为手环睡眠详情 <span class="muted" style="font-weight:400;font-size:12px">${esc(s.date)}${s.bedtime ? ` · 入睡 ${esc(s.bedtime)} → 醒来 ${esc(s.waketime)}` : ''}</span></div>
    <div class="stat-cards" style="margin:10px 0 4px">
      <div class="stat-card"><div class="v ${grade(s.score, 80, 60)}">${s.score ?? '—'}</div><div class="k">睡眠评分</div></div>
      <div class="stat-card"><div class="v">${mm(s.deepMin)}</div><div class="k">深睡 ${s.deepPct != null ? s.deepPct + '%' : ''}</div></div>
      <div class="stat-card"><div class="v">${mm(s.remMin)}</div><div class="k">快速动眼 ${s.remPct != null ? s.remPct + '%' : ''}</div></div>
      <div class="stat-card"><div class="v ${grade(s.efficiency, 85, 70)}">${s.efficiency != null ? s.efficiency + '%' : '—'}</div><div class="k">清醒次数 ${s.awakeCount ?? '—'}</div></div>
      <div class="stat-card"><div class="v ${grade(s.hrv, 60, 40)}">${s.hrv ?? '—'}<span style="font-size:12px">ms</span></div><div class="k">心率变异性</div></div>
      <div class="stat-card"><div class="v ${grade(s.restingHr, 0, 70)}">${s.restingHr ?? '—'}</div><div class="k">静息心率 次/分</div></div>
      <div class="stat-card"><div class="v ${grade(s.spo2, 95, 92)}">${s.spo2 != null ? s.spo2 + '%' : '—'}</div><div class="k">平均血氧</div></div>
      <div class="stat-card"><div class="v">${s.respRate ?? '—'}</div><div class="k">呼吸 次/分</div></div>
    </div>
    <div class="muted" style="font-size:12px;margin-top:8px">
      浅睡 ${mm(s.lightMin)}（${s.lightPct ?? '—'}%）· 清醒占比 ${s.awakePct ?? '—'}% ·
      夜间心率 ${s.peakHR ?? '—'} 次/分 ·
      建议：${s.score >= 80 ? '睡眠质量良好，保持作息。' : s.score >= 70 ? '尚可，争取把入睡时间提前到 23:30 前。' : '评分偏低，重点是固定入睡时间与睡前 90 分钟不看屏幕。'}
    </div>
  </div>`;
}

/* ============ 呼吸治疗卡（瑞迈特呼吸机 · 只展示趋势，不作医学解读） ============
   数据来自「华为睡眠呼吸治疗报告卡」截图，夜间整理写入 metrics.json 的 note，
   由 respRows() 解析。治疗参数异常与否请遵医嘱，本卡只如实呈现与画趋势。 */
function renderRespCard() {
  const rows = respRows();
  if (!rows.length) return '';
  const last = rows[rows.length - 1];
  const v = (x, suffix) => x == null ? '—' : `${x}${suffix || ''}`;
  const spark = (vals, color) => {
    const nums = vals.filter(x => x != null);
    if (nums.length < 2) return '';
    const lo = Math.min(...nums), hi = Math.max(...nums), span = hi - lo || 1;
    const pts = vals.map((x, i) => x == null ? '' : `${(i / (vals.length - 1) * 100).toFixed(1)},${(26 - (x - lo) / span * 22).toFixed(1)}`).filter(Boolean).join(' ');
    return `<svg viewBox="0 0 100 30" preserveAspectRatio="none" style="width:100%;height:26px;display:block"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`;
  };
  return `
  <div class="card" id="respCard">
    <h3>🫁 呼吸治疗 <span class="muted" style="font-weight:400;font-size:12px">瑞迈特 · 截图转发入账</span></h3>
    <div class="stat-cards" style="margin:8px 0 4px">
      <div class="stat-card"><div class="v">${v(last.score)}</div><div class="k">治疗评分</div></div>
      <div class="stat-card"><div class="v">${v(last.useMin)}<span style="font-size:12px">/60</span></div><div class="k">使用 分钟</div></div>
      <div class="stat-card"><div class="v">${v(last.ahi)}</div><div class="k">AHI</div></div>
      <div class="stat-card"><div class="v">${v(last.leak)}</div><div class="k">平均漏气 L/min</div></div>
    </div>
    <div class="muted" style="font-size:12px;margin:6px 0 2px">AHI 趋势（越低越好）· 最近 ${rows.length} 次</div>
    ${spark(rows.map(r => r.ahi), '#3a7d5d')}
    <div style="overflow-x:auto;margin-top:8px"><table class="resp-tbl">
      <tr><th>日期</th><th>评分</th><th>使用</th><th>AHI</th><th>AI/HI/CAI</th><th>吸/呼压</th><th>漏气</th></tr>
      ${rows.slice().reverse().map(r => `<tr class="${r.date === S.date ? 'cur' : ''}">
        <td>${esc(r.date)}</td><td>${v(r.score)}</td><td>${v(r.useMin)}</td><td>${v(r.ahi)}</td>
        <td>${r.ai != null || r.hi != null || r.cai != null ? `${v(r.ai)}/${v(r.hi)}/${v(r.cai)}` : '—'}</td>
        <td>${r.ipap != null || r.epap != null ? `${v(r.ipap)}/${v(r.epap)}` : '—'}</td>
        <td>${v(r.leak)}</td></tr>`).join('')}
    </table></div>
    <div class="muted" style="font-size:11.5px;margin-top:8px;line-height:1.6">仅作记录与趋势展示，不构成医学解读；治疗压力/参数调整请遵睡眠专科医嘱。</div>
  </div>`;
}

/* ============ 视图：每周复盘 ============ */
function renderReview(el) {
  const st = S.settings, goal = +st.goalCalories || 1900;
  const pT = +st.proteinTarget || 120, cT = +st.carbTarget || 215, fT = +st.fatTarget || 57;
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const dt = todayStr(new Date(Date.now() - i * 86400000));
    days.push({ date: dt, kcal: S.days[dt] ? dayKcal(dt) : 0, has: !!(S.days[dt] && S.days[dt].records.length) });
  }
  const last7 = days.slice(7);
  const valid = last7.filter(d => d.has);
  const n = valid.length || 1;
  const avg = valid.length ? Math.round(valid.reduce((s, d) => s + d.kcal, 0) / n) : 0;
  const okDays = valid.filter(d => d.kcal <= goal).length;
  const rate = valid.length ? Math.round(okDays / n * 100) : 0;
  const w7 = S.weights.filter(w => w.date >= last7[0].date);
  const wDelta = w7.length >= 2 ? (w7[w7.length - 1].kg - w7[0].kg) : null;
  const wNow = latestWeight();

  /* ---- 三大营养素 7 日均值与达标率 ---- */
  let sP = 0, sC = 0, sF = 0, sFb = 0;
  valid.forEach(d => { const m = dayMacros(d.date); sP += m.protein; sC += m.carb; sF += m.fat; sFb += m.fiber; });
  const aP = Math.round(sP / n), aC = Math.round(sC / n), aF = Math.round(sF / n);
  const fiberT = fiberTarget();
  const aFb = Math.round(sFb / n * 10) / 10;
  const rP = valid.length ? Math.round(valid.filter(d => dayMacros(d.date).protein >= pT * 0.9).length / n * 100) : 0;
  const rC = valid.length ? Math.round(valid.filter(d => { const m = dayMacros(d.date); return m.carb >= cT * 0.5 && m.carb <= cT; }).length / n * 100) : 0;
  const rF = valid.length ? Math.round(valid.filter(d => dayMacros(d.date).fat <= fT).length / n * 100) : 0;
  const rFb = valid.length ? Math.round(valid.filter(d => dayMacros(d.date).fiber >= fiberT).length / n * 100) : 0;

  /* ---- 上周（前 7 天）均值：用于各大营养素趋势对比 ---- */
  const prevValid = days.slice(0, 7).filter(d => d.has);
  const pn = prevValid.length || 1;
  const pm = prevValid.length ? prevValid.reduce((a, d) => { const m = dayMacros(d.date); a.p += m.protein; a.c += m.carb; a.f += m.fat; a.fb += m.fiber; return a; }, { p: 0, c: 0, f: 0, fb: 0 }) : null;
  const aP2 = pm ? Math.round(pm.p / pn) : null, aC2 = pm ? Math.round(pm.c / pn) : null, aF2 = pm ? Math.round(pm.f / pn) : null, aFb2 = pm ? Math.round(pm.fb / pn * 10) / 10 : null;
  const trendTxt = (cur, prev) => prev == null ? '上周无记录，暂无对比' : cur > prev * 1.05 ? `较上周（${prev}g）↑ 上升` : cur < prev * 0.95 ? `较上周（${prev}g）↓ 下降` : `与上周（${prev}g）→ 持平`;
  const macTrend = [
    `蛋白 ${aP}g/日均（目标 ${pT}g，达标率 ${rP}%）——${trendTxt(aP, aP2)}。${aP >= pT * 0.9 ? '保肌肉达标，是减脂期不掉代谢的关键 ✓' : '缺口是本周主矛盾：每天固定加 1 份鸡蛋/无糖酸奶/鱼虾最省事。'}`,
    `碳水 ${aC}g/日均（目标 ${cT}g，区间达标率 ${rC}%）——${trendTxt(aC, aC2)}。${aC < cT * 0.5 ? '长期过低会乏力掉发，主食别省。' : aC > cT ? '超了：下一餐主食减半，优先杂粮。' : '在轨道内 ✓'}`,
    `脂肪 ${aF}g/日均（目标 ${fT}g，达标率 ${rF}%）——${trendTxt(aF, aF2)}。${aF > fT ? '超标的脂肪最直接推高 LDL：换清蒸白灼、少碰油炸与浓汤底。' : '在轨道内 ✓ 油以植物油为主，控总量。'}`,
    `纤维 ${aFb}g/日均（目标 ${fiberT}g，达标率 ${rFb}%）——${trendTxt(aFb, aFb2)}。${aFb >= fiberT ? '达标 ✓ 可溶性纤维正是降 LDL 的利器。' : aFb >= fiberT * 0.6 ? '再添一份杂粮/水果即可达标。' : '缺口大：早餐固定燕麦、主食掺一半杂粮、每餐先吃蔬菜。'}`
  ];
  /* ---- 精准营养目标 7 日均（对照 nutrition_targets，2026-10-15 钦定全量监控） ---- */
  const nutriGroups = nutriGroupsFiltered();
  const nutriKeys = [];
  nutriGroups.forEach(g => g.items.forEach(it => nutriKeys.push(it)));
  const nAcc = {}; const nDays = {}; nutriKeys.forEach(it => { nAcc[it.key] = 0; nDays[it.key] = 0; });
  valid.forEach(d => {
    const m = dayMacros(d.date);
    /* 当日未收录食物按重量 >30% 时微量不可信，该日不纳入均值（宁缺毋滥） */
    const missR = m._totG > 0 ? m._missG / m._totG : 0;
    const wml = S.days[d.date] ? (+S.days[d.date].water || 0) : 0;
    nutriKeys.forEach(it => {
      let v = null;
      if (it.key === 'energy') v = dayKcal(d.date);
      else if (it.key === 'waterPlain') v = wml;
      else if (it.key === 'waterTotal') v = null;
      else if (missR > 0.3) v = null;
      else v = m[it.key];
      if (v != null) { nAcc[it.key] += +v; nDays[it.key]++; }
    });
  });
  const nutri7 = {};
  nutriKeys.forEach(it => nutri7[it.key] = nDays[it.key] ? ((it.key === 'phytosterol') ? Math.round(nAcc[it.key] / nDays[it.key]) : Math.round(nAcc[it.key] / nDays[it.key] * 10) / 10) : null);

  /* ---- 运动 7 日：累计分钟 + MET 折算消耗（目标 = 设置里的每日活动目标 × 7，下限兜 WHO 150） ---- */
  const exMinTarget = Math.max(150, (+st.activityMinutesTarget || 30) * 7);
  let exMin = 0, exK = 0, exDays = 0;
  last7.forEach(d => {
    const mins = S.exercises.filter(e => e.date === d.date).reduce((s, e) => s + exMinutes(e), 0);
    if (mins > 0) exDays++;
    exMin += mins; exK += exBurnKcal(d.date);
  });

  /* ---- 睡眠 7 日 ---- */
  const sl7 = S.sleeps.filter(s => last7.some(d => d.date === s.date));
  const slH = sl7.length ? (sl7.reduce((s, x) => s + (+x.hours || 0), 0) / sl7.length) : 0;
  const slQ = sl7.length ? (sl7.reduce((s, x) => s + (+x.quality || 0), 0) / sl7.length) : 0;

  /* ---- 平台期预警：14 天体重几乎没动 ---- */
  const w14 = S.weights.filter(x => x.date >= todayStr(new Date(Date.now() - 13 * 86400000)));
  const plateau = w14.length >= 3 && Math.abs(w14[w14.length - 1].kg - w14[0].kg) < 0.3;

  /* ---- 饮水 7 日（2026-10-06 陛下钦定纳入周复盘）---- */
  const wTarget = waterTarget();
  let wMl = 0, wDays = 0;
  const wDetail = last7.map(d => {
    const ml = S.days[d.date] ? (+S.days[d.date].water || 0) : 0;
    if (ml > 0) { wMl += ml; wDays++; }
    return { date: d.date.slice(5), ml };
  });
  const wAvg = wDays ? Math.round(wMl / wDays) : 0;
  const wRate = valid.length ? Math.round(wDetail.filter(x => x.ml >= wTarget).length / n * 100) : 0;

  /* ---- 目标重算建议（TDEE 随体重自动下行） ---- */
  const sugGoal = Math.round(tdee() - (+st.deficitTarget || 600));
  const needDown = sugGoal < goal - 20;
  const sugP = Math.round(wNow * 1.2), sugF = Math.round(wNow * 0.6);
  const sugC = Math.max(0, Math.round((sugGoal - sugP * 4 - sugF * 9) / 4));

  /* ---- 本周结论（工作台内展示，不出周报文件） ---- */
  const sug = [];
  sug.push(rate >= 70 ? `缺口达标率 ${rate}%，节奏稳，保持这个吃法。` : `缺口达标率仅 ${rate}%，超出的日子多在聚餐/外食，下次提前控一控。`);
  if (aP < pT * 0.9) sug.push(`蛋白 7 日均 ${aP}g（目标 ${pT}g），每天补一份鸡蛋 / 无糖酸奶 / 鱼虾最省事。`);
  if (aC < cT * 0.5) sug.push(`碳水 7 日均 ${aC}g 偏低，长期过低会乏力掉发，主食别省。`);
  if (aF > fT) sug.push(`脂肪 7 日均 ${aF}g，超目标 ${aF - fT}g，明天起换清蒸白灼、少喝汤底。`);
  if (aFb < fiberT * 0.6) sug.push(`纤维 7 日均仅 ${aFb}g（目标 ${fiberT}g）——把早餐固定为燕麦、主食掺一半杂粮、每餐先吃蔬菜，一周就能拉到 20g 以上；可溶性纤维正是降 LDL 的利器。`);
  else if (aFb < fiberT) sug.push(`纤维 7 日均 ${aFb}g（目标 ${fiberT}g），再添一份杂粮或一份水果即可达标。`);
  else sug.push(`纤维 7 日均 ${aFb}g 已达标 ✓ 降脂稳糖护肠道，继续保持。`);
  if (exMin < exMinTarget) sug.push(`运动 7 日累计 ${exMin} 分钟（目标 ${exMinTarget}），只动了 ${exDays} 天，建议每天快走 20–30 分钟补齐。`);
  else sug.push(`运动 7 日累计 ${exMin} 分钟，已达${exMinTarget} 分钟目标，保持这个节奏。`);
  if (slH && slH < 7) sug.push(`睡眠 7 日均 ${slH.toFixed(1)}h，偏少会拖慢减重节奏（还会抬高食欲），今晚早点躺。`);
  if (!wDays) sug.push('本周还没记过饮水。喝水助代谢、压食欲，明天起随手记一笔（微信发「喝水300」或首页点按钮）。');
  else if (wAvg < wTarget * 0.8) sug.push(`饮水 7 日均 ${wAvg}ml（目标 ${wTarget}ml），还差约 ${Math.round(wTarget - wAvg)}ml/天，约 ${Math.ceil((wTarget - wAvg) / 200)} 杯。`);
  else sug.push(`饮水 7 日均 ${wAvg}ml，已达目标，保持。`);
  if (plateau) sug.push('⚠️ 近两周体重几乎没变化，建议做一次平台期诊断（核对热量实际值、肌肉量、水分与睡眠）。');

  el.innerHTML = `
  <div class="card">
    <h3>近 7 天概览</h3>
    <div class="stat-cards">
      <div class="stat-card"><div class="v">${valid.length ? avg : '—'}</div><div class="k">日均摄入 kcal</div></div>
      <div class="stat-card"><div class="v ${rate >= 70 ? 'good' : 'bad'}">${valid.length ? rate + '%' : '—'}</div><div class="k">缺口达成率（≤${goal}）</div></div>
      <div class="stat-card"><div class="v">${okDays}/${valid.length || 0}</div><div class="k">达标天数</div></div>
      <div class="stat-card"><div class="v ${wDelta !== null && wDelta <= 0 ? 'good' : wDelta === null ? '' : 'bad'}">${wDelta === null ? '—' : (wDelta > 0 ? '+' : '') + wDelta.toFixed(1) + 'kg'}</div><div class="k">本周体重变化</div></div>
      <div class="stat-card"><div class="v">${(latestWeight() || 0).toFixed(1)}<em>kg</em></div><div class="k">最新体重（距目标 ${((latestWeight() || 0) - (+S.settings.targetWeight || 75)).toFixed(1)}kg）</div></div>
    </div>
    <div class="muted">理论减重速度：${((+S.settings.deficitTarget || 600) * 7 / 7700).toFixed(2)} kg/周。看趋势，不纠结单日波动。</div>
  </div>
  <div class="card">
    <h3>三大营养素 7 日趋势</h3>
    <div class="macro m-protein"><div class="m-head"><b>蛋白 7 日均</b><span>${aP} / ${pT} g · 达标率 ${rP}%</span></div><div class="bar"><i style="width:${Math.min(100, aP / pT * 100)}%"></i></div></div>
    <div class="macro m-carb"><div class="m-head"><b>碳水 7 日均</b><span>${aC} / ${cT} g · 达标率 ${rC}%</span></div><div class="bar"><i style="width:${Math.min(100, aC / cT * 100)}%"></i></div></div>
    <div class="macro m-fat"><div class="m-head"><b>脂肪 7 日均</b><span>${aF} / ${fT} g · 达标率 ${rF}%</span></div><div class="bar"><i style="width:${Math.min(100, aF / fT * 100)}%"></i></div></div>
    <div class="macro m-fiber"><div class="m-head"><b>纤维 7 日均</b><span>${aFb} / ${fiberT} g · 达标率 ${rFb}%</span></div><div class="bar"><i style="width:${Math.min(100, aFb / fiberT * 100)}%"></i></div></div>
    <div class="ana"><div class="ana-title">各大营养素 7 日趋势分析（本周 vs 上周）</div>${macTrend.map(t => `<div class="ana-line">${t}</div>`).join('')}</div>
  </div>
  <div class="card">
    <h3>🥗 精准营养目标 7 日达成对照 <span class="muted">实际摄入 vs 目标（自动算）</span></h3>
    <table class="nutri-tbl">
      <tr><th>科目</th><th>7 日均</th><th>目标</th><th>状态</th></tr>
      ${nutriGroups.map(g => `<tr class="grp"><td colspan="4">${g.cat}</td></tr>` + g.items.map(it => {
        const v = nutri7[it.key];
        const st = nutriStatus(it, v);
        const stTxt = st === 'good' ? '达标 ✓' : st === 'bad' ? (it.dir === 'min' ? '不足' : it.dir === 'max' ? '超标' : '偏离') : '—';
        return `<tr><td>${it.name}</td><td class="num">${it.dir === 'redline' ? '—' : nutriFmt(it, v)}</td><td class="num">${it.target}</td><td class="num ${st}">${stTxt}</td></tr>`;
      }).join('')).join('')}
    </table>
    <div class="muted">本表只列上方没重复的科目：能量/蛋白/碳水/脂肪/纤维已在「三大营养素 7 日趋势」卡展开，饮水见「饮水 7 日」卡，此处不再重复。食物库为初始估算版，以包装标签校正为准。</div>
  </div>
  <div class="card">
    <h3>运动与睡眠 7 日</h3>
    <div class="stat-cards">
      <div class="stat-card"><div class="v ${exMin >= exMinTarget ? 'good' : ''}">${exMin}<em>min</em></div><div class="k">运动累计（目标${exMinTarget}）</div></div>
      <div class="stat-card"><div class="v">${exK}<em>kcal</em></div><div class="k">运动消耗（MET折算）</div></div>
      <div class="stat-card"><div class="v">${exDays}<em>天</em></div><div class="k">有运动天数</div></div>
      <div class="stat-card"><div class="v ${slH >= 7 ? 'good' : 'bad'}">${slH ? slH.toFixed(1) : '—'}<em>h</em></div><div class="k">日均睡眠（7-9h）</div></div>
      <div class="stat-card"><div class="v">${slQ ? slQ.toFixed(1) : '—'}<em>/5</em></div><div class="k">睡眠质量</div></div>
    </div>
    <div class="muted">运动消耗 = MET × 体重 × 时长（体重取当前 ${(latestWeight() || 0).toFixed(1)}kg），不进摄入账，只进消耗侧影响实际缺口。<br>
    口径提醒：TDEE 已含「活动系数 1.3（久坐）」的日常活动量，额外运动只应累加<b>超出日常部分</b>；若当日运动量很大、实际缺口已远超目标，吃回来一点是合理的，别硬扛。</div>
  </div>
  <div class="card">
    <h3>饮水 7 日 <span class="muted">陛下钦定纳入周复盘</span></h3>
    <div class="stat-cards">
      <div class="stat-card"><div class="v ${wAvg >= wTarget ? 'good' : wAvg ? 'bad' : ''}">${wDays ? wAvg : '—'}<em>ml</em></div><div class="k">有记录日均（目标${wTarget}）</div></div>
      <div class="stat-card"><div class="v ${wDays >= 5 ? 'good' : 'bad'}">${wDays}<em>/7</em></div><div class="k">有记录天数</div></div>
      <div class="stat-card"><div class="v ${wRate >= 70 ? 'good' : ''}">${wRate}<em>%</em></div><div class="k">达标率（≥${wTarget}ml）</div></div>
      <div class="stat-card"><div class="v">${wMl}<em>ml</em></div><div class="k">本周累计</div></div>
    </div>
    <div class="macro m-water"><div class="m-head"><b>日均进度</b><span>${wAvg} / ${wTarget} ml</span></div><div class="bar"><i style="width:${Math.min(100, wAvg / wTarget * 100)}%"></i></div></div>
    <div class="water-week">${wDetail.map(x => `<div class="ww-day ${x.ml >= wTarget ? 'ok' : x.ml > 0 ? 'part' : 'none'}"><div class="d">${x.date}</div><div class="v">${x.ml || '—'}</div></div>`).join('')}</div>
    <div class="muted">饮水口径：只计纯水与无糖饮品；含汤、粥、水果里的水按半数估算。心率、血压、代谢都受水分影响，达标比纠结数字更重要。</div>
  </div>
  <div class="card">
    <h3>目标重算建议</h3>
    ${needDown ? `<div class="ana" style="border:0;padding:0;margin-top:0">
      <div class="ana-line">体重降到 ${wNow.toFixed(1)}kg 后，TDEE ≈ ${tdee()} kcal，按缺口 ${st.deficitTarget || 600} 折算，建议把每日目标从 <b>${goal}</b> 调到 <b>${sugGoal}</b> kcal。</div>
      <div class="ana-line">配套营养素：蛋白 ${sugP}g / 碳水 ${sugC}g / 脂肪 ${sugF}g（按 1.2g/kg 蛋白、0.6g/kg 脂肪、余量碳水）。</div>
    </div>
    <div class="row" style="margin-top:10px"><button class="btn" id="rvApply">按建议重设目标（${sugGoal} kcal）</button></div>`
      : `<div class="ana" style="border:0;padding:0;margin-top:0"><div class="ana-line">当前目标 ${goal} kcal 与公式建议 ${sugGoal} kcal 基本一致（差 ${Math.abs(goal - sugGoal)} kcal），暂不需要调整。</div></div>`}
  </div>
  ${plateau ? `<div class="card" style="border-left:3px solid var(--orange)">
    <h3>⚠️ 平台期预警</h3>
    <div class="muted">近两周体重变化不足 0.3kg。建议按平台期决策树逐项排查：①实际摄入是否高于记录 ②脂肪/碳水比例是否失衡 ③水分与睡眠波动 ④是否需要一次 refeed（连续 3 天回到基础代谢）。</div>
  </div>` : ''}
  <div class="card">
    <h3>本周结论与下周动作</h3>
    <div class="ana" style="border:0;padding:0;margin:0">${sug.map(s => `<div class="ana-line">${s}</div>`).join('')}</div>
  </div>
  <div class="card"><h3>近 14 天热量摄入（绿=达标，橙=超标）</h3><div class="chart-box"><canvas id="cK"></canvas></div></div>
  <div class="card"><h3>体重趋势</h3><div class="chart-box"><canvas id="cW"></canvas></div></div>
  <div class="card">
    <h3>近 7 天明细</h3>
    <table><tr><th>日期</th><th>摄入 kcal</th><th>vs 目标${goal}</th></tr>
    ${last7.map(d => `<tr><td>${d.date}</td><td class="num">${d.has ? d.kcal : '—'}</td>
      <td class="num ${!d.has ? 'muted' : d.kcal <= goal ? 'good' : 'bad'}">${!d.has ? '未记录' : d.kcal <= goal ? '达标 ✓' : '+' + (d.kcal - goal)}</td></tr>`).join('')}
    </table>
  </div>`;
  const ap = el.querySelector('#rvApply');
  if (ap) ap.onclick = async () => {
    st.goalCalories = sugGoal; st.proteinTarget = sugP; st.carbTarget = sugC; st.fatTarget = sugF;
    await saveFile('settings', st); toast('目标已重设为 ' + sugGoal + ' kcal'); renderView();
  };
  barChart(el.querySelector('#cK'), days.map(d => d.date), days.map(d => d.kcal), goal);
  lineChart(el.querySelector('#cW'), S.weights.slice(-30).map(x => ({ label: x.date, v: +x.kg })), +S.settings.targetWeight || null);
}

/* ============ 视图：设置 ============ */
function renderSettings(el) {
  const st = S.settings;
  const bmr = calcBMR(st), t = tdee();
  el.innerHTML = `
  <div class="card">
    <h3>基础信息（保存后自动重算）</h3>
    <div class="form-grid">
      <div class="form-item"><label>身高 cm</label><input id="stH" type="number" value="${st.height}"></div>
      <div class="form-item"><label>当前体重 kg</label><input id="stW" type="number" step="0.1" value="${st.weight}"></div>
      <div class="form-item"><label>年龄</label><input id="stA" type="number" value="${st.age}"></div>
      <div class="form-item"><label>性别</label><select id="stG"><option value="male" ${st.gender === 'male' ? 'selected' : ''}>男</option><option value="female" ${st.gender === 'female' ? 'selected' : ''}>女</option></select></div>
      <div class="form-item"><label>活动系数（1.3久坐/1.35轻/1.45中）</label><input id="stAc" type="number" step="0.01" value="${st.activity}"></div>
      <div class="form-item"><label>目标体重 kg</label><input id="stT" type="number" step="0.1" value="${st.targetWeight}"></div>
      <div class="form-item"><label>每日摄入目标 kcal</label><input id="stGoal" type="number" value="${st.goalCalories}"></div>
      <div class="form-item"><label>每日缺口目标 kcal</label><input id="stDef" type="number" value="${st.deficitTarget}"></div>
      <div class="form-item"><label>蛋白质目标 g</label><input id="stP" type="number" value="${st.proteinTarget}"></div>
      <div class="form-item"><label>碳水目标 g</label><input id="stC" type="number" value="${st.carbTarget}"></div>
      <div class="form-item"><label>脂肪目标 g</label><input id="stF" type="number" value="${st.fatTarget}"></div>
      <div class="form-item"><label>每日活动目标 分钟</label><input id="stMin" type="number" value="${st.activityMinutesTarget}"></div>
      <div class="form-item"><label>每日饮水目标 ml</label><input id="stWater" type="number" value="${+st.waterTarget || 2000}"></div>
    </div>
    <div class="muted" style="margin:10px 0">BMR ≈ ${bmr} kcal（Mifflin-St Jeor）· TDEE ≈ ${t} kcal · 公式建议目标 = TDEE − 600 ≈ <b>${t - 600}</b> kcal</div>
    <div class="row"><button class="btn" id="stSave">保存设置</button>
    <button class="btn ghost" id="stAuto">按公式重设目标(${t - 600})</button></div>
  </div>
  <div class="card">
    <h3>白天自动采集（微信照片）</h3>
    <div class="muted" style="line-height:1.9;margin-bottom:10px">
      工作原理：白天用微信把照片发给「文件传输助手」<strong>（建议用「文件」方式发，普通图片消息在 PC 端是加密文件读不了）</strong>→
      电脑开机后服务每 2 分钟自动扫描微信文件目录，把新照片按日期归档。<br>
      已自动检测到 <b>${(st.watchDirs || []).length ? '手动配置 ' + st.watchDirs.length + ' 个' : ''}</b>目录；如照片没自动出现，把微信接收文件夹路径贴到下面（可多行）。
    </div>
    <div class="form-item"><label>监控目录（每行一个，留空=自动检测）</label>
      <input type="text" id="stWatch" value="${esc((st.watchDirs || []).join('\n'))}" placeholder="如 C:\\Users\\Admin\\Documents\\WeChat Files\\wxid_xxx\\FileStorage\\File"></div>
    <button class="btn" id="watchSave" style="margin-top:10px">保存采集目录</button>
    <button class="btn ghost" id="watchTest" style="margin-top:10px">立即扫描一次</button>
  </div>
  <div class="card">
    <h3>手环自动采集（华为手环 11 / Gadgetbridge）</h3>
    <div class="muted" style="line-height:1.9;margin-bottom:10px">
      手机装 <b>Gadgetbridge</b>（开源、无账号无令牌）→ 配对手环 → 开启「自动导出数据库」到下面这个目录 →
      工作台每 2 分钟自动扫、自动解析入库（运动 / 睡眠 / 体重 / 心率 / HRV / 血氧 / 压力），<b>装好之后每晚零手动</b>。<br>
      <span id="gbStatus" class="muted">状态读取中…</span>
    </div>
    <div class="form-item"><label>自动导出目录（每行一个，手机导出的 .db 会同步到这里）</label>
      <input type="text" id="stGBWatch" value="${esc((st.gbWatchDirs || []).join('\n'))}" placeholder="如 E:\\手机同步\\Gadgetbridge"></div>
    <button class="btn" id="gbSave" style="margin-top:10px">保存自动采集目录</button>
    <button class="btn ghost" id="gbScan" style="margin-top:10px">立即扫描一次</button>
    <div class="muted" style="margin-top:10px">装 App / 配对 / 开导出的完整步骤见项目根目录《华为手环11直连方案.md》第五节。手环没电或忘导出时，下面截图通道照常兜底。</div>
  </div>
  <div class="card">
    <h3>手环数据（转发截图兜底）</h3>
    <div class="muted" style="line-height:1.9">
      运动、睡眠、体重、心率、HRV、血氧、压力——<b>把华为手环 App 里的卡片截图转发到「文件传输助手」</b>即可，
      夜间自动整理会看图读全字段入账（深睡 / REM / 静息心率 / 睡眠效率 / 评分 / 步数 / 活动消耗等）。<br>
      <b>转发小窍门</b>：一次多截几张（睡眠详情页、运动详情页、步数页），字段更全；同一天截多次以最新一张为准。<br>
      建议固定在<b>次日早晨</b>转发头一天的卡片，这样最省事。
    </div>
  </div>
  <div class="card">
    <h3>AI 拍照识别（可选，免费模型）</h3>
    <div class="muted" style="margin-bottom:8px">填写免费视觉模型 key 后照片可一键识别；不填不影响使用（照片留档+手动点选/夜间自动整理仍可由 AI 助手完成）。推荐智谱 glm-4v-flash（bigmodel.cn 注册后有免费额度）。</div>
    <div class="form-grid">
      <div class="form-item"><label>API Key</label><input id="aiKey" type="password" value="${esc(st.aiKey || '')}" placeholder="不填则不启用"></div>
      <div class="form-item"><label>接口地址</label><input id="aiEp" value="${esc(st.aiEndpoint || '')}"></div>
      <div class="form-item"><label>模型</label><input id="aiModel" value="${esc(st.aiModel || '')}"></div>
    </div>
    <button class="btn" id="aiSave" style="margin-top:10px">保存 AI 设置</button>
  </div>
  <div class="card">
    <h3>食物库 <span class="muted">每100g：热量kcal / 蛋白g / 碳水g / 脂肪g</span></h3>
    <div style="overflow-x:auto"><table id="foodTable"><tr><th>名称</th><th>kcal</th><th>蛋白</th><th>碳水</th><th>脂肪</th><th>默认克</th><th></th></tr>
    ${S.foods.map((f, i) => `<tr data-i="${i}"><td><input value="${esc(f.name)}" class="fn" style="width:110px"></td>
      <td><input type="number" value="${f.kcal100}" class="fk" style="width:64px"></td>
      <td><input type="number" step="0.1" value="${f.protein || 0}" class="fp" style="width:56px"></td>
      <td><input type="number" step="0.1" value="${f.carb || 0}" class="fc" style="width:56px"></td>
      <td><input type="number" step="0.1" value="${f.fat || 0}" class="ff" style="width:56px"></td>
      <td><input type="number" value="${f.defaultGrams}" class="fg" style="width:64px"></td>
      <td><button class="del" data-i="${i}">✕</button></td></tr>`).join('')}</table></div>
    <div class="row" style="margin-top:10px">
      <button class="btn ghost" id="foodAdd">＋ 加食物</button>
      <button class="btn" id="foodSave">保存食物库</button>
    </div>
  </div>
  <div class="card">
    <h3>数据与备份</h3>
    <div class="muted" style="margin-bottom:10px">全部数据在本机 E:\\WorkBuddy\\减脂大作战\\（data\\ 记录、photos\\ 照片、reports\\ 简报），不上传任何服务器。建议每周备份整个文件夹。前端版本 ${APP_VERSION}。</div>
    <button class="btn ghost" id="exportBtn2">导出全部数据(JSON)</button>
  </div>`;

  el.querySelector('#stSave').onclick = async () => {
    const g = id => el.querySelector('#' + id).value;
    Object.assign(st, {
      height: +g('stH'), weight: +g('stW'), age: +g('stA'), gender: g('stG'),
      activity: +g('stAc') || 1.35, targetWeight: +g('stT'),
      goalCalories: +g('stGoal'), deficitTarget: +g('stDef'),
      proteinTarget: +g('stP'), carbTarget: +g('stC'), fatTarget: +g('stF'),
      activityMinutesTarget: +g('stMin') || 30,
      waterTarget: +g('stWater') || 2000
    });
    await saveFile('settings', st); toast('设置已保存'); renderView();
  };
  el.querySelector('#stAuto').onclick = async () => {
    st.goalCalories = t - 600; el.querySelector('#stGoal').value = st.goalCalories;
    await saveFile('settings', st); toast('已按公式重设目标 ' + st.goalCalories + ' kcal');
  };
  el.querySelector('#watchSave').onclick = async () => {
    st.watchDirs = el.querySelector('#stWatch').value.split('\n').map(s => s.trim()).filter(Boolean);
    await saveFile('settings', st); toast('采集目录已保存');
  };
  el.querySelector('#watchTest').onclick = async () => {
    try {
      const r = await api('/api/auto-import', {});
      toast(r.imported.length ? '新采集 ' + r.imported.length + ' 张照片' : '没有新照片');
    } catch (e) { toast('扫描失败：' + e.message); }
  };
  const gbStatus = el.querySelector('#gbStatus');
  const gbRefresh = async () => {
    try {
      const r = await api('/api/gadgetbridge');
      const dirs = r.dirs || [];
      gbStatus.textContent = `已配 ${dirs.length} 个目录，其中 ${dirs.filter(d => d.dbs > 0).length} 个有数据库，累计已解析 ${r.importedCount} 个` + (r.hint ? ' · ' + r.hint : '');
    } catch (e) { gbStatus.textContent = '状态读取失败：' + e.message; }
  };
  gbRefresh();
  el.querySelector('#gbSave').onclick = async () => {
    st.gbWatchDirs = el.querySelector('#stGBWatch').value.split('\n').map(s => s.trim()).filter(Boolean);
    await saveFile('settings', st); toast(st.gbWatchDirs.length ? '自动采集目录已保存，通道已激活' : '已清空，通道休眠（走截图兜底）');
    gbRefresh();
  };
  el.querySelector('#gbScan').onclick = async () => {
    try {
      const r = await api('/api/gadgetbridge', {});
      toast(r.imported && r.imported.length ? '解析入库 ' + r.imported.length + ' 项' : (r.hint || '没有新数据库'));
      gbRefresh();
    } catch (e) { toast('扫描失败：' + e.message); }
  };
  el.querySelector('#aiSave').onclick = async () => {
    Object.assign(st, { aiKey: el.querySelector('#aiKey').value.trim(), aiEndpoint: el.querySelector('#aiEp').value.trim(), aiModel: el.querySelector('#aiModel').value.trim() });
    await saveFile('settings', st); toast('AI 设置已保存');
  };
  el.querySelector('#foodAdd').onclick = () => {
    S.foods.push({ name: '新食物', kcal100: 100, protein: 5, carb: 10, fat: 3, defaultGrams: 100, unit: '克', unitGrams: 1 });
    renderView();
  };
  el.querySelector('#foodSave').onclick = async () => {
    el.querySelectorAll('#foodTable tr[data-i]').forEach(tr => {
      const f = S.foods[+tr.dataset.i];
      f.name = tr.querySelector('.fn').value.trim() || f.name;
      f.kcal100 = +tr.querySelector('.fk').value || 0;
      f.protein = +tr.querySelector('.fp').value || 0;
      f.carb = +tr.querySelector('.fc').value || 0;
      f.fat = +tr.querySelector('.ff').value || 0;
      f.defaultGrams = +tr.querySelector('.fg').value || 100;
    });
    await saveFile('foods', S.foods); toast('食物库已保存');
  };
  el.querySelectorAll('#foodTable .del').forEach(b => b.onclick = () => { S.foods.splice(+b.dataset.i, 1); saveFile('foods', S.foods).then(renderView); });
}

/* ============ 路由与启动 ============ */
const VIEWS = { dash: renderDash, body: renderBody, diet: renderDiet, train: renderTrain, review: renderReview, settings: renderSettings };
let _loadingData = null;
function fillDefaults() {
  if (!S.settings || typeof S.settings !== 'object') S.settings = {};
  const D = { height: 173, weight: 100, age: 40, activity: 1.35, targetWeight: 75, goalCalories: 1900, deficitTarget: 600, proteinTarget: 120, carbTarget: 215, fatTarget: 57, activityMinutesTarget: 30, waterTarget: 2000 };
  ['height', 'weight', 'age', 'activity', 'targetWeight', 'goalCalories', 'deficitTarget', 'proteinTarget', 'carbTarget', 'fatTarget', 'activityMinutesTarget', 'waterTarget'].forEach(k => { if (!(k in S.settings)) S.settings[k] = D[k]; });
}
async function loadData() {
  try {
    const j = await api('/api/data');
    Object.assign(S, j.data);
    /* 键名规范化：服务端返回 health_rules / nutrition_targets，前端按 S.rules / S.nutri 读取 */
    if (j.data.health_rules) S.rules = j.data.health_rules;
    if (j.data.nutrition_targets) S.nutri = j.data.nutrition_targets;
    fillDefaults();
  } catch (e) {
    // 本地服务不可达（电脑关机/手机访问 GitHub Pages）→ 静态托管模式：直接拉取发布在云端的 JSON
    const base = 'data/';
    const J = async f => fetch(base + f).then(r => { if (!r.ok) throw new Error(f + ' HTTP ' + r.status); return r.json(); });
    const [settings, days, foods, weights, exercises, sleeps, labs, health_rules, metrics, nutrition_targets] = await Promise.all([
      J('settings.json'), J('all-days.json'),
      J('foods.json').catch(() => []), J('weights.json').catch(() => []),
      J('exercises.json').catch(() => []), J('sleeps.json').catch(() => []),
      J('labs.json').catch(() => []), J('health_rules.json').catch(() => []),
      J('metrics.json').catch(() => []), J('nutrition_targets.json').catch(() => [])
    ]);
    Object.assign(S, { settings, days: days || {}, foods: foods || [], weights: weights || [], exercises: exercises || [], sleeps: sleeps || [], labs: labs || [], rules: health_rules || [], metrics: metrics || [], nutri: nutrition_targets || [] });
    STATIC_MODE = true;
    fillDefaults();
  }
}
async function renderView() {
  const main = document.getElementById('main');
  if (!S.settings) { // 数据未就绪 → 自愈：先拉取数据再渲染，而不是崩在 null 上
    try {
      if (!_loadingData) _loadingData = loadData().finally(() => { _loadingData = null; });
      await _loadingData;
    } catch (e) {
      main.innerHTML = '<div class="card"><h3>加载失败</h3><div class="muted">' + esc(e.message) + '<br>请通过「启动减脂工作台.bat」启动后再打开本页。</div></div>';
      return;
    }
  }
  main.innerHTML = '';
  try {
    VIEWS[S.view](main);
  } catch (e) {
    console.error('render error:', e);
    main.innerHTML = '<div class="card"><h3>页面渲染出错</h3><div class="muted">' + esc(e && e.message || e) + '<br>点击左侧任意菜单会自动重试。</div></div>';
  }
  document.getElementById('viewTitle').textContent = VIEW_TITLES[S.view];
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === S.view));
}
document.getElementById('sidebar').addEventListener('click', e => {
  const b = e.target.closest('.nav-btn');
  if (!b) return;
  S.view = b.dataset.view; renderView();
});
/* hash 路由：支持 #review / #diet 直接进入某页（可收藏、可深链） */
function readHash() {
  const v = (location.hash || '').replace('#', '');
  if (v && VIEWS[v]) S.view = v;
}
window.addEventListener('hashchange', () => { readHash(); renderView(); });
document.getElementById('importNow').onclick = async () => {
  try {
    const r = await api('/api/auto-import', {});
    toast(r.imported.length ? '新采集 ' + r.imported.length + ' 张照片' : '暂无新照片');
    if (r.imported.length) { const j = await api('/api/data'); Object.assign(S, j.data); renderView(); }
  } catch (e) { toast('扫描失败：' + e.message); }
};
document.getElementById('exportBtn').onclick = doExport;
document.getElementById('modalMask').addEventListener('click', e => { if (e.target.id === 'modalMask') closeModal(); });
function doExport() {
  const blob = new Blob([JSON.stringify({ settings: S.settings, foods: S.foods, weights: S.weights, exercises: S.exercises, sleeps: S.sleeps, metrics: S.metrics || [], days: S.days }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = '轻盈计划备份_' + todayStr() + '.json'; a.click();
}

(async function boot() {
  readHash();
  /* ★2026-10-18：支持 ?date=YYYY-MM-DD 深链到指定日期（回看/分享用；不允许未来日期） */
  const qd = new URLSearchParams(location.search).get('date');
  if (/^\d{4}-\d{2}-\d{2}$/.test(qd || '') && qd <= todayStr()) S.date = qd;
  if (SNAPSHOT) { // 手机快照版：数据已内嵌，直接渲染（只读）
    Object.assign(S, window.__SNAPSHOT_DATA__);
    fillDefaults();
    S.pendingImport = 0;
    renderView();
    return;
  }
  try {
    await loadData();
  } catch (e) {
    document.getElementById('main').innerHTML = '<div class="card"><h3>加载失败</h3><div class="muted">' + esc(e.message) + '<br>' + (location.protocol === 'file:' ? '手机版请通过 GitHub Pages 网址访问（不要直接打开本地文件）。' : '请通过「启动减脂工作台.bat」启动后再打开本页。') + '</div></div>';
    return;
  }
  renderView();
})();
