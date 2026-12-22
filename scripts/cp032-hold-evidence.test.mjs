import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createBundle,verifyBundle,PORTAL_SHA} from './cp032-hold-evidence.mjs';
const e={superSha:'a'.repeat(40),portalSha:PORTAL_SHA,runId:'123'};
function fixture(t){const root=mkdtempSync(join(tmpdir(),'cp032-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const out=join(root,'bundle');
 for(const [p,s] of Object.entries({'artifacts/api-server/dist/cp029-hold-preview.mjs':'// '+e.superSha,'artifacts/bizportal/dist/public/index.html':'<html>BizPortal synthetic</html>','artifacts/customer-portal/dist/public/index.html':'<html>Portal synthetic</html>'})){const f=join(root,p);mkdirSync(dirname(f),{recursive:true});writeFileSync(f,s)}
 return {root,out};
}
test('exact three artifacts, HOLD, deterministic digest, no authority',t=>{const {root,out}=fixture(t);const a=createBundle(root,out,e);assert.deepEqual(verifyBundle(out,e),a);assert.match(a.manifestSha256,/^[a-f0-9]{64}$/);assert.equal(a.release,'HOLD');for(const k of ['applicationReady','migrationAllowed','deploymentAllowed','workerActivationAllowed','approvalAllowed'])assert.equal(a[k],false);});
for(const [label,change] of [
 ['modified hold',d=>writeFileSync(join(d,'cp029-hold-preview.mjs'),'changed')],
 ['modified HTML',d=>writeFileSync(join(d,'bizportal-index.html'),'changed')],
 ['extra executable',d=>writeFileSync(join(d,'index.mjs'),'fixture')],
 ['missing HTML',d=>rmSync(join(d,'customer-portal-index.html'))],
 ['symlink',d=>{rmSync(join(d,'bizportal-index.html'));symlinkSync('customer-portal-index.html',join(d,'bizportal-index.html'))}],
 ['approval field',d=>{const p=join(d,'manifest.json'),m=JSON.parse(readFileSync(p));m.approvalAllowed=true;writeFileSync(p,JSON.stringify(m))}],
 ['reordered files',d=>{const p=join(d,'manifest.json'),m=JSON.parse(readFileSync(p));m.files.reverse();writeFileSync(p,JSON.stringify(m))}]
])test(label+' rejected',t=>{const {root,out}=fixture(t);createBundle(root,out,e);change(out);assert.throws(()=>verifyBundle(out,e),/CP032/);});
test('externally pinned identity must match',t=>{const {root,out}=fixture(t);createBundle(root,out,e);for(const x of [{superSha:'b'.repeat(40)},{portalSha:'b'.repeat(40)},{runId:'321'}])assert.throws(()=>verifyBundle(out,{...e,...x}),/CP032/);});
test('no overwrite or missing build SHA',t=>{const {root,out}=fixture(t);createBundle(root,out,e);assert.throws(()=>createBundle(root,out,e));writeFileSync(join(root,'artifacts/api-server/dist/cp029-hold-preview.mjs'),'no revision');assert.throws(()=>createBundle(root,join(root,'new'),e),/CP032/);console.log('CP032_PORTABLE_EVIDENCE_EXACT_IDENTITY_CONTENT_HOLD_PASS');});
