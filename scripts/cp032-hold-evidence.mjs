// CP032 portable evidence bundle: offline inspection only; never executes artifact.
import {createHash} from 'node:crypto';
import {lstatSync,readdirSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
export const PORTAL_SHA='e353c75de3269a5be8aec85100767f3698c85e30';
const assets=Object.freeze({
 'cp029-hold-preview.mjs':'artifacts/api-server/dist/cp029-hold-preview.mjs',
 'bizportal-index.html':'artifacts/bizportal/dist/public/index.html',
 'customer-portal-index.html':'artifacts/customer-portal/dist/public/index.html'
});
const names=Object.keys(assets).sort();
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x)&&!/^0+$/.test(x);
const digest=x=>createHash('sha256').update(x).digest('hex');
const run=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===keys.split(',').sort().join(',');
function readSafe(path,max=2*1024*1024){
 const st=lstatSync(path);if(!st.isFile()||st.isSymbolicLink()||st.size<1||st.size>max)throw Error('CP032 invalid file');
 return readFileSync(path);
}
function expected(e){if(!exact(e,'superSha,portalSha,runId')||!sha(e.superSha)||e.portalSha!==PORTAL_SHA||!run(e.runId))throw Error('CP032 invalid expected identity');}
export function createBundle(root,out,e){
 expected(e);const bytes=names.map(name=>[name,readSafe(join(root,assets[name]))]);
 if(!bytes.find(([name])=>name==='cp029-hold-preview.mjs')[1].includes(e.superSha))throw Error('CP032 HOLD SHA absent');
 mkdirSync(out,{mode:0o700});
 for(const [name,b] of bytes)writeFileSync(join(out,name),b,{flag:'wx',mode:0o600});
 const manifest={schema:1,...e,kind:'SYNTHETIC_REVIEW_ONLY',release:'HOLD',files:bytes.map(([name,b])=>({name,size:b.length,sha256:digest(b)}))};
 writeFileSync(join(out,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
 return verifyBundle(out,e);
}
export function verifyBundle(dir,e){
 expected(e);
 if(!lstatSync(dir).isDirectory()||lstatSync(dir).isSymbolicLink())throw Error('CP032 invalid directory');
 if(readdirSync(dir).sort().join(',')!==[...names,'manifest.json'].sort().join(','))throw Error('CP032 unexpected bundle contents');
 const m=JSON.parse(readSafe(join(dir,'manifest.json'),16384).toString('utf8'));
 if(!exact(m,'schema,superSha,portalSha,runId,kind,release,files')||m.schema!==1||m.kind!=='SYNTHETIC_REVIEW_ONLY'||m.release!=='HOLD'||m.superSha!==e.superSha||m.portalSha!==e.portalSha||m.runId!==e.runId||
 !Array.isArray(m.files)||m.files.length!==names.length)throw Error('CP032 manifest identity rejected');
 for(let i=0;i<names.length;i++){const f=m.files[i],n=names[i];if(!exact(f,'name,size,sha256')||f.name!==n)throw Error('CP032 invalid inventory');
 const b=readSafe(join(dir,n));if(f.size!==b.length||f.sha256!==digest(b))throw Error('CP032 content mismatch');
 if(n==='cp029-hold-preview.mjs'&&!b.includes(e.superSha))throw Error('CP032 HOLD SHA absent');
 }
 return {schema:1,superSha:e.superSha,portalSha:e.portalSha,runId:e.runId,manifestSha256:digest(readSafe(join(dir,'manifest.json'),16384)),release:'HOLD',verified:'BYTES_ONLY',applicationReady:false,migrationAllowed:false,deploymentAllowed:false,workerActivationAllowed:false,approvalAllowed:false};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const [mode,dir,superSha,runId]=process.argv.slice(2);const e={superSha,portalSha:PORTAL_SHA,runId};
 if(!['create','verify'].includes(mode)||!dir)throw Error('CP032 invalid command');
 console.log(JSON.stringify(mode==='create'?createBundle(process.cwd(),dir,e):verifyBundle(dir,e)));
}
