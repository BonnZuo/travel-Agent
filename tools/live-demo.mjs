import {spawn} from 'node:child_process';
import {getAiConfig} from '../server/config.mjs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

if(Number(process.versions.node.split('.')[0])<24)throw new Error('需要 Node.js 24 或更新版本。');
if(!getAiConfig().apiKey)throw new Error('请先在本机 .env.local 配置 DEEPSEEK_API_KEY。密钥不要放进汇报压缩包；无密钥时可以打开真实案例回放。');
const project=fileURLToPath(new URL('../',import.meta.url));
console.log('真实联网演示：会调用当前账户的 DeepSeek API，天气也从公开服务查询。');
console.log('使用独立演示数据库；关闭窗口停止服务。费用、距离和通勤时长仍为模型估算。');
const child=spawn(process.execPath,['server/index.mjs'],{cwd:project,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,NODE_USE_ENV_PROXY:process.env.NODE_USE_ENV_PROXY || '1',PORT:'0',TRAVEL_AGENT_HOST:'127.0.0.1',DATABASE_PATH:join(project,'data','demo-live.db'),UPLOADS_PATH:join(project,'data','demo-live-uploads')}});
let opened=false;
child.stdout.on('data',chunk=>{const match=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);if(match&&!opened){opened=true;console.log('打开：'+match[0]);if(!process.argv.includes('--no-open')){const browser=spawn('rundll32.exe',['url.dll,FileProtocolHandler',match[0]],{windowsHide:true,stdio:'ignore'});browser.on('error',()=>console.log('请手动在浏览器打开上述地址。'));}}});
child.stderr.on('data',chunk=>process.stderr.write(chunk));
child.once('error',error=>{console.error(error.message);process.exitCode=1;});
child.once('exit',code=>{process.exitCode=code||0;});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child.kill());
