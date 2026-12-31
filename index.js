'use strict';

const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Compatibility shim must run before mineflayer/minecraft-protocol load their
// supported-version lists. Older minecraft-data builds parse 1.21.11 with the
// 1.21.4 data set; newer builds know 1.21.11 natively.
let native12111Supported = false;
try {
  const mcData = require('minecraft-data');
  native12111Supported = Boolean(mcData.versionsByMinecraftVersion.pc['1.21.11']);
  if (!native12111Supported) {
    const v1214 = mcData.versionsByMinecraftVersion.pc['1.21.4'];
    if (v1214) {
      mcData.versionsByMinecraftVersion.pc['1.21.11'] = v1214;
      if (!mcData.supportedVersions.pc.includes('1.21.11')) {
        mcData.supportedVersions.pc.push('1.21.11');
      }
    }
  }
} catch (err) {
  console.warn('[配置] minecraft-data 兼容垫片未启用:', err.message);
}

const mineflayer = require('mineflayer');

function resolveBotVersion(version, nativeSupported = native12111Supported) {
  if (version === 'auto') return false;
  // Some deployed dependency sets still reject 1.21.11 during mineflayer
  // initialization even after the data shim. Use the compatible 1.21.4
  // protocol in that case while keeping the user's configured version.
  if (version === '1.21.11' && !nativeSupported) return '1.21.4';
  return version;
}

const DEFAULT_BOTS = [
  {
    id: 'falixaaa',
    host: 'eu9-free.falixserver.net',
    port: 20047,
    username: 'falixaaa',
    version: '1.21.11',
    auth: 'offline',
    ServerId: '3564044',
    ApiKey: '',
    AutoWake: false
  },
  {
    id: 'falixbbb',
    host: 'eu1-free.falixserver.net',
    port: 21813,
    username: 'falixbbb',
    version: '1.21.11',
    auth: 'offline',
    ServerId: '3564571',
    ApiKey: '',
    AutoWake: false
  },
  {
    id: 'minestrator',
    host: '91.197.6.19',
    port: 26895,
    username: 'minestrator',
    version: '1.21.11',
    auth: 'offline',
    ServerId: '526373',
    ApiKey: '',
    AutoWake: true
  }
];

const MAX_BOTS = (() => {
  const parsed = Number.parseInt(process.env.MAX_BOTS || '5', 10);
  if (!Number.isFinite(parsed)) return 5;
  return Math.min(20, Math.max(1, parsed));
})();

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeBot(input) {
  if (!isPlainObject(input)) {
    throw new Error('账号配置必须是对象');
  }

  const config = {
    id: String(input.id == null ? '' : input.id).trim(),
    host: String(input.host == null ? '' : input.host).trim(),
    port: Number(input.port),
    username: String(input.username == null ? '' : input.username).trim(),
    version: String(input.version == null || input.version === '' ? '1.21.11' : input.version).trim(),
    auth: String(input.auth == null || input.auth === '' ? 'offline' : input.auth).trim().toLowerCase(),
    ServerId: String(input.ServerId == null ? '' : input.ServerId).trim(),
    ApiKey: String(input.ApiKey == null ? '' : input.ApiKey).trim(),
    AutoWake: input.AutoWake === true || input.AutoWake === 1 || input.AutoWake === '1' ||
      String(input.AutoWake || '').trim().toLowerCase() === 'true'
  };

  if (!config.port && config.ServerId && config.ApiKey) {
    config.port = 25565;
  }

  const errors = [];

  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(config.id)) {
    errors.push('id 只能包含字母、数字、下划线和连字符，且不能以符号开头');
  }

  if (
    (!config.host && !(config.ServerId && config.ApiKey)) ||
    config.host.length > 253 ||
    /[\s/:?#@]/.test(config.host) ||
    !/^[A-Za-z0-9._-]*$/.test(config.host) ||
    config.host.startsWith('.') ||
    config.host.endsWith('.') ||
    config.host.includes('..')
  ) {
    errors.push('host 必须是服务器域名或 IP，不要带协议、路径或端口');
  }

  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    errors.push('port 必须是 1–65535 的整数');
  }

  if (!config.username || config.username.length > 128 || /[\u0000-\u001f\u007f]/.test(config.username)) {
    errors.push('username 不能为空');
  } else if (config.auth === 'microsoft') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.username)) {
      errors.push('auth 为 microsoft 时，username 必须填微软账号邮箱');
    }
  } else if (!/^[A-Za-z0-9_]{3,16}$/.test(config.username)) {
    errors.push('offline username 必须是 3–16 位字母、数字或下划线');
  }

  if (config.version !== 'auto' && !/^\d+\.\d+(?:\.\d+)?$/.test(config.version)) {
    errors.push('version 必须形如 1.21.11，或填 auto 自动检测');
  }

  if (!['offline', 'microsoft'].includes(config.auth)) {
    errors.push('auth 只能是 offline 或 microsoft');
  }

  if (config.ServerId && !/^[A-Za-z0-9_-]{1,64}$/.test(config.ServerId)) {
    errors.push('ServerId 只能包含字母、数字、下划线和连字符');
  }

  if (config.ApiKey && (config.ApiKey.length > 512 || /\s/.test(config.ApiKey))) {
    errors.push('ApiKey 不能包含空白字符');
  }

  if (errors.length) {
    throw new Error(errors.join('；'));
  }

  return config;
}

