import { registerIsolatedAccount, authenticatedFetch } from "./test-support/account.mjs";
import {spawn} from 'node:child_process';
import {readFile,writeFile,mkdir,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {getAiConfig} from '../server/config.mjs';

const project=fileURLToPath(new URL('../',import.meta.url));
if(!getAiConfig().apiKey)throw new Error('请先在本机配置有效密钥；本工具会调用真实模型，最多5次模型操作，不自动重试。');
const runId=new Date().toISOString().replace(/[:.]/g,'-');
const directory=join(project,'data','midterm','browser-live',runId);
await mkdir(directory,{recursive:true});
const temporary=await mkdtemp(join(tmpdir(),'wanderly-browser-live-'));
const report={date:new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date()),runId,mode:'live',mockUpstream:false,configuration:{model:getAiConfig().model,reasoningEffort:getAiConfig().reasoningEffort,timeoutMs:getAiConfig().timeoutMs},maximumModelOperations:5,automaticRetries:0,steps:[],screenshots:[],status:'running',semanticReview:'pending',scope:'真实浏览器操作和本地API，模型使用DeepSeek真实接口。路线、价格和修改语义仍需逐例核对。'};
let server,chrome,socket,sessionId,id=0;
const pending=new Map();const dialogs=[];const errors=[];
const redact=value=>String(value).replaceAll(getAiConfig().apiKey,'[REDACTED]');
const checkpoint=()=>writeFile(join(directory,'真实浏览器记录.json'),redact(JSON.stringify(report,null,2)),'utf8');
function launch(executable,args,options={}){const child=spawn(executable,args,{windowsHide:true,stdio:['ignore','pipe','pipe'],...options});child.stderr.on('data',()=>{});return child;}
function rpc(method,params={},target=sessionId){return new Promise((resolve,reject)=>{const requestId=++id;pending.set(requestId,{resolve,reject});socket.send(JSON.stringify({id:requestId,method,params,...(target?{sessionId:target}:{})}));});}
const deadline=setTimeout(()=>{report.status='failed';report.error='真实浏览器流程超过6分钟，已停止，未自动重试';void checkpoint().finally(()=>{if(chrome)chrome.kill();if(server)server.kill();process.exit(1);});},360000);
try{
 await checkpoint();
 console.log('真实浏览器流程：最多5次模型操作，不自动重试，使用临时数据库。');
 server=launch(process.execPath,['server/index.mjs'],{cwd:project,env:{...process.env,PORT:'0',TRAVEL_AGENT_HOST:'127.0.0.1',DATABASE_PATH:join(temporary,'live.db'),UPLOADS_PATH:join(temporary,'uploads')}});
 const base=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('本地服务启动超时')),10000);server.once('error',e=>{clearTimeout(timer);reject(e);});server.stdout.on('data',c=>{const m=String(c).match(/http:\/\/127\.0\.0\.1:\d+/);if(m){clearTimeout(timer);resolve(m[0]);}});});
 const profile=join(temporary,'chrome-profile');await mkdir(profile);
 chrome=launch(process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',['--headless','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank']);
 let endpoint;
 for(let i=0;i<100;i++){try{const [port,path]=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).trim().split('\n');endpoint='ws://127.0.0.1:'+port+path;break;}catch{}await new Promise(r=>setTimeout(r,100));}
 assert.ok(endpoint,'Chrome未能启动');socket=new WebSocket(endpoint);
 await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
 socket.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(new Error(JSON.stringify(m.error))):p.resolve(m.result);}if(m.method==='Page.javascriptDialogOpening'){dialogs.push(m.params.message);void rpc('Page.handleJavaScriptDialog',{accept:true});}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);});
 const {targetId}=await rpc('Target.createTarget',{url:'about:blank'},null);({sessionId}=await rpc('Target.attachToTarget',{targetId,flatten:true},null));
 const evaluate=async expression=>{const r=await rpc('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
 const fill=(selector,value)=>evaluate(`document.querySelector(${JSON.stringify(selector)}).value=${JSON.stringify(value)}`);
 const step=async(label,action)=>{const started=Date.now();console.log(label);await action();report.steps.push({step:label,status:'passed',durationMs:Date.now()-started});await checkpoint();};
 const until=async(expression,limit=Math.max(110000,getAiConfig().timeoutMs*2+15000))=>{const started=Date.now();while(Date.now()-started<limit){if(dialogs.length)throw new Error(dialogs.at(-1));if(await evaluate(expression))return;await new Promise(r=>setTimeout(r,200));}throw new Error('等待页面结果超时');};
 const screenshot=async filename=>{const shot=await rpc('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(directory,filename),Buffer.from(shot.data,'base64'));report.screenshots.push(filename);await checkpoint();};
 const cookie=await registerIsolatedAccount(base);
 const api=async path=>{const r=await authenticatedFetch(cookie,base+path,{signal:AbortSignal.timeout(10000)});const body=await r.json();assert.ok(r.ok,body.error);return body;};
 const current=async()=>(await api('/api/trips')).trips[0];
 await rpc('Page.enable');await rpc('Runtime.enable');await rpc('Network.enable');await rpc('Network.setBlockedURLs',{urls:['https://*']});
 await rpc('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});
 await rpc('Network.setCookie',{name:'wanderly_session',value:cookie.split('=')[1],url:base,httpOnly:true});
 await rpc('Page.navigate',{url:base});await until('document.readyState==="complete"',10000);
 await step('真实解析缺少人数的需求，显示追问',async()=>{
  await click('#start');await until('document.getElementById("app").classList.contains("active")',10000);await fill('.ask-box textarea','从上海去苏州玩两天，喜欢园林，节奏轻松，人均预算1000元。');await click('#makePlan');
  await until('document.getElementById("brief").classList.contains("active") && document.getElementById("confirmPlan").disabled');
  assert.equal((await api('/api/trips')).trips.length,0);await screenshot('01_真实追问人数.png');
 });
 await step('补充人数并编辑确认卡',async()=>{
  await fill('#followupPrompt','两个人');await click('#sendFollowup');await until('!document.getElementById("confirmPlan").disabled');
  await click('#toggleBriefEdit');await fill('#editDestinations','杭州');await fill('#editBudget','1500');await evaluate('document.getElementById("briefEditor").requestSubmit()');
  await screenshot('02_真实确认卡.png');
 });
 await step('按最新确认信息真实生成并保存杭州行程',async()=>{
  await click('#confirmPlan');await until('document.getElementById("itinerary").classList.contains("active")');
  report.generated=await current();assert.deepEqual(report.generated.destinations,['杭州']);assert.equal(report.generated.budget.perPerson,1500);assert.equal(report.generated.travelers.count,2);assert.ok(report.generated.itinerary.every(day=>day.city.includes('杭州')));
  await screenshot('03_真实生成行程.png');
 });
 await step('真实修改第二天，保留第一天和一个锁定活动',async()=>{
  await click('#lockDay');await until('document.getElementById("lockDay").textContent.includes("解锁")',10000);
  await click('[data-day="2"]');await click('#activityList [data-activity-id]');await until('document.querySelector("#activityList [data-activity-id]").textContent.includes("已锁定")',10000);
  report.before=await current();const locked=report.before.itinerary[1].activities[0];
  report.instruction='只调整第二天，保留锁定活动，将一个未锁定的室外活动替换为适合的室内参观，减少步行。';
  await click('#adjustDay');await fill('#revisionInstruction',report.instruction);await click('#submitRevision');await until('document.getElementById("revisionModal").hidden && !document.getElementById("revisionNotice").hidden');
  report.after=await current();assert.deepEqual(report.after.itinerary[0],report.before.itinerary[0]);assert.deepEqual(report.after.itinerary[1].activities.find(a=>a.id===locked.id),locked);
  const strip=value=>JSON.stringify(value,(key,val)=>['id','locked'].includes(key)?undefined:val);
  assert.notEqual(strip(report.after.itinerary[1]),strip(report.before.itinerary[1]));
  report.revisions=(await api(`/api/trips/${report.after.id}/revisions`)).revisions;assert.equal(report.revisions.length,1);
  await screenshot('04_真实锁定后修改.png');
 });
 await step('保存并刷新，恢复同一份行程',async()=>{
  await click('#itinerary .save');await until('document.querySelector("#itinerary .save").textContent.includes("已保存")',10000);
  const saved=await current();await rpc('Page.reload');await until('document.getElementById("itinerary").classList.contains("active")',15000);
  report.restored=await current();assert.ok(isDeepStrictEqual(saved,report.restored));assert.deepEqual(errors,[]);assert.deepEqual(dialogs,[]);
  await screenshot('05_真实保存恢复.png');
 });
 report.status='structure_passed';
}catch(error){report.status='failed';report.error=redact(error.message);process.exitCode=1;}
finally{
 clearTimeout(deadline);await checkpoint();
 if(socket&&socket.readyState===WebSocket.OPEN){try{await rpc('Browser.close',{},null);}catch{}socket.close();}
 for(const child of [chrome,server])if(child&&child.exitCode===null)child.kill();
 console.log(JSON.stringify({status:report.status,steps:report.steps.length,error:report.error,report:join(directory,'真实浏览器记录.json')}));
}
