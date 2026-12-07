// AryanaSoft: module "auth-crypto" (auto-split from the original single file; code unchanged)


// ── LOGIN SECURITY ────────────────────────────────────────────
// Passwords are never stored: only a salted, repeatedly-hashed value (SHA-256, 20,000 rounds).
function sha256hex(str){
  const K=[0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  const b=new TextEncoder().encode(str), l=b.length, n=((l+9+63)>>6)<<6, m=new Uint8Array(n);
  m.set(b); m[l]=0x80;
  const bits=l*8; m[n-4]=(bits>>>24)&255; m[n-3]=(bits>>>16)&255; m[n-2]=(bits>>>8)&255; m[n-1]=bits&255;
  let h0=0x6a09e667,h1=0xbb67ae85,h2=0x3c6ef372,h3=0xa54ff53a,h4=0x510e527f,h5=0x9b05688c,h6=0x1f83d9ab,h7=0x5be0cd19;
  const w=new Int32Array(64);
  for(let o=0;o<n;o+=64){
    for(let i=0;i<16;i++) w[i]=(m[o+4*i]<<24)|(m[o+4*i+1]<<16)|(m[o+4*i+2]<<8)|m[o+4*i+3];
    for(let i=16;i<64;i++){
      const a=w[i-15], c=w[i-2];
      const s0=((a>>>7)|(a<<25))^((a>>>18)|(a<<14))^(a>>>3), s1=((c>>>17)|(c<<15))^((c>>>19)|(c<<13))^(c>>>10);
      w[i]=(w[i-16]+s0+w[i-7]+s1)|0;
    }
    let a=h0,bb=h1,c=h2,d=h3,e=h4,f=h5,g=h6,h=h7;
    for(let i=0;i<64;i++){
      const S1=((e>>>6)|(e<<26))^((e>>>11)|(e<<21))^((e>>>25)|(e<<7)), ch=(e&f)^(~e&g), t1=(h+S1+ch+K[i]+w[i])|0;
      const S0=((a>>>2)|(a<<30))^((a>>>13)|(a<<19))^((a>>>22)|(a<<10)), mj=(a&bb)^(a&c)^(bb&c), t2=(S0+mj)|0;
      h=g; g=f; f=e; e=(d+t1)|0; d=c; c=bb; bb=a; a=(t1+t2)|0;
    }
    h0=(h0+a)|0; h1=(h1+bb)|0; h2=(h2+c)|0; h3=(h3+d)|0; h4=(h4+e)|0; h5=(h5+f)|0; h6=(h6+g)|0; h7=(h7+h)|0;
  }
  return [h0,h1,h2,h3,h4,h5,h6,h7].map(x=>(x>>>0).toString(16).padStart(8,"0")).join("");
}

const AUTH_ROUNDS = 20000;

export function authHash(pass,salt){ let h=sha256hex(salt+":"+pass); for(let i=0;i<AUTH_ROUNDS;i++) h=sha256hex(h+salt+pass); return h; }

export function randHex(nBytes){
  const a=new Uint8Array(nBytes);
  try{ crypto.getRandomValues(a); }catch(e){ for(let i=0;i<nBytes;i++) a[i]=Math.floor(Math.random()*256); }
  return Array.from(a).map(x=>x.toString(16).padStart(2,"0")).join("");
}

// Username must match exactly (capitals, leading and inner spaces count); only spaces AFTER the name are ignored
export const normUser = u => String(u||"").replace(/\s+$/,"");

const RECOVERY_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function newRecoveryKey(){
  const a=new Uint8Array(16);
  try{ crypto.getRandomValues(a); }catch(e){ for(let i=0;i<16;i++) a[i]=Math.floor(Math.random()*256); }
  const c=Array.from(a).map(x=>RECOVERY_CHARS[x%RECOVERY_CHARS.length]).join("");
  return [c.slice(0,4),c.slice(4,8),c.slice(8,12),c.slice(12,16)].join("-");
}

export const normRecoveryKey = k => String(k||"").toUpperCase().replace(/[^A-Z0-9]/g,"");

export let _pendingRecKey = null;
              // shown once after an old account is upgraded
export const takePendingRecKey = () => { const k=_pendingRecKey; _pendingRecKey=null; return k; };


// Password rules for new passwords (Setup + Change Password)
const WEAK_PASSWORDS = ["password","passw0rd","admin","admin123","qwerty","qwerty123","letmein","welcome","pakistan","afghanistan","aryanasoft","abc123","iloveyou","monkey","dragon"];

export function passwordIssue(pass,user){
  const p=String(pass||"");
  if(p.length<6) return "Password must be at least 6 characters";
  if(/^\s|\s$/.test(p)) return "Password cannot start or end with a space";
  if(/^(.)\1+$/.test(p)) return "Password is too easy to guess";
  const seq="0123456789012345678901234567890123456789abcdefghijklmnopqrstuvwxyz";
  const low=p.toLowerCase(); const rev=low.split("").reverse().join("");
  if(seq.includes(low)||seq.includes(rev)) return "Password is too easy to guess";
  if(WEAK_PASSWORDS.includes(low)) return "Password is too easy to guess";
  if(user && normUser(user).toLowerCase()===low) return "Password cannot be the same as the username";
  return "";
}

export function passwordStrength(pass){
  const p=String(pass||""); if(!p) return {score:0,label:""};
  let sc=0; if(p.length>=6) sc++; if(p.length>=9) sc++;
  const kinds=[/[a-z]/,/[A-Z]/,/[0-9]/,/[^A-Za-z0-9]/].filter(r=>r.test(p)).length; if(kinds>=2) sc++; if(kinds>=3&&p.length>=8) sc++;
  if(passwordIssue(p)) sc=Math.min(sc,1);
  return sc<=1?{score:1,label:"Weak"}:sc===2?{score:2,label:"Fair"}:{score:3,label:"Strong"};
}


// Failed-attempt lockout (kept outside the database so a restore does not clear it)
const AUTH_LOCK_KEY="aryanasoft_authlock";

function authLockRead(){ try{ return JSON.parse(localStorage.getItem(AUTH_LOCK_KEY)||"{}")||{}; }catch(e){ return {}; } }

export function authLockLeft(){ const l=authLockRead(); return Math.max(0,Math.ceil(((l.until||0)-Date.now())/1000)); }

export function authFailed(){
  const l=authLockRead(); const fails=(l.fails||0)+1;
  const until=fails>=5 ? Date.now()+30*1000 : 0;       // always 30 seconds
  try{ localStorage.setItem(AUTH_LOCK_KEY,JSON.stringify({fails,until})); }catch(e){}
}

export function authReset(){ try{ localStorage.removeItem(AUTH_LOCK_KEY); }catch(e){} }


export function lockPassOk(sec,p){
  if(sec.editLockHash) return authHash(String(p||""),sec.editLockSalt)===sec.editLockHash;
  return !!sec.editLockPassword && p===sec.editLockPassword;
}

export function lockPassSet(sec,p){ const salt=randHex(16); const n={...sec,editLockSalt:salt,editLockHash:authHash(p,salt)}; delete n.editLockPassword; return n; }

function lockPassClear(sec){ const n={...sec}; delete n.editLockPassword; delete n.editLockHash; delete n.editLockSalt; return n; }

// setters: other modules cannot assign to an imported variable, so they call these
export function __set__pendingRecKey(v){ _pendingRecKey = v; return v; }