function normalizeBotList(list, options = {}) {
  if (!Array.isArray(list)) {
    throw new Error('账号配置必须是数组');
  }
  const maxBots = options.maxBots || MAX_BOTS;
  if (list.length > maxBots) {
    throw new Error(`账号数量不能超过 ${maxBots} 个`);
  }

  const configs = list.map(normalizeBot);
  const seen = new Set();
  for (const config of configs) {
    if (seen.has(config.id)) {
      throw new Error(`id 重复：${config.id}`);
    }
    seen.add(config.id);
  }
  return configs;
}

function seedConfigsFromEnv(env = process.env) {
  if (env.MC_BOTS) {
    try {
      return normalizeBotList(JSON.parse(env.MC_BOTS));
    } catch (err) {
      console.error('[配置错误] MC_BOTS 解析失败，改用默认账号:', err.message);
    }
  }

  if (env.MC_HOST) {
    return normalizeBotList([
      {
        id: env.MC_ID || 'bot-1',
        host: env.MC_HOST,
        port: env.MC_PORT || 25565,
        username: env.MC_USER || 'Container_Bot',
        version: env.MC_VERSION || '1.21.11',
        auth: env.MC_AUTH || 'offline',
        ServerId: env.MC_SERVER_ID || '',
        ApiKey: env.MC_API_KEY || '',
        AutoWake: env.MC_AUTO_WAKE || false
      }
    ]);
  }

  return normalizeBotList(DEFAULT_BOTS);
}

function chooseDataDir() {
  const candidates = [];
  if (process.env.MC_DATA_DIR) candidates.push(process.env.MC_DATA_DIR);
  candidates.push(path.join(__dirname, 'data'));
  candidates.push(path.join(os.tmpdir(), 'mc-afk-data'));

  for (const candidate of candidates) {
    try {
      fs.mkdirSync(candidate, { recursive: true });
      const probe = path.join(candidate, '.write-test');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return candidate;
    } catch (err) {
      // Try the next candidate. Hostless may mount the app directory read-only.
    }
  }

  return path.join(os.tmpdir(), 'mc-afk-data');
}

function saveConfigs(configFile, configs) {
  const normalized = normalizeBotList(configs);
  const dir = path.dirname(configFile);
  fs.mkdirSync(dir, { recursive: true });

  if (fs.existsSync(configFile)) {
    try {
      fs.copyFileSync(configFile, `${configFile}.bak`);
    } catch (err) {
      console.warn('[配置] 备份旧配置失败:', err.message);
    }
  }

  const tempFile = `${configFile}.tmp-${process.pid}-${Date.now()}`;
  const content = `${JSON.stringify(normalized, null, 2)}\n`;
  const fd = fs.openSync(tempFile, 'w', 0o600);
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tempFile, configFile);
  return normalized;
}

function loadConfigs(configFile, seedConfigs) {
  if (fs.existsSync(configFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      return {
        configs: normalizeBotList(parsed),
        source: 'local-file'
      };
    } catch (err) {
      const corruptFile = `${configFile}.corrupt-${Date.now()}`;
      console.error(`[配置错误] 本地配置损坏，已改名为 ${corruptFile}:`, err.message);
      try {
        fs.renameSync(configFile, corruptFile);
      } catch (renameErr) {
        console.error('[配置错误] 损坏配置改名失败:', renameErr.message);
      }
    }
  }

  const configs = normalizeBotList(seedConfigs || seedConfigsFromEnv());
  try {
    saveConfigs(configFile, configs);
  } catch (err) {
    console.warn('[配置] 初始配置写入本地文件失败，本次先在内存运行:', err.message);
  }
  return { configs, source: 'seed' };
}

function connectionKey(config) {
  return [
    config.host,
    config.port,
    config.username,
    config.version,
    config.auth,
    config.ServerId || '',
    config.ApiKey || ''
  ].join('|');
}

