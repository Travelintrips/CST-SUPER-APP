// Offline review evidence only. This module has no executor, network, DB or approval authority.
import { createHash } from 'node:crypto';
export const DEV_PROJECT = 'xssrfshdrtdfupgqwfdw';
export const PORTAL_SHA = 'e353c75de3269a5be8aec85100767f3698c85e30';
export const MIGRATIONS = Object.freeze(["lib/db/migrations/cp022-preflight-DRAFT.sql","lib/db/migrations/cp019c-customer-portal-refunds-DRAFT.sql","lib/db/migrations/cp020-customer-portal-ledger-DRAFT.sql","lib/db/migrations/cp021-customer-portal-invoice-event-DRAFT.sql","lib/db/migrations/cp022-admission-DRAFT.sql","lib/db/migrations/cp023-legacy-settlement-quarantine-DRAFT.sql","lib/db/migrations/cp023-rollback-DRAFT.sql","lib/db/migrations/cp022-rollback-DRAFT.sql"].map((path,i)=>Object.freeze({path, phase:i===0?'preflight':i<6?'forward':'rollback'})));
const sha = x => typeof x === 'string' && /^[a-f0-9]{40}$/.test(x) && !/^0+$/.test(x);
const hash = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x) && !/^0+$/.test(x);
const id = x => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(x);
const runID = x => typeof x === 'string' && /^[1-9][0-9]{0,19}$/.test(x);
const exact = (o,keys) => o !== null && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).sort().join(',')===keys.split(',').sort().join(',');
const time = x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x) && Number.isFinite(Date.parse(x)) && new Date(x).toISOString()===x;
const digest = x => createHash('sha256').update(x).digest('hex');
function canonical(x) {
  if (Array.isArray(x)) return '['+x.map(canonical).join(',')+']';
  if (x && typeof x==='object') return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
  return JSON.stringify(x);
}
export function manifest(readBytes) {
  return MIGRATIONS.map(({path,phase})=>{
    const bytes=readBytes(path);
    if (!(bytes instanceof Uint8Array) || bytes.length===0) throw Error('MISSING_MIGRATION_BYTES');
    return {path,phase,sha256:digest(bytes)};
  });
}
const HOLD = Object.freeze({release:'HOLD',migrationAllowed:false,deploymentAllowed:false,workerActivationAllowed:false,approvalAllowed:false,provenance:'UNVERIFIED_OFFLINE'});
export function reviewPacket(packet, expected, now = Date.now()) {
  // expected is independently acquired source metadata, not extracted from packet.
  const fail = reason => ({...HOLD,consistent:false,reason,reviewDigest:null});
  if (!Number.isFinite(now) || !exact(expected,'superSha,portalSha,migrations') || !sha(expected.superSha) || expected.portalSha!==PORTAL_SHA ||
      !Array.isArray(expected.migrations) || expected.migrations.length!==MIGRATIONS.length ||
      !expected.migrations.every((m,i)=>exact(m,'path,phase,sha256')&&m.path===MIGRATIONS[i].path&&m.phase===MIGRATIONS[i].phase&&hash(m.sha256))) return fail('EXPECTED_SOURCE_INVALID');
  if (!exact(packet,'version,mode,target,superSha,portalSha,migrations,backup,restore,ci,artifact,issuedAt,expiresAt') || packet.version!==1 ||
      !['synthetic','review'].includes(packet.mode) || packet.target!==DEV_PROJECT) return fail('PACKET_SCOPE_INVALID');
  if (packet.superSha!==expected.superSha || packet.portalSha!==expected.portalSha) return fail('SOURCE_CHANGED');
  if (!Array.isArray(packet.migrations)||packet.migrations.length!==MIGRATIONS.length ||
      !packet.migrations.every((m,i)=>exact(m,'path,phase,sha256')&&m.path===expected.migrations[i].path&&m.phase===expected.migrations[i].phase&&m.sha256===expected.migrations[i].sha256)) return fail('MIGRATIONS_CHANGED');
  const b=packet.backup, r=packet.restore, c=packet.ci, a=packet.artifact;
  if (!exact(b,'project,id,evidenceSha256,snapshotSha256,createdAt,retentionUntil') || b.project!==DEV_PROJECT || !id(b.id) || !hash(b.evidenceSha256)||!hash(b.snapshotSha256)||!time(b.createdAt)||!time(b.retentionUntil)) return fail('BACKUP_EVIDENCE_INVALID');
  if (!exact(r,'backupId,backupEvidenceSha256,sourceSnapshotSha256,restoredSnapshotSha256,disposableTargetId,attestationSha256,verifiedAt')||
      r.backupId!==b.id||r.backupEvidenceSha256!==b.evidenceSha256||r.sourceSnapshotSha256!==b.snapshotSha256||r.restoredSnapshotSha256!==b.snapshotSha256||
      !id(r.disposableTargetId)||r.disposableTargetId===DEV_PROJECT||!hash(r.attestationSha256)||!time(r.verifiedAt)) return fail('RESTORE_EVIDENCE_INVALID');
  if (!exact(c,'superSha,portalSha,superBuildRun,superRegressionRun,portalRegressionRun')||c.superSha!==expected.superSha||c.portalSha!==expected.portalSha||
      ![c.superBuildRun,c.superRegressionRun,c.portalRegressionRun].every(runID)||c.superBuildRun===c.superRegressionRun) return fail('CI_REFERENCE_INVALID');
  if (!exact(a,'superSha,imageSha256,holdProofSha256')||a.superSha!==expected.superSha||!hash(a.imageSha256)||!hash(a.holdProofSha256)) return fail('ARTIFACT_REFERENCE_INVALID');
  if (!time(packet.issuedAt)||!time(packet.expiresAt)) return fail('PACKET_TIME_INVALID');
  const created=Date.parse(b.createdAt), restored=Date.parse(r.verifiedAt), issued=Date.parse(packet.issuedAt), expires=Date.parse(packet.expiresAt), retention=Date.parse(b.retentionUntil);
  if (!(created<=restored&&restored<=issued&&issued<=now&&now<expires&&expires<=retention&&expires-issued<=3600000&&now-created<=86400000&&expires-created<=86400000)) return fail('STALE_OR_OUT_OF_ORDER_EVIDENCE');
  return {...HOLD,consistent:true,reason:'REVIEW_ONLY_EXTERNAL_VERIFICATION_REQUIRED',reviewDigest:digest(canonical(packet))};
}
