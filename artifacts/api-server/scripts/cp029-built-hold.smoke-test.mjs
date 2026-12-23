import test from "node:test";
import assert from "node:assert/strict";
import {spawn,spawnSync} from "node:child_process";
import {once} from "node:events";
import {networkInterfaces} from "node:os";
import {resolve} from "node:path";
const sha=process.env.CP029_TEST_SHA;
const artifact=resolve("artifacts/api-server/dist/cp029-hold-preview.mjs"),business=resolve("artifacts/api-server/dist/index.mjs");
const baseEnv={APP_ENV:"test",NODE_ENV:"test",CP029_STARTUP_MODE:"hold",CP029_EXPECTED_SHA:sha};
test("isolated network namespace, exact SHA, fail-closed env and separate HOLD HTTP",async()=>{
 assert.match(sha,/^[a-f0-9]{40}$/);
 assert.ok(Object.values(networkInterfaces()).flat().filter(Boolean).every(x=>x.internal),"must run in network-none container");
 for(const bad of [{CP029_EXPECTED_SHA:"0".repeat(40)},{NODE_ENV:"production"},{CP029_STARTUP_MODE:"invalid"},{DATABASE_URL:"fixture-do-not-print"},{DISABLE_WORKERS:"false"},{PORT:"8080"},{REPLIT_DEPLOYMENT:"1"}]){
  const r=spawnSync(process.execPath,[artifact],{env:{...baseEnv,...bad},encoding:"utf8",timeout:5000});
  assert.equal(r.status,78,JSON.stringify(Object.keys(bad)));assert.match(r.stderr,/CP029_HOLD_STARTUP_DENIED/);assert.ok(!r.stderr.includes("fixture-do-not-print"));assert.equal(r.stdout,"");
 }
 const child=spawn(process.execPath,[artifact],{env:baseEnv,stdio:["ignore","pipe","pipe"]});
 const exited=once(child,"exit");
 let data="",err="";
 child.stderr.on("data",d=>err+=d);
 try{
  const ready=await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(new Error("HOLD startup timeout")),5000);
   child.on("exit",()=>{clearTimeout(timer);reject(new Error("HOLD process exited before ready: "+err))});
   child.stdout.on("data",d=>{data+=d;const i=data.indexOf("\n");if(i>=0){clearTimeout(timer);try{resolve(JSON.parse(data.slice(0,i)))}catch(e){reject(e)}}});
  });
  assert.equal(ready.marker,"CP029_HOLD_LOOPBACK_LISTEN");assert.equal(ready.sha,sha);
  const url="http://127.0.0.1:"+ready.port;
  const r=await fetch(url+"/api/health/cp029-hold");assert.equal(r.status,200);
  assert.deepEqual(await r.json(),{release:"HOLD",applicationReady:false,sourceSha:sha,migrations:"NOT_STARTED",workers:"NOT_STARTED",outbound:"NOT_STARTED",deploymentAllowed:false,approvalAllowed:false});
  assert.equal((await fetch(url+"/api/health/ready")).status,404);
  assert.equal((await fetch(url+"/api/health/cp029-hold",{method:"POST"})).status,405);
  assert.equal((await fetch(url+"/api/health/cp029-hold?release=true")).status,404);
  console.log("CP029_ISOLATED_HOLD_ARTIFACT_EXACT_SHA_LOOPBACK_NO_BUSINESS_ROUTES_PASS");
 }finally{child.kill("SIGTERM");await exited}
 // Test the real compiled business entrypoint with HOLD settings in this
 // network-none, read-only container, with no database/provider credentials.
 for(let attempt=0;attempt<2;attempt++){
  const rejected=spawnSync(process.execPath,[business],{env:baseEnv,encoding:"utf8",timeout:10000});
  assert.notEqual(rejected.status,0);
  assert.match(rejected.stderr,/CP029_BUSINESS_STARTUP_DENIED/);
  assert.ok(!rejected.stdout.includes("Server listening"));
 }
 console.log("CP029_COMPILED_BUSINESS_BOOT_DENIED_IN_HOLD_PASS");
 console.log("CP041_COMPILED_HOLD_RESTART_TWICE_NO_BUSINESS_BOOT_PASS");
});
