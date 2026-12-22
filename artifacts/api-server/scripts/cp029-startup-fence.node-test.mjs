import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {checkE2ESafety,assertE2ESafetyOrDie,registerE2ESafetyEndpoint} from "../src/lib/e2eSafetyGuard.ts";
import {installSafeDevOutboundGuard} from "../src/lib/safeDev.ts";
test("CP029 strict E2E config refuses incomplete, cached unsafe and production modes",()=>{
 const original={...process.env};
 try{
  Object.assign(process.env,{APP_ENV:"development",NODE_ENV:"development",E2E_TEST_MODE:"true",MOCK_WHATSAPP:"true",MOCK_EMAIL:"true",MOCK_PAYMENT:"true",DISABLE_WEBHOOKS:"true",DISABLE_BACKGROUND_WORKERS:"true",DISABLE_WORKERS:"true",RECONCILIATION_WORKER_ENABLED:"false",MOCK_STORAGE:"true",ALLOW_DEV_STORAGE_WRITES:"false",ALLOW_DEV_AI_REQUESTS:"false",KEEP_WORKERS:"false"});
  delete process.env.REPLIT_DEPLOYMENT;
  assert.doesNotThrow(checkE2ESafety);
  for(const [key,value] of [["DISABLE_WORKERS","false"],["DISABLE_BACKGROUND_WORKERS","false"],["KEEP_WORKERS","true"],["RECONCILIATION_WORKER_ENABLED","true"],["MOCK_PAYMENT","false"],["DISABLE_WEBHOOKS","false"],["MOCK_STORAGE","false"],["ALLOW_DEV_STORAGE_WRITES","true"],["ALLOW_DEV_AI_REQUESTS","true"],["APP_ENV","production"]]){
   const old=process.env[key];process.env[key]=value;
   assert.throws(checkE2ESafety,/Startup dibatalkan/);
   assert.throws(assertE2ESafetyOrDie,/Startup dibatalkan/);
   process.env[key]=old;
  }
  assert.doesNotThrow(assertE2ESafetyOrDie);
  process.env.APP_ENV="production";
  let handler;registerE2ESafetyEndpoint({get(_path,h){handler=h}});
  let code=0;handler({}, {status(n){code=n;return {json(){}}},json(){assert.fail("production health exposed")}});
  assert.equal(code,404);
  console.log("CP029_E2E_CONFIG_CACHED_FAILURE_PRODUCTION_DENIED_PASS");
 }finally{for(const k of Object.keys(process.env))delete process.env[k];Object.assign(process.env,original)}
});
test("CP029 E2E fetch rejects external, malformed, preview exception and redirects",async()=>{
 const original={...process.env}, realFetch=globalThis.fetch,calls=[];
 try{
  Object.assign(process.env,{APP_ENV:"development",E2E_TEST_MODE:"true",SAFE_DEV_TEST_MODE:"true",ALLOW_DEV_STORAGE_WRITES:"true",ALLOW_DEV_AI_REQUESTS:"true",SUPABASE_URL_DEV:"https://fixture.invalid",OPENAI_API_KEY:"fixture-only"});
  globalThis.fetch=async (input,init)=>{calls.push({input,init});return {ok:true}};
  installSafeDevOutboundGuard();
  for(const url of ["https://fixture.invalid/storage/v1/object/test","https://maps.googleapis.com/maps/api/place/autocomplete/json","https://api.openai.com/v1/test","https://example.invalid","http://localhost:8080","http://127.0.0.1.evil.invalid","file:///tmp/example","not a url","http://u:p@127.0.0.1:8080"]){
   await assert.rejects(globalThis.fetch(url),/E2E_TEST_MODE/);
  }
  assert.equal(calls.length,0);
  await globalThis.fetch("http://127.0.0.1:8080",{redirect:"follow"});
  await globalThis.fetch(new Request("http://[::1]:8080",{redirect:"follow"}));
  assert.equal(calls.length,2);assert.ok(calls.every(c=>c.init.redirect==="error"));
  console.log("CP029_E2E_FETCH_EXTERNAL_REDIRECT_PREVIEW_GRANTS_DENIED_PASS");
 }finally{globalThis.fetch=realFetch;for(const k of Object.keys(process.env))delete process.env[k];Object.assign(process.env,original)}
});
test("CP029 source business startup fence refuses HOLD or invalid mode without app imports",()=>{
 const path=fileURLToPath(new URL("../src/lib/cp029RejectBusinessStartup.ts",import.meta.url));
 for(const mode of ["hold","invalid",""]){
  const r=spawnSync(process.execPath,["--experimental-strip-types",path],{env:{CP029_STARTUP_MODE:mode},encoding:"utf8",timeout:5000});
  assert.notEqual(r.status,0);assert.match(r.stderr,/CP029_BUSINESS_STARTUP_DENIED/);
 }
 const r=spawnSync(process.execPath,["--experimental-strip-types",path],{env:{},encoding:"utf8",timeout:5000});assert.equal(r.status,0);
 console.log("CP029_SOURCE_BUSINESS_STARTUP_HOLD_DENIED_PASS");
});
