import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveHostingerDevFrontend as resolve} from './cp031-hostinger-dev-frontend.mjs';
const env={CST_DEV_HOSTING:'hostinger-dev',APP_ENV:'development',NODE_ENV:'production',SUPABASE_URL_DEV:'https://xssrfshdrtdfupgqwfdw.supabase.co',SUPABASE_ANON_KEY_DEV:'sb_publishable_cp031_synthetic_only'};
test('legacy path remains unchanged',()=>assert.equal(resolve({REPLIT_DEPLOYMENT:'1'}),null));
test('explicit Hostinger DEV uses exact project and local API with no Replit',()=>assert.deepEqual(resolve(env),{url:env.SUPABASE_URL_DEV,key:env.SUPABASE_ANON_KEY_DEV,apiBase:'',replitDomain:''}));
for(const [k,v] of Object.entries({APP_ENV:'production',CST_DEV_HOSTING:'other',REPL_ID:'fixture',REPLIT_DEPLOYMENT:'0',REPLIT_DEV_DOMAIN:'fixture',VITE_REPLIT_DEV_DOMAIN:'fixture',VITE_API_PUBLIC_URL:'https://fixture.invalid',VITE_API_BASE_URL:'https://fixture.invalid',SUPABASE_URL_DEV:'https://fixture.invalid',VITE_SUPABASE_URL:'https://fixture.invalid',SUPABASE_ANON_KEY_DEV:'sb_secret_fixture',VITE_SUPABASE_ANON_KEY:'other',VITE_SUPABASE_SERVICE_ROLE_KEY:'fixture',VITE_DATABASE_URL:'fixture'}))test('reject '+k,()=>assert.throws(()=>resolve({...env,[k]:v}),/CP031/));
test('no canonical fallback when DEV value absent',()=>assert.throws(()=>resolve({...env,SUPABASE_URL_DEV:undefined,SUPABASE_URL:env.SUPABASE_URL_DEV})));
test('legacy anon JWT is bound to DEV ref and role; no credential authenticity claim',()=>{
 const jwt=(role,ref)=>'fixture.'+Buffer.from(JSON.stringify({role,ref})).toString('base64url')+'.fixture';
 assert.ok(resolve({...env,SUPABASE_ANON_KEY_DEV:jwt('anon','xssrfshdrtdfupgqwfdw')}));
 assert.throws(()=>resolve({...env,SUPABASE_ANON_KEY_DEV:jwt('service_role','xssrfshdrtdfupgqwfdw')}));
 assert.throws(()=>resolve({...env,SUPABASE_ANON_KEY_DEV:jwt('anon','other')}));
 console.log('CP031_EXPLICIT_HOSTINGER_DEV_NO_REPLIT_FAIL_CLOSED_PASS');
});