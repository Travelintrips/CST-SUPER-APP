// CP031: explicit non-Replit frontend build mode. No network, credential fetch or deployment.
const DEV_REF = 'xssrfshdrtdfupgqwfdw';
const DEV_URL = 'https://' + DEV_REF + '.supabase.co';
function requireEqual(env,names,expected) {
  for (const name of names) if (env[name] && env[name]!==expected) throw Error('CP031 conflicting '+name);
}
function publicKey(key) {
  if (/^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(key)) return true;
  try {
    const parts=key.split('.');
    if(parts.length!==3) return false;
    const payload=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));
    return payload.role==='anon' && payload.ref===DEV_REF;
  } catch { return false; }
}
export function resolveHostingerDevFrontend(env) {
  if (env.CST_DEV_HOSTING===undefined) return null; // legacy path unchanged
  if (env.CST_DEV_HOSTING!=='hostinger-dev' || env.APP_ENV!=='development') throw Error('CP031 invalid DEV hosting mode');
  for(const name of ['REPL_ID','REPLIT_DEPLOYMENT','REPLIT_DEV_DOMAIN','VITE_REPLIT_DEV_DOMAIN','VITE_API_PUBLIC_URL','VITE_API_BASE_URL'])
    if(env[name]) throw Error('CP031 incompatible '+name);
  for(const name of Object.keys(env))
    if(/^VITE_.*(?:SERVICE_ROLE|SECRET_KEY|DATABASE_URL)/i.test(name)&&env[name]) throw Error('CP031 prohibited public secret variable');
  const url=env.VITE_SUPABASE_URL_DEV || env.SUPABASE_URL_DEV;
  const key=env.VITE_SUPABASE_ANON_KEY_DEV || env.SUPABASE_ANON_KEY_DEV;
  if(url!==DEV_URL || typeof key!=='string' || !publicKey(key)) throw Error('CP031 DEV public target/key invalid');
  requireEqual(env,['VITE_SUPABASE_URL_DEV','SUPABASE_URL_DEV','VITE_SUPABASE_URL','SUPABASE_URL'],url);
  requireEqual(env,['VITE_SUPABASE_ANON_KEY_DEV','SUPABASE_ANON_KEY_DEV','VITE_SUPABASE_ANON_KEY','SUPABASE_ANON_KEY'],key);
  return Object.freeze({url,key,apiBase:'',replitDomain:''});
}