const DASHBOARD_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MC 挂机机器人</title><style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;min-height:100vh;color:#e8eef7;background:linear-gradient(160deg,#0b1220 0%,#0f1b33 45%,#12263f 100%) fixed}
body::before{content:"";position:fixed;inset:0;pointer-events:none;background:radial-gradient(600px 300px at 15% 0%,rgba(56,189,248,.14),transparent 60%),radial-gradient(500px 300px at 90% 10%,rgba(99,102,241,.16),transparent 60%)}
.wrap{position:relative;max-width:1120px;margin:0 auto;padding:28px 18px 60px}
header{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px;margin-bottom:18px}
h1{font-size:28px;letter-spacing:.5px}h1 span{color:#38bdf8}
.sub{color:#93a5bd;font-size:13px;margin-top:6px;line-height:1.6}
.pill{display:inline-flex;align-items:center;gap:8px;padding:8px 14px;border-radius:999px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.14);backdrop-filter:blur(10px);font-size:13px}
.dot{width:9px;height:9px;border-radius:50%;background:#94a3b8}.dot.on{background:#22c55e;box-shadow:0 0 10px #22c55e}.dot.off{background:#ef4444;box-shadow:0 0 10px #ef4444}.dot.mid{background:#f59e0b;box-shadow:0 0 10px #f59e0b}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:16px}
.card{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:18px;padding:18px;backdrop-filter:blur(14px);box-shadow:0 10px 30px rgba(0,0,0,.25)}
.add-card{margin-bottom:16px}
.card h2{font-size:17px;display:flex;align-items:center;gap:10px}.card h2 .id{color:#7d8aa5;font-size:12px;font-weight:400}
.status{margin-left:auto;font-size:12px;padding:4px 10px;border-radius:999px;font-weight:600;white-space:nowrap}
.status.online{background:rgba(34,197,94,.18);color:#4ade80;border:1px solid rgba(34,197,94,.35)}
.status.offline{background:rgba(239,68,68,.16);color:#f87171;border:1px solid rgba(239,68,68,.35)}
.status.reconnecting{background:rgba(245,158,11,.16);color:#fbbf24;border:1px solid rgba(245,158,11,.35)}
.meta{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0;color:#aebdd4;font-size:12.5px}.meta b{color:#e8eef7;font-weight:600}
.form{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px}
.field{display:flex;flex-direction:column;gap:5px}.field.wide{grid-column:1/-1}
label{font-size:12px;color:#93a5bd}
input,select{width:100%;border:1px solid rgba(255,255,255,.16);border-radius:10px;background:rgba(2,6,23,.42);color:#e8eef7;padding:9px 10px;font-size:14px;outline:none}
input:focus,select:focus{border-color:#38bdf8;box-shadow:0 0 0 3px rgba(56,189,248,.16)}
.actions{display:flex;flex-wrap:wrap;gap:9px;margin-top:14px}
button{appearance:none;border:0;cursor:pointer;font-size:14px;font-weight:600;padding:10px 15px;border-radius:12px;color:#fff;background:linear-gradient(135deg,#0ea5e9,#6366f1);box-shadow:0 6px 18px rgba(14,165,233,.28)}
button.ghost{background:rgba(255,255,255,.09);border:1px solid rgba(255,255,255,.16);box-shadow:none;color:#dbe7f5}
button.danger{background:rgba(239,68,68,.16);border:1px solid rgba(239,68,68,.38);box-shadow:none;color:#fca5a5}
button:disabled{opacity:.55;cursor:wait}
.note{margin-top:12px;font-size:12.5px;color:#8fa1bd;line-height:1.6;word-break:break-all}.note.warn{color:#fbbf24}.note.auth{color:#7dd3fc}
.empty{padding:28px;text-align:center;color:#93a5bd}
.toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%) translateY(20px);opacity:0;pointer-events:none;transition:.22s;background:rgba(15,23,42,.94);border:1px solid rgba(255,255,255,.16);color:#e8eef7;border-radius:12px;padding:11px 15px;box-shadow:0 12px 32px rgba(0,0,0,.35);max-width:min(92vw,620px);z-index:10}
.toast.show{opacity:1;transform:translateX(-50%) translateY(0)}.toast.error{border-color:rgba(239,68,68,.55);color:#fecaca}
@media(max-width:560px){h1{font-size:23px}.wrap{padding:20px 12px 48px}.form{grid-template-columns:1fr}.field.wide{grid-column:auto}}
</style></head><body><div class="wrap" id="app"><p class="sub">加载中…</p></div><div class="toast" id="toast"></div>
<datalist id="versions"><option value="auto"></option><option value="1.21.11"></option><option value="1.21.4"></option><option value="1.20.4"></option><option value="1.20.1"></option><option value="1.19.4"></option><option value="1.18.2"></option><option value="1.16.5"></option><option value="1.12.2"></option><option value="1.8.9"></option></datalist>
<script>
var renderedIds = "";
function fmtTime(ts){ if(!ts) return "—"; var d=new Date(ts); var p=function(n){return (n<10?"0":"")+n;}; return p(d.getMonth()+1)+"-"+p(d.getDate())+" "+p(d.getHours())+":"+p(d.getMinutes())+":"+p(d.getSeconds()); }
function esc(s){ return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;"); }
function statusText(st){ return st==="online" ? "在线" : st==="reconnecting" ? "重连中" : "离线"; }
function toast(message,isError){
  var el=document.getElementById("toast");
  el.textContent=message;
  el.className="toast show" + (isError ? " error" : "");
  clearTimeout(window.__toastTimer);
  window.__toastTimer=setTimeout(function(){ el.className="toast"; },3600);
}
async function api(method,url,body){
  var options={method:method,headers:{"Content-Type":"application/json"}};
  if(body!==undefined) options.body=JSON.stringify(body);
  var r=await fetch(url,options);
  var j=await r.json().catch(function(){ return {}; });
  if(!r.ok || j.ok===false) throw new Error(j.error || ("请求失败 HTTP " + r.status));
  return j;
}
function field(label,name,value,type,wide,extra){
  return '<div class="field' + (wide ? ' wide' : '') + '"><label>' + esc(label) + '</label>'
    + '<input data-field="' + esc(name) + '" type="' + esc(type || 'text') + '" value="' + esc(value) + '" ' + (extra || '') + '></div>';
}
function authField(value){
  return '<div class="field"><label>auth 登录方式</label><select data-field="auth">'
    + '<option value="offline"' + (value==="offline" ? ' selected' : '') + '>offline 离线</option>'
    + '<option value="microsoft"' + (value==="microsoft" ? ' selected' : '') + '>microsoft 正版</option>'
    + '</select></div>';
}
function configForm(b,prefix){
  var apiKeyPlaceholder=b.ApiKeyConfigured ? '已配置，留空不修改' : '可为空；填了会启动/重连前自动读端口';
  var html='<div class="form" data-form="' + esc(prefix) + '">'
    + field('id 唯一标识','id',b.id,'text',false,'autocomplete="off"')
    + field('username 用户名 / 微软邮箱','username',b.username,'text',false,'autocomplete="off"')
    + field('host 服务器地址','host',b.host,'text',true,'autocomplete="off" placeholder="example.com；填 ServerId+ApiKey 时可空"')
    + field('port 端口','port',b.port,'number',false,'min="1" max="65535" step="1"')
    + field('version 版本','version',b.version,'text',false,'list="versions" autocomplete="off"')
    + authField(b.auth)
    + field('ServerId 服务器 ID（可空）','ServerId',b.ServerId || '','text',false,'autocomplete="off" placeholder="例如 3564044"')
    + field('ApiKey API 令牌（可空）','ApiKey','','password',false,'autocomplete="new-password" placeholder="' + esc(apiKeyPlaceholder) + '"')
    + '<div class="field"><label>关机自动启动</label><input data-field="AutoWake" type="checkbox"' + (b.AutoWake ? ' checked' : '') + ' style="width:auto;justify-self:start"></div>';
  if(prefix==='edit' && b.ApiKeyConfigured){
    html += '<div class="field"><label>清除 ApiKey</label><input data-clear-apikey type="checkbox" style="width:auto;justify-self:start"></div>';
  }
  return html + '</div>';
}
function botCard(b){
  var html='<section class="card" data-card="' + esc(b.id) + '"><h2><span data-role="title">' + esc(b.username) + '</span> <span class="id">' + esc(b.id) + '</span>'
    + '<span class="status ' + esc(b.status) + '" data-role="status">' + statusText(b.status) + '</span></h2>';
  html += '<div class="meta"><span>服务器 <b data-role="server">' + esc(b.host + ':' + b.port) + '</b></span>'
    + '<span>版本 <b data-role="version">' + esc(b.version) + '</b></span>'
    + '<span>登录 <b data-role="auth">' + esc(b.auth) + '</b></span>'
    + '<span>ServerId <b data-role="serverId">' + esc(b.ServerId || '—') + '</b></span>'
    + '<span>ApiKey <b data-role="apiKeyConfigured">' + (b.ApiKeyConfigured ? '已配置' : '未配置') + '</b></span>'
    + '<span>关机自动启动 <b data-role="autoWake">' + (b.AutoWake ? '开' : '关') + '</b></span>'
    + '<span>重连 <b data-role="reconnects">' + esc(b.reconnects) + ' 次</b></span>'
    + '<span>上次在线 <b data-role="lastOnline">' + fmtTime(b.lastOnline) + '</b></span></div>';
  html += '<p class="note auth" data-role="authMessage"' + (b.authMessage ? '' : ' style="display:none"') + '>' + esc(b.authMessage || '') + '</p>';
  html += '<p class="note warn" data-role="lastEvent"' + (b.lastEvent ? '' : ' style="display:none"') + '>' + esc(b.lastEvent || '') + '</p>';
  html += configForm(b,'edit');
  html += '<div class="actions"><button data-action="save" data-id="' + esc(b.id) + '">保存并重连</button>'
    + '<button class="ghost" data-action="reconnect" data-id="' + esc(b.id) + '">立即重连</button>'
    + '<button class="danger" data-action="delete" data-id="' + esc(b.id) + '">删除账号</button></div></section>';
  return html;
}
function render(j){
  var bots=j.bots || [];
  renderedIds=bots.map(function(b){return b.id;}).join('|');
  var online=bots.filter(function(b){return b.status==="online";}).length;
  var html='<header><div><h1>MC <span>挂机机器人</span></h1>'
    + '<p class="sub">mineflayer 多账号防挂机 · 配置保存在本地文件 · 测试阶段未加管理密码 · 上次刷新 ' + fmtTime(Date.now()) + '</p></div>'
    + '<div style="display:flex;gap:10px;align-items:center"><span class="pill"><span class="dot ' + (online===bots.length && bots.length ? 'on' : 'off') + '"></span>' + online + ' / ' + bots.length + ' 在线</span>'
    + '<button class="ghost" data-action="refresh">刷新</button></div></header>';
  html += '<section class="card add-card"><h2>新增账号</h2><p class="sub">auth 为 microsoft 时，username 填微软账号邮箱；首次连接会在对应卡片显示设备授权提示。</p>'
    + configForm({id:'',host:'',port:25565,username:'',version:'1.21.11',auth:'offline',ServerId:'',ApiKeyConfigured:false,AutoWake:false},'add')
    + '<div class="actions"><button data-action="add">新增并连接</button></div></section>';
  if(bots.length){
    html += '<div class="grid">' + bots.map(botCard).join('') + '</div>';
  } else {
    html += '<section class="card empty">当前没有账号，使用上面的表单新增。</section>';
  }
  document.getElementById('app').innerHTML=html;
}
function updateStatus(j){
  var bots=j.bots || [];
  var ids=bots.map(function(b){return b.id;}).join('|');
  if(ids!==renderedIds){ render(j); return; }
  bots.forEach(function(b){
    var card=document.querySelector('[data-card="' + CSS.escape(b.id) + '"]');
    if(!card) return;
    var status=card.querySelector('[data-role="status"]');
    status.className='status ' + b.status;
    status.textContent=statusText(b.status);
    card.querySelector('[data-role="server"]').textContent=b.host + ':' + b.port;
    card.querySelector('[data-role="version"]').textContent=b.version;
    card.querySelector('[data-role="auth"]').textContent=b.auth;
    card.querySelector('[data-role="serverId"]').textContent=b.ServerId || '—';
    card.querySelector('[data-role="apiKeyConfigured"]').textContent=b.ApiKeyConfigured ? '已配置' : '未配置';
    card.querySelector('[data-role="autoWake"]').textContent=b.AutoWake ? '开' : '关';
    card.querySelector('[data-role="reconnects"]').textContent=b.reconnects + ' 次';
    card.querySelector('[data-role="lastOnline"]').textContent=fmtTime(b.lastOnline);
    var authMessage=card.querySelector('[data-role="authMessage"]');
    authMessage.textContent=b.authMessage || '';
    authMessage.style.display=b.authMessage ? '' : 'none';
    var lastEvent=card.querySelector('[data-role="lastEvent"]');
    lastEvent.textContent=b.lastEvent || '';
    lastEvent.style.display=b.lastEvent ? '' : 'none';
  });
}
async function load(force){
  try{
    var j=await api('GET','/api/status');
    if(force || !renderedIds) render(j); else updateStatus(j);
  }catch(e){
    if(force || !renderedIds) document.getElementById('app').innerHTML='<p class="sub">加载失败：' + esc(e.message) + '</p>';
  }
}
function collect(container){
  var result={};
  container.querySelectorAll('[data-field]').forEach(function(input){
    result[input.getAttribute('data-field')]=input.type==='checkbox' ? input.checked : input.value.trim();
  });
  result.port=Number(result.port);
  var clearApiKey=container.querySelector('[data-clear-apikey]');
  if(clearApiKey && clearApiKey.checked) result.ApiKey=null;
  return result;
}
async function runButton(button,fn,success){
  button.disabled=true;
  try{
    await fn();
    toast(success,false);
    await load(true);
  }catch(e){
    toast(e.message,true);
  }finally{
    button.disabled=false;
  }
}
document.addEventListener('click',function(event){
  var button=event.target.closest('button[data-action]');
  if(!button) return;
  var action=button.getAttribute('data-action');
  var id=button.getAttribute('data-id');
  if(action==='refresh'){ load(true); return; }
  if(action==='add'){
    var addCard=button.closest('.card');
    runButton(button,function(){ return api('POST','/api/bots',collect(addCard)); },'账号已新增，正在连接');
    return;
  }
  if(action==='save'){
    var card=button.closest('.card');
    runButton(button,function(){ return api('PUT','/api/bots/' + encodeURIComponent(id),collect(card)); },'配置已保存');
    return;
  }
  if(action==='reconnect'){
    runButton(button,function(){ return api('POST','/api/bots/' + encodeURIComponent(id) + '/reconnect',{}); },'已触发重连');
    return;
  }
  if(action==='delete'){
    if(!confirm('确定删除账号 ' + id + ' 吗？bot 会立即停止。')) return;
    runButton(button,function(){ return api('DELETE','/api/bots/' + encodeURIComponent(id)); },'账号已删除');
  }
});
load(true);
setInterval(function(){ load(false); },15000);
</script></body></html>`;

function createApp(options = {}) {
  const dataDir = options.dataDir || chooseDataDir();
  const configFile = options.configFile || path.join(dataDir, 'bots.json');
  const authDir = options.authDir || path.join(dataDir, 'auth');
  const botFactory = options.botFactory || ((botOptions) => mineflayer.createBot(botOptions));
  const reconnectDelayMs = options.reconnectDelayMs || 15000;
  const socketReconnectDelayMs = options.socketReconnectDelayMs || 25000;
  const connectTimeoutMs = options.connectTimeoutMs == null ? 60000 : options.connectTimeoutMs;
  const falixFetch = options.falixFetch || globalThis.fetch;
  const falixApiBase = options.falixApiBase || 'https://client.falixnodes.net/api/v2';
  const minestratorFetch = options.minestratorFetch || falixFetch;
  const minestratorApiBase = options.minestratorApiBase || 'https://mine.sttr.io';
  const wakeCooldownMs = options.wakeCooldownMs == null ? 5 * 60 * 1000 : options.wakeCooldownMs;
  const wakeWaitMs = options.wakeWaitMs == null ? 5000 : options.wakeWaitMs;
  const loaded = loadConfigs(configFile, options.seedConfigs);
  let configs = loaded.configs;
  const runtimes = new Map();
  let mutationQueue = Promise.resolve();
  let closed = false;

  fs.mkdirSync(dataDir, { recursive: true });

  function createRuntime(config) {
    return {
      config: { ...config },
      bot: null,
      afkTimer: null,
      reconnectTimer: null,
      connectTimer: null,
      reconnecting: false,
      stopped: false,
      generation: 0,
      lastOnline: null,
      lastWakeAt: 0,
      lastEvent: '',
      authMessage: '',
      reconnects: 0
    };
  }

  for (const config of configs) {
    runtimes.set(config.id, createRuntime(config));
  }

  function statusOf(runtime) {
    const online = Boolean(runtime.bot && runtime.bot.entity);
    const { ApiKey, ...publicConfig } = runtime.config;
    return {
      ...publicConfig,
      ApiKeyConfigured: Boolean(ApiKey),
      status: online ? 'online' : runtime.reconnecting ? 'reconnecting' : 'offline',
      lastOnline: runtime.lastOnline,
      lastEvent: runtime.lastEvent,
      authMessage: runtime.authMessage,
      reconnects: runtime.reconnects
    };
  }

  function clearTimers(runtime) {
    if (runtime.afkTimer) {
      clearInterval(runtime.afkTimer);
      runtime.afkTimer = null;
    }
    if (runtime.reconnectTimer) {
      clearTimeout(runtime.reconnectTimer);
      runtime.reconnectTimer = null;
    }
    if (runtime.connectTimer) {
      clearTimeout(runtime.connectTimer);
      runtime.connectTimer = null;
    }
  }

  function stopRuntime(runtime, eventText) {
    runtime.generation += 1;
    runtime.stopped = true;
    runtime.reconnecting = false;
    clearTimers(runtime);
    if (runtime.bot) {
      const bot = runtime.bot;
      runtime.bot = null;
      try {
        if (typeof bot.quit === 'function') bot.quit();
        else if (typeof bot.end === 'function') bot.end();
      } catch (err) {
        // The connection may already be closed.
      }
    }
    if (eventText) runtime.lastEvent = eventText;
  }

  function scheduleReconnect(runtime, generation, delay) {
    if (
      closed ||
      runtime.stopped ||
      runtime.generation !== generation ||
      runtime.reconnectTimer ||
      !runtimes.has(runtime.config.id)
    ) {
      return;
    }
    runtime.reconnecting = true;
    runtime.reconnects += 1;
    runtime.reconnectTimer = setTimeout(() => {
      runtime.reconnectTimer = null;
      runtime.reconnecting = false;
      startRuntime(runtime);
    }, delay);
  }

  function startAfk(runtime, generation) {
    if (runtime.afkTimer) clearInterval(runtime.afkTimer);
    runtime.afkTimer = setInterval(() => {
      if (
        runtime.stopped ||
        runtime.generation !== generation ||
        !runtime.bot ||
        !runtime.bot.entity
      ) {
        return;
      }
      const bot = runtime.bot;
      try {
        const yaw = bot.entity.yaw + (Math.random() * 0.8 - 0.4);
        const pitch = Math.max(
          -1,
          Math.min(1, bot.entity.pitch + (Math.random() * 0.4 - 0.2))
        );
        bot.look(yaw, pitch, true);
        bot.setControlState('forward', true);
        bot.setControlState('sprint', Math.random() > 0.6);
        setTimeout(() => {
          if (runtime.bot === bot && runtime.generation === generation) {
            try {
              bot.setControlState('forward', false);
              bot.setControlState('sprint', false);
            } catch (err) {}
          }
        }, 1200 + Math.random() * 600);
        if (Math.random() < 0.35) {
          bot.setControlState('jump', true);
          setTimeout(() => {
            if (runtime.bot === bot && runtime.generation === generation) {
              try { bot.setControlState('jump', false); } catch (err) {}
            }
          }, 80);
        }
        if (Math.random() < 0.4) bot.swingArm('right');
      } catch (err) {
        runtime.lastEvent = `防挂机异常：${err.message || err}`;
        console.error(`[${runtime.config.id}] [ERROR] 防挂机异常:`, err.message || err);
      }
    }, 18000 + Math.floor(Math.random() * 4000));
  }

  function isMineStratorBot(config) {
    // Hardcoded for now: the third bot is the MineStrator free server.
    return config.id === 'minestrator' || config.ServerId === '526373';
  }

  async function wakeMineStrator(runtime, generation) {
    const config = runtime.config;
    if (!config.AutoWake || !config.ServerId || !config.ApiKey) return false;
    if (typeof minestratorFetch !== 'function') {
      throw new Error('当前 Node 环境不支持 fetch');
    }

    const now = Date.now();
    if (runtime.lastWakeAt && now - runtime.lastWakeAt < wakeCooldownMs) {
      return false;
    }
    runtime.lastWakeAt = now;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await minestratorFetch(
        `${minestratorApiBase}/server/${encodeURIComponent(config.ServerId)}/poweraction`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${Buffer.from(config.ApiKey, 'utf8').toString('base64')}`,
            Accept: 'application/json',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ poweraction: 'start' }),
          signal: controller.signal
        }
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const api = payload && payload.api ? payload.api : {};
        const message = api.message || api.description || payload.message || `HTTP ${response.status}`;
        throw new Error(message);
      }
      if (runtime.generation !== generation || runtime.stopped) return false;
      runtime.lastEvent = '已发送关机自动启动请求，等待服务器启动';
      console.log(`[${config.id}] [MineStrator API] 已发送 start 开机请求`);
      if (wakeWaitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, wakeWaitMs));
      }
      return true;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function refreshFalixAllocation(runtime, generation) {
    const config = runtime.config;
    if (!config.ServerId || !config.ApiKey) return;
    if (typeof falixFetch !== 'function') {
      throw new Error('当前 Node 环境不支持 fetch');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await falixFetch(
        `${falixApiBase}/servers/${encodeURIComponent(config.ServerId)}/ports`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${config.ApiKey}`,
            Accept: 'application/json'
          },
          signal: controller.signal
        }
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = payload && payload.error && payload.error.message
          ? payload.error.message
          : `HTTP ${response.status}`;
        throw new Error(message);
      }

      const ports = Array.isArray(payload.data) ? payload.data : [];
      const primary = ports.find((item) => item && item.is_primary) || ports[0];
      if (!primary) throw new Error('Falix API 没有返回开放端口');

      const host = String(primary.display_address || primary.ip_alias || primary.ip || '').trim();
      const port = Number(primary.port);
      if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Falix API 返回的 host/port 不完整');
      }

      if (runtime.generation !== generation || runtime.stopped) return;
      if (config.host !== host || config.port !== port) {
        console.log(`[${config.id}] [Falix API] 主地址更新为 ${host}:${port}`);
        config.host = host;
        config.port = port;
        configs = configs.map((item) => (item.id === config.id ? { ...config } : item));
        try {
          saveConfigs(configFile, configs);
        } catch (err) {
          console.warn(`[${config.id}] [配置] 自动更新的 host/port 写入本地文件失败:`, err.message);
        }
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  async function startRuntime(runtime) {
    if (closed || runtime.stopped || !runtimes.has(runtime.config.id)) return;
    clearTimers(runtime);
    runtime.reconnecting = false;
    runtime.authMessage = '';
    const generation = ++runtime.generation;

    try {
      if (isMineStratorBot(runtime.config)) {
        await wakeMineStrator(runtime, generation);
      } else {
        await refreshFalixAllocation(runtime, generation);
      }
    } catch (err) {
      if (runtime.generation !== generation || runtime.stopped) return;
      if (isMineStratorBot(runtime.config)) {
        runtime.lastEvent = `MineStrator 自动启动失败，继续尝试连接：${err.message || err}`;
        console.error(`[${runtime.config.id}] [MineStrator API] 自动启动失败:`, err.message || err);
      } else {
        runtime.lastEvent = `Falix API 读取端口失败，使用现有 host/port：${err.message || err}`;
        console.error(`[${runtime.config.id}] [Falix API] 读取端口失败:`, err.message || err);
      }
    }

    if (closed || runtime.stopped || runtime.generation !== generation || !runtimes.has(runtime.config.id)) return;
    const config = runtime.config;
    if (!config.host) {
      runtime.lastEvent = 'host 为空，且 Falix API 未能自动获取服务器地址';
      scheduleReconnect(runtime, generation, reconnectDelayMs);
      return;
    }
    const botOptions = {
      host: config.host,
      port: config.port,
      username: config.username,
      version: resolveBotVersion(config.version),
      auth: config.auth
    };

    if (config.auth === 'microsoft') {
      fs.mkdirSync(authDir, { recursive: true });
      botOptions.profilesFolder = authDir;
      botOptions.onMsaCode = (data) => {
        if (runtime.generation !== generation || runtime.stopped) return;
        const uri = data && (data.verification_uri || data.verificationUri || 'https://www.microsoft.com/link');
        const code = data && (data.user_code || data.userCode || '');
        runtime.authMessage = code
          ? `微软授权：打开 ${uri}，输入代码 ${code}`
          : `微软授权：打开 ${uri} 完成登录`;
        runtime.lastEvent = '等待微软设备授权';
        console.log(`[${config.id}] ${runtime.authMessage}`);
      };
    }

    console.log(`[${config.id}] [正在连接] ${config.host}:${config.port} 用户: ${config.username} 版本: ${config.version} 登录: ${config.auth}`);

    let bot;
    try {
      bot = botFactory(botOptions);
    } catch (err) {
      runtime.lastEvent = `初始化失败：${err.message || err}`;
      console.error(`[${config.id}] [错误] 初始化失败:`, err.message || err);
      scheduleReconnect(runtime, generation, 20000);
      return;
    }

    runtime.bot = bot;

    if (connectTimeoutMs > 0) {
      runtime.connectTimer = setTimeout(() => {
        runtime.connectTimer = null;
        if (runtime.generation !== generation || runtime.stopped || runtime.bot !== bot) return;
        if (bot.entity) return;
        console.warn(`[${config.id}] [⚠️ 连接超时] ${Math.round(connectTimeoutMs / 1000)} 秒未进入服务器，强制断开重连`);
        runtime.lastEvent = `连接超时：${Math.round(connectTimeoutMs / 1000)} 秒未进入服务器，自动重连`;
        runtime.bot = null;
        try {
          if (typeof bot.quit === 'function') bot.quit();
          else if (typeof bot.end === 'function') bot.end();
        } catch (err) {
          // The connection may already be closed.
        }
        scheduleReconnect(runtime, generation, reconnectDelayMs);
      }, connectTimeoutMs);
    }

    bot.on('login', () => {
      if (runtime.generation !== generation || runtime.stopped) return;
      runtime.lastEvent = '已登录，等待进入世界';
      runtime.authMessage = '';
    });

    bot.on('spawn', () => {
      if (runtime.generation !== generation || runtime.stopped) return;
      if (runtime.connectTimer) {
        clearTimeout(runtime.connectTimer);
        runtime.connectTimer = null;
      }
      console.log(`[${config.id}] [✔ 成功] ${bot.username || config.username} 已进入服务器。强化防挂机已启动。`);
      runtime.reconnecting = false;
      runtime.lastOnline = Date.now();
      runtime.lastEvent = '';
      runtime.authMessage = '';
      startAfk(runtime, generation);
    });

    bot.on('end', (reason) => {
      if (runtime.generation !== generation || runtime.stopped) return;
      if (runtime.bot !== bot) return;
      if (runtime.connectTimer) {
        clearTimeout(runtime.connectTimer);
        runtime.connectTimer = null;
      }
      console.log(`[${config.id}] [❌ 掉线] 原因: ${reason}`);
      runtime.lastEvent = `掉线：${String(reason)}`;
      if (runtime.afkTimer) {
        clearInterval(runtime.afkTimer);
        runtime.afkTimer = null;
      }
      runtime.bot = null;
      const delay =
        reason === 'socketClosed' || String(reason).includes('location')
          ? socketReconnectDelayMs
          : reconnectDelayMs;
      scheduleReconnect(runtime, generation, delay);
    });

    bot.on('error', (err) => {
      if (runtime.generation !== generation || runtime.stopped) return;
      const message = err && err.message ? err.message : String(err);
      console.error(`[${config.id}] [⚠️ 网络错误]:`, message);
      runtime.lastEvent = `网络错误：${message}`;
    });

    bot.on('kicked', (reason) => {
      if (runtime.generation !== generation || runtime.stopped) return;
      console.warn(`[${config.id}] [被踢出]`, reason);
      runtime.lastEvent = `被踢出：${String(reason)}`;
    });
  }

  function startAll() {
    let index = 0;
    for (const runtime of runtimes.values()) {
      runtime.stopped = false;
      const delay = options.startDelayMs == null ? 3000 + index * 2500 : options.startDelayMs;
      runtime.reconnectTimer = setTimeout(() => {
        runtime.reconnectTimer = null;
        startRuntime(runtime);
      }, delay);
      index += 1;
    }
  }

  function mutate(operation) {
    const run = mutationQueue.then(operation, operation);
    mutationQueue = run.catch(() => {});
    return run;
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.get('/', (req, res) => {
    res.type('html').send(DASHBOARD_HTML);
  });

  app.get('/api/status', (req, res) => {
    res.json({
      ok: true,
      message: 'Minecraft Multi-AFK 容器正在运行中...',
      configSource: loaded.source,
      maxBots: MAX_BOTS,
      bots: [...runtimes.values()].map(statusOf)
    });
  });

  app.get('/health', (req, res) => {
    res.json({ ok: true, botCount: runtimes.size });
  });

  app.post('/api/bots', async (req, res) => {
    try {
      const result = await mutate(() => {
        const config = normalizeBot(req.body);
        if (runtimes.has(config.id)) throw new Error(`id 已存在：${config.id}`);
        const nextConfigs = normalizeBotList([...configs, config]);
        saveConfigs(configFile, nextConfigs);
        configs = nextConfigs;
        const runtime = createRuntime(config);
        runtimes.set(config.id, runtime);
        startRuntime(runtime);
        return statusOf(runtime);
      });
      res.status(201).json({ ok: true, bot: result });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message || String(err) });
    }
  });

  app.put('/api/bots/:id', async (req, res) => {
    try {
      const result = await mutate(() => {
        const originalId = req.params.id;
        const runtime = runtimes.get(originalId);
        if (!runtime) {
          const err = new Error(`账号不存在：${originalId}`);
          err.statusCode = 404;
          throw err;
        }
        const input = { ...(req.body || {}) };
        if (input.ApiKey === '' && runtime.config.ApiKey) {
          input.ApiKey = runtime.config.ApiKey;
        }
        const config = normalizeBot(input);
        if (config.id !== originalId && runtimes.has(config.id)) {
          throw new Error(`id 已存在：${config.id}`);
        }
        const nextConfigs = normalizeBotList(
          configs.map((item) => (item.id === originalId ? config : item))
        );
        saveConfigs(configFile, nextConfigs);
        configs = nextConfigs;

        const connectionChanged = connectionKey(runtime.config) !== connectionKey(config);
        const autoWakeEnabled = !runtime.config.AutoWake && config.AutoWake;
        if (config.id !== originalId) {
          runtimes.delete(originalId);
          runtimes.set(config.id, runtime);
        }
        runtime.config = { ...config };
        if (connectionChanged) {
          stopRuntime(runtime, '配置已更新，正在按新配置重连');
          runtime.stopped = false;
          runtime.reconnects = 0;
          startRuntime(runtime);
        } else if (autoWakeEnabled && !(runtime.bot && runtime.bot.entity)) {
          stopRuntime(runtime, '关机自动启动已开启，正在尝试启动服务器');
          runtime.stopped = false;
          runtime.lastWakeAt = 0;
          startRuntime(runtime);
        }
        return statusOf(runtime);
      });
      res.json({ ok: true, bot: result });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message || String(err) });
    }
  });

  app.delete('/api/bots/:id', async (req, res) => {
    try {
      await mutate(() => {
        const id = req.params.id;
        const runtime = runtimes.get(id);
        if (!runtime) {
          const err = new Error(`账号不存在：${id}`);
          err.statusCode = 404;
          throw err;
        }
        const nextConfigs = configs.filter((item) => item.id !== id);
        saveConfigs(configFile, nextConfigs);
        configs = nextConfigs;
        stopRuntime(runtime, '账号已删除');
        runtimes.delete(id);
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message || String(err) });
    }
  });

  app.post('/api/bots/:id/reconnect', async (req, res) => {
    try {
      const result = await mutate(() => {
        const runtime = runtimes.get(req.params.id);
        if (!runtime) {
          const err = new Error(`账号不存在：${req.params.id}`);
          err.statusCode = 404;
          throw err;
        }
        stopRuntime(runtime, '手动重连中');
        runtime.stopped = false;
        startRuntime(runtime);
        return statusOf(runtime);
      });
      res.json({ ok: true, bot: result });
    } catch (err) {
      res.status(err.statusCode || 400).json({ ok: false, error: err.message || String(err) });
    }
  });

  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      res.status(400).json({ ok: false, error: '请求 JSON 格式不正确' });
      return;
    }
    next(err);
  });

  if (options.autoStart !== false) {
    startAll();
  }

  return {
    app,
    configFile,
    dataDir,
    getConfigs: () => configs.map((config) => ({ ...config })),
    getStatus: () => [...runtimes.values()].map(statusOf),
    startAll,
    close: () => {
      closed = true;
      for (const runtime of runtimes.values()) {
        stopRuntime(runtime);
      }
    }
  };
}

if (require.main === module) {
  const port = process.env.PORT || 3000;
  const instance = createApp();
  console.log(`[配置] 本地配置文件: ${instance.configFile}`);
  console.log(`[配置] 共加载 ${instance.getConfigs().length} 个账号:`);
  for (const config of instance.getConfigs()) {
    console.log(`  - [${config.id}] ${config.username} @ ${config.host}:${config.port} (v${config.version}, ${config.auth})`);
  }
  const server = instance.app.listen(port, '0.0.0.0', () => {
    console.log(`网页服务已成功绑定端口: ${port}`);
  });

  const shutdown = (signal) => {
    console.log(`\n收到 ${signal}，正在关闭所有机器人...`);
    instance.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

module.exports = {
  DEFAULT_BOTS,
  MAX_BOTS,
  createApp,
  loadConfigs,
  normalizeBot,
  normalizeBotList,
  resolveBotVersion,
  saveConfigs,
  seedConfigsFromEnv
};
