/* 白sir 的个人助手 · v3.6.0 (2026-12-10)
 * 纯静态、无构建。数据默认只在本机 localStorage（key: baiAssistant_v2）。
 * 可选：同步到用户自己的服务器（配置单独存 baiAssistant_sync，不进导出 / 上传的数据）。
 * 升级会保留课表 / 待办 / 名单，丢掉已删除的护肤字段。
 */
(function(){
"use strict";

/* ================= 常量 ================= */
var VERSION = "3.6.0";
var KEY = "baiAssistant_v2";          // 不要改：v2.2 的数据就在这里
var V1KEY = "skinReset_v1";           // 更早的《护肤打卡》页；升级时删掉，不再读入
var UNLOCK_KEY = "baiUnlocked";       // sessionStorage：当前标签页已解锁
var SHARECODE = "XQYKQCQM2D";         // WorkBuddy 网关参数（自有服务器上无害）
var WEATHER_URL = "https://api.open-meteo.com/v1/forecast?latitude=28.155&longitude=112.935&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,cloud_cover,wind_speed_10m,is_day&hourly=uv_index,precipitation_probability,temperature_2m,apparent_temperature,weather_code&daily=uv_index_max,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset&timezone=Asia%2FShanghai&forecast_days=2";
var WX_TIMEOUT = 9000;                // 单次请求超时（国内网络到 Open-Meteo 偶尔慢）
var WX_STALE_MIN = 30;                // 缓存超过 30 分钟，回到前台时自动刷新
var DOW_NAMES = ["周一","周二","周三","周四","周五","周六","周日"];
var TODO_TYPES = [
  {id:"notice",label:"班长通知",lead:1440,extra:120,alarms:["-P1D","-PT2H"]},
  {id:"ddl",   label:"作业 / DDL",lead:1440,extra:0,alarms:["-P1D"]},
  {id:"meet",  label:"会议 / 集合",lead:30, extra:0,alarms:["-PT30M"]},
  {id:"pay",   label:"缴费 / 生活",lead:120,extra:0,alarms:["-PT2H"]}
];
var LEGACY_TODO_TYPES = {
  skin:{id:"skin",label:"护肤",lead:5,extra:0,alarms:["-PT5M"]}
};
var VIEWS = ["today","timetable","todos","settings"];
var SUBS = {todos:["list","notice","remind"]};

var state = null, appReady = false, fired = {}, notifTimer = null;
var TODAY, TODAY_KEY;
var ui = {view:"today", sub:{todos:"list"}, ttScope:"week", ttEdit:null, ttDay:0, wxLoading:false, wxFailed:false};
var todoQuery = {scope:"all", riskSort:false, text:""};
var _wxPaintKey = "";

function setToday(){ TODAY = new Date(); TODAY.setHours(0,0,0,0); TODAY_KEY = fmt(TODAY); }

/* ================= 工具 ================= */
function pad(n){ n = String(n); return n.length < 2 ? "0" + n : n; }
function fmt(d){ return d.getFullYear() + "-" + pad(d.getMonth()+1) + "-" + pad(d.getDate()); }
function parse(s){ var p = String(s).split("-"); return new Date(+p[0], +p[1]-1, +p[2]); }
function addDays(d,n){ var x = new Date(d.getTime()); x.setDate(x.getDate()+n); return x; }
function md(d){ return (d.getMonth()+1) + "/" + d.getDate(); }
function esc(s){ return String(s == null ? "" : s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
function dowIdx(d){ return (d.getDay()+6)%7; }
function hhmm(m){ m = Math.max(0, Math.round(m)); return pad(Math.floor(m/60)) + ":" + pad(m%60); }
function toMin(s){ var p = String(s||"08:00").split(":"); return (+p[0])*60 + (+p[1]||0); }
function num(v,dft){ return (typeof v === "number" && isFinite(v)) ? v : dft; }
function isObj(v){ return v && typeof v === "object" && Object.prototype.toString.call(v) === "[object Object]"; }
function fill(dst,def){
  for(var k in def){ if(!Object.prototype.hasOwnProperty.call(def,k)) continue;
    if(dst[k] === undefined || dst[k] === null) dst[k] = def[k];
    else if(isObj(def[k]) && isObj(dst[k])) fill(dst[k], def[k]);
  }
  return dst;
}
function localISO(v){ if(!v) return ""; var s = String(v); return (s.length===16 ? s+":00" : s) + "+08:00"; }
function dateCN(s){ var p = String(s||"").slice(0,10).split("-"); return (+p[1]) + "月" + (+p[2]) + "日"; }
function timeCN(s){ return String(s||"").slice(11,16); }
function dtShort(ms){ var d = new Date(ms); return (d.getMonth()+1) + "/" + d.getDate() + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()); }
function uid(){ return "t" + Date.now().toString(36) + Math.random().toString(36).slice(2,7); }
function $(id){ return document.getElementById(id); }
function qsa(sel, root){ return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
function nowMin(){ var d = new Date(); return d.getHours()*60 + d.getMinutes(); }
/* 24 小时制时间输入规范化："8"→08:00，"800"→08:00，"20：30"→20:30，"8点半"→08:30；非法返回 null */
function normTime(v){
  var s = String(v||"").trim().replace(/：/g,":").replace(/点半/,":30").replace(/[点时]/,":").replace(/分$/,"");
  var m = s.match(/^(\d{1,2}):(\d{1,2})$/) || s.match(/^(\d{1,2})(\d{2})$/) || s.match(/^(\d{1,2}):?$/);
  if(!m) return null;
  var h = +m[1], mi = m[2] === undefined ? 0 : +m[2];
  if(h > 23 || mi > 59) return null;
  return pad(h) + ":" + pad(mi);
}
function toast(msg){
  var t = $("toast"); if(!t) return;
  t.textContent = msg; t.className = "toast on";
  clearTimeout(t._timer); t._timer = setTimeout(function(){ t.className = "toast"; }, 2400);
}
function setPressed(btns, fn){ btns.forEach(function(b){ var on = !!fn(b); b.setAttribute("aria-pressed", on ? "true" : "false"); b.classList.toggle("on", on); }); }
setToday();

/* ================= 默认数据 / 存储 / 迁移（与 v2.2 一致） ================= */
// 中南大学 2026-2027 学年第一学期真实课表（第 9-20 周截图转录，周一=0）
// weeks:{from,to,odd,list} 可选；缺失=每周。odd:null 每周 / true 单周 / false 双周。
function sampleTimetable(){
  return [
    [
      {name:"新生课", start:"10:00", end:"11:40", place:"潇湘校区-D座121", tag:"", weeks:{from:9,to:12,odd:null}},
      {name:"习近平新时代中国特色社会主义思想概论", start:"14:00", end:"15:40", place:"潇湘校区-C座502", tag:"", weeks:{from:9,to:20,odd:null}},
      {name:"军事理论", start:"16:00", end:"17:40", place:"潇湘校区-D座104", tag:"", weeks:{from:9,to:20,odd:null}}
    ],
    [
      {name:"高等数学A（一）", start:"08:00", end:"09:40", place:"潇湘校区-B座212", tag:"", weeks:{from:10,to:20,odd:false}}
    ],
    [
      {name:"高等数学A（一）", start:"08:00", end:"09:40", place:"潇湘校区-B座212", tag:"", weeks:{from:9,to:20,odd:null}},
      {name:"普通化学C", start:"10:00", end:"11:40", place:"潇湘校区-C座209", tag:"", weeks:{from:9,to:13,odd:null}}
    ],
    [
      {name:"习近平新时代中国特色社会主义思想概论", start:"08:00", end:"09:40", place:"潇湘校区-C座502", tag:"", weeks:{from:10,to:20,odd:false}},
      {name:"体育（一）", start:"10:00", end:"11:40", place:"潇湘校区", tag:"体育", weeks:{from:9,to:20,odd:null}},
      {name:"新生课", start:"14:00", end:"15:40", place:"潇湘校区-B座404", tag:"", weeks:{from:9,to:12,odd:null}},
      {name:"高等数学A（一）", start:"16:00", end:"17:40", place:"潇湘校区-B座212", tag:"", weeks:{from:9,to:20,odd:null}}
    ],
    [
      {name:"大学计算机基础", start:"08:00", end:"09:40", place:"潇湘校区-C座407", tag:"", weeks:{from:9,to:17,odd:null}},
      {name:"普通化学C", start:"10:00", end:"11:40", place:"潇湘校区-C座206", tag:"", weeks:{from:9,to:13,odd:null}},
      {name:"大学英语（一）", start:"14:00", end:"15:40", place:"潇湘校区-外语网络楼229", tag:"", weeks:{from:9,to:20,odd:null}},
      {name:"大学生心理健康教育（一）", start:"16:00", end:"17:40", place:"潇湘校区-B座412", tag:"", weeks:{from:11,to:17,odd:true}}
    ],
    [],
    []
  ];
}
function defaults(){
  return {
    meta:{schema:2,migratedFrom:null,pinEnabled:false,pinHash:"",tz:"Asia/Shanghai"},
    timetable:sampleTimetable(),
    timetableIsSample:false,
    todos:[],
    noticeLog:[],
    classRoster:[],          // 本班名单（姓名字符串）；空名单且未标记种子时会预填安全2601
    classRosterInfo:{},      // {姓名:{gender,sid}}，只作提示，不影响勾选键
    classRosterSeed:"",      // 已应用的预填版本，清空名单后不再自动写回
    weatherCache:{data:null,fetchedAt:null},
    countdowns:[],            // [{id,title,at}] at = "YYYY-MM-DDTHH:mm" 本地
    notes:[],                 // [{id,text,at}] at = ms
    settings:{notifEnabled:false,lastIcsExport:null,semesterStart:"2026-09-07",totalWeeks:20,dailyReviewIcs:true}
  };
}
function stripSkinState(s){
  var changed = false;
  if(s && isObj(s) && Object.prototype.hasOwnProperty.call(s, "skin")){
    delete s.skin;
    changed = true;
  }
  try {
    if(localStorage.getItem(V1KEY) != null){ localStorage.removeItem(V1KEY); changed = true; }
  } catch(e){}
  return changed;
}
function isBackup(obj){
  return isObj(obj) && (isObj(obj.meta) || Array.isArray(obj.timetable) || Array.isArray(obj.todos) || isObj(obj.skin));
}
function load(){
  var s = defaults(), dirty = false, had = false;
  try {
    var rawStr = localStorage.getItem(KEY);
    had = rawStr != null;
    var raw = JSON.parse(rawStr || "null");
    if(isObj(raw)) s = fill(raw, defaults());
  } catch(e){}
  if(!Array.isArray(s.timetable) || s.timetable.length !== 7){ s.timetable = sampleTimetable(); dirty = true; }
  for(var i=0;i<7;i++) if(!Array.isArray(s.timetable[i])){ s.timetable[i] = []; dirty = true; }
  if(!Array.isArray(s.todos)){ s.todos = []; dirty = true; }
  if(!Array.isArray(s.noticeLog)){ s.noticeLog = []; dirty = true; }
  if(!Array.isArray(s.countdowns)){ s.countdowns = []; dirty = true; }
  if(!Array.isArray(s.notes)){ s.notes = []; dirty = true; }
  s.classRoster = cleanRoster(s.classRoster);
  if(!isObj(s.classRosterInfo)){ s.classRosterInfo = {}; dirty = true; }
  if(applyRosterSeed(s)) dirty = true;
  s.classRoster = cleanRoster(s.classRoster);
  if(stripSkinState(s)) dirty = true;
  if(!had) dirty = true;
  s.__dirty = dirty;
  return s;
}
function cleanRoster(r){
  if(!Array.isArray(r)) return [];
  var out = [], seen = {};
  r.forEach(function(n){ n = String(n == null ? "" : n).trim(); if(n && !seen[n]){ seen[n] = 1; out.push(n); } });
  return out;
}
/* 安全2601 名单。学号表由用户 2026-11-13 提供；只写入姓名、性别、学号，不写电话等。
   名单为空且从未标记种子时才预填；已经种过（含旧宿舍版）又被清空的，不再写回。
   已有完整 26 人名单会改按学号排序，并把宿舍换成学号；自定义增删的名单只给对得上的人补学号，不改顺序。 */
var ROSTER_SEED_ID = "anquan2601-2026-sid";
var ROSTER_SEED = [
  {name:"杜宸皓", gender:"男", sid:"0203260101"},
  {name:"欧佳仪", gender:"女", sid:"0203260102"},
  {name:"周靖恒", gender:"男", sid:"0203260103"},
  {name:"刘天宇", gender:"男", sid:"0203260104"},
  {name:"冯琰琰", gender:"女", sid:"0203260105"},
  {name:"普布扎西", gender:"男", sid:"0203260106"},
  {name:"孙梓涵", gender:"女", sid:"0203260107"},
  {name:"张显子", gender:"男", sid:"0203260108"},
  {name:"张新晨", gender:"女", sid:"0203260109"},
  {name:"何林骏", gender:"男", sid:"0203260110"},
  {name:"谭明亮", gender:"男", sid:"0203260111"},
  {name:"文海辰", gender:"男", sid:"0203260112"},
  {name:"杨懿欢", gender:"女", sid:"0203260113"},
  {name:"甘淦文", gender:"男", sid:"0203260114"},
  {name:"庞博艺", gender:"女", sid:"0203260115"},
  {name:"周佳旭", gender:"男", sid:"0203260116"},
  {name:"葛清圆", gender:"男", sid:"0203260117"},
  {name:"刘涵", gender:"男", sid:"0203260118"},
  {name:"陈楚柠", gender:"男", sid:"0203260119"},
  {name:"师佳妮", gender:"女", sid:"0203260120"},
  {name:"何亚男", gender:"男", sid:"0203260121"},
  {name:"徐若萱", gender:"女", sid:"0203260122"},
  {name:"白鑫宇", gender:"男", sid:"0203260123"},
  {name:"王锦晨", gender:"男", sid:"0203260124"},
  {name:"阿布拉·库万尼亚孜", gender:"男", sid:"0203260125"},
  {name:"伊力哈木·木沙", gender:"男", sid:"0203260126"}
];
function rosterInfo(n){ return (state && isObj(state.classRosterInfo) && state.classRosterInfo[n]) || {}; }
function rosterInfoLine(n){
  var sid = rosterInfo(n).sid;
  return sid ? String(sid) : "";
}
function rosterSameSet(a, b){
  if(!a || !b || a.length !== b.length) return false;
  var seen = {};
  a.forEach(function(n){ seen[n] = 1; });
  return b.every(function(n){ return !!seen[n]; });
}
function applyRosterSeed(s){
  if(!s || s.classRosterSeed === ROSTER_SEED_ID) return false;
  if(!isObj(s.classRosterInfo)) s.classRosterInfo = {};
  var prev = s.classRosterSeed || "";
  var has = (s.classRoster || []).length;
  if(!has && !prev){
    s.classRoster = ROSTER_SEED.map(function(p){ return p.name; });
    has = s.classRoster.length;
  }
  var seedNames = ROSTER_SEED.map(function(p){ return p.name; });
  if(has && rosterSameSet(s.classRoster, seedNames)){
    s.classRoster = seedNames.slice();
  }
  ROSTER_SEED.forEach(function(p){
    if(has && s.classRoster.indexOf(p.name) < 0) return;
    var cur = s.classRosterInfo[p.name] || {};
    s.classRosterInfo[p.name] = {gender: cur.gender || p.gender, sid: p.sid};
  });
  s.classRosterSeed = ROSTER_SEED_ID;
  return true;
}
function audienceGender(audience){
  var a = String(audience || "");
  if(!a || /全班|全体/.test(a)) return "";
  if(/女生|女同学/.test(a) && !/男生|男同学/.test(a)) return "女";
  if(/男生|男同学/.test(a) && !/女生|女同学/.test(a)) return "男";
  return "";
}
function rosterByGender(roster, gender){
  if(!gender) return (roster || []).slice();
  return (roster || []).filter(function(n){
    var g = rosterInfo(n).gender;
    return !g || g === gender;   // 没标性别的人仍显示，避免漏催
  });
}
function rosterHasGender(roster){
  return (roster || []).some(function(n){ return !!rosterInfo(n).gender; });
}
function colAudienceGender(obj){
  return audienceGender(obj && (obj.who || obj.audience) || "");
}
function colViewRoster(obj, gender){
  var g = gender == null ? colAudienceGender(obj) : gender;
  return rosterByGender(state.classRoster || [], g);
}
function colViewStats(obj, gender){
  var r = colViewRoster(obj, gender);
  if(!r.length) return null;
  return colStats(colChecked(obj), r);
}
/* 已交 / 未交 / 共，三个大数，不用自己数 */
function colNumsHtml(s, cls){
  if(!s) return '<span class="col-nums ' + (cls || "") + ' empty">还没有名单</span>';
  return '<span class="col-nums ' + (cls || "") + '">' +
    '<span><em>' + s.done + '</em>已交</span>' +
    '<span class="' + (s.left ? "left" : "ok") + '"><em>' + s.left + '</em>未交</span>' +
    '<span><em>' + s.total + '</em>共</span></span>';
}
function colBarPct(s){ return s && s.total ? Math.round(s.done / s.total * 100) : 0; }
function canStartCollect(t){
  if(!t || t.done) return false;
  if(isCollectTodo(t)) return false;
  if(t.role === "post" || /^发群[：:]/.test(String(t.title || ""))) return false;
  if(t.type === "skin") return false;
  return true;
}
function shouldSuggestCollect(title, type){
  if(type === "skin" || type === "meet") return false;
  if(type === "notice" || type === "ddl" || type === "pay") return true;
  return /收|交|作业|材料|表格|班费|问卷|名单|截图|填写/.test(String(title || ""));
}
var _saveTimer = null, _lastSavedJson = null, _savePending = false;
function flushSave(){
  _saveTimer = null; _savePending = false;
  if(!state) return;
  try {
    var json = JSON.stringify(state);
    if(json === _lastSavedJson) return;
    localStorage.setItem(KEY, json);
    _lastSavedJson = json;
    syncOnLocalSaved();
  } catch(e){ toast("保存失败：浏览器存储不可用（无痕模式？）"); }
}
function save(immediate){
  _savePending = true;
  if(immediate){
    if(_saveTimer){ clearTimeout(_saveTimer); _saveTimer = null; }
    flushSave();
    return;
  }
  if(_saveTimer) return;
  _saveTimer = setTimeout(flushSave, 60);
}
/* ================= 天气 ================= */
function wxCode(c){
  if(c===0) return "晴"; if(c===1||c===2) return "多云"; if(c===3) return "阴";
  if(c===45||c===48) return "雾"; if(c>=51&&c<=57) return "毛毛雨";
  if(c>=61&&c<=67) return "雨"; if(c>=71&&c<=77) return "雪";
  if(c>=80&&c<=82) return "阵雨"; if(c>=95) return "雷雨";
  return "多云";
}
function hourlyIdx(j,hour){
  if(!j || !j.hourly || !Array.isArray(j.hourly.time)) return -1;
  var t = j.hourly.time, target = fmt(new Date()) + "T" + pad(hour) + ":00", i;
  i = t.indexOf(target); if(i >= 0) return i;
  for(i=0;i<t.length;i++){ if(String(t[i]).slice(0,10) === fmt(new Date())) return i; }
  return t.length ? 0 : -1;
}
function dval(d,k){ return (d && Array.isArray(d[k]) && typeof d[k][0] === "number") ? d[k][0] : null; }
function wxView(j,hour){
  var o = {ok:false,temp:null,apparent:null,rh:null,wind:null,code:3,cloud:null,
           precip:0,pop:0,uvi:0,uviMax:null,tmax:null,tmin:null,hour:hour};
  if(!j) return o;
  var cur = j.current || {}, h = j.hourly || {}, dl = j.daily || {}, idx = hourlyIdx(j,hour);
  function hv(k,dft){ return (idx>=0 && Array.isArray(h[k]) && typeof h[k][idx] === "number") ? h[k][idx] : dft; }
  o.temp = num(cur.temperature_2m, null);
  o.apparent = hv("apparent_temperature", num(cur.apparent_temperature, null));
  o.rh = num(cur.relative_humidity_2m, null);
  o.wind = num(cur.wind_speed_10m, null);
  o.code = num(cur.weather_code, 3);
  o.cloud = num(cur.cloud_cover, null);
  o.precip = num(cur.precipitation, 0);
  o.pop = hv("precipitation_probability", num(dval(dl,"precipitation_probability_max"),0));
  o.uvi = hv("uv_index", num(dval(dl,"uv_index_max"),0));
  o.uviMax = dval(dl,"uv_index_max");
  o.tmax = dval(dl,"temperature_2m_max"); o.tmin = dval(dl,"temperature_2m_min");
  o.sport = false; o.ok = true; o.hour = hour;
  return o;
}
function dressAdvice(w){
  if(!w.ok || w.apparent === null) return "天气数据还没拿到，先看窗外；下雨就带雨衣，头盔照戴。";
  var t = w.apparent, s;
  if(t >= 28) s = "短袖、透气，防晒是重点";
  else if(t >= 22) s = "短袖或薄长袖";
  else if(t >= 16) s = "长袖 + 薄外套，早晚温差大带一件";
  else if(t >= 10) s = "卫衣 / 夹克 + 长裤";
  else if(t >= 5) s = "厚外套 / 薄羽绒";
  else s = "羽绒 + 围巾";
  s += "（体感 " + Math.round(t) + "℃）";
  if(w.pop >= 50 || w.precip > 0) s += "；有雨，穿雨衣别打伞骑车，头盔戴好、慢骑";
  if(num(w.wind,0) >= 20) s += "；风大，加件防风外层";
  if(w.tmax !== null && w.tmin !== null && (w.tmax - w.tmin) >= 8) s += "；今天温差大，洋葱式穿脱";
  if(num(w.rh,0) >= 90) s += "；湿度高有点闷，到教室把汗按干";
  return s + "。";
}
function sunTip(w){
  if(!w.ok) return "";
  var uvi = num(w.uvi, 0), s;
  if(uvi < 3) s = "紫外线较弱（UVI " + uvi.toFixed(1) + "），一般不用特意防晒";
  else if(uvi < 6) s = "紫外线中等（UVI " + uvi.toFixed(1) + "），出门注意防晒";
  else if(uvi < 8) s = "紫外线较强（UVI " + uvi.toFixed(1) + "），做好防晒、尽量戴帽，少在 10–16 点暴晒";
  else s = "紫外线很强（UVI " + uvi.toFixed(1) + "），少在户外久待，做好防晒和帽子";
  if(hasSport() && uvi >= 3) s += "；今天有体育课，注意补涂或戴帽";
  return s + "。";
}
function renderWeather(){
  if(!appReady) return;
  var cache = state.weatherCache || {};
  var w = wxView(cache.data, outHour());
  var has = !!(cache.data && w.ok);
  $("wxTemp").textContent = has && w.temp !== null ? (Math.round(w.temp) + "°") : "--";
  $("wxDesc").textContent = has ? wxCode(w.code) : (ui.wxLoading ? "获取中…" : "天气暂不可用");
  var range = [];
  if(has && w.tmax!==null && w.tmin!==null) range.push(Math.round(w.tmax) + "° / " + Math.round(w.tmin) + "°");
  if(has && w.rh!==null) range.push("湿度 " + w.rh + "%");
  if(has && w.wind!==null) range.push("风 " + Math.round(w.wind) + " km/h");
  $("wxRange").textContent = range.length ? range.join(" · ") : "接口连不上时显示上次缓存";
  var uvEff = has ? Math.round(num(w.uvi,0)*10)/10 : null;
  var cells = [
    ["体感", has && w.apparent!==null ? Math.round(w.apparent)+"°" : "--"],
    ["降水", has ? Math.round(w.pop)+"%" : "--"],
    ["风速", has && w.wind!==null ? Math.round(w.wind)+" km/h" : "--"],
    ["出门 UVI", uvEff!==null ? String(uvEff) : "--"]
  ];
  $("wxStats").innerHTML = cells.map(function(c){ return "<div><dt>"+esc(c[0])+"</dt><dd>"+esc(c[1])+"</dd></div>"; }).join("");
  $("advCloth").textContent = dressAdvice(w);
  var sun = sunTip(w), wrap = $("advSunWrap");
  $("advSun").textContent = sun || "—";
  if(wrap) wrap.hidden = !sun;
  var ft = cache.fetchedAt ? new Date(cache.fetchedAt) : null, stamp;
  if(!ft || isNaN(ft.getTime())) stamp = "暂无缓存";
  else {
    var sameDay = fmt(ft) === TODAY_KEY;
    stamp = "更新于 " + (sameDay ? "" : md(ft) + " ") + pad(ft.getHours()) + ":" + pad(ft.getMinutes());
    if(!sameDay) stamp += "（不是今天的数据）";
  }
  var pre = ui.wxLoading ? "刷新中 · " : (ui.wxFailed ? (has ? "网络不通，显示上次结果 · " : "网络不通 · ") : "");
  $("wxStamp").textContent = pre + stamp;
  $("wxCard").classList.toggle("is-stale", !!ui.wxFailed);
  $("wxRetry").classList.toggle("spin", !!ui.wxLoading);
}
/* 超时 + 一次重试；失败时保留 localStorage 里的上次结果。天气不进 Service Worker 缓存。 */
function fetchOnce(){
  return new Promise(function(resolve, reject){
    var ctl = (typeof AbortController !== "undefined") ? new AbortController() : null, settled = false;
    var timer = setTimeout(function(){ if(settled) return; settled = true; if(ctl) ctl.abort(); reject(new Error("timeout")); }, WX_TIMEOUT);
    var opts = {cache:"no-store"}; if(ctl) opts.signal = ctl.signal;
    fetch(WEATHER_URL, opts).then(function(r){
      if(!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function(j){
      if(settled) return; settled = true; clearTimeout(timer);
      if(!j || !j.current) { reject(new Error("bad data")); return; }
      resolve(j);
    }).catch(function(e){ if(settled) return; settled = true; clearTimeout(timer); reject(e); });
  });
}
function fetchWeather(){
  if(ui.wxLoading) return;
  ui.wxLoading = true; renderWeather();
  fetchOnce().catch(function(){
    return new Promise(function(r){ setTimeout(r, 1200); }).then(fetchOnce);
  }).then(function(j){
    state.weatherCache = {data:j, fetchedAt:new Date().toISOString()};
    save(); ui.wxLoading = false; ui.wxFailed = false;
    renderWeather();
  }).catch(function(){
    ui.wxLoading = false; ui.wxFailed = true; renderWeather();
  });
}
function weatherIsStale(){
  var f = state.weatherCache && state.weatherCache.fetchedAt;
  if(!f) return true;
  return (Date.now() - new Date(f).getTime()) > WX_STALE_MIN*60000;
}

/* ================= 教学周 / 周次过滤（同 v2.2） ================= */
function currentTeachingWeek(){
  var total = num(state.settings.totalWeeks, 20);
  var ss = state.settings.semesterStart;
  if(!ss || !/^\d{4}-\d{2}-\d{2}$/.test(ss)) return {valid:false,n:null,parity:null,reason:"config",total:total};
  var anchor = parse(ss);
  if(isNaN(anchor.getTime())) return {valid:false,n:null,parity:null,reason:"config",total:total};
  anchor.setHours(0,0,0,0);
  var monday = addDays(anchor, -((anchor.getDay()+6)%7));
  var diff = Math.floor((TODAY - monday) / 86400000);
  var n = Math.floor(diff/7) + 1;
  var parity = (n % 2 === 1) ? "odd" : "even";
  if(diff < 0) return {valid:false,n:n,parity:parity,reason:"before",total:total};
  if(n > total) return {valid:false,n:n,parity:parity,reason:"after",total:total};
  return {valid:true,n:n,parity:parity,reason:"",total:total};
}
function courseInWeek(c, w, total){
  var wk = c && c.weeks;
  if(!isObj(wk) || !Object.keys(wk).length) return true;
  if(!w || typeof w.n !== "number") return true;
  var n = w.n;
  if(total && n > total) return false;
  if(Array.isArray(wk.list) && wk.list.length){
    for(var i=0;i<wk.list.length;i++) if(+wk.list[i] === n) return true;
    return false;
  }
  var from = (typeof wk.from === "number") ? wk.from : 1;
  var to = (typeof wk.to === "number") ? wk.to : (total || Infinity);
  if(n < from || n > to) return false;
  if(wk.odd === true && n % 2 !== 1) return false;
  if(wk.odd === false && n % 2 !== 0) return false;
  return true;
}
function weeksLabel(wk, total){
  if(!isObj(wk) || !Object.keys(wk).length) return "每周";
  if(Array.isArray(wk.list) && wk.list.length) return wk.list.join(",") + " 周";
  var range = num(wk.from,1) + "-" + num(wk.to,total) + " 周";
  if(wk.odd === true) return "单周 " + range;
  if(wk.odd === false) return "双周 " + range;
  return range;
}
/* 编辑时回填到输入框：保证 parseWeeksToken 能原样解析回来 */
function weeksInput(wk){
  if(!isObj(wk) || !Object.keys(wk).length) return "";
  if(Array.isArray(wk.list) && wk.list.length) return wk.list.join(",");
  var has = (typeof wk.from === "number" || typeof wk.to === "number");
  var r = has ? (num(wk.from,1) + "-" + num(wk.to,num(state.settings.totalWeeks,20))) : "";
  if(wk.odd === true) return ("单周 " + r).trim();
  if(wk.odd === false) return ("双周 " + r).trim();
  return r ? r + "周" : "";
}
function isWeekWord(w){
  if(/^(单周|双周|每周|单|双|每)$/.test(w)) return true;
  if(/周/.test(w) && /^[\d\-~,周单双每\s]+$/.test(w)) return true;
  if(/^[\d,\-~]+$/.test(w)) return true;
  return false;
}
function expandList(s){
  var out=[], segs=String(s).split(/[,，]/);
  for(var i=0;i<segs.length;i++){
    var seg=segs[i].trim(), m=seg.match(/^(\d{1,2})\s*[-~]\s*(\d{1,2})$/);
    if(m){ var a=+m[1],b=+m[2]; for(var k=Math.min(a,b);k<=Math.max(a,b);k++) if(out.indexOf(k)<0) out.push(k); }
    else if(/^\d{1,2}$/.test(seg)){ var v=+seg; if(out.indexOf(v)<0) out.push(v); }
  }
  return out.sort(function(x,y){return x-y;});
}
function parseWeeksToken(s){
  s = String(s||"").trim();
  if(!s) return null;
  if(/^每周$/.test(s)) return {};
  if(/^[\d,\s\-~]+$/.test(s)){
    var list = expandList(s);
    if(list.length) return {list:list};
  }
  var m = s.match(/(\d{1,2})\s*[-~]\s*(\d{1,2})/);
  var odd = /单/.test(s) ? true : (/双/.test(s) ? false : null);
  if(!m && odd===null) return null;
  var wk = {};
  if(m){ wk.from=+m[1]; wk.to=+m[2]; }
  if(odd!==null) wk.odd=odd;
  return wk;
}
function extractWeekTail(rest){
  var parts = rest.split(/\s+/), tail = [];
  while(parts.length && tail.length < 3 && isWeekWord(parts[parts.length-1])) tail.unshift(parts.pop());
  var token = tail.join(" ");
  if(token && !parseWeeksToken(token)) return {rest: parts.concat(tail).join(" "), token:""};
  return {rest: parts.join(" "), token:token};
}

/* ================= 课表 → 今日钟点（同 v2.2） ================= */
function getDayCourses(di, opt){
  var arr = Array.isArray(state.timetable[di]) ? state.timetable[di] : [];
  if(opt && opt.all) return arr;
  var w = currentTeachingWeek();
  if(w.n === null) return arr;
  if(w.reason === "before" || w.reason === "after") return [];
  var out = [];
  for(var i=0;i<arr.length;i++) if(courseInWeek(arr[i], w, w.total)) out.push(arr[i]);
  return out;
}
function deriveSchedule(di){
  var cs = getDayCourses(di).slice().sort(function(a,b){ return toMin(a.start) - toMin(b.start); });
  var T = cs.length ? toMin(cs[0].start) : null;
  var weekend = di >= 5, wake, out, hasEarly = false;
  if(T === null || T > 600){ wake = weekend ? 540 : 510; out = weekend ? 590 : 560; }
  else if(T <= 510){ wake = T - 45; out = T - 20; hasEarly = true; }
  else { wake = T - 50; out = T - 20; }
  return {wake:wake, out:out, hasEarly:hasEarly, courses:cs, noCourse:cs.length===0};
}
function outHour(){ return Math.floor(deriveSchedule(dowIdx(TODAY)).out / 60); }
function hasSport(){
  var cs = getDayCourses(dowIdx(TODAY));
  for(var i=0;i<cs.length;i++){ if(cs[i].tag === "体育" || /体育|户外|操场|田径/.test(cs[i].name || "")) return true; }
  return false;
}
function parseTimetableText(text){
  var map = {"周一":0,"周二":1,"周三":2,"周四":3,"周五":4,"周六":5,"周日":6,"周天":6,"星期一":0,"星期二":1,"星期三":2,"星期四":3,"星期五":4,"星期六":5,"星期日":6,"星期天":6};
  var out = [[],[],[],[],[],[],[]], cur = -1, count = 0;
  var lines = String(text||"").split(/\r?\n/);
  for(var i=0;i<lines.length;i++){
    var line = lines[i].trim(); if(!line) continue;
    var dm = line.match(/周[一二三四五六日天]|星期[一二三四五六日天]/);
    if(dm && map[dm[0]] !== undefined) cur = map[dm[0]];
    var tm = line.match(/(\d{1,2})[:：](\d{2})\s*[-~—至到]\s*(\d{1,2})[:：](\d{2})/);
    if(!tm || cur < 0) continue;
    var rest = line.replace(dm ? dm[0] : "", "").replace(tm[0], "").trim();
    var wt = extractWeekTail(rest);
    var wk = parseWeeksToken(wt.token);
    rest = wt.rest;
    var parts = rest.split(/\s+/), name = parts.shift() || "课程", place = parts.join(" ");
    var tag = /体育|户外|操场|田径/.test(name + place) ? "体育" : "";
    var c = {name:name, start:pad(+tm[1])+":"+tm[2], end:pad(+tm[3])+":"+tm[4], place:place, tag:tag};
    if(wk) c.weeks = wk;
    out[cur].push(c);
    count++;
  }
  for(var d=0;d<7;d++) out[d].sort(function(a,b){ return toMin(a.start)-toMin(b.start); });
  return {table:out, count:count};
}

/* ================= 渲染：今日 ================= */
var TICK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
function greeting(){
  var h = new Date().getHours();
  if(h < 6) return "这么早，白sir";
  if(h < 11) return "早上好，白sir";
  if(h < 14) return "中午好，白sir";
  if(h < 18) return "下午好，白sir";
  return "晚上好，白sir";
}
function renderHeader(){
  var di = dowIdx(TODAY), sc = deriveSchedule(di), tw = currentTeachingWeek();
  $("todayDate").textContent = (TODAY.getMonth()+1) + "月" + TODAY.getDate() + "日 · " + DOW_NAMES[di];
  $("hToday").textContent = greeting();
  $("todayLine").innerHTML = sc.noCourse
    ? "今天没课 · 起床 <b>" + hhmm(sc.wake) + "</b> · 出门 <b>" + hhmm(sc.out) + "</b>"
    : (sc.hasEarly ? "<span class='early'>有早八</span> " : "") + "起床 <b>" + hhmm(sc.wake) + "</b> · 出门 <b>" + hhmm(sc.out) + "</b> · " + sc.courses.length + " 节课";
  var chips = [];
  chips.push({cls:"", t: tw.valid ? ("教学周 第 " + tw.n + " 周 · " + (tw.parity === "odd" ? "单周" : "双周"))
    : (tw.reason === "after" ? "学期已结束" : (tw.reason === "before" ? "学期还没开始" : "周次未设置"))});
  if(sc.hasEarly) chips.push({cls:"hot", t:"有早八"});
  if(hasSport()) chips.push({cls:"", t:"今天有体育课"});
  $("todayChips").innerHTML = chips.map(function(c){ return '<span class="chip '+c.cls+'">'+esc(c.t)+'</span>'; }).join("");
}
function lessonListHtml(cs, markNow){
  if(!cs.length) return '<p class="empty">没课</p>';
  var nm = nowMin(), nextIdx = -1, i, c, past, isNext, cls;
  if(markNow){
    for(i=0;i<cs.length;i++){ if(toMin(cs[i].end) > nm){ nextIdx = i; break; } }
  }
  var html = '<ul class="tt-lessons">';
  for(i=0;i<cs.length;i++){
    c = cs[i];
    past = markNow && toMin(c.end) <= nm;
    isNext = markNow && i === nextIdx;
    cls = "home-lesson" + (past ? " past" : "") + (isNext ? " next" : "");
    html += '<li class="'+cls+'">'+
      '<span class="tt-tm"><b>'+esc(c.start)+'</b><small>'+esc(c.end)+'</small></span>'+
      '<span class="tt-nm"><b>'+esc(c.name)+'</b>'+(c.place ? '<small>'+esc(c.place)+'</small>' : '')+'</span>'+
      (isNext ? '<span class="tag tag-next">下一节</span>' : '')+
      (c.tag ? '<span class="tag warn">'+esc(c.tag)+'</span>' : '')+
      '</li>';
  }
  return html + '</ul>';
}
function renderTodayTimetable(){
  if(!appReady) return;
  var di = dowIdx(TODAY), todayCs = getDayCourses(di), nm = nowMin();
  var box = $("todayLessons");
  if(!todayCs.length) box.innerHTML = '<p class="empty">今天没课。完整课表可以改时间、加课。</p>';
  else box.innerHTML = lessonListHtml(todayCs, true);
  var nextWrap = $("nextLessons"), nextList = $("nextLessonList"), nextHint = $("nextHint");
  var showNext = !todayCs.length || toMin(todayCs[todayCs.length-1].end) <= nm;
  var found = false;
  if(showNext){
    for(var n=1;n<7;n++){
      var i = (di + n) % 7, arr = getDayCourses(i);
      if(!arr.length) continue;
      var label = n === 1 ? "明天" : DOW_NAMES[i];
      $("hNext").textContent = "接下来 · " + label;
      nextHint.textContent = arr.length + " 节课";
      nextList.innerHTML = lessonListHtml(arr, false);
      nextWrap.hidden = false;
      found = true;
      break;
    }
  }
  if(!found){
    nextWrap.hidden = true;
    nextList.innerHTML = "";
  }
}

function renderSoon(){
  renderNoticeEntry();
  renderColDash();
  var now = Date.now(), lim = now + 48*3600000;
  var list = state.todos.filter(function(t){ var d = new Date(t.due).getTime(); return !t.done && isFinite(d) && d <= lim; })
    .sort(function(a,b){ return new Date(a.due) - new Date(b.due); }).slice(0,4);
  var dot = $("todoDot");
  if(dot) dot.hidden = !state.todos.some(function(t){ return !t.done && riskOf(t, now).level === "red"; });
  if(!list.length){ $("soonList").innerHTML = '<li class="empty">48 小时内没有待办。每天 21:00 记得看一眼明天。</li>'; return; }
  $("soonList").innerHTML = list.map(function(t){
    var rk = riskOf(t, now), over = new Date(t.due).getTime() < now;
    var s = isCollectTodo(t) ? colViewStats(t) : null;
    var meta = esc(typeById(t.type).label)+' · '+(over?'已过期 · ':'')+esc(dateCN(t.due))+' '+esc(timeCN(t.due));
    if(s) meta += ' · 已交 '+s.done+' / 未交 '+s.left;
    if(isCollectTodo(t)){
      return '<li><span class="rdot '+rk.level+'" aria-hidden="true"></span><button type="button" class="soon-link" data-act="col-open" data-kind="todo" data-id="'+esc(t.id)+'"><b>'+esc(t.title)+'</b>'+
        '<small>'+meta+'</small></button></li>';
    }
    return '<li><span class="rdot '+rk.level+'" aria-hidden="true"></span><a href="#/todos/list"><b>'+esc(t.title)+'</b>'+
      '<small>'+meta+'</small></a></li>';
  }).join("");
}
function renderColDash(){
  var box = $("colDash"); if(!box) return;
  var list = (state.todos || []).filter(function(t){ return isCollectTodo(t) && !t.done; })
    .sort(function(a,b){ return new Date(a.due) - new Date(b.due); });
  if(!list.length){ box.hidden = true; box.innerHTML = ""; return; }
  box.hidden = false;
  var items = list.map(function(t){
    var s = colViewStats(t);
    var due = (t.due ? "截止 " + dateCN(t.due) + " " + timeCN(t.due) : "");
    return '<button type="button" class="col-dash-item" data-act="col-open" data-kind="todo" data-id="' + esc(t.id) + '">' +
      '<b>' + esc(t.title) + '</b>' +
      colNumsHtml(s, "lg") +
      '<i class="col-dash-bar" aria-hidden="true"><i style="width:' + colBarPct(s) + '%"></i></i>' +
      '<span class="col-hint">' + (due ? esc(due) + " · " : "") + '点进去打勾核对，已交未交不用自己数</span></button>';
  }).join("");
  box.innerHTML = '<div class="block-head"><h2 id="hColDash">收齐统计</h2><span class="muted">' + list.length + ' 条进行中</span></div>' + items;
}

/* ================= 渲染：课表 ================= */
function renderTimetable(){
  if(!appReady) return;
  var di = dowIdx(TODAY), tw = currentTeachingWeek(), html = "";
  $("ttTerm").textContent = tw.valid
    ? ("2026-2027 学年第一学期 · 第 " + tw.n + " 周（" + (tw.parity === "odd" ? "单周" : "双周") + "）· 共 " + tw.total + " 周")
    : (tw.reason === "after" ? "本学期课表已结束（第 " + tw.total + " 周之后），按「无课」处理"
      : (tw.reason === "before" ? "学期还没开始，课表暂按全部显示" : "周次未生效：到设置里检查「第 1 周周一」"));
  setPressed(qsa("#ttScope button"), function(b){ return b.getAttribute("data-v") === ui.ttScope; });
  for(var n=0;n<7;n++){
    var i = (di + n) % 7;   // 今天排第一个，往后数一周
    var all = getDayCourses(i, {all:true});
    var activeCount = getDayCourses(i).length;
    var items = "";
    for(var j=0;j<all.length;j++){
      var c = all[j], off = !courseInWeek(c, tw, tw.total);
      if(ui.ttScope === "week" && off) continue;
      items += '<li><button type="button" class="tt-lesson'+(off?' off':'')+'" data-act="tt-edit" data-di="'+i+'" data-idx="'+j+'" aria-label="修改 '+esc(c.name)+'">'+
        '<span class="tt-tm"><b>'+esc(c.start)+'</b><small>'+esc(c.end)+'</small></span>'+
        '<span class="tt-nm"><b>'+esc(c.name)+'</b><small>'+(c.place?esc(c.place)+' · ':'')+esc(weeksLabel(c.weeks, tw.total))+(off?' · 本周不上':'')+'</small></span>'+
        (c.tag?'<span class="tag warn">'+esc(c.tag)+'</span>':'')+
        '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button></li>';
    }
    var sc = deriveSchedule(i);
    html += '<article class="card tt-day'+(i===di?' today':'')+'">'+
      '<header class="tt-head"><h2>'+DOW_NAMES[i]+(i===di?' <span class="tag tag-next">今天</span>':'')+(n===1?' <span class="tag rest">明天</span>':'')+'</h2>'+
      '<span class="muted">'+(activeCount ? (sc.hasEarly ? '早八 · ' : '') + '起床 ' + hhmm(sc.wake) : '本周没课')+'</span></header>'+
      (items ? '<ul class="tt-lessons">'+items+'</ul>' : '<p class="empty">'+(all.length ? '本周没有要上的课。' : '没课。')+'</p>')+
      '<button type="button" class="tt-add" data-act="tt-new" data-di="'+i+'">+ 在'+DOW_NAMES[i]+'加一节</button>'+
      '</article>';
  }
  $("ttList").innerHTML = html;
}
function renderDayPicker(){
  var h = "";
  for(var i=0;i<7;i++) h += '<button type="button" role="radio" data-act="tt-day" data-v="'+i+'" aria-checked="'+(i===ui.ttDay)+'" class="'+(i===ui.ttDay?'on':'')+'">'+DOW_NAMES[i].replace("周","")+'</button>';
  $("ttDays").innerHTML = h;
}
function updateWeeksHint(){
  var v = $("ttWeeks").value.trim(), hint = $("ttWeeksHint");
  if(!v){ hint.textContent = "每周都上。"; hint.classList.remove("bad"); return; }
  var wk = parseWeeksToken(v);
  if(!wk){ hint.textContent = "看不懂这个周次，例：9-20周 / 单周 11-17 / 双周 10-20 / 1,3,5-8"; hint.classList.add("bad"); return; }
  hint.textContent = "识别为：" + weeksLabel(wk, num(state.settings.totalWeeks,20)); hint.classList.remove("bad");
}
var lastFocus = null;
function openSheet(id, focusEl){
  lastFocus = document.activeElement;
  var el = $(id); el.hidden = false;
  document.documentElement.classList.add("sheet-open");
  requestAnimationFrame(function(){ requestAnimationFrame(function(){
    el.classList.add("in");
    if(focusEl && window.matchMedia && window.matchMedia("(hover:hover)").matches) focusEl.focus();
  }); });
}
function closeSheet(id){
  var el = $(id); if(!el || el.hidden) return;
  el.classList.remove("in");
  var others = qsa(".sheet").some(function(x){ return x !== el && !x.hidden; });
  if(!others) document.documentElement.classList.remove("sheet-open");
  setTimeout(function(){ el.hidden = true; }, 220);
  if(lastFocus && lastFocus.focus) try { lastFocus.focus(); } catch(e){}
}
function openCourseSheet(di, idx){
  var editing = (typeof idx === "number"), c = editing ? state.timetable[di][idx] : null;
  ui.ttEdit = editing ? {di:di, idx:idx} : null;
  ui.ttDay = di;
  $("ttSheetTitle").textContent = editing ? "修改课程" : "添加课程";
  $("ttSaveBtn").textContent = editing ? "保存" : "添加";
  $("ttDelBtn").hidden = !editing;
  $("ttName").value = c ? c.name : "";
  $("ttStart").value = c ? c.start : "08:00";
  $("ttEnd").value = c ? c.end : "09:40";
  $("ttPlace").value = c ? (c.place || "") : "";
  $("ttTag").value = c ? (c.tag || "") : "";
  $("ttWeeks").value = c ? weeksInput(c.weeks) : "";
  renderDayPicker(); updateWeeksHint();
  openSheet("ttSheet", $("ttName"));
}
function saveCourse(){
  var name = $("ttName").value.trim();
  if(!name){ toast("写个课程名"); $("ttName").focus(); return; }
  var st = normTime($("ttStart").value), en = normTime($("ttEnd").value);
  if(!st || !en){ toast("时间用 24 小时制，例如 08:00"); return; }
  if(toMin(en) <= toMin(st)){ toast("结束要晚于开始"); return; }
  var wraw = $("ttWeeks").value.trim(), wk = parseWeeksToken(wraw);
  if(wraw && !wk){ toast("周次格式看不懂"); return; }
  var course = {name:name, start:st, end:en, place:$("ttPlace").value.trim(), tag:$("ttTag").value};
  if(wk) course.weeks = wk;
  var di = ui.ttDay, editing = !!ui.ttEdit;
  if(editing){ state.timetable[ui.ttEdit.di].splice(ui.ttEdit.idx, 1); }
  state.timetable[di].push(course);
  state.timetable[di].sort(function(a,b){ return toMin(a.start)-toMin(b.start); });
  state.timetableIsSample = false; ui.ttEdit = null;
  save(); closeSheet("ttSheet"); renderAll();
  toast((editing ? "已保存" : "已加到 " + DOW_NAMES[di]) + "，今日钟点已重算");
}
function deleteCourse(){
  if(!ui.ttEdit) return;
  var c = state.timetable[ui.ttEdit.di][ui.ttEdit.idx];
  if(!window.confirm("删除「" + (c ? c.name : "这节课") + "」？")) return;
  state.timetable[ui.ttEdit.di].splice(ui.ttEdit.idx, 1);
  state.timetableIsSample = false; ui.ttEdit = null;
  save(); closeSheet("ttSheet"); renderAll(); toast("已删除");
}

/* ================= 转发通知：解析（纯函数，不碰 DOM；node 可单独测） ================= */
/* NT-PARSER-START */
var NT_DOW = {"一":0,"二":1,"三":2,"四":3,"五":4,"六":5,"日":6,"天":6,"1":0,"2":1,"3":2,"4":3,"5":4,"6":5,"7":6};
var NT_DOW_NAME = ["周一","周二","周三","周四","周五","周六","周日"];
var NT_PERIOD_DEF = {"早上":"09:00","上午":"09:00","中午":"12:00","下午":"17:00","傍晚":"18:00","晚上":"20:00","夜里":"22:00","凌晨":"06:00"};
var NT_PERIOD_RE = /^\s*(早上|上午|中午|下午|傍晚|晚上|夜里|凌晨)/;
function ntPad(n){ n = String(n); return n.length < 2 ? "0" + n : n; }
function ntYmd(d){ return d.getFullYear() + "-" + ntPad(d.getMonth()+1) + "-" + ntPad(d.getDate()); }
function ntDay0(d){ return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function ntAddDays(d,n){ var x = new Date(d.getTime()); x.setDate(x.getDate()+n); return x; }
function ntValidMD(mo,d){ return mo >= 1 && mo <= 12 && d >= 1 && d <= 31; }
function ntScan(re, text, fn){ var m; re.lastIndex = 0; while((m = re.exec(text))){ fn(m); if(m[0] === "") re.lastIndex++; } }
/* 找出所有「哪天」与「几点」，再挑最像截止的那一个 */
function ntFindDue(text, now){
  var today = ntDay0(now), dates = [], times = [], notes = [];
  function absDate(y, mo, d, m, guessYear){
    var dt = new Date(y, mo-1, d), pushed = false;
    if(guessYear && +dt < +today){ dt = new Date(y+1, mo-1, d); pushed = true; }
    dates.push({i:m.index, e:m.index + m[0].length, d:dt, src:m[0].trim(), sure:!pushed, note: pushed ? "「" + m[0].trim() + "」今年已经过了，按明年算" : ""});
  }
  ntScan(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*[日号]?/g, text, function(m){
    if(ntValidMD(+m[2], +m[3])) absDate(+m[1], +m[2], +m[3], m, false);
  });
  ntScan(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/g, text, function(m){
    if(ntValidMD(+m[1], +m[2])) absDate(today.getFullYear(), +m[1], +m[2], m, true);
  });
  ntScan(/(\d{1,2})\s*[./]\s*(\d{1,2})(?![\d./])/g, text, function(m){
    var before = text.charAt(m.index - 1);
    if(/[\d./:：]/.test(before)) return;
    var after = text.slice(m.index + m[0].length);
    var mo = +m[1], d = +m[2];
    if(/^\s*[点时]/.test(after)){
      // 「11.10 点」：可能是 11月10日，也可能是 11:10 —— 当时间用，但必须请核对
      if(mo <= 23 && d <= 59) times.push({i:m.index, e:m.index + m[0].length + after.match(/^\s*[点时]/)[0].length,
        h:mo, mi:d, period:"", amb:"「" + m[0].trim() + "点」可能是 " + mo + "月" + d + "日，也可能是 " + ntPad(mo) + ":" + ntPad(d) + "，这里先按时间算"});
      return;
    }
    if(ntValidMD(mo, d)) absDate(today.getFullYear(), mo, d, m, true);
  });
  ntScan(/(今天|今日|今晚|今早|今夜|明天|明日|明晚|明早|后天)(早上|上午|中午|下午|傍晚|晚上|夜里)?/g, text, function(m){
    var w = m[1], off = /^今/.test(w) ? 0 : (w === "后天" ? 2 : 1);
    var per = m[2] || ({"今晚":"晚上","今夜":"夜里","明晚":"晚上","今早":"早上","明早":"早上"})[w] || "";
    dates.push({i:m.index, e:m.index + m[0].length, d:ntAddDays(today, off), src:m[0], sure:true, period:per, note:""});
  });
  ntScan(/(本|这|下个|下)?\s*(?:周|星期|礼拜)\s*([一二三四五六日天1-7])/g, text, function(m){
    // 紧跟在具体日期后面的「（周二）」只是注释，不单独算
    for(var k=0;k<dates.length;k++){ if(m.index >= dates[k].e && m.index - dates[k].e <= 3 && !m[1]) return; }
    var target = NT_DOW[m[2]], cur = (today.getDay()+6)%7, pre = m[1] || "", d, sure = true, note = "";
    var monday = ntAddDays(today, -cur);
    if(pre === "下" || pre === "下个") d = ntAddDays(monday, 7 + target);
    else if(pre){ d = ntAddDays(monday, target); if(target < cur){ sure = false; note = "「" + m[0].trim() + "」已经过了，请核对"; } }
    else d = ntAddDays(monday, target < cur ? 7 + target : target);
    dates.push({i:m.index, e:m.index + m[0].length, d:d, src:m[0].trim(), sure:sure, note:note});
  });
  ntScan(/(早上|上午|中午|下午|傍晚|晚上|夜里|凌晨)?\s*(\d{1,2})\s*(?:[:：]\s*(\d{2})|点\s*(半)|点\s*(\d{1,2})\s*分?|[点时])/g, text, function(m){
    var before = text.charAt(m.index - 1);
    if(!m[1] && /[\d./]/.test(before)) return;
    for(var k=0;k<times.length;k++){ if(m.index < times[k].e && m.index + m[0].length > times[k].i) return; }
    var h = +m[2], mi = m[3] ? +m[3] : (m[4] ? 30 : (m[5] ? +m[5] : 0));
    if(h > 24 || mi > 59) return;
    times.push({i:m.index, e:m.index + m[0].length, h:h, mi:mi, period:m[1] || ""});
  });
  dates.sort(function(a,b){ return a.i - b.i; });
  // 去掉互相重叠的日期（保留先出现、更长的）
  var ds = [];
  for(var a=0;a<dates.length;a++){
    var x = dates[a], clash = false;
    for(var b=0;b<ds.length;b++){ if(x.i < ds[b].e && x.e > ds[b].i){ clash = true; if(x.e - x.i > ds[b].e - ds[b].i) ds[b] = x; break; } }
    if(!clash) ds.push(x);
  }
  function score(i, e){
    var s = 0, after = text.slice(e, e + 14), before = text.slice(Math.max(0, i - 8), i);
    if(/^[^，。；;！!\n]{0,12}?(前|之前|以前|截止|为止|过期|逾期)/.test(after)) s += 10;
    if(/(截止|截至|最晚|最迟)[^，。；;\n]{0,4}$/.test(before)) s += 8;
    else if(/(于|在)\s*$/.test(before)) s += 2;
    return s;
  }
  var cands = [], used = {};
  for(var c=0;c<ds.length;c++){
    var D = ds[c], T = null;
    for(var t=0;t<times.length;t++){
      var gap = times[t].i - D.e;
      if(gap >= 0 && gap <= 10 && !/[，。；;！!\n]/.test(text.slice(D.e, times[t].i))){ T = times[t]; used[t] = 1; break; }
    }
    var per = D.period || "";
    if(!per){ var pm = text.slice(D.e, D.e + 6).match(NT_PERIOD_RE); if(pm) per = pm[1]; }
    if(T && T.period) per = T.period;
    var end = T ? T.e : D.e;
    cands.push({D:D, T:T, per:per, i:D.i, e:end, s:score(D.i, end)});
  }
  for(var u=0;u<times.length;u++){
    if(used[u]) continue;
    cands.push({D:null, T:times[u], per:times[u].period, i:times[u].i, e:times[u].e, s:score(times[u].i, times[u].e) - 1});
  }
  if(!cands.length) return {due:"", sure:false, exact:false, period:"", src:"", note:"原文里没找到截止时间"};
  cands.sort(function(p,q){ return q.s - p.s || p.i - q.i; });
  var best = cands[0], sure = true, exact = false, hh = 20, mm = 0, day;
  if(best.D){ day = best.D.d; if(!best.D.sure) sure = false; if(best.D.note) notes.push(best.D.note); }
  if(best.T){
    exact = true; hh = best.T.h; mm = best.T.mi;
    if(/下午|傍晚|晚上|夜里/.test(best.per) && hh < 12) hh += 12;
    if(best.per === "中午" && hh <= 2) hh += 12;
    if(hh === 24){ hh = 23; mm = 59; }
    if(best.T.amb){ sure = false; notes.push(best.T.amb); }
  } else if(best.per){
    var dp = NT_PERIOD_DEF[best.per].split(":"); hh = +dp[0]; mm = +dp[1]; sure = false;
    notes.push("原文只写了「" + best.per + "」，先按 " + NT_PERIOD_DEF[best.per] + " 算");
  } else { sure = false; notes.push("原文没写几点，先按 20:00 算"); }
  if(!day){
    sure = false;
    var nowMin = now.getHours()*60 + now.getMinutes();
    day = (hh*60 + mm > nowMin) ? today : ntAddDays(today, 1);
    notes.push("原文只写了几点、没写哪天，先按" + (+day === +today ? "今天" : "明天") + "算");
  }
  var src = text.slice(best.i, best.e).trim();
  return {due: ntYmd(day) + "T" + ntPad(hh) + ":" + ntPad(mm), sure:sure, exact:exact, period: exact ? "" : best.per, src:src, note:notes.join("；")};
}
function ntCleanWhat(s){
  s = String(s || "").replace(/^\s+|\s+$/g, "");
  s = s.replace(/^(?:好|一下|齐)/, "");
  s = s.replace(/^(?:本班|全班|各班|各位|每位|所有|全体)?(?:同学|学生)(?:们)?的?/, "");
  s = s.replace(/^(?:本班|全班)的?/, "");
  s = s.replace(/(?:统一|一并|按时|及时|务必|并)$/, "");
  return s.replace(/^\s+|\s+$/g, "").slice(0, 40);
}
var NT_WHERE_RE = /(交到|交给|交至|送到|送至|发到|发至|发送到|发送至|发给|提交到|提交至|上传到|上传至|填到|填至|放到|报送至|报送到)\s*([^，。；,;！!\n]{2,30})/;
function parseNotice(raw, now){
  now = now || new Date();
  var text = String(raw || "").replace(/\r/g, "").trim();
  var flat0 = text.replace(/\s*\n\s*/g, "，");
  var due = ntFindDue(flat0, now);
  // 括号里的逗号不当分句（「（Word，不少于800字）」）
  var flat = flat0.replace(/（[^（）]*）|\([^()]*\)/g, function(s){ return s.replace(/[，,]/g, "、"); });
  // 交到哪
  var where = "", verb = "", wm = flat.match(NT_WHERE_RE);
  if(wm){
    verb = wm[1];
    where = wm[2].replace(/(?:即可|就行|就可以|处|前|之前)$/, "").replace(/^\s+|\s+$/g, "");
    where = where.replace(/[于在]?\s*\d{1,2}\s*月.*$/, "").replace(/^\s+|\s+$/g, "");
    if(/^(?:辅导员|老师|我)$/.test(where) && verb === "交给") where = where; // 交给辅导员 也算地点
  }
  // 交什么
  var what = "", m;
  var reA = /(?:把|将)(?!于)([^，。；,;！!\n]{2,40}?)(?:统一|一并|按时|及时)?(?:交到|交给|交至|发到|发至|发送到|发送至|发给|提交到|提交至|上传到|上传至|送到|送至|填到|填至|放到|交上|上交|提交|上传|填写|交|发|送)/;
  m = flat.match(reA);
  if(m) what = ntCleanWhat(m[1]);
  if(!what){
    var reB = /(收齐|收集|汇总|统计|上交|提交|填写|完成|上传|报送|上报|交)(?!到|给|至|于|流)([^，。；,;！!\n]{2,40})/g, mb;
    reB.lastIndex = 0;
    while((mb = reB.exec(flat))){
      var cand = mb[2].replace(/(?:交到|交给|交至|发到|发至|提交至|提交到|上传至|上传到|送至|送到)[\s\S]*$/, "").replace(/(?:以班级为单位|由班长统一)[\s\S]*$/, "");
      cand = ntCleanWhat(cand);
      if(cand.length >= 2 && !/^(?:时间|截止)/.test(cand)){
        var tail = !where && cand.match(/^(.{2,}?)(?:到|至)([^（）()]{2,20})$/);
        if(tail){ cand = ntCleanWhat(tail[1]); where = tail[2].replace(/(?:即可|就行|前|之前)$/, ""); verb = /上传/.test(mb[1]) ? "上传到" : "提交到"; }
        what = cand; break;
      }
    }
  }
  // 谁来交
  var who = "", whoSure = true;
  var am = flat.match(/(全体同学|全班同学|每位同学|所有同学|本班同学|本班学生|各位同学|男生|女生|男同学|女同学|宿舍长|寝室长|各宿舍|每个宿舍|各寝室|团员|党员|入党积极分子|班委|各组组长|小组长|新生|学生干部)/);
  if(am){
    var a = am[1];
    who = /全体|全班|每位|所有|本班|各位/.test(a) ? "全班同学" : (/各宿舍|每个宿舍|各寝室/.test(a) ? "每个宿舍" : a.replace("男同学","男生").replace("女同学","女生"));
  } else { who = "全班同学"; whoSure = false; }
  // 收法：以班级为单位 / 班长收齐 / 统一 → 同学交给我，我统一交（不允许改成「各自提交」）
  var mode = /以班级为单位|由班长统一|班长(?:统一)?(?:收齐|收集|汇总)|收齐|汇总|统一(?:提交|上交|交|报送)|统一收/.test(flat) ? "monitor" : "self";
  // 材料 / 格式补充（原句照录，带「班长」「各班」的不录）
  var extra = [], clauses = flat.split(/[，。；;！!,]+/);
  for(var i=0;i<clauses.length && extra.length < 2;i++){
    var cl = clauses[i].replace(/^\s+|\s+$/g, "");
    if(!cl || /班长|各班|逾期|过期|不候/.test(cl)) continue;
    var km = cl.match(/纸质|电子版|手写|签名|签字|盖章|截图|复印件|扫描件|附件|表格|命名|格式|PDF|pdf|Word|word|Excel|字数|照片|证件照/);
    if(!km) continue;
    if(what && what.indexOf(km[0]) >= 0) continue;
    if(what && cl.indexOf(what) >= 0) continue;
    extra.push(cl.replace(/^(?:请|并|另外|注意)/, ""));
  }
  var sm = flat.match(/逾期不候|过期不候|过时不候|逾期不予[^，。；,;！!\n]{0,4}|不予受理|不可补交|不得补交|不接受补交|不再补收|一律不收/);
  var flags = {what:!what, where:!where, who:!whoSure, due:!due.sure, collect:!due.sure};
  return {raw:text, what:what, where:where, verb:verb, who:who, mode:mode, due:due.due, dueSure:due.sure,
    dueExact:due.exact, duePeriod:due.period, dueSrc:due.src, dueNote:due.note,
    extra:extra.join("；"), strict:!!sm, strictSrc: sm ? sm[0] : "", flags:flags};
}
function ntDueText(due, exact, period){
  if(!due) return "";
  var p = String(due).split("T"), d = p[0].split("-"), dt = new Date(+d[0], +d[1]-1, +d[2]);
  var s = (+d[1]) + "月" + (+d[2]) + "日（" + NT_DOW_NAME[(dt.getDay()+6)%7] + "）";
  if(exact) return s + p[1].slice(0,5);
  if(period) return s + period;
  return s;
}
/* 群公告：像人写的短消息；没识别的不编，留「【待补】」给你填 */
function composeNotice(f){
  var L = ["【班委通知】"];
  var greet = (!f.who || f.who === "全班同学" || f.who === "全体同学") ? "各位同学" : "各位同学（本条涉及：" + f.who + "）";
  var dueTxt = ntDueText(f.due, f.exact, f.period);
  var when = dueTxt ? "请于" + dueTxt + "前，" : "请";
  var s;
  if(!f.what && !f.where && f.raw){
    L.push(greet + "，转发一则通知：");
    L.push(String(f.raw).replace(/^\s+|\s+$/g, ""));
    if(dueTxt) L.push("截止：" + dueTxt + "。");
    if(f.strict) L.push("逾期不候，请务必按时。");
    L.push("谢谢配合。"); L.push("——班长 白鑫宇");
    return L.join("\n");
  }
  if(f.mode === "monitor"){
    s = greet + "，" + when + (f.what ? "把" + f.what + "交给我" : "把材料交给我") +
        (f.where ? "，由我统一" + (/^(?:发|交给|上传|提交|送)/.test(f.verb || "") ? f.verb : "交到") + f.where : "，由我统一上交") + "。";
  } else {
    var v = f.verb || "交到";
    s = greet + "，" + when + (f.what ? "将" + f.what : "按要求") + (f.where ? v + f.where : (f.what ? "按要求提交" : "完成")) + "。";
  }
  if(!dueTxt) s += "截止时间：【待补】。";
  L.push(s);
  if(f.extra) L.push("要求：" + String(f.extra).replace(/[。；;]+$/, "") + "。");
  if(f.strict) L.push("逾期不候，请务必按时。");
  L.push("谢谢配合。");
  L.push("——班长 白鑫宇");
  return L.join("\n");
}
/* NT-PARSER-END */

/* ================= 收齐统计：纯函数（不碰 DOM；node 可单独测） ================= */
/* COL-PURE-START */
var COL_NEG_RE = /没交|未交|还没|没有交|没提交|未提交|没上交|未上交|没完成|未完成|忘了交|忘交|交不了|没法交|不交|缺交|未收到|没收到/;
/* 名单粘贴：一行一个，也认逗号 / 顿号 / 分号 / 空白；去掉序号、学号、@，去重保序 */
function rosterParse(text){
  var parts = String(text || "").replace(/\r/g, "").split(/[\n,，、;；|\t ]+|\u3000+/), out = [], seen = {};
  for(var i=0;i<parts.length;i++){
    var s = parts[i].replace(/^[@＠]+/, "").replace(/^[\(（\[【]?\d+[\)）\]】.．:：、-]*/, "").replace(/\d{5,}/g, "")
      .replace(/[：:。.!！?？"“”'‘’（）()【】\[\]<>《》]+$/g, "").replace(/^[：:。.!！?？"“”'‘’（）()【】\[\]<>《》]+/g, "").trim();
    if(!s || /^\d+$/.test(s) || s.length > 20) continue;
    if(seen[s]) continue;
    seen[s] = 1; out.push(s);
  }
  return out;
}
function rosterMerge(base, add){
  var out = (base || []).slice(), seen = {};
  out.forEach(function(n){ seen[n] = 1; });
  (add || []).forEach(function(n){ if(n && !seen[n]){ seen[n] = 1; out.push(n); } });
  return out;
}
/* 从群聊天记录里找名单上的名字：
 * - 一行里出现名字就算「已交」（兼容 @张三、张三已交、已交 张三、张三：[图片]）
 * - 长名字优先（「张三丰」不会误勾「张三」）
 * - 一行里有「没交 / 还没 / 未交」等字样 → 这行的名字都不勾，单独报出来
 * - 单字名不自动匹配（太容易误中）
 * 返回 {hit:[], neg:[], already:[], unknownLines:n, skipped:[]}；只告诉调用方该勾谁，绝不返回「取消勾选」 */
function chatMatch(text, roster, checked){
  checked = checked || {};
  var names = (roster || []).filter(function(n){ return n && n.length >= 2; }).slice().sort(function(a,b){ return b.length - a.length; });
  var skipped = (roster || []).filter(function(n){ return n && n.length < 2; });
  var lines = String(text || "").replace(/\r/g, "").split(/\n+/);
  var hit = [], neg = [], already = [], seenHit = {}, seenNeg = {}, unknown = 0;
  for(var li=0; li<lines.length; li++){
    var line = lines[li].trim(); if(!line) continue;
    var mask = line, found = [];
    for(var k=0;k<names.length;k++){
      var n = names[k], at = mask.indexOf(n);
      if(at < 0) continue;
      found.push(n);
      while(at >= 0){ mask = mask.slice(0, at) + new Array(n.length + 1).join("\u0000") + mask.slice(at + n.length); at = mask.indexOf(n); }
    }
    if(!found.length){ if(/[\u4e00-\u9fa5A-Za-z]/.test(line)) unknown++; continue; }
    var isNeg = COL_NEG_RE.test(mask.replace(/\u0000+/g, " "));
    found.forEach(function(n){
      if(isNeg){ if(!seenNeg[n] && !seenHit[n]){ seenNeg[n] = 1; } return; }
      if(seenHit[n]) return;
      seenHit[n] = 1;
      if(checked[n]) already.push(n); else hit.push(n);
    });
  }
  for(var x in seenNeg) if(!seenHit[x]) neg.push(x);
  return {hit:hit, neg:neg, already:already, unknownLines:unknown, skipped:skipped};
}
/* 已交记录里不在当前名单的姓名（改名 / 删人后保留在数据里，不显示在表上） */
function colOrphans(checked, roster){
  var inR = {}, out = [];
  (roster || []).forEach(function(n){ inR[n] = 1; });
  for(var n in (checked || {})) if(checked[n] && !inR[n]) out.push(n);
  return out;
}
function colStats(checked, roster){
  var done = 0;
  (roster || []).forEach(function(n){ if(checked && checked[n]) done++; });
  return {done:done, total:(roster || []).length, left:(roster || []).length - done};
}
/* 「还没交」催办文案：直接贴进群。ctx = {what, due:"YYYY-MM-DDTHH:MM", where, mode} */
function colUnpaidText(names, ctx, dueText){
  ctx = ctx || {};
  var who = names.join("、");
  var head = "还没交" + (ctx.what ? "「" + ctx.what + "」" : "") + "的同学：" + who + "（共 " + names.length + " 人）";
  var to = ctx.mode === "monitor" ? "交给我" : (ctx.where ? "交到" + ctx.where : "按要求提交");
  var when = dueText ? "请于" + dueText + "前" + to : "请尽快" + to;
  return head + "，" + when + "，谢谢～";
}
/* COL-PURE-END */

/* ================= 转发通知：界面（v3.1） ================= */
var nt = {sid:"", lastRaw:"", outDirty:false, colTouched:false, timer:null, added:false};
var NT_FIELDS = ["ntWhat","ntWho","ntMode","ntWhere","ntStuDate","ntStuTime","ntColDate","ntColTime","ntStrict","ntExtra"];
var NT_FLAG_OF = {ntWhat:"what", ntWho:"who", ntWhere:"where", ntStuDate:"due", ntStuTime:"due", ntColDate:"collect", ntColTime:"collect"};
function ntSetFlag(k, on){ var el = $("chk-" + k); if(el) el.hidden = !on; }
function ntSplitDue(due){ var p = String(due || "").split("T"); return {d:p[0] || "", t:(p[1] || "").slice(0,5)}; }
function ntFieldDue(dId, tId){
  var d = $(dId).value, t = normTime($(tId).value);
  return (d && t) ? d + "T" + t : "";
}
function ntReadFields(){
  var stu = ntFieldDue("ntStuDate","ntStuTime");
  return {raw:nt.parsed ? nt.parsed.raw : $("ntRaw").value.trim(),
    what:$("ntWhat").value.trim(), who:$("ntWho").value.trim(), where:$("ntWhere").value.trim(),
    verb:nt.parsed ? nt.parsed.verb : "", mode:$("ntMode").value,
    due:stu, exact:nt.exact, period:nt.exact ? "" : nt.period,
    collect:ntFieldDue("ntColDate","ntColTime"),
    extra:$("ntExtra").value.trim(), strict:$("ntStrict").value === "1"};
}
function ntShowWarn(msg){ var w = $("ntOutWarn"); if(!w) return; w.hidden = !msg; w.textContent = msg || ""; }
function ntRefreshHints(){
  var f = ntReadFields(), post = ntPostDue(f);
  $("ntPostHint").textContent = "约 " + dtShort(new Date(post).getTime()) + " 提醒你去发（待办截止就是这个点）";
  $("ntColHint").textContent = f.collect ? "截止 " + dtShort(new Date(f.collect).getTime()) + "，提前 1 天和 2 小时各提醒一次" : "先在上面填「我要收齐的时间」";
}
function ntGenerate(force){
  var raw = $("ntRaw").value.trim();
  if(!raw){ $("ntOutCard").hidden = true; $("ntFieldCard").hidden = true; nt.parsed = null; return false; }
  if(raw !== nt.lastRaw){ nt.sid = uid(); nt.added = false; nt.colTouched = false; nt.lastRaw = raw; }
  var p = parseNotice(raw, new Date());
  nt.parsed = p; nt.exact = p.dueExact; nt.period = p.duePeriod;
  var sd = ntSplitDue(p.due);
  $("ntWhat").value = p.what; $("ntWho").value = p.who; $("ntWhere").value = p.where;
  $("ntMode").value = p.mode; $("ntStrict").value = p.strict ? "1" : "0"; $("ntExtra").value = p.extra;
  $("ntStuDate").value = sd.d; $("ntStuTime").value = sd.t;
  $("ntColDate").value = sd.d; $("ntColTime").value = sd.t;
  for(var k in p.flags) ntSetFlag(k, p.flags[k]);
  var note = p.dueNote || "";
  if(p.dueSrc) note = "原文：「" + p.dueSrc + "」" + (note ? "。" + note : "");
  $("ntDueNote").textContent = note; $("ntDueNote").hidden = !note;
  $("ntDueNote").classList.toggle("nt-note-warn", !p.dueSure);
  $("ntModeNote").hidden = p.mode !== "monitor";
  qsa("#ntFieldCard [aria-invalid]").forEach(function(el){ el.removeAttribute("aria-invalid"); });
  $("ntOutCard").hidden = false; $("ntFieldCard").hidden = false;
  if(!nt.outDirty || force){ $("ntOut").value = composeNotice(ntReadFields()); nt.outDirty = false; ntShowWarn(""); }
  else ntShowWarn("原文改了，但你手改过公告，没有覆盖。需要的话点「用这些字段重写公告」。");
  ntRefreshHints();
  return true;
}
function ntOnField(id){
  if(NT_FLAG_OF[id]) ntSetFlag(NT_FLAG_OF[id], false);
  if(id === "ntStuTime") nt.exact = true;
  if((id === "ntStuDate" || id === "ntStuTime") && !nt.colTouched){
    $("ntColDate").value = $("ntStuDate").value; $("ntColTime").value = $("ntStuTime").value;
  }
  if(id === "ntColDate" || id === "ntColTime"){ nt.colTouched = true; ntSetFlag("collect", false); }
  if(id === "ntMode") $("ntModeNote").hidden = $("ntMode").value !== "monitor";
  if(!nt.outDirty){ $("ntOut").value = composeNotice(ntReadFields()); ntShowWarn(""); }
  else ntShowWarn("你手改过公告，字段改动没自动写进去。需要的话点「用这些字段重写公告」。");
  ntRefreshHints();
}
function ntRewrite(){
  if(!nt.parsed && !ntGenerate(true)){ toast("先粘贴通知原文"); return; }
  if(nt.outDirty && !window.confirm("公告文字你手改过，按字段重写会覆盖这些修改。继续？")) return;
  $("ntOut").value = composeNotice(ntReadFields()); nt.outDirty = false; ntShowWarn("");
  toast("已按字段重写公告");
}
function ntLogUpsert(){
  var f = ntReadFields(), out = $("ntOut").value.trim();
  if(!out) return;
  if(!nt.sid) nt.sid = uid();
  var prev = ntLogById(nt.sid);
  var entry = {id:nt.sid, at:new Date().toISOString(), title:f.what || f.raw.slice(0,18) || "通知",
    due:f.due, broadcast:out, raw:f.raw, what:f.what, where:f.where, mode:f.mode, stuDue:f.due ? localISO(f.due) : ""};
  if(prev && isObj(prev.collectChecked)) entry.collectChecked = prev.collectChecked;   // 收齐勾选跟着这条记录走
  state.noticeLog = (state.noticeLog || []).filter(function(x){ return x && x.id !== nt.sid; });
  state.noticeLog.unshift(entry);
  if(state.noticeLog.length > 30) state.noticeLog.length = 30;
  save(); renderNoticeLog();
}
function ntCopy(){
  var out = $("ntOut").value.trim();
  if(!out){ toast("先粘贴通知，生成群公告"); return; }
  ntLogUpsert();
  copyText(out, /【待补/.test(out) ? "已复制。注意公告里还有【待补】没填" : "已复制，去班群粘贴");
}
/* 发群提醒：原文一般不写「几点前发群」，所以设在 1 小时后（不晚于同学截止），绝不默认明天 20:00 */
function ntPostDue(f){
  var t = Date.now() + 60*60000;
  t = Math.ceil(t / (5*60000)) * 5*60000;
  if(f && f.due){ var sd = new Date(localISO(f.due)).getTime(); if(isFinite(sd) && sd > Date.now() && sd < t) t = sd; }
  var d = new Date(t);
  return fmt(d) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
}
function ntAddTodos(){
  if(!nt.parsed && !ntGenerate(true)){ toast("先粘贴通知原文"); $("ntRaw").focus(); return; }
  var f = ntReadFields(), out = $("ntOut").value.trim() || composeNotice(f);
  var wantPost = $("ntPostOn").checked, wantCol = $("ntColOn").checked;
  if(!wantPost && !wantCol){ toast("两个提醒都关了，没东西可加"); return; }
  if(wantCol && !f.collect){
    toast("先填「我要收齐的时间」，或关掉「提醒我收齐」");
    $("ntColDate").setAttribute("aria-invalid","true"); $("ntColDate").focus(); return;
  }
  if(nt.added && !window.confirm("这条通知已经加过待办了，再加一次？")) return;
  var name = f.what || (f.raw.slice(0,16) + (f.raw.length > 16 ? "…" : "")) || "班长通知";
  var base = {type:"notice", audience:f.who || "全班", note:f.raw, broadcast:out, what:f.what, noticeId:nt.sid,
    where:f.where, mode:f.mode, stuDue:f.due ? localISO(f.due) : "",
    done:false, createdAt:new Date().toISOString()};
  var made = [];
  if(wantPost){
    var pd = ntPostDue(f);
    state.todos.push(fill({id:uid(), role:"post", title:"发群：" + name, due:localISO(pd), leadMin:0, alertsMin:[0]}, base));
    made.push("发群 " + dtShort(new Date(localISO(pd)).getTime()));
  }
  var colTodo = null;
  if(wantCol){
    colTodo = fill({id:uid(), role:"collect", title:"收齐：" + name, due:localISO(f.collect), leadMin:1440, collectChecked:{}}, base);
    state.todos.push(colTodo);
    made.push("收齐 " + dtShort(new Date(localISO(f.collect)).getTime()));
  }
  nt.added = true;
  ntLogUpsert(); save(); renderTodos(); renderSoon(); renderReminders();
  var guess = wantCol && !$("chk-collect").hidden;
  if(colTodo){
    toast("已加入待办：" + made.join("、") + (guess ? "。收齐时间是推测的，请先核对时间。" : "。") + "现在打开核对页，打勾即可看到已交、未交人数");
    colOpen("todo", colTodo.id);
  } else {
    toast("已加入待办：" + made.join("、"));
  }
}
function ntClear(){
  $("ntRaw").value = ""; nt.lastRaw = ""; nt.outDirty = false; nt.parsed = null;
  $("ntOut").value = ""; ntShowWarn(""); ntGenerate(false); $("ntRaw").focus();
}
function ntPaste(){
  if(!navigator.clipboard || !navigator.clipboard.readText){ toast("这个浏览器不让读剪贴板，长按输入框粘贴"); $("ntRaw").focus(); return; }
  navigator.clipboard.readText().then(function(s){
    if(!s || !s.trim()){ toast("剪贴板是空的"); return; }
    $("ntRaw").value = s.trim(); nt.outDirty = false; ntGenerate(true); ntScrollOut(); toast("已粘贴并生成，看一眼标「请核对」的项");
  }, function(){ toast("没拿到剪贴板，长按输入框粘贴"); $("ntRaw").focus(); });
}
function ntScrollOut(){ var c = $("ntOutCard"); if(c && !c.hidden && window.innerWidth < 1024) try { c.scrollIntoView({behavior:"smooth", block:"start"}); } catch(_){ c.scrollIntoView(); } }
function ntLogById(id){ var L = state.noticeLog || []; for(var i=0;i<L.length;i++) if(L[i] && L[i].id === id) return L[i]; return null; }
function ntLoad(id){
  var e = ntLogById(id); if(!e) return;
  $("ntRaw").value = e.raw || ""; nt.outDirty = false; nt.lastRaw = "";
  ntGenerate(true); nt.sid = e.id; nt.added = false;
  if(e.broadcast){ $("ntOut").value = e.broadcast; nt.outDirty = e.broadcast !== composeNotice(ntReadFields()); }
  window.scrollTo(0,0); var mn = $("main"); if(mn && mn.scrollTop) mn.scrollTop = 0; toast("已载入，可以接着改");
}
function renderNoticeLog(){
  var box = $("ntLog"); if(!box) return;
  var L = (state.noticeLog || []).filter(function(x){ return x && x.broadcast; });
  if(!L.length){ box.innerHTML = '<li class="empty">还没有转发记录。复制公告或加入待办后会出现在这里。</li>'; return; }
  box.innerHTML = L.map(function(e){
    var at = new Date(e.at).getTime(), ct = ntCollectTodoOf(e.id);
    var colBtn = ct ? '<button type="button" class="btn btn-sm btn-col" data-act="col-open" data-kind="todo" data-id="'+esc(ct.id)+'">核对 · '+esc(colProgressText(ct))+'</button>'
      : '<button type="button" class="btn btn-sm btn-col" data-act="col-open" data-kind="log" data-id="'+esc(e.id)+'">核对'+(isObj(e.collectChecked) && Object.keys(e.collectChecked).length ? ' · '+esc(colProgressText(e)) : '')+'</button>';
    return '<li class="nt-log-item"><div class="nt-log-main"><b>'+esc(e.title)+'</b>'+
      '<small>'+(e.due ? '截止 '+esc(dateCN(e.due))+' '+esc(String(e.due).slice(11,16)) : '截止未填')+(isFinite(at) ? ' · 转发于 '+dtShort(at) : '')+'</small></div>'+
      '<div class="nt-log-act">'+colBtn+'<button type="button" class="btn btn-sm" data-act="nt-log-copy" data-id="'+esc(e.id)+'">复制公告</button>'+
      '<button type="button" class="btn btn-sm" data-act="nt-log-load" data-id="'+esc(e.id)+'">载入再改</button></div></li>';
  }).join("");
}
/* 今日页入口：有没收齐 / 没发群的通知就显示最近一条（收齐的带「已交 x/y」），否则一个「转发通知」按钮 */
function ntCollectTodoOf(noticeId){
  if(!noticeId) return null;
  var c = state.todos.filter(function(t){ return isCollectTodo(t) && t.noticeId === noticeId; });
  c.sort(function(a,b){ return (a.done - b.done) || (new Date(a.due) - new Date(b.due)); });
  return c[0] || null;
}
function ntEntryRow(t, extra){
  var over = new Date(t.due).getTime() < Date.now();
  var when = (over ? '<em class="over">已过期</em> · ' : '截止 ') + esc(dateCN(t.due)) + ' ' + esc(timeCN(t.due));
  if(isCollectTodo(t)){
    var s = colViewStats(t);
    var prog = s ? colNumsHtml(s, "sm") : '<em class="nt-prog none">还没有名单</em>';
    return '<button type="button" class="nt-entry-btn has col-entry" data-act="col-open" data-kind="todo" data-id="' + esc(t.id) + '"><b>' + esc(t.title) + '</b>' +
      prog + '<span>' + when + extra + ' · 去打勾核对</span><i aria-hidden="true">›</i></button>';
  }
  return '<a class="nt-entry-btn has" href="#/todos/list"><b>' + esc(t.title) + '</b><span>' + when + extra + '</span><i aria-hidden="true">›</i></a>';
}
function renderNoticeEntry(){
  var box = $("ntEntry"); if(!box) return;
  var open = state.todos.filter(function(t){ return t.type === "notice" && !t.done && isFinite(new Date(t.due).getTime()); })
    .sort(function(a,b){ return new Date(a.due) - new Date(b.due); });
  if(!open.length){
    box.innerHTML = '<button type="button" class="nt-entry-btn" data-act="nt-open"><b>转发通知</b><span>粘贴辅导员的消息，生成群公告</span><i aria-hidden="true">›</i></button>';
    return;
  }
  var first = open[0], col1 = null;
  for(var i=0;i<open.length;i++){ if(isCollectTodo(open[i])){ col1 = open[i]; break; } }
  var rows = [first];
  if(col1 && col1 !== first) rows.push(col1);
  var more = open.length - rows.length;
  box.innerHTML = '<div class="nt-entry-rows">' + rows.map(function(t, k){
    return ntEntryRow(t, (k === rows.length - 1 && more > 0) ? ' · 还有 ' + more + ' 条' : '');
  }).join("") + '</div>' +
    '<button type="button" class="btn btn-sm nt-entry-new" data-act="nt-open">+ 转发通知</button>';
}

/* ================= 收齐统计：界面（v3.2，名单只存本机） ================= */
var col = {kind:"", id:"", filter:"all", gender:"", lastMsg:""};
function isCollectTodo(t){ return !!t && (t.role === "collect" || /^收齐[：:]/.test(String(t.title || ""))); }
function colTarget(kind, id){
  if(kind === "log") return ntLogById(id);
  var t = todoById(id); return t;
}
function colChecked(obj){ if(!obj) return {}; if(!isObj(obj.collectChecked)) obj.collectChecked = {}; return obj.collectChecked; }
function colCtx(obj, kind){
  if(!obj) return {};
  var due = obj.stuDue || obj.due || "";
  var what = obj.what || String(obj.title || "").replace(/^(?:收齐|发群)[：:]\s*/, "");
  var who = obj.who || obj.audience || "";
  return {what:what, due:due ? String(due).slice(0,16) : "", where:obj.where || "", mode:obj.mode || (kind === "todo" && obj.type === "notice" ? "monitor" : ""), who:who};
}
function colDueText(ctx){ return ctx.due && /T\d\d:\d\d/.test(ctx.due) ? ntDueText(ctx.due, true, "") : ""; }
function colProgressText(obj){
  var r = state.classRoster || [];
  if(!r.length) return "还没导入名单";
  var s = colStats(colChecked(obj), r);
  return s.left ? "已交 " + s.done + "/" + s.total : "已收齐 " + s.total + "/" + s.total;
}
function colOpen(kind, id){
  var obj = colTarget(kind, id);
  if(!obj){ toast("这条记录找不到了"); return; }
  col.kind = kind; col.id = id; col.filter = "all"; col.lastMsg = "";
  col.gender = audienceGender(colCtx(obj, kind).who);
  if($("colChat")) $("colChat").value = "";
  renderColSheet(); openSheet("colSheet");
}
function renderColSheet(){
  var box = $("colBody"); if(!box || !col.id) return;
  var obj = colTarget(col.kind, col.id);
  if(!obj){ closeSheet("colSheet"); return; }
  var ctx = colCtx(obj, col.kind), dueTxt = colDueText(ctx);
  $("colTitle").textContent = "核对收齐";
  $("colSub").textContent = (ctx.what || obj.title || "通知") + (dueTxt ? " · 同学截止 " + dueTxt : "");
  var allRoster = state.classRoster || [], ck = colChecked(obj);
  if(!allRoster.length){
    $("colMain").hidden = true; $("colEmpty").hidden = false; $("colClearBtn").hidden = true;
    return;
  }
  $("colMain").hidden = false; $("colEmpty").hidden = true; $("colClearBtn").hidden = false;
  var gBox = $("colGender");
  if(gBox) gBox.hidden = !rosterHasGender(allRoster);
  setPressed(qsa("#colGender button"), function(b){ return (b.getAttribute("data-v") || "") === (col.gender || ""); });
  var roster = rosterByGender(allRoster, col.gender);
  var s = colStats(ck, roster);
  var scopeNote = col.gender ? (col.gender + "生范围") : "";
  $("colStat").innerHTML = colNumsHtml(s, "lg") +
    (scopeNote ? '<small class="col-scope">' + scopeNote + '</small>' : "") +
    (s.left ? "" : '<em class="ok">全部收齐</em>');
  var bar = $("colBar"); bar.style.width = colBarPct(s) + "%";
  setPressed(qsa("#colFilter button"), function(b){ return b.getAttribute("data-v") === col.filter; });
  var list = roster.filter(function(n){ return col.filter === "all" || (col.filter === "done" ? !!ck[n] : !ck[n]); });
  $("colList").innerHTML = list.length ? list.map(function(n){
    var on = !!ck[n], meta = rosterInfoLine(n);
    return '<li><button type="button" class="col-name' + (on ? ' on' : '') + '" data-act="col-tick" data-name="' + esc(n) + '" aria-pressed="' + on + '">' +
      '<i aria-hidden="true">' + TICK_SVG + '</i><span class="col-txt"><b>' + esc(n) + '</b>' +
      (meta ? '<small>' + esc(meta) + '</small>' : '') + '</span></button></li>';
  }).join("") : '<li class="empty">' + (col.filter === "left" ? "没有未交的人了。" : "还没人勾上。") + '</li>';
  var orph = colOrphans(ck, roster);
  var on = $("colOrphan");
  if(orph.length){
    on.hidden = false;
    $("colOrphanTxt").textContent = "有 " + orph.length + " 条已交记录的名字不在当前名单里（" + orph.slice(0,6).join("、") + (orph.length > 6 ? "…" : "") + "），已保留没删；名单里加回这些名字就会恢复。";
  } else on.hidden = true;
  $("colMsg").textContent = col.lastMsg; $("colMsg").hidden = !col.lastMsg;
}
function colToggle(name){
  var obj = colTarget(col.kind, col.id); if(!obj) return;
  var ck = colChecked(obj);
  if(ck[name]) delete ck[name]; else ck[name] = true;
  save(); renderColSheet(); colRefreshOutside();
  if(navigator.vibrate) try { navigator.vibrate(6); } catch(_){}
}
function colRefreshOutside(){ renderTodos(); renderSoon(); renderNoticeLog(); }
function colCopyLeft(){
  var obj = colTarget(col.kind, col.id); if(!obj) return;
  var roster = rosterByGender(state.classRoster || [], col.gender), ck = colChecked(obj);
  if(!(state.classRoster || []).length){ toast("先导入名单"); return; }
  var left = roster.filter(function(n){ return !ck[n]; });
  if(!left.length){ toast("全员已交，没有要催的"); return; }
  var ctx = colCtx(obj, col.kind);
  copyText(colUnpaidText(left, ctx, colDueText(ctx)), "已复制未交名单（" + left.length + " 人），去群里粘贴");
}
function colFromChat(){
  var obj = colTarget(col.kind, col.id); if(!obj) return;
  var txt = $("colChat").value;
  if(!txt.trim()){ toast("先把群里的回复粘贴进来"); $("colChat").focus(); return; }
  var ck = colChecked(obj), r = chatMatch(txt, state.classRoster || [], ck);
  r.hit.forEach(function(n){ ck[n] = true; });   // 只加不减：没匹配到的人保持原样
  var msg = [];
  msg.push(r.hit.length ? "勾上 " + r.hit.length + " 人：" + r.hit.join("、") : "没有新勾上的人");
  if(r.already.length) msg.push("本来就勾着 " + r.already.length + " 人");
  if(r.neg.length) msg.push("像是「还没交」的没勾：" + r.neg.join("、"));
  if(r.unknownLines) msg.push(r.unknownLines + " 行没认出名单里的名字，需要的话手点");
  if(r.skipped.length) msg.push("单字名不自动匹配：" + r.skipped.join("、"));
  col.lastMsg = msg.join("。") + "。";
  save(); renderColSheet(); colRefreshOutside();
  toast(r.hit.length ? "从聊天记录勾上 " + r.hit.length + " 人" : "没匹配到新的人，可以手点");
}
function colClearOrphans(){
  var obj = colTarget(col.kind, col.id); if(!obj) return;
  var ck = colChecked(obj), orph = colOrphans(ck, state.classRoster || []);
  if(!orph.length) return;
  if(!window.confirm("删掉这 " + orph.length + " 条不在名单里的已交记录？")) return;
  orph.forEach(function(n){ delete ck[n]; });
  save(); renderColSheet(); toast("已清掉");
}
function colClearAll(){
  var obj = colTarget(col.kind, col.id); if(!obj) return;
  if(!window.confirm("把这条通知的勾选全部清空？（其他通知不受影响）")) return;
  obj.collectChecked = {}; save(); renderColSheet(); colRefreshOutside(); toast("这条通知的勾选已清空");
}
/* 所有带已交记录的对象（待办 + 转发记录），改名时一起迁移 */
function colAllTargets(){
  var out = [];
  (state.todos || []).forEach(function(t){ if(t && isObj(t.collectChecked)) out.push(t); });
  (state.noticeLog || []).forEach(function(e){ if(e && isObj(e.collectChecked)) out.push(e); });
  return out;
}

/* ---------- 本班名单 ---------- */
function rosterSet(list){ state.classRoster = list; save(); renderRosterSummary(); renderRosterSheet(); renderColSheet(); colRefreshOutside(); }
function renderRosterSummary(){
  if(!appReady) return;
  var n = (state.classRoster || []).length;
  var t = n ? "已导入 " + n + " 人" : "还没导入";
  if($("rosterState")) $("rosterState").textContent = "本班名单：" + t + " · 改动默认只存在这台设备";
  if($("ntRosterState")) $("ntRosterState").textContent = n ? "本班名单 " + n + " 人，收齐待办里点「收齐表」逐人勾" : "还没导入本班名单，导入后收齐待办能逐人勾、复制未交";
}
function renderRosterAll(){
  if(!appReady) return;
  renderRosterSummary();
  var sheet = $("rosterSheet");
  if(sheet && !sheet.hidden) renderRosterSheet();
  var col = $("colSheet");
  if(col && !col.hidden) renderColSheet();
}
function renderRosterSheet(){
  var box = $("rosterList"); if(!box) return;
  var r = state.classRoster || [];
  $("rosterCount").textContent = r.length ? "共 " + r.length + " 人。改名会带着已交记录走；删掉的人，已交记录仍保留在数据里。" : "还没有名单。从班级群或教务系统复制名单粘贴到上面。";
  box.innerHTML = r.map(function(n, i){
    var meta = rosterInfoLine(n), g = rosterInfo(n).gender;
    var hint = [g, meta].filter(Boolean).join(" · ");
    return '<li><span class="ro-i">' + (i+1) + '</span><div class="ro-main"><input class="ro-name" data-idx="' + i + '" value="' + esc(n) + '" aria-label="第 ' + (i+1) + ' 人姓名" autocomplete="off">' +
      (hint ? '<small class="ro-meta">' + esc(hint) + '</small>' : '') + '</div>' +
      '<button type="button" class="btn btn-icon btn-sm ro-del" data-act="ro-del" data-idx="' + i + '" aria-label="删除 ' + esc(n) + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></li>';
  }).join("");
  $("rosterClear").hidden = !r.length;
}
function rosterOpen(){ $("roPaste").value = ""; renderRosterSheet(); openSheet("rosterSheet", $("roPaste")); }
function rosterImport(srcId, replace){
  var el = $(srcId), add = rosterParse(el.value);
  if(!add.length){ toast("没认出姓名：一行一个，或用逗号、顿号、空格隔开"); el.focus(); return; }
  var cur = state.classRoster || [];
  if(replace && cur.length && !window.confirm("用这 " + add.length + " 人替换现在的 " + cur.length + " 人？已交记录会保留，名字对得上的继续显示。")) return;
  var next = replace ? add : rosterMerge(cur, add), gained = next.length - (replace ? 0 : cur.length);
  el.value = ""; rosterSet(next);
  toast(replace ? "名单已替换为 " + next.length + " 人" : (gained ? "导入 " + gained + " 人，现在共 " + next.length + " 人" + (gained < add.length ? "（重复的已去掉）" : "") : "这些人都已经在名单里了"));
}
function rosterRename(idx, val){
  var r = (state.classRoster || []).slice(), old = r[idx];
  if(old === undefined) return;
  var nv = String(val || "").replace(/[\s\u3000]+/g, "").replace(/^[@＠]+/, "");
  if(!nv){ toast("名字不能空；要删人点右边的 ×"); renderRosterSheet(); return; }
  if(nv.length > 20){ toast("名字太长了（最多 20 字）"); renderRosterSheet(); return; }
  if(nv === old){ renderRosterSheet(); return; }
  var dup = r.indexOf(nv) >= 0;
  colAllTargets().forEach(function(o){ var ck = o.collectChecked; if(ck[old]){ ck[nv] = true; delete ck[old]; } });
  if(state.classRosterInfo && state.classRosterInfo[old]){
    if(!state.classRosterInfo[nv]) state.classRosterInfo[nv] = state.classRosterInfo[old];
    delete state.classRosterInfo[old];
  }
  if(dup) r.splice(idx, 1); else r[idx] = nv;
  rosterSet(r);
  toast(dup ? "「" + nv + "」已在名单里，已合并（勾选一并带过去）" : "已改为「" + nv + "」，已交记录跟着改了");
}
function rosterDel(idx){
  var r = (state.classRoster || []).slice(), n = r[idx]; if(n === undefined) return;
  if(!window.confirm("从名单删掉「" + n + "」？（已交记录保留在数据里，不显示）")) return;
  r.splice(idx, 1); rosterSet(r); toast("已删掉「" + n + "」");
}
function rosterAddOne(){
  var el = $("roOne"), add = rosterParse(el.value);
  if(!add.length){ el.focus(); return; }
  var before = (state.classRoster || []).length, next = rosterMerge(state.classRoster, add);
  el.value = ""; rosterSet(next);
  toast(next.length > before ? "已添加" : "已经在名单里了");
  try { el.focus(); } catch(_){}
}

/* ================= LS 风险矩阵（同 v2.2） ================= */
var RISK_MATRIX = [
  ["blue","blue","yellow","yellow"],
  ["blue","yellow","orange","orange"],
  ["yellow","orange","orange","red"],
  ["yellow","orange","red","red"]
];
var RISK_META = {
  red:{label:"重大风险",cls:"risk-red",ctrl:"立即处理：现在就发群公告，别等日历；双提醒已开，仍建议自己再盯一次"},
  orange:{label:"较大风险",cls:"risk-orange",ctrl:"提前 1 天首发 + 截止前 2 小时二次催，21:00 复盘时确认"},
  yellow:{label:"一般风险",cls:"risk-yellow",ctrl:"常规提前提醒即可，别占用过多注意力"},
  blue:{label:"低风险",cls:"risk-blue",ctrl:"跟踪即可，按正常节奏处理"}
};
function likelihood(t, now){
  if(t.done) return 1;
  var due = new Date(t.due).getTime();
  if(!isFinite(due)) return 2;
  var h = (due - now) / 3600000;
  if(h < 0 || h <= 2) return 4;
  if(h <= 24) return 3;
  if(h <= 72) return 2;
  return 1;
}
function severity(t){
  var ty = typeById(t.type), base = {notice:3,ddl:3,meet:2,pay:3,skin:1};
  var s = base[ty.id] || 2;
  var blob = [t.audience,t.note,t.title].join(" ");
  if(/全班|全体|学院|辅导员|年级|每位/.test(blob)) s += 1;
  if(/逾期不候|过期不候|不可补交|不得补交|无补交|务必|必须/.test(blob)) s += 1;
  return Math.max(1, Math.min(4, s));
}
function riskOf(t, now){
  var L = likelihood(t, now || Date.now()), Sv = severity(t);
  var level = RISK_MATRIX[L-1][Sv-1];
  return {L:L, S:Sv, R:L*Sv, level:level, meta:RISK_META[level]};
}
function predictConsequence(t, r){
  var ty = typeById(t.type);
  var base = {
    notice:"漏发或迟发，同学会错过窗口，学院 / 辅导员那边材料收不齐，多半要你补交并解释；@全体成员次数有限，补发不一定来得及。",
    ddl:"错过提交时间通常没有补交窗口，直接扣分或计 0，还会影响平时成绩。",
    meet:"迟到或缺席会留缺勤记录，集合类事项别人不会等你。",
    pay:"逾期会影响班级统一办理，可能要自己跑一趟补缴，钱数对不上还得重新核对。",
    skin:"漏一次没关系；长期不连贯才会拖慢 8 周见效，别因为补做而加量。"
  }[ty.id] || "漏做会影响后续安排。";
  var tag = r.level === "red" ? "预测后果（高）：" : (r.level === "blue" ? "预测后果（低）：" : "预测后果：");
  return tag + base;
}
var RISK_ORDER = {red:4,orange:3,yellow:2,blue:1};

/* ================= 待办 ================= */
function typeById(id){
  for(var i=0;i<TODO_TYPES.length;i++) if(TODO_TYPES[i].id === id) return TODO_TYPES[i];
  if(LEGACY_TODO_TYPES[id]) return LEGACY_TODO_TYPES[id];
  return TODO_TYPES[1];
}
function leadText(m){
  if(m >= 1440) return (m/1440) + " 天";
  if(m >= 60) return (m/60) + " 小时";
  return m + " 分钟";
}
function alertPoints(t){
  var ty = typeById(t.type), due = new Date(t.due).getTime(), pts = [];
  if(!isFinite(due)) return pts;
  if(Array.isArray(t.alertsMin)){   // v3.1「发群」待办：到点就提醒
    for(var i=0;i<t.alertsMin.length;i++){ var m = +t.alertsMin[i] || 0;
      pts.push({label: m ? "提前 " + leadText(m) : "到点去发群", at:due - m*60000}); }
    return pts;
  }
  pts.push({label:"提前 " + leadText(ty.lead) + "首发", at:due - ty.lead*60000});
  if(ty.extra) pts.push({label:"截止前 " + leadText(ty.extra) + "二次催", at:due - ty.extra*60000});
  return pts;
}
function noticeText(t, second){
  var d = dateCN(t.due), tm = timeCN(t.due);
  if(t.type === "notice"){
    if(!second && t.broadcast) return t.broadcast;
    return second
      ? "【提醒】" + (t.what || t.title) + " 将于 " + d + " " + tm + " 截止，还没交的同学请抓紧，谢谢～"
      : "【班委通知】" + t.title + "。请于 " + d + " " + tm + " 前完成，谢谢配合。——班长 白鑫宇";
  }
  return "【待办】" + t.title + "，截止 " + d + " " + tm + (t.audience ? "（" + t.audience + "）" : "") + "。";
}
function copyText(s, okMsg){
  okMsg = okMsg || "已复制，去群里粘贴";
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(s).then(function(){ toast(okMsg); },function(){ fallbackCopy(s, okMsg); });
  } else fallbackCopy(s, okMsg);
}
function fallbackCopy(s, okMsg){
  var ta = document.createElement("textarea");
  ta.value = s; ta.setAttribute("readonly",""); ta.style.position = "fixed"; ta.style.top = "0"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  try { ta.setSelectionRange(0, s.length); } catch(e){}
  try { document.execCommand("copy"); toast(okMsg); } catch(e){ toast("复制失败，长按文本手动复制"); }
  document.body.removeChild(ta);
}
function filteredTodos(){
  var now = new Date(), t0 = new Date(now.getFullYear(),now.getMonth(),now.getDate());
  var t1 = addDays(t0,1), t2 = addDays(t0,2), t7 = addDays(t0,7);
  var kw = String(todoQuery.text || "").trim().toLowerCase();
  var out = state.todos.filter(function(t){
    var due = new Date(t.due).getTime();
    if(todoQuery.scope === "today" && !(due >= +t0 && due < +t1)) return false;
    if(todoQuery.scope === "tomorrow" && !(due >= +t1 && due < +t2)) return false;
    if(todoQuery.scope === "week" && !(due >= +t0 && due < +t7)) return false;
    if(todoQuery.scope === "open" && t.done) return false;
    if(todoQuery.scope === "done" && !t.done) return false;
    if(kw && ([t.title,t.audience,t.note].join(" ").toLowerCase().indexOf(kw) < 0)) return false;
    return true;
  });
  out.sort(function(a,b){
    if(todoQuery.riskSort){
      var ra = riskOf(a, +now), rb = riskOf(b, +now);
      if(RISK_ORDER[rb.level] !== RISK_ORDER[ra.level]) return RISK_ORDER[rb.level] - RISK_ORDER[ra.level];
      if(rb.R !== ra.R) return rb.R - ra.R;
    }
    return new Date(a.due) - new Date(b.due);
  });
  return out;
}
function renderTodos(){
  if(!appReady) return;
  var all = state.todos, list = filteredTodos(), now = Date.now();
  var open = 0, red = 0, orange = 0;
  for(var q=0;q<all.length;q++){
    var rk0 = riskOf(all[q], now);
    if(!all[q].done) open++;
    if(rk0.level === "red" && !all[q].done) red++;
    if(rk0.level === "orange" && !all[q].done) orange++;
  }
  $("tqStat").textContent = all.length
    ? ("未完成 " + open + " 条" + (red ? " · 红 " + red : "") + (orange ? " · 橙 " + orange : "") + " · 共 " + all.length + " 条 · 当前显示 " + list.length + " 条")
    : "辅导员的通知在「转发通知」里一键变成群公告，再加「发群」「收齐」两条提醒。";
  setPressed(qsa("#todoQuery [data-tq]"), function(b){
    var k = b.getAttribute("data-tq"); return k === "risk" ? todoQuery.riskSort : k === todoQuery.scope;
  });
  if(!list.length){
    $("todoList").innerHTML = '<li class="empty">' +
      (all.length ? '这个筛选下没有待办，点「全部」看回来。' : '还没有待办。在「转发通知」粘贴辅导员的消息，可一键加「发群」「收齐」提醒；或者用表单加一条。') + '</li>';
    return;
  }
  var html = "";
  for(var i=0;i<list.length;i++){
    var t = list[i], ty = typeById(t.type), due = new Date(t.due).getTime();
    var over = isFinite(due) && due < now && !t.done;
    var rk = riskOf(t, now);
    var chips = alertPoints(t).map(function(p){
      return '<span class="chip sm'+(p.at < now?' past':'')+'">'+esc(p.label)+' · '+dtShort(p.at)+'</span>';
    }).join("");
    html += '<li class="card todo'+(t.done?' done':'')+'">'+
      '<button type="button" class="tick'+(t.done?' on':'')+'" data-act="td-toggle" data-id="'+esc(t.id)+'" aria-pressed="'+(!!t.done)+'" aria-label="'+(t.done?'标为未完成：':'标为完成：')+esc(t.title)+'">'+TICK_SVG+'</button>'+
      '<div class="todo-main">'+
        '<div class="todo-top"><h3 class="todo-t">'+esc(t.title)+'</h3><span class="risk '+rk.meta.cls+'">'+rk.meta.label+' · R='+rk.R+'</span></div>'+
        '<p class="todo-meta">'+esc(ty.label)+' · 截止 <b>'+esc(dateCN(t.due))+' '+esc(timeCN(t.due))+'</b>'+
          (t.audience?' · '+esc(t.audience):'')+(over?' · <span class="over">已过期</span>':'')+'</p>'+
        (chips ? '<div class="chips">'+chips+'</div>' : '')+
        '<details class="mini-details"><summary>管控措施与预测后果 · L='+rk.L+' × S='+rk.S+'</summary>'+
          '<p><b>管控措施：</b>'+esc(rk.meta.ctrl)+'</p><p>'+esc(predictConsequence(t,rk))+'</p></details>'+
        (isCollectTodo(t)?'<button type="button" class="col-mini" data-act="col-open" data-kind="todo" data-id="'+esc(t.id)+'">'+
            colNumsHtml(colViewStats(t))+'<span class="col-hint">点这里打勾核对，已交未交不用自己数</span></button>':'')+
        '<div class="todo-act">'+
          (canStartCollect(t)?'<button type="button" class="btn btn-sm btn-col" data-act="col-start" data-id="'+esc(t.id)+'">开始核对已交</button>':'')+
          '<button type="button" class="btn btn-sm" data-act="td-copy" data-id="'+esc(t.id)+'">复制群公告</button>'+
          (t.type==="notice"?'<button type="button" class="btn btn-sm" data-act="td-copy2" data-id="'+esc(t.id)+'">复制催办</button>':'')+
          '<button type="button" class="btn btn-sm btn-danger-ghost" data-act="td-del" data-id="'+esc(t.id)+'">删除</button>'+
        '</div>'+
      '</div></li>';
  }
  $("todoList").innerHTML = html;
}
function todoById(id){ for(var i=0;i<state.todos.length;i++) if(state.todos[i].id === id) return state.todos[i]; return null; }
function fillTypeSelect(){
  $("tdType").innerHTML = TODO_TYPES.map(function(t){ return '<option value="'+t.id+'">'+t.label+'</option>'; }).join("");
  $("tdDate").value = fmt(addDays(new Date(), 1));
  updateLeadHint();
}
function updateLeadHint(){
  var ty = typeById($("tdType").value);
  $("tdLeadHint").textContent = "会提醒：提前 " + leadText(ty.lead) + (ty.extra ? "，截止前 " + leadText(ty.extra) + "再催一次" : "") + "。";
}
function addTodo(){
  var title = $("tdTitle").value.trim();
  if(!title){ toast("先写事项"); $("tdTitle").focus(); return; }
  var d = $("tdDate").value, tm = normTime($("tdTime").value);
  if(!d){ toast("选个截止日期"); return; }
  if(!tm){ toast("时间用 24 小时制，例如 20:00"); $("tdTime").focus(); return; }
  $("tdTime").value = tm;
  var ty = typeById($("tdType").value);
  var wantCol = $("tdCollect") && $("tdCollect").checked;
  var t = {id:uid(), title:title, type:ty.id, due:localISO(d + "T" + tm), leadMin:ty.lead,
    audience:$("tdAudience").value.trim(), note:"", done:false, createdAt:new Date().toISOString()};
  if(wantCol){ t.role = "collect"; t.collectChecked = {}; t.who = t.audience; t.what = title; }
  state.todos.push(t);
  $("tdTitle").value = "";
  if($("tdCollect")){ tdCollectTouched = false; suggestTdCollect(); }
  save(); renderTodos(); renderSoon(); renderReminders();
  if(wantCol){
    toast("待办已建，打开核对页：打勾即可看到已交、未交人数");
    colOpen("todo", t.id);
  } else {
    toast("已加待办；导出 .ics 才会进系统日历");
  }
}
var tdCollectTouched = false;
function suggestTdCollect(){
  var el = $("tdCollect"); if(!el) return;
  if(tdCollectTouched) return;
  el.checked = shouldSuggestCollect(($("tdTitle") && $("tdTitle").value) || "", ($("tdType") && $("tdType").value) || "");
}
function colStart(id){
  var t = todoById(id); if(!t) return;
  t.role = "collect";
  if(!isObj(t.collectChecked)) t.collectChecked = {};
  if(!t.what) t.what = String(t.title || "").replace(/^(?:收齐|发群)[：:]\s*/, "");
  if(!t.who && t.audience) t.who = t.audience;
  save(); renderTodos(); renderSoon();
  colOpen("todo", t.id);
  toast("已打开核对页，打勾即可统计已交、未交");
}

/* ================= .ics 导出（同 v2.2） ================= */
var ICS_ENCODER = (typeof TextEncoder !== "undefined") ? new TextEncoder() : null;
function byteLen(ch){
  if(ICS_ENCODER) return ICS_ENCODER.encode(ch).length;
  return unescape(encodeURIComponent(ch)).length;
}
function foldLine(line){
  var out = "", len = 0, limit = 75;
  for(var i=0;i<line.length;i++){
    var ch = line.charAt(i), b = byteLen(ch);
    if(len + b > limit){ out += "\r\n "; len = 1; }
    out += ch; len += b;
  }
  return out;
}
function escICS(s){
  return String(s == null ? "" : s).replace(/\\/g,"\\\\").replace(/;/g,"\\;").replace(/,/g,"\\,").replace(/\r?\n/g,"\\n");
}
function icsStamp(){ return new Date().toISOString().replace(/[-:]/g,"").split(".")[0] + "Z"; }
function icsFromISO(s){ return String(s).slice(0,10).replace(/-/g,"") + "T" + String(s).slice(11,16).replace(/:/g,"") + "00"; }
function icsEndFromISO(s,mins){
  var date = String(s).slice(0,10), h = +String(s).slice(11,13), m = +String(s).slice(14,16);
  var total = h*60 + m + mins, off = Math.floor(total/1440), rest = total % 1440;
  var d = parse(date); d.setDate(d.getDate()+off);
  return fmt(d).replace(/-/g,"") + "T" + pad(Math.floor(rest/60)) + pad(rest%60) + "00";
}
var ICS_HEAD = ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//BaiSir Assistant//ZH","CALSCALE:GREGORIAN","METHOD:PUBLISH",
  "BEGIN:VTIMEZONE","TZID:Asia/Shanghai","BEGIN:STANDARD","DTSTART:19700101T000000","TZOFFSETFROM:+0800","TZOFFSETTO:+0800",
  "TZNAME:CST","END:STANDARD","END:VTIMEZONE"];
function appendReviewEvent(L){
  var d = addDays(new Date(), 1), ds = fmt(d).replace(/-/g,"");
  L.push("BEGIN:VEVENT");
  L.push("UID:daily-review-2100@baisir.local");
  L.push("DTSTAMP:" + icsStamp());
  L.push("DTSTART;TZID=Asia/Shanghai:" + ds + "T210000");
  L.push("DTEND;TZID=Asia/Shanghai:" + ds + "T211500");
  L.push("RRULE:FREQ=DAILY");
  L.push("SUMMARY:" + escICS("查明天待办 + 翻班级群"));
  L.push("DESCRIPTION:" + escICS("看明天待办与风险等级；翻一遍班级群有没有新通知，需要转发的用「转发通知」生成群公告。"));
  L.push("BEGIN:VALARM");
  L.push("ACTION:DISPLAY");
  L.push("DESCRIPTION:" + escICS("查明天待办 + 翻班级群"));
  L.push("TRIGGER:-PT5M");
  L.push("END:VALARM");
  L.push("END:VEVENT");
}
function finishICS(L){ L.push("END:VCALENDAR"); return L.map(foldLine).join("\r\n") + "\r\n"; }
function buildReviewICS(){ var L = ICS_HEAD.slice(); appendReviewEvent(L); return finishICS(L); }
function buildICS(){
  var L = ICS_HEAD.slice();
  for(var i=0;i<state.todos.length;i++){
    var t = state.todos[i];
    if(!t.due || !isFinite(new Date(t.due).getTime())) continue;
    var ty = typeById(t.type);
    var desc = noticeText(t,false) + (t.type === "notice" ? " / " + noticeText(t,true) : "");
    L.push("BEGIN:VEVENT");
    L.push("UID:" + t.id + "@baisir.local");
    L.push("DTSTAMP:" + icsStamp());
    L.push("DTSTART;TZID=Asia/Shanghai:" + icsFromISO(t.due));
    L.push("DTEND;TZID=Asia/Shanghai:" + icsEndFromISO(t.due,15));
    L.push("SUMMARY:" + escICS("[" + ty.label + "] " + t.title));
    L.push("DESCRIPTION:" + escICS(desc));
    var alarms = Array.isArray(t.alertsMin) ? t.alertsMin.map(function(m){ m = +m || 0; return m ? "-PT" + m + "M" : "PT0S"; }) : ty.alarms;
    for(var j=0;j<alarms.length;j++){
      L.push("BEGIN:VALARM");
      L.push("ACTION:DISPLAY");
      L.push("DESCRIPTION:" + escICS(j === 0 ? noticeText(t,false) : noticeText(t,true)));
      L.push("TRIGGER:" + alarms[j]);
      L.push("END:VALARM");
    }
    L.push("END:VEVENT");
  }
  if(state.settings.dailyReviewIcs !== false) appendReviewEvent(L);
  return finishICS(L);
}
function download(name, text, type){
  var blob = new Blob([text], {type:type});
  var url = URL.createObjectURL(blob);
  var a = document.createElement("a");
  a.href = url; a.download = name; a.style.display = "none";
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(function(){ URL.revokeObjectURL(url); }, 1500);
}
function exportICS(){
  if(!state.todos.length){ toast("先加一条待办再导日历"); return; }
  download("baisir.ics", buildICS(), "text/calendar;charset=utf-8");
  state.settings.lastIcsExport = new Date().toISOString(); save();
  toast("已导出 baisir.ics，去「文件」里用日历打开");
}
function exportReviewICS(){
  download("baisir-daily-review.ics", buildReviewICS(), "text/calendar;charset=utf-8");
  toast("已导出每日 21:00 重复提醒，去「文件」里用日历打开");
}
function renderReminders(){
  if(!appReady) return;
  $("dailyReviewIcs").checked = (state.settings.dailyReviewIcs !== false);
  $("icsPre").value = buildICS();
  $("notifState").textContent = (state.settings.notifEnabled && notifOK())
    ? "通知已开启 · 关掉网页就不会弹"
    : (("Notification" in window) ? "通知未开启 · 重要提醒请导 .ics" : "这个浏览器不支持网页通知（iPhone 需先添加到主屏幕）· 请用 .ics");
}

/* ================= 浏览器通知（同 v2.2） ================= */
function notifOK(){ return ("Notification" in window) && Notification.permission === "granted"; }
function requestNotif(){
  if(!("Notification" in window)){ toast("这个浏览器不支持通知，请用 .ics 导日历"); return; }
  function onPerm(p){
    if(p === "granted"){
      state.settings.notifEnabled = true; save(); startNotif();
      toast("已开启；关掉网页就不会弹，重要提醒请导日历");
    } else toast("没给权限，重要提醒请导 .ics 到日历");
    renderReminders();
  }
  var r;
  try { r = Notification.requestPermission(onPerm); } catch(e){ onPerm(Notification.permission); return; }
  if(r && typeof r.then === "function") r.then(onPerm).catch(function(){});
}
function startNotif(){
  if(notifTimer) clearInterval(notifTimer);
  if(!state.settings.notifEnabled || !notifOK()) return;
  notifTimer = setInterval(checkNotifs, 60000);
  checkNotifs();
}
function pushNotif(title, body){
  try { new Notification(title, {body:body, tag:title}); } catch(e){}
}
function checkNotifs(){
  if(!notifOK()) return;
  var now = Date.now();
  for(var i=0;i<state.todos.length;i++){
    var t = state.todos[i]; if(t.done) continue;
    var pts = alertPoints(t);
    for(var j=0;j<pts.length;j++){
      var key = t.id + "|" + pts[j].at;
      if(!fired[key] && now >= pts[j].at && now - pts[j].at < 3600000){
        fired[key] = 1;
        pushNotif("待办提醒 · " + t.title, pts[j].label + " · " + noticeText(t, j > 0));
      }
    }
  }
  var d = new Date();
  if(d.getHours() === 21 && d.getMinutes() < 2){
    var rk = "review|" + fmt(d);
    if(!fired[rk]){ fired[rk] = 1; pushNotif("21:00 每日复盘", "检查明天有没有待办，没有就补上；顺便翻一眼班级群。"); }
  }
}

/* ================= 倒计时 / 速记（纯本地小工具） ================= */
var CD_MAX = 20, NOTE_MAX = 40;
function cdParseAt(s){
  var t = String(s || "").trim();
  if(!t) return null;
  // datetime-local → Date in local tz
  var d = new Date(t.length === 16 ? t + ":00" : t);
  return isNaN(d.getTime()) ? null : d;
}
function cdRemainText(at){
  var d = cdParseAt(at); if(!d) return {cls:"", text:"—"};
  var ms = d.getTime() - Date.now();
  var abs = Math.abs(ms);
  var day = Math.floor(abs / 86400000), hour = Math.floor((abs % 86400000) / 3600000);
  var min = Math.floor((abs % 3600000) / 60000);
  var span;
  if(day >= 1) span = day + " 天" + (hour ? " " + hour + " 小时" : "");
  else if(hour >= 1) span = hour + " 小时" + (min ? " " + min + " 分" : "");
  else span = Math.max(1, min) + " 分";
  if(ms < 0) return {cls:"due-over", text:"已过 " + span + " · " + dtShort(d.getTime())};
  if(ms < 48*3600000) return {cls:"due-soon", text:"还剩 " + span + " · " + dtShort(d.getTime())};
  return {cls:"", text:"还剩 " + span + " · " + dtShort(d.getTime())};
}
function renderCountdowns(){
  var box = $("cdList"); if(!box) return;
  var list = (state.countdowns || []).slice().sort(function(a,b){
    var da = cdParseAt(a.at), db = cdParseAt(b.at);
    return (da ? da.getTime() : 0) - (db ? db.getTime() : 0);
  });
  if(!list.length){
    box.innerHTML = '<li class="empty" style="box-shadow:none;padding:4px 2px">还没有倒计时。考试、交材料、活动截止都可以加。</li>';
    return;
  }
  box.innerHTML = list.map(function(c){
    var r = cdRemainText(c.at);
    return '<li class="'+r.cls+'"><div class="tool-main"><b>'+esc(c.title)+'</b><small>'+esc(r.text)+'</small></div>'+
      '<button type="button" class="btn btn-icon btn-sm tool-del" data-act="cd-del" data-id="'+esc(c.id)+'" aria-label="删除 '+esc(c.title)+'">'+
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></li>';
  }).join("");
}
function cdAdd(title, when){
  title = String(title || "").trim();
  if(!title){ toast("写个名称"); return false; }
  if(!cdParseAt(when)){ toast("截止日期不对"); return false; }
  if(!Array.isArray(state.countdowns)) state.countdowns = [];
  state.countdowns.unshift({id:uid(), title:title.slice(0,40), at:when});
  if(state.countdowns.length > CD_MAX) state.countdowns.length = CD_MAX;
  save(); renderCountdowns(); return true;
}
function cdDel(id){
  state.countdowns = (state.countdowns || []).filter(function(c){ return c.id !== id; });
  save(); renderCountdowns(); toast("已删掉");
}
function renderNotes(){
  var box = $("noteList"); if(!box) return;
  var list = (state.notes || []).slice().sort(function(a,b){ return (b.at||0) - (a.at||0); });
  if(!list.length){
    box.innerHTML = '<li class="empty" style="box-shadow:none;padding:4px 2px">还没有速记。</li>';
    return;
  }
  box.innerHTML = list.map(function(n){
    return '<li><div class="tool-main"><b>'+esc(n.text)+'</b><small>'+esc(dtShort(n.at))+'</small></div>'+
      '<button type="button" class="btn btn-icon btn-sm tool-del" data-act="note-del" data-id="'+esc(n.id)+'" aria-label="删除速记">'+
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></li>';
  }).join("");
}
function noteAdd(text){
  text = String(text || "").trim();
  if(!text){ toast("先写一句"); return false; }
  if(!Array.isArray(state.notes)) state.notes = [];
  state.notes.unshift({id:uid(), text:text.slice(0,120), at:Date.now()});
  if(state.notes.length > NOTE_MAX) state.notes.length = NOTE_MAX;
  save(); renderNotes(); return true;
}
function noteDel(id){
  state.notes = (state.notes || []).filter(function(n){ return n.id !== id; });
  save(); renderNotes(); toast("已删掉");
}
function renderTools(){ renderCountdowns(); renderNotes(); }
function bindToolForms(){
  var cd = $("cdForm");
  if(cd && !cd._bound){
    cd._bound = 1;
    cd.addEventListener("submit", function(e){
      e.preventDefault();
      var when = ($("cdDate").value || "") + "T" + (($("cdTime").value || "09:00"));
      if(cdAdd($("cdTitle").value, when)){
        $("cdTitle").value = ""; $("cdDate").value = ""; $("cdTime").value = "09:00"; $("cdTitle").focus();
      }
    });
  }
  var nf = $("noteForm");
  if(nf && !nf._bound){
    nf._bound = 1;
    nf.addEventListener("submit", function(e){
      e.preventDefault();
      if(noteAdd($("noteText").value)){ $("noteText").value = ""; $("noteText").focus(); }
    });
  }
}

/* ================= 日期 / 时间框：界面自己显示中文格式，不跟浏览器语言 =================
 * 原生 <input type=date|time> 的 mm/dd/yyyy、AM/PM 由 CSS 藏掉，上层 .dt-face 显示
 * 「年/月/日」或 2026/12/13、24 小时制 09:00。.dt-face 不接收点击，点哪儿都是原生控件。
 * 存储格式不变（倒计时仍是本地 "YYYY-MM-DDTHH:mm"）。 */
var DT_VALUE_DESC = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
function dtFaceText(inp){
  var v = DT_VALUE_DESC.get.call(inp) || "";
  if(inp.type === "date"){
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    return m ? (m[1] + "/" + m[2] + "/" + m[3]) : "年/月/日";
  }
  var t = /^(\d{2}):(\d{2})/.exec(v);
  return t ? (t[1] + ":" + t[2]) : "--:--";
}
function syncDtFace(inp){
  var w = inp.parentNode;
  if(!w || !w.classList || !w.classList.contains("dt-wrap")) return;
  var f = w.querySelector(".dt-face");
  if(!f) return;
  var txt = dtFaceText(inp);
  if(f.textContent !== txt) f.textContent = txt;
  f.classList.toggle("is-empty", !(DT_VALUE_DESC.get.call(inp) || ""));
}
function enhanceDtInputs(){
  var list = document.querySelectorAll('input[type="date"], input[type="time"]'), i, inp;
  for(i=0;i<list.length;i++){
    inp = list[i];
    if(inp._dtReady){ syncDtFace(inp); continue; }
    inp._dtReady = true;
    if(DT_VALUE_DESC && DT_VALUE_DESC.set && DT_VALUE_DESC.get){
      (function(el){
        Object.defineProperty(el, "value", {
          configurable:true,
          get:function(){ return DT_VALUE_DESC.get.call(el); },
          set:function(v){ DT_VALUE_DESC.set.call(el, v); syncDtFace(el); }
        });
      })(inp);
    }
    inp.addEventListener("input", function(){ syncDtFace(this); });
    inp.addEventListener("change", function(){ syncDtFace(this); });
    syncDtFace(inp);
  }
}

/* ================= PIN（哈希算法必须与 v2.2 一致） ================= */
function hashPin(p){
  var s = "baisir::" + String(p), h = 2166136261;
  for(var i=0;i<s.length;i++){ h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; }
  return h.toString(16);
}
function ssGet(k){ try { return sessionStorage.getItem(k); } catch(e){ return null; } }
function ssSet(k,v){ try { sessionStorage.setItem(k,v); } catch(e){} }
function ssDel(k){ try { sessionStorage.removeItem(k); } catch(e){} }
function isUnlocked(){ return !state.meta.pinEnabled || ssGet(UNLOCK_KEY) === "1"; }
function showLock(){
  $("lockView").hidden = false;
  $("appRoot").innerHTML = "";       // 未解锁时课表 / 待办不进 DOM
  appReady = false;
  if(notifTimer){ clearInterval(notifTimer); notifTimer = null; }
  setTimeout(function(){ var i = $("pinInput"); if(i) i.focus(); }, 60);
}
function unlockApp(){
  $("lockView").hidden = true;
  var root = $("appRoot");
  root.innerHTML = "";
  root.appendChild($("appTpl").content.cloneNode(true));
  var app = root.querySelector(".app");
  if(app) app.classList.add("is-booting");
  appReady = true;
  bindEvents(); fillTypeSelect(); bindToolForms();
  enhanceDtInputs();
  renderAll();
  route();
  fetchWeather(); startNotif();
  if(app) setTimeout(function(){ app.classList.remove("is-booting"); }, 320);
}
function tryUnlock(){
  var v = $("pinInput").value.trim();
  if(state.meta.pinHash && hashPin(v) === state.meta.pinHash){
    ssSet(UNLOCK_KEY,"1"); $("pinInput").value = ""; $("lockMsg").textContent = ""; unlockApp();
  } else {
    $("lockMsg").textContent = "口令不对，再试一次";
    var c = $("lockForm"); c.classList.remove("shake"); void c.offsetWidth; c.classList.add("shake");
    $("pinInput").select();
  }
}
function lockNow(){
  if(!state.meta.pinEnabled){ toast("还没设置口令，先设一个再锁"); return; }
  ssDel(UNLOCK_KEY); showLock();
}

/* ================= 设置 / 数据 ================= */
function renderSettings(){
  if(!appReady) return;
  if(syncCfg){ syncBindInputs(); syncFillInputs(); syncIdleStatus(); }
  $("pinState").textContent = state.meta.pinEnabled ? "口令已开启 · 防误入，不是加密" : "口令未开启 · 链接别外传";
  $("semesterStart").value = state.settings.semesterStart || "";
  $("totalWeeks").value = num(state.settings.totalWeeks, 20);
  var tw = currentTeachingWeek();
  $("termWeekInfo").textContent = tw.valid
    ? ("当前第 " + tw.n + " 周（" + (tw.parity === "odd" ? "单周" : "双周") + "）· 共 " + tw.total + " 周")
    : (tw.reason === "after" ? "本学期已结束（第 " + tw.total + " 周后），课表按无课处理"
      : (tw.reason === "before" ? "学期还没开始" : "周次未生效：检查第 1 周周一"));
}
function readJSONFile(file, cb){
  var fr = new FileReader();
  fr.onload = function(){
    try { cb(JSON.parse(String(fr.result).replace(/^\ufeff/,""))); }
    catch(e){ toast("导入失败：" + e.message); }
  };
  fr.readAsText(file, "utf-8");
}
function importTimetableOnly(file){
  readJSONFile(file, function(obj){
    if(!isObj(obj) || !Array.isArray(obj.timetable) || obj.timetable.length !== 7)
      throw new Error("不是课表备份（需要 7 天 timetable）");
    if(obj.kind && obj.kind !== "baisir-timetable-only") throw new Error("备份类型不符");
    if(!window.confirm("只替换课表和学期设置，待办 / 名单 / PIN / 天气缓存全部保留。确定？")) return;
    state.timetable = obj.timetable;
    state.timetableIsSample = false;
    if(isObj(obj.settings)){
      if(obj.settings.semesterStart) state.settings.semesterStart = obj.settings.semesterStart;
      if(typeof obj.settings.totalWeeks === "number") state.settings.totalWeeks = obj.settings.totalWeeks;
    }
    save(); renderAll(); toast("课表已替换，其他数据没动");
  });
}
function exportJSON(){
  download("baisir-backup.json", JSON.stringify(state, null, 2), "application/json;charset=utf-8");
  toast("已导出，换设备用「选择文件导入」还原");
}
function importJSON(file){
  readJSONFile(file, function(obj){
    if(!isBackup(obj)) throw new Error("不是本助手的备份");
    if(!window.confirm("导入会整体覆盖这台设备现有数据，确定？")) return;
    state = fill(obj, defaults());
    if(!Array.isArray(state.timetable) || state.timetable.length !== 7) state.timetable = sampleTimetable();
    if(!Array.isArray(state.todos)) state.todos = [];
    if(!Array.isArray(state.noticeLog)) state.noticeLog = [];
    if(!Array.isArray(state.countdowns)) state.countdowns = [];
    if(!Array.isArray(state.notes)) state.notes = [];
    state.classRoster = cleanRoster(state.classRoster);
    if(!isObj(state.classRosterInfo)) state.classRosterInfo = {};
    applyRosterSeed(state);
    state.classRoster = cleanRoster(state.classRoster);
    stripSkinState(state);
    save();
    if(state.meta.pinEnabled) ssSet(UNLOCK_KEY,"1");   // 当前标签页保持解锁，不被导入的口令锁在外面
    renderAll(); toast("导入完成，数据已还原");
  });
}

/* ================= 可选同步：同步到我的服务器 =================
 * 配置（服务地址、同步口令、自动同步开关、上次同步的版本号和指纹）单独存在
 * localStorage 的 baiAssistant_sync 里，不在 baiAssistant_v2 里，所以不会进入
 * JSON 导出，也不会进入上传的 data。
 * 上传的 data = 手工「导出 JSON 备份」的那份内容（整个 state，含 pinHash）。
 * 冲突判断：服务器 revision ≠ 本机记录的 baseRevision ⇒ 服务器那边改过；
 *           本机 data 指纹 ≠ 上次同步时的指纹 ⇒ 本机改过。两边都改过 ⇒ 停下让用户选。 */
var SYNC_KEY = "baiAssistant_sync";
var SYNC_UNDO_KEY = "baiAssistant_sync_undo";   // 「用服务器的」覆盖本机前，留一份本机数据
var SYNC_DEBOUNCE = 3000;
var SYNC_TIMEOUT = 12000;
var syncCfg = null;
var syncBusy = false, syncAgain = false, syncTimer = null;
var syncStatus = {kind:"off", text:"未开启"};

function syncDefaults(){
  return {url:"", token:"", auto:false, endpoint:"", baseRevision:null, localSig:"", lastSyncAt:null,
          lastResult:"", lastError:"", conflict:null};
}
function syncLoadCfg(){
  var c = syncDefaults();
  try {
    var raw = JSON.parse(localStorage.getItem(SYNC_KEY) || "null");
    if(isObj(raw)) for(var k in c) if(raw[k] !== undefined) c[k] = raw[k];
  } catch(e){}
  return c;
}
function syncSaveCfg(){
  try { localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg)); } catch(e){}
}
function syncConfigured(){ return !!(syncCfg && syncCfg.url && syncCfg.token); }

/* 服务地址 → /api/state 完整地址。没写协议时默认 https。 */
function syncEndpointOf(url){
  var u = String(url || "").trim();
  if(!u) return "";
  if(!/^https?:\/\//i.test(u)) u = "https://" + u;
  u = u.replace(/\/+$/, "");
  if(!/\/api\/state$/i.test(u)) u += "/api/state";
  return u;
}

/* 要同步的数据：和 exportJSON 一致，只去掉运行期的 __dirty */
function syncDataOf(s){
  var d;
  try { d = JSON.parse(JSON.stringify(s || {})); } catch(e){ d = {}; }
  delete d.__dirty;
  return d;
}
function syncStable(v){
  if(Array.isArray(v)) return "[" + v.map(syncStable).join(",") + "]";
  if(isObj(v)){
    return "{" + Object.keys(v).sort().map(function(k){ return JSON.stringify(k) + ":" + syncStable(v[k]); }).join(",") + "}";
  }
  return JSON.stringify(v === undefined ? null : v);
}
/* 天气缓存是每台设备各自向 Open-Meteo 拉的，不算「用户改过数据」，比较时忽略；
 * 上传时仍带着它（和手工导出一致）。 */
function syncSig(data){
  var d = data;
  if(isObj(data) && Object.prototype.hasOwnProperty.call(data, "weatherCache")){
    d = {}; for(var k in data) if(k !== "weatherCache" && Object.prototype.hasOwnProperty.call(data, k)) d[k] = data[k];
  }
  var s = syncStable(d), h1 = 5381, h2 = 2166136261;
  for(var i=0;i<s.length;i++){
    var c = s.charCodeAt(i);
    h1 = ((h1 * 33) ^ c) >>> 0;
    h2 = ((h2 ^ c) * 16777619) >>> 0;
  }
  return h1.toString(16) + "-" + h2.toString(16) + "-" + s.length;
}
function syncLocalSig(){ return syncSig(syncDataOf(state)); }

function syncTimeText(iso){
  var d = iso ? new Date(iso) : null;
  if(!d || isNaN(d.getTime())) return "";
  return dtShort(d.getTime());
}

/* ---------- 状态文字 ---------- */
function syncSetStatus(kind, text){
  syncStatus = {kind:kind, text:text};
  syncRenderStatus();
}
function syncRenderStatus(){
  var el = $("syncStatus");
  if(el){
    el.textContent = "同步状态：" + syncStatus.text;
    el.setAttribute("data-kind", syncStatus.kind);
  }
  var box = $("syncConflict");
  if(box){
    var c = syncCfg && syncCfg.conflict;
    box.hidden = !c;
    if(c){
      var info = $("syncConflictInfo");
      var t = syncTimeText(c.updatedAt);
      if(info) info.textContent = "服务器版本 " + c.revision + (t ? "，服务器最后更新 " + t : "") + "。";
      var why = $("syncConflictWhy");
      if(why){
        if(typeof syncCfg.baseRevision !== "number") why.textContent = "这台设备第一次连这个服务器，服务器上已经有一份不一样的数据。";
        else if(!isObj(c.data)) why.textContent = "服务器上的数据被清空了，这台设备还有数据。";
        else why.textContent = "这台设备和服务器在上次同步之后都改过。";
      }
    }
  }
}
/* 根据配置推算静止时的状态（不在同步中时） */
function syncIdleStatus(){
  if(syncBusy) return;
  if(!syncConfigured()){ syncSetStatus("off", "未开启"); return; }
  if(syncCfg.conflict){ syncSetStatus("conflict", "有冲突 · 这台设备和服务器都改过，请在下面选一个"); return; }
  if(syncCfg.lastResult === "offline"){ syncSetStatus("offline", "连不上" + (syncCfg.lastError ? " · " + syncCfg.lastError : "")); return; }
  if(syncCfg.lastResult === "ok"){
    var dirty = syncCfg.localSig !== syncLocalSig();
    var t = syncTimeText(syncCfg.lastSyncAt);
    syncSetStatus("ok", "已同步" + (t ? " · " + t : "") + (dirty ? "（之后本机又改过" + (syncCfg.auto ? "，稍后自动上传）" : "，点「立即同步」上传）") : ""));
    return;
  }
  syncSetStatus("idle", "已填写，还没同步过 · 点「立即同步」");
}

/* ---------- 网络 ---------- */
function syncRequest(method, body){
  var ep = syncEndpointOf(syncCfg.url);
  var ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
  var timer = setTimeout(function(){ if(ctrl) ctrl.abort(); }, SYNC_TIMEOUT);
  var opt = {
    method: method,
    headers: {"Authorization": "Bearer " + syncCfg.token},
    cache: "no-store",
    credentials: "omit",
    mode: "cors"
  };
  if(ctrl) opt.signal = ctrl.signal;
  if(body !== undefined){ opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(body); }
  return fetch(ep, opt).then(function(res){
    clearTimeout(timer);
    return res.text().then(function(txt){
      var j = null;
      try { j = JSON.parse(txt); } catch(e){}
      return {status: res.status, json: j};
    });
  }, function(err){
    clearTimeout(timer);
    var e = new Error("network");
    e.network = true;
    e.cause = err;
    throw e;
  });
}
function syncNetErrorText(){
  var ep = syncEndpointOf(syncCfg.url);
  if(location.protocol === "https:" && /^http:\/\//i.test(ep)) return "本页是 https，浏览器不让访问 http 的服务器，请给服务器配 https";
  return "检查服务地址、网络，以及服务器是否允许本页跨域访问";
}
function syncHttpErrorText(r){
  if(r.status === 401) return "同步口令不对";
  if(r.status === 413) return "数据超过服务器 2MB 上限";
  if(r.status === 404) return "地址不对（找不到 /api/state）";
  return "服务器返回 " + r.status;
}

/* ---------- 结果处理 ---------- */
function syncMarkSynced(revision, dataSig){
  var ep = syncEndpointOf(syncCfg.url);
  syncCfg.endpoint = ep;
  syncCfg.baseRevision = revision;
  syncCfg.localSig = dataSig;
  syncCfg.lastSyncAt = new Date().toISOString();
  syncCfg.lastResult = "ok";
  syncCfg.lastError = "";
  syncCfg.conflict = null;
  syncSaveCfg();
}
function syncMarkOffline(msg){
  syncCfg.lastResult = "offline";
  syncCfg.lastError = msg || "";
  syncSaveCfg();
}
function syncSetConflict(server){
  syncCfg.conflict = {
    revision: typeof server.revision === "number" ? server.revision : 0,
    updatedAt: server.updatedAt || null,
    data: isObj(server.data) ? server.data : null
  };
  syncCfg.lastResult = "conflict";
  syncCfg.lastError = "";
  syncSaveCfg();
}
/* 换了服务器地址：以前记的版本号作废 */
function syncCheckEndpoint(){
  var ep = syncEndpointOf(syncCfg.url);
  if(syncCfg.endpoint && syncCfg.endpoint !== ep){
    syncCfg.baseRevision = null;
    syncCfg.localSig = "";
    syncCfg.conflict = null;
    syncCfg.lastResult = "";
    syncCfg.lastError = "";
  }
  syncCfg.endpoint = ep;
}

/* 把服务器数据写进本机（和手工导入同一套整理逻辑） */
function syncApplyRemote(data){
  try { localStorage.setItem(SYNC_UNDO_KEY, JSON.stringify({at:new Date().toISOString(), data:syncDataOf(state)})); } catch(e){}
  var s = fill(JSON.parse(JSON.stringify(data)), defaults());
  if(!Array.isArray(s.timetable) || s.timetable.length !== 7) s.timetable = sampleTimetable();
  for(var i=0;i<7;i++) if(!Array.isArray(s.timetable[i])) s.timetable[i] = [];
  if(!Array.isArray(s.todos)) s.todos = [];
  if(!Array.isArray(s.noticeLog)) s.noticeLog = [];
  if(!Array.isArray(s.countdowns)) s.countdowns = [];
  if(!Array.isArray(s.notes)) s.notes = [];
  s.classRoster = cleanRoster(s.classRoster);
  if(!isObj(s.classRosterInfo)) s.classRosterInfo = {};
  applyRosterSeed(s);
  s.classRoster = cleanRoster(s.classRoster);
  stripSkinState(s);
  delete s.__dirty;
  state = s;
  save(true);
  if(appReady){
    if(state.meta.pinEnabled) ssSet(UNLOCK_KEY,"1");   // 同手工导入：当前标签页保持解锁
    enhanceDtInputs();
    renderAll();
  }
}

function syncPush(baseRevision){
  var data = syncDataOf(state), sig = syncSig(data);
  return syncRequest("PUT", {baseRevision: baseRevision, data: data}).then(function(r){
    if(r.status === 200 && r.json && typeof r.json.revision === "number"){
      syncMarkSynced(r.json.revision, sig);
      return "pushed";
    }
    if(r.status === 409 && r.json){
      // 上传途中服务器又被别的设备改了
      if(isObj(r.json.data) && syncSig(r.json.data) === sig){ syncMarkSynced(r.json.revision, sig); return "same"; }
      syncSetConflict(r.json);
      return "conflict";
    }
    syncMarkOffline(syncHttpErrorText(r));
    return "offline";
  });
}

/* mode: "manual" 立即同步；"auto" 打开页面 / 保存后 */
function syncRun(mode){
  if(!syncConfigured()){
    if(mode === "manual") toast(!syncCfg.url ? "先填服务地址" : "先填同步口令");
    syncIdleStatus();
    return Promise.resolve("off");
  }
  if(syncBusy){ syncAgain = true; return Promise.resolve("busy"); }
  syncBusy = true;
  syncCheckEndpoint();
  syncSetStatus("busy", "同步中…");
  var localSig = syncLocalSig();

  function decide(server){
    var srvRev = typeof server.revision === "number" ? server.revision : 0;
    var srvHas = isObj(server.data);
    var srvSig = srvHas ? syncSig(server.data) : "";
    var base = (typeof syncCfg.baseRevision === "number") ? syncCfg.baseRevision : null;
    if(!srvHas && srvRev === 0){
      // 服务器还是空的。这台设备从没同步过 ⇒ 第一次上传；
      // 同步过（base > 0）⇒ 服务器上的数据被清掉了，当作服务器改过，停下让用户选，不悄悄重传也不清空本机。
      if(base === null || base === 0) return syncPush(0);
      syncSetConflict(server); return "conflict";
    }
    if(srvSig === localSig){ syncMarkSynced(srvRev, localSig); return "same"; }   // 内容一样，不用传
    if(base === null){
      // 这台设备第一次连这个服务器，而服务器已有别的数据：不猜，让用户选
      syncSetConflict(server); return "conflict";
    }
    var serverChanged = srvRev !== base;
    var localChanged = localSig !== syncCfg.localSig;
    if(serverChanged && localChanged){ syncSetConflict(server); return "conflict"; }
    if(!serverChanged && !localChanged){ syncMarkSynced(srvRev, localSig); return "same"; }  // 只有天气缓存不同
    if(serverChanged){
      syncApplyRemote(server.data);
      syncMarkSynced(srvRev, syncLocalSig());
      return "pulled";
    }
    return syncPush(base);
  }

  return syncRequest("GET").then(function(r){
    if(r.status === 200 && r.json && typeof r.json.revision === "number") return decide(r.json);
    syncMarkOffline(syncHttpErrorText(r));
    return "offline";
  }).catch(function(){
    syncMarkOffline(syncNetErrorText());
    return "offline";
  }).then(function(result){
    syncBusy = false;
    syncIdleStatus();
    if(mode === "manual"){
      if(result === "pushed") toast("已上传到服务器");
      else if(result === "pulled") toast("已用服务器的数据更新本机");
      else if(result === "same") toast("已同步，两边一致");
      else if(result === "conflict") toast("有冲突：两边都改过，请选一个");
      else if(result === "offline") toast("连不上服务器，本机数据不受影响");
    } else if(result === "pulled"){
      toast("已从服务器同步最新数据");
    }
    if(syncAgain){
      syncAgain = false;
      if(syncCfg.auto && !syncCfg.conflict) syncScheduleAuto();
    }
    return result;
  });
}

/* 本机保存后：开了自动同步才防抖上传 */
function syncOnLocalSaved(){
  if(!syncCfg || !syncCfg.auto || !syncConfigured() || syncCfg.conflict) return;
  syncScheduleAuto();
}
function syncScheduleAuto(){
  if(syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(function(){
    syncTimer = null;
    if(!syncCfg.auto || !syncConfigured() || syncCfg.conflict) return;
    if(syncCfg.localSig === syncLocalSig() && syncCfg.lastResult === "ok") return;  // 没变化
    syncRun("auto");
  }, SYNC_DEBOUNCE);
}

/* ---------- 冲突二选一 ---------- */
function syncUseLocal(){
  var c = syncCfg.conflict;
  if(!c) return;
  if(syncBusy) return;
  syncBusy = true;
  syncSetStatus("busy", "正在用这台设备的覆盖服务器…");
  syncPush(c.revision).then(function(result){
    syncBusy = false;
    syncIdleStatus();
    if(result === "pushed" || result === "same") toast("服务器已换成这台设备的数据");
    else if(result === "conflict") toast("服务器刚刚又变了，请再选一次");
    else toast("连不上服务器，冲突还在，两边数据都没动");
  }, function(){
    syncBusy = false; syncMarkOffline(syncNetErrorText()); syncIdleStatus();
  });
}
function syncUseServer(){
  var c = syncCfg.conflict;
  if(!c || syncBusy) return;
  if(!isObj(c.data)){
    if(!window.confirm("服务器上现在没有数据。用服务器的会清空这台设备的数据（本机会留一份备份）。确定？")) return;
    syncApplyRemote(defaults());
    syncCfg.conflict = null;
    syncCfg.baseRevision = c.revision;
    syncCfg.localSig = syncLocalSig();
    syncSaveCfg();
    syncIdleStatus();
    toast("已清空本机数据，之前的本机数据已留备份");
    return;
  }
  syncApplyRemote(c.data);
  // 以服务器这份为准；若服务器在这之后又变了，下次同步会再发现
  syncMarkSynced(c.revision, syncSig(c.data));
  // 本机整理（补默认字段等）可能让指纹和服务器原文不同，这里记本机实际存下的指纹
  syncCfg.localSig = syncLocalSig();
  syncSaveCfg();
  syncIdleStatus();
  toast("已用服务器的数据，之前的本机数据已留备份");
}

function syncOnAutoToggle(a){
  if(!syncCfg) syncCfg = syncLoadCfg();
  syncReadUrlToken();
  syncCfg.auto = !!a.checked;
  if(syncCfg.auto && !syncConfigured()){
    syncCfg.auto = false; a.checked = false;
    toast("先填服务地址和同步口令，再打开自动同步");
  }
  syncSaveCfg();
  syncIdleStatus();
  if(syncCfg.auto && !syncCfg.conflict) syncRun("auto");
}
function syncReadUrlToken(){
  var u = $("syncUrl"), t = $("syncToken");
  if(u) syncCfg.url = u.value.trim();
  if(t) syncCfg.token = t.value.trim();
  syncCheckEndpoint();
  syncSaveCfg();
}

/* ---------- 设置页绑定 ---------- */
function syncFillInputs(){
  if($("syncUrl") && document.activeElement !== $("syncUrl")) $("syncUrl").value = syncCfg.url || "";
  if($("syncToken") && document.activeElement !== $("syncToken")) $("syncToken").value = syncCfg.token || "";
  if($("syncAuto")) $("syncAuto").checked = !!syncCfg.auto;
}
function syncBindInputs(){
  var u = $("syncUrl"), t = $("syncToken"), a = $("syncAuto");
  var box = $("syncServerBox");
  if(!box || box._syncBound) return;     // 模板每次解锁都重新克隆；同一个节点只绑一次
  box._syncBound = true;
  function readUrlToken(){ syncReadUrlToken(); syncIdleStatus(); }
  if(u) u.addEventListener("change", readUrlToken);
  if(t) t.addEventListener("change", readUrlToken);
  // 自动同步开关走 root 的 change 委托（case "syncAuto"），避免重复触发
}
function syncInit(){
  syncCfg = syncLoadCfg();
  syncCfg.endpoint = syncCfg.endpoint || "";
  syncBindInputs();
  syncFillInputs();
  syncIdleStatus();
  // 打开页面：开了自动同步就拉一次（上次留下的冲突不自动处理）
  if(syncCfg.auto && syncConfigured() && !syncCfg.conflict) syncRun("auto");
}

/* ================= 路由（hash，不碰 ?sharecode） ================= */
function go(view, sub){
  var h = "#/" + view + (sub ? "/" + sub : "");
  if(location.hash !== h) location.hash = h; else route();
}
var LEGACY = {checkin:["today",null], skin:["today",null], todos:["todos",null], timetable:["timetable",null], settings:["settings",null], today:["today",null]};
function route(){
  if(!appReady) return;
  var parts = String(location.hash || "").replace(/^#\/?/,"").split("/");
  var v = parts[0];
  if(VIEWS.indexOf(v) < 0){
    if(LEGACY[v]){ if(LEGACY[v][1]) parts[1] = LEGACY[v][1]; v = LEGACY[v][0]; }
    else v = "today";
  }
  if(SUBS[v] && parts[1] && SUBS[v].indexOf(parts[1]) >= 0) ui.sub[v] = parts[1];
  var changed = ui.view !== v;
  ui.view = v;
  qsa(".view").forEach(function(el){ el.hidden = el.getAttribute("data-view") !== v; });
  qsa(".tab").forEach(function(a){
    var on = a.getAttribute("data-tab") === v;
    a.classList.toggle("on", on);
    if(on) a.setAttribute("aria-current","page"); else a.removeAttribute("aria-current");
  });
  Object.keys(SUBS).forEach(function(view){
    var cur = ui.sub[view];
    qsa('[data-view-sub="'+view+'"]').forEach(function(b){
      var on = b.getAttribute("data-v") === cur;
      b.classList.toggle("on", on); b.setAttribute("aria-selected", on ? "true" : "false");
    });
    qsa('.subview[data-sub^="'+view+':"]').forEach(function(el){ el.hidden = el.getAttribute("data-sub") !== view + ":" + cur; });
  });
  if(changed){ window.scrollTo(0,0); var mn = $("main"); if(mn && mn.scrollTop) mn.scrollTop = 0; renderView(v); }
  document.title = ({today:"今日",timetable:"课表",todos:"待办",settings:"设置"})[v] + " · 白sir 的个人助手";
}

/* ================= 事件（模板克隆后绑定一次，统一委托） ================= */
function onAction(el){
  var act = el.getAttribute("data-act"), id = el.getAttribute("data-id"), t;
  switch(act){
    case "wx-refresh": fetchWeather(); break;
    case "cd-del": cdDel(id); break;
    case "note-del": noteDel(id); break;
    case "sub": go(el.getAttribute("data-view-sub"), el.getAttribute("data-v")); break;
    /* 课表 */
    case "tt-scope": ui.ttScope = el.getAttribute("data-v"); renderTimetable(); break;
    case "tt-new": openCourseSheet(el.hasAttribute("data-di") ? +el.getAttribute("data-di") : dowIdx(TODAY)); break;
    case "tt-edit": openCourseSheet(+el.getAttribute("data-di"), +el.getAttribute("data-idx")); break;
    case "tt-close": closeSheet("ttSheet"); break;
    case "tt-del": deleteCourse(); break;
    case "tt-day": ui.ttDay = +el.getAttribute("data-v"); renderDayPicker(); break;
    case "tt-slot": $("ttStart").value = el.getAttribute("data-s"); $("ttEnd").value = el.getAttribute("data-e"); break;
    case "tt-wk":
      var cur = $("ttWeeks").value.replace(/^(单周|双周|每周)\s*/,"").replace(/周$/,"").trim(), pre = el.getAttribute("data-v");
      if(pre) $("ttWeeks").value = (pre + cur).trim();
      else $("ttWeeks").value = /^\d{1,2}\s*[-~]\s*\d{1,2}$/.test(cur) ? cur + "周" : "";
      updateWeeksHint(); break;
    case "tt-import":
      var r = parseTimetableText($("ttText").value);
      if(!r.count){ toast("没解析出课程，检查「周一 08:00-09:40 课程名 地点」格式"); return; }
      if(!window.confirm("解析出 " + r.count + " 节课，会覆盖现有课表。确定？")) return;
      state.timetable = r.table; state.timetableIsSample = false;
      save(); renderAll(); toast("导入 " + r.count + " 节课");
      break;
    case "tt-clear":
      if(!window.confirm("清空整周课表？")) return;
      state.timetable = [[],[],[],[],[],[],[]]; state.timetableIsSample = false;
      save(); renderAll(); toast("课表已清空");
      break;
    case "tt-only-import": $("ttOnlyFile").click(); break;
    /* 待办 */
    case "tq":
      var q = el.getAttribute("data-tq");
      if(q === "risk") todoQuery.riskSort = !todoQuery.riskSort; else todoQuery.scope = q;
      renderTodos(); break;
    case "td-toggle": t = todoById(id); if(t){ t.done = !t.done; save(); renderTodos(); renderSoon(); } break;
    case "td-copy": t = todoById(id); if(t) copyText(noticeText(t,false)); break;
    case "td-copy2": t = todoById(id); if(t) copyText(noticeText(t,true)); break;
    case "td-del":
      t = todoById(id); if(!t) return;
      if(!window.confirm("删除「" + t.title + "」？")) return;
      state.todos = state.todos.filter(function(x){ return x.id !== id; });
      save(); renderTodos(); renderSoon(); renderReminders(); break;
    case "nt-gen":
      if(!$("ntRaw").value.trim()){ toast("先把通知原文粘贴进来"); $("ntRaw").focus(); return; }
      if(nt.outDirty && !window.confirm("公告文字你手改过，重新生成会覆盖。继续？")) return;
      ntGenerate(true); ntScrollOut(); toast("已生成，标「请核对」的项看一眼"); break;
    case "nt-paste": ntPaste(); break;
    case "nt-clear": ntClear(); break;
    case "nt-copy": ntCopy(); break;
    case "nt-rewrite": ntRewrite(); break;
    case "nt-todo": ntAddTodos(); break;
    case "nt-open":
      go("todos", "notice");
      setTimeout(function(){ var r = $("ntRaw"); if(r){ try { r.focus({preventScroll:true}); } catch(_){ r.focus(); } } }, 60);
      break;
    case "nt-log-copy": var le = ntLogById(id); if(le) copyText(le.broadcast); break;
    case "nt-log-load": ntLoad(id); break;
    /* 收齐表 / 本班名单（v3.2） */
    case "col-open": colOpen(el.getAttribute("data-kind") || "todo", id); break;
    case "col-start": colStart(id); break;
    case "col-close": closeSheet("colSheet"); break;
    case "col-tick": colToggle(el.getAttribute("data-name")); break;
    case "col-filter": col.filter = el.getAttribute("data-v"); renderColSheet(); break;
    case "col-gender": col.gender = el.getAttribute("data-v") || ""; renderColSheet(); break;
    case "col-copy": colCopyLeft(); break;
    case "col-chat": colFromChat(); break;
    case "col-chat-paste":
      if(!navigator.clipboard || !navigator.clipboard.readText){ toast("这个浏览器不让读剪贴板，长按输入框粘贴"); $("colChat").focus(); return; }
      navigator.clipboard.readText().then(function(v){ if(v && v.trim()){ $("colChat").value = v.trim(); colFromChat(); } else toast("剪贴板是空的"); },
        function(){ toast("没拿到剪贴板，长按输入框粘贴"); $("colChat").focus(); });
      break;
    case "col-import": rosterImport("colRosterRaw", false); break;
    case "col-orphan-clear": colClearOrphans(); break;
    case "col-clear": colClearAll(); break;
    case "ro-open": rosterOpen(); break;
    case "ro-close": closeSheet("rosterSheet"); break;
    case "ro-add": rosterImport("roPaste", false); break;
    case "ro-replace": rosterImport("roPaste", true); break;
    case "ro-one": rosterAddOne(); break;
    case "ro-del": rosterDel(+el.getAttribute("data-idx")); break;
    case "ro-clear":
      if(!window.confirm("清空整份名单？各通知的已交记录会保留在数据里，重新导入同名的人会恢复。")) return;
      rosterSet([]); toast("名单已清空"); break;
    case "ics": exportICS(); break;
    case "ics-copy":
      if(!state.todos.length){ toast("先加一条待办再复制"); return; }
      copyText(buildICS(), "已复制 .ics 原文"); break;
    case "ics-review": exportReviewICS(); break;
    case "notif": requestNotif(); break;
    /* 设置 */
    case "pin-save":
      var p = $("pinSet").value.trim();
      if(!/^\d{4}$/.test(p)){ toast("要 4 位数字"); return; }
      state.meta.pinEnabled = true; state.meta.pinHash = hashPin(p);
      ssSet(UNLOCK_KEY,"1"); $("pinSet").value = "";
      save(); renderSettings(); toast("口令已设置，当前标签页保持解锁"); break;
    case "pin-off":
      if(!state.meta.pinEnabled){ toast("口令本来就没开"); return; }
      if(!window.confirm("关闭 4 位口令？链接打开就直接能看课表和待办了。")) return;
      state.meta.pinEnabled = false; state.meta.pinHash = ""; ssDel(UNLOCK_KEY);
      save(); renderSettings(); toast("口令已关闭"); break;
    case "lock-now": lockNow(); break;
    case "json-export": exportJSON(); break;
    case "json-import": $("jsonFile").click(); break;
    case "sync-now": syncRun("manual"); break;
    case "sync-use-local": syncUseLocal(); break;
    case "sync-use-server": syncUseServer(); break;
  }
}
function bindEvents(){
  var root = $("appRoot");
  if(root._bound) return; root._bound = true;   // appRoot 节点常驻，重复解锁不重复绑定
  root.addEventListener("click", function(e){
    var el = e.target && e.target.closest ? e.target.closest("[data-act]") : null;
    if(!el || !root.contains(el)) return;
    onAction(el);
  });
  // 24 小时制输入：失焦时规范化
  root.addEventListener("focusout", function(e){
    var tg = e.target;
    if(tg && tg.classList && tg.classList.contains("t24")){
      var n = normTime(tg.value);
      if(n){ tg.value = n; tg.removeAttribute("aria-invalid"); }
      else if(tg.value.trim()) tg.setAttribute("aria-invalid","true");
    }
  });
  root.addEventListener("submit", function(e){
    if(e.target.id === "todoForm"){ e.preventDefault(); addTodo(); }
    else if(e.target.id === "roOneForm"){ e.preventDefault(); rosterAddOne(); }
    else if(e.target.id === "ttForm"){ e.preventDefault(); saveCourse(); }
  });
  root.addEventListener("input", function(e){
    var id = e.target.id;
    if(id === "ttWeeks") updateWeeksHint();
    else if(id === "tqText"){ todoQuery.text = e.target.value; renderTodos(); }
    else if(id === "ntRaw"){
      clearTimeout(nt.timer);
      nt.timer = setTimeout(function(){ ntGenerate(false); }, 400);
    }
    else if(id === "ntOut"){ nt.outDirty = true; }
    else if(NT_FIELDS.indexOf(id) >= 0 && id !== "ntMode" && id !== "ntStrict") ntOnField(id);
  });
  root.addEventListener("paste", function(e){
    var tg = e.target;
    if(tg && tg.id === "ntRaw" && (!tg.value.trim() || (tg.selectionStart === 0 && tg.selectionEnd === tg.value.length))) nt.outDirty = false;
  });
  root.addEventListener("change", function(e){
    var el = e.target, id = el.id;
    switch(id){
      case "tdType": updateLeadHint(); break;
      case "ntMode": case "ntStrict": ntOnField(id); break;
      case "dailyReviewIcs":
        state.settings.dailyReviewIcs = el.checked; save(); renderReminders();
        toast(el.checked ? "已写入 .ics，导出后生效" : "已从 .ics 移除"); break;
      case "semesterStart": if(el.value){ state.settings.semesterStart = el.value; save(); renderAll(); } break;
      case "totalWeeks":
        var v = Math.max(1, Math.min(60, parseInt(el.value,10) || 20));
        state.settings.totalWeeks = v; el.value = v; save(); renderAll(); break;
      case "jsonFile": if(el.files && el.files[0]) importJSON(el.files[0]); el.value = ""; break;
      case "syncAuto": syncOnAutoToggle(el); break;
      case "ttOnlyFile": if(el.files && el.files[0]) importTimetableOnly(el.files[0]); el.value = ""; break;
    }
    if(el.classList && el.classList.contains("ro-name")) rosterRename(+el.getAttribute("data-idx"), el.value);
  });
}

/* ================= 总渲染 / 启动 ================= */
function renderView(view){
  if(!appReady) return;
  if(view === "today"){
    renderHeader(); renderTodayTimetable(); renderSoon(); renderWeather(); renderTools();
  } else if(view === "timetable"){
    renderTimetable();
  } else if(view === "todos"){
    renderTodos(); renderReminders(); renderNoticeLog();
  } else if(view === "settings"){
    renderSettings(); renderRosterSummary();
  }
}
function renderAll(){
  if(!appReady) return;
  renderHeader(); renderTodayTimetable(); renderSoon(); renderWeather(); renderTools();
  renderTimetable(); renderTodos(); renderReminders(); renderSettings(); renderNoticeLog(); renderRosterSummary();
}
function onResume(){
  if(!appReady || document.visibilityState === "hidden") return;
  var prev = TODAY_KEY; setToday();
  if(prev !== TODAY_KEY){ renderAll(); }   // 跨过零点：自动换成新的一天
  else { renderHeader(); renderTodayTimetable(); renderSoon(); renderTools(); }
  if(weatherIsStale()) fetchWeather();
}
/* 跟随系统深浅色：CSS 用 prefers-color-scheme 自动切；这里只同步浏览器 / 状态栏的 theme-color */
var THEME_COLOR = {light:"#edeae2", dark:"#0a0a0a"};
function syncThemeColor(){
  var dark = !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  qsa('meta[name="theme-color"]').forEach(function(m){ m.setAttribute("content", dark ? THEME_COLOR.dark : THEME_COLOR.light); });
  document.documentElement.setAttribute("data-scheme", dark ? "dark" : "light");
}
function boot(){
  state = load();
  if(state.__dirty){ delete state.__dirty; save(true); }
  else { delete state.__dirty; try { _lastSavedJson = JSON.stringify(state); } catch(e){} }
  if($("tdTitle")) $("tdTitle").addEventListener("input", suggestTdCollect);
  if($("tdType")) $("tdType").addEventListener("change", function(){ updateLeadHint(); suggestTdCollect(); });
  if($("tdCollect")) $("tdCollect").addEventListener("change", function(){ tdCollectTouched = true; });
  suggestTdCollect();
  $("lockForm").addEventListener("submit", function(e){ e.preventDefault(); tryUnlock(); });
  $("pinInput").addEventListener("input", function(){ if(/^\d{4}$/.test(this.value)) tryUnlock(); });
  window.addEventListener("hashchange", route);
  document.addEventListener("visibilitychange", onResume);
  window.addEventListener("pagehide", function(){ if(_savePending) flushSave(); });
  window.addEventListener("pageshow", function(e){ if(e.persisted) onResume(); });
  document.addEventListener("keydown", function(e){
    if(e.key !== "Escape") return;
    var top = ["rosterSheet","colSheet","ttSheet"].filter(function(id){ var el = $(id); return el && !el.hidden; })[0];
    if(top) closeSheet(top);
  });
  syncThemeColor();
  if(window.matchMedia){
    var mq = window.matchMedia("(prefers-color-scheme: dark)");
    if(mq.addEventListener) mq.addEventListener("change", syncThemeColor); else if(mq.addListener) mq.addListener(syncThemeColor);
  }
  setInterval(onResume, 5*60000);
  if(isUnlocked()) unlockApp(); else showLock();
  syncInit();
  if("serviceWorker" in navigator && /^https?:$/.test(location.protocol)){
    navigator.serviceWorker.register("sw.js?sharecode=" + SHARECODE, {scope:"./"}).catch(function(){});
  }
}
window.__BAISIR__ = {version:VERSION, hashPin:hashPin, storageKey:KEY};
boot();
})();
