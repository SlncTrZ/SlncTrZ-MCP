/** SAC lifecycle owner page. Read-only stats plus CSRF-protected retirement. */

import type { ServerResponse } from "node:http";
import { dashboardChrome, dashboardCss, dashboardEnd, dashboardScript } from "./dashboard-shell.js";
import { ownerSessionMarkup, ownerSessionScript } from "./dashboard-session.js";

export const SAC_OWNER_PAGE_PATH = "/agents-chat/agents";
export const SAC_OWNER_API_BASE = "/owner/api/sac";

export function sacPageHtml(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SlncTrZ Agents Chat | SAC agents</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100dvh;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;line-height:1.5;-webkit-font-smoothing:antialiased}
button,a{font:inherit}button:focus-visible,a:focus-visible{outline:3px solid color-mix(in srgb,var(--focus) 55%,transparent);outline-offset:2px}
.hidden{display:none!important}.shell{max-width:76rem;margin:auto;padding:2rem 1rem 3rem}
.hero{display:flex;align-items:end;justify-content:space-between;gap:1rem;margin:0 0 1rem}.hero h1{font-size:1.65rem;line-height:1.2;margin:.1rem 0 .35rem;letter-spacing:-.015em}.hero p{margin:0;color:var(--muted);max-width:48rem;font-size:.9rem}
.nav{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}.nav a,.action{display:inline-flex;align-items:center;justify-content:center;min-height:2.35rem;text-decoration:none;border:1px solid var(--line);background:var(--surface);color:var(--text);border-radius:9px;padding:.5rem .75rem;font-weight:650;font-size:.82rem;cursor:pointer;white-space:nowrap;transition:transform .15s ease,border-color .15s ease,background .15s ease}.nav a:hover,.action:hover{border-color:var(--line-strong)}.nav a:active,.action:active{transform:translateY(1px)}
.action.primary{background:var(--accent);border-color:var(--accent);color:#f8fbff}.action.danger{color:var(--bad)}.action[disabled]{cursor:not-allowed;opacity:.48}
.notice{padding:1rem;border:1px solid var(--line);border-radius:12px;background:var(--surface);color:var(--muted);font-size:.86rem}.notice strong{color:var(--text)}.error{border-color:#e8a9b2;background:#fff1f2;color:#8f1f31}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:.75rem;margin:0 0 1rem}.stat{min-width:0;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:.9rem 1rem}.stat-label{display:block;color:var(--muted);font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase}.stat-value{display:block;margin-top:.2rem;font-size:1.55rem;font-weight:720;line-height:1.1;font-variant-numeric:tabular-nums}.stat-note{display:block;margin-top:.25rem;color:var(--muted);font-size:.76rem}
.layout{display:grid;grid-template-columns:minmax(0,1.45fr) minmax(16rem,.85fr);gap:1rem;align-items:start}
.card{min-width:0;background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:0 1px 2px rgba(16,24,40,.04);padding:1.05rem}.card h2{margin:0;font-size:1rem}.card-head{display:flex;justify-content:space-between;gap:1rem;align-items:flex-start;margin-bottom:.7rem}.card-head p{margin:.2rem 0 0;color:var(--muted);font-size:.78rem}
.agent-list{display:flex;flex-direction:column;gap:.65rem}.agent-row{border:1px solid var(--line);border-radius:11px;padding:.8rem;background:var(--surface2)}.agent-row[data-status="retired"]{opacity:.86}
.agent-top{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap}.agent-id{font:650 .86rem ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}.agent-name{color:var(--muted);font-size:.8rem;overflow-wrap:anywhere}
.badge{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;border-radius:999px;padding:.12rem .5rem;border:1px solid var(--line)}.badge.active{color:var(--good);border-color:color-mix(in srgb,var(--good) 45%,var(--line))}.badge.retired{color:var(--muted)}
.agent-meta{margin-top:.4rem;color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.agent-stats{display:flex;flex-wrap:wrap;gap:.35rem .7rem;margin-top:.55rem;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}.agent-stats span{padding:.18rem .4rem;border-radius:6px;background:var(--surface)}
.agent-footer{display:flex;justify-content:space-between;align-items:center;gap:.75rem;margin-top:.65rem;flex-wrap:wrap}.agent-action-note{color:var(--muted);font-size:12px}
.activity{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:.55rem;max-height:34rem;overflow:auto}.activity li{border-top:1px solid var(--line);padding-top:.55rem;font-size:.78rem}.activity li:first-child{border-top:0;padding-top:0}.activity-type{font-weight:700}.activity-time{display:block;color:var(--muted);font-size:12px;margin-top:.1rem}.empty{color:var(--muted);font-size:.84rem;padding:.6rem 0}
@media(prefers-color-scheme:dark){.error{background:#35171e;border-color:#71303d;color:#f2a7b5}}
@media(max-width:900px){.stats{grid-template-columns:repeat(2,minmax(0,1fr))}.layout{grid-template-columns:1fr}}
@media(max-width:640px){.hero{align-items:start;flex-direction:column}.stats{grid-template-columns:1fr}.shell{padding-top:1rem}}
@media(prefers-reduced-motion:reduce){.nav a,.action{transition:none}.nav a:active,.action:active{transform:none}}
${dashboardCss}
</style></head><body>${dashboardChrome("debate")}<div class="shell">
${ownerSessionMarkup}
<section id="auth-required" class="notice hidden"><strong>Owner sign-in required.</strong> SAC agent lifecycle data stays private to the Owner Console session. <a href="/">Sign in at the homepage</a>, then return here.</section>
<div id="app" class="hidden">
<section class="hero"><div><div class="eyebrow">OWNER LIFECYCLE</div><h1>SAC agent lifecycle</h1><p>Monitor mailbox activity and retire inactive private agent identities. Retirement frees the active slot while preserving message history and preventing a reused agent ID from seeing old mail.</p></div><div class="nav"><a href="/agents-chat">Debates</a><button id="refresh" class="action primary" type="button">Refresh</button></div></section>
<section id="page-error" class="notice error hidden" role="alert"></section>
<section class="stats" aria-label="SAC summary">
<article class="stat"><span class="stat-label">Active agents</span><strong id="stat-active" class="stat-value">0</strong><span id="stat-capacity" class="stat-note">of 512 slots</span></article>
<article class="stat"><span class="stat-label">Retired</span><strong id="stat-retired" class="stat-value">0</strong><span class="stat-note">Historical identities kept</span></article>
<article class="stat"><span class="stat-label">Pending mail</span><strong id="stat-pending" class="stat-value">0</strong><span id="stat-pending-note" class="stat-note">Active inboxes</span></article>
<article class="stat"><span class="stat-label">Messages</span><strong id="stat-messages" class="stat-value">0</strong><span id="stat-ack" class="stat-note">0 acknowledged</span></article>
</section>
<div class="layout">
<section class="card" aria-label="SAC agents"><div class="card-head"><div><h2>Agents</h2><p>Mailbox stats are metadata only. Private message bodies are never shown here.</p></div></div><div id="agent-list" class="agent-list"></div></section>
<section class="card" aria-label="SAC recent activity"><div class="card-head"><div><h2>Recent activity</h2><p>Registrations, retirements and message events without content.</p></div></div><ol id="activity-list" class="activity"></ol></section>
</div>
</div></div>
<script>
const API='/owner/api/sac',POLL_MS=5000;
let csrf='',loadGeneration=0,pollTimer=null,ownerSession;
${ownerSessionScript}
const q=id=>document.getElementById(id);
async function api(path,opt={}){return ownerSession?ownerSession.request(path,opt,csrf):ownerApiRequest(path,opt,csrf)}
function clearError(){q('page-error').classList.add('hidden');q('page-error').textContent=''}
function showError(error){
 if(ownerSession&&!ownerSession.authenticated)return;
 const code=error&&error.code;
 const text=code==='sac_agent_not_found'?'Agent no longer exists. Refresh to see the current list.':code==='sac_agent_already_retired'?'Agent was already retired. Refresh to see the current list.':'SAC lifecycle data unavailable: '+(error&&error.message?error.message:'request failed');
 q('page-error').textContent=text;q('page-error').classList.remove('hidden')
}
function fmtTime(value){
 if(value===null||value===undefined)return 'None';
 const date=new Date(Number(value));
 return Number.isNaN(date.getTime())?'Unknown':date.toLocaleString()
}
function text(tag,className,value){
 const node=document.createElement(tag);
 if(className)node.className=className;
 if(value!==undefined)node.textContent=String(value);
 return node
}
function renderSummary(summary){
 const agents=summary&&summary.agents?summary.agents:{};
 const messages=summary&&summary.messages?summary.messages:{};
 q('stat-active').textContent=String(agents.active??0);
 q('stat-capacity').textContent='of '+String(agents.capacity??0)+' slots | '+String(agents.remaining??0)+' free';
 q('stat-retired').textContent=String(agents.retired??0);
 q('stat-pending').textContent=String(messages.pending??0);
 q('stat-pending-note').textContent=String(messages.pendingActive??0)+' active | '+String(messages.pendingRetired??0)+' retired history';
 q('stat-messages').textContent=String(messages.total??0);
 q('stat-ack').textContent=String(messages.acknowledged??0)+' acknowledged'
}
function renderAgents(agents){
 const root=q('agent-list');root.replaceChildren();
 if(!agents.length){root.appendChild(text('div','empty','No SAC agents registered.'));return}
 for(const agent of agents){
  const row=text('div','agent-row');row.dataset.agentId=String(agent.agentId);row.dataset.status=String(agent.status);
  const top=text('div','agent-top');
  top.append(text('span','agent-id',agent.agentId),text('span','badge '+String(agent.status||'active'),String(agent.status||'active')),text('span','agent-name',agent.displayName||''));
  const meta=text('div','agent-meta','Binding: '+String(agent.connectionKind||'oauth')+' | Registered '+fmtTime(agent.registeredAt)+' | Retired '+fmtTime(agent.retiredAt));
  const mailbox=agent.mailbox||{},activity=agent.activity||{};
  const stats=text('div','agent-stats');
  stats.append(text('span','','Sent '+String(mailbox.sent??0)),text('span','','Received '+String(mailbox.received??0)),text('span','','Pending inbox '+String(mailbox.pendingInbox??0)),text('span','','Acknowledged '+String(mailbox.acknowledgedInbox??0)),text('span','','Last activity '+fmtTime(activity.lastActivityAt)));
  row.append(top,meta,stats);
  const footer=text('div','agent-footer');
  if(agent.status==='active'){
   footer.appendChild(text('span','agent-action-note','Retire to free this slot. History remains private and preserved.'));
   const button=text('button','action danger','Retire');button.type='button';button.disabled=false;
   button.onclick=()=>retireAgent(agent,button);
   footer.appendChild(button)
  }else{
   footer.appendChild(text('span','agent-action-note','Retired '+fmtTime(agent.retiredAt)+'. Old mailbox is not accessible.'))
  }
  row.appendChild(footer);root.appendChild(row)
 }
}
function renderActivity(events){
 const root=q('activity-list');root.replaceChildren();
 if(!events.length){root.appendChild(text('li','empty','No activity recorded.'));return}
 for(const event of events){
  const li=document.createElement('li');
  const type=String(event.type||'activity');
  let detail='';
  if(type==='agent.registered'||type==='agent.retired')detail=String(event.agentId||'');
  else if(type==='message.sent')detail=String(event.fromAgentId||'')+' to '+String(event.toAgentId||'')+' (#'+String(event.sequence??'')+')';
  else detail=String(event.agentId||'')+' acknowledged #'+String(event.sequence??'');
  li.append(text('span','activity-type',type),document.createTextNode(' '+detail),text('span','activity-time',fmtTime(event.at)));
  root.appendChild(li)
 }
}
async function load(){
 const generation=++loadGeneration;
 const data=await api(API+'/overview');
 if(generation!==loadGeneration||!ownerSession?.authenticated)return;
 renderSummary(data.summary||{});renderAgents(Array.isArray(data.agents)?data.agents:[]);renderActivity(Array.isArray(data.activity)?data.activity:[]);ownerSession?.ready()
}
async function retireAgent(agent,button){
 if(button.disabled)return;
 if(!confirm('Retire SAC agent '+agent.agentId+'? Its active mailbox binding ends and the agent ID slot becomes reusable. Historical messages stay preserved and old mail is never exposed to a new identity. This cannot be undone.'))return;
 button.disabled=true;clearError();
 try{
  await api(API+'/agents/'+encodeURIComponent(agent.agentId)+'/retire',{method:'POST',body:'{}'});
  await load()
 }catch(error){
  showError(error);
  if(error&&(error.status===404||error.status===409)){try{await load()}catch(refreshError){showError(refreshError)}}
 }finally{button.disabled=false}
}
q('refresh').addEventListener('click',()=>{clearError();load().catch(showError)});
async function poll(){
 try{if(!document.hidden){clearError();await load()}}catch(error){showError(error)}
 finally{if(ownerSession?.authenticated&&pollTimer!==null)pollTimer=setTimeout(poll,POLL_MS)}
}
async function boot(){
 ownerSession??=createOwnerSession({contentId:'app',loginId:'auth-required',onInvalidate:()=>{loadGeneration++;clearTimeout(pollTimer);pollTimer=null},onAuthenticated:async data=>{csrf=data.csrf||'';await load();pollTimer=setTimeout(poll,POLL_MS)}});
 return ownerSession.run()
}
boot();
</script>${dashboardEnd}${dashboardScript}</body></html>`;
}

export function sendSacPage(res: ServerResponse): void {
  const payload = sacPageHtml();
  res.writeHead(200, {
    "cache-control": "no-store",
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff"
  });
  res.end(payload);
}
