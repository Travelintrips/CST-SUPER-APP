import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {DEV_PROJECT,PORTAL_SHA,MIGRATIONS,manifest,reviewPacket} from './cp030-release-evidence.mjs';
const h=n=>n.repeat(64);
const now=Date.parse('2026-12-22T10:00:00.000Z');
const iso=n=>new Date(now+n).toISOString();
const root=new URL('../../../',import.meta.url);
const migrations=manifest(p=>readFileSync(new URL(p,root)));
const expected={superSha:process.env.CP030_EXPECTED_SHA||'a'.repeat(40),portalSha:PORTAL_SHA,migrations};
const fixture=()=>({version:1,mode:'synthetic',target:DEV_PROJECT,superSha:expected.superSha,portalSha:PORTAL_SHA,migrations:structuredClone(migrations),backup:{project:DEV_PROJECT,id:'fixture-backup',evidenceSha256:h('b'),snapshotSha256:h('c'),createdAt:iso(-7200000),retentionUntil:iso(86400000)},restore:{backupId:'fixture-backup',backupEvidenceSha256:h('b'),sourceSnapshotSha256:h('c'),restoredSnapshotSha256:h('c'),disposableTargetId:'fixture-disposable',attestationSha256:h('d'),verifiedAt:iso(-3600000)},ci:{superSha:expected.superSha,portalSha:PORTAL_SHA,superBuildRun:'1',superRegressionRun:'2',portalRegressionRun:'3'},artifact:{superSha:expected.superSha,imageSha256:h('e'),holdProofSha256:h('f')},issuedAt:iso(-1000),expiresAt:iso(3599000)});
function result(p=fixture(),e=expected,t=now){const r=reviewPacket(p,e,t);assert.equal(r.release,'HOLD');for(const k of ['migrationAllowed','deploymentAllowed','workerActivationAllowed','approvalAllowed'])assert.equal(r[k],false);assert.equal(r.provenance,'UNVERIFIED_OFFLINE');return r;}
test('exact checkout, ordered migration bytes, deterministic packet and no authority',()=>{
 if(process.env.CP030_EXPECTED_SHA) {
   assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),expected.superSha);
   const tracked=execFileSync('git',['ls-files','lib/db/migrations'],{cwd:root,encoding:'utf8'}).trim().split('\n').filter(x=>/\/cp0(?:19c|20|21|22|23).*DRAFT\.sql$/.test(x)).sort();
   assert.deepEqual(tracked,MIGRATIONS.map(m=>m.path).sort());
 }
 assert.equal(migrations.length,8);
 const p=fixture(),r=result(p);assert.equal(r.consistent,true);assert.match(r.reviewDigest,/^[a-f0-9]{64}$/);
 assert.equal(result(Object.fromEntries(Object.entries(p).reverse())).reviewDigest,r.reviewDigest);
 p.mode='review';assert.notEqual(result(p).reviewDigest,r.reviewDigest);
});
for(const [label,mutate] of [
 ['wrong target',p=>p.target='other'],['wrong candidate',p=>p.superSha='9'.repeat(40)],['wrong portal',p=>p.portalSha='9'.repeat(40)],
 ['missing migration',p=>p.migrations.pop()],['reordered migration',p=>p.migrations.reverse()],['changed SQL digest',p=>p.migrations[0].sha256=h('9')],
 ['extra field',p=>p.approved=true],['missing backup',p=>delete p.backup],['cross-project backup',p=>p.backup.project='other'],
 ['expired backup',p=>p.backup.createdAt=iso(-86400001)],['retention too short',p=>p.backup.retentionUntil=iso(100)],
 ['restore mismatch',p=>p.restore.restoredSnapshotSha256=h('9')],['restore on source',p=>p.restore.disposableTargetId=DEV_PROJECT],
 ['restore wrong backup',p=>p.restore.backupId='other'],['restore wrong digest',p=>p.restore.backupEvidenceSha256=h('9')],
 ['restore before snapshot',p=>p.restore.verifiedAt=iso(-7200001)],['invalid timestamp',p=>p.issuedAt='2026-02-30T00:00:00.000Z'],
 ['expired packet',p=>p.expiresAt=iso(0)],['too long',p=>p.expiresAt=iso(3600000)],
 ['unbound build',p=>p.artifact.superSha='9'.repeat(40)],['missing CI',p=>delete p.ci.portalRegressionRun],
 ['identical CI jobs',p=>p.ci.superRegressionRun=p.ci.superBuildRun],['extra nested field',p=>p.backup.token='fixture']
])test(label+' fails closed',()=>{const p=fixture();mutate(p);assert.equal(result(p).consistent,false);assert.equal(result(p).reviewDigest,null);});
test('changed evidence rotates digest, cannot recycle review',()=>{const p=fixture(),r=result(p);p.artifact.imageSha256=h('9');assert.notEqual(result(p).reviewDigest,r.reviewDigest);});
test('expected source invalid, null packet, missing bytes',()=>{assert.equal(result(fixture(),{...expected,migrations:[]}).consistent,false);assert.equal(result(null).consistent,false);assert.throws(()=>manifest(()=>Buffer.alloc(0)));});
test('review validity expires without any execution',()=>{assert.equal(result(fixture(),expected,now+3600000).consistent,false);console.log('CP030_EXACT_SOURCE_BACKUP_RESTORE_REVIEW_ONLY_FAIL_CLOSED_PASS');});
