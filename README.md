# AryanaSoft (SaaS)

Ye folder aap ka poora project hai. Abhi (Phase 0) is me:
- `src/App.jsx` aur `src/modules/`: aap ki software, ab 45 chhoti files me (naksha: `docs/MODULES.md`). Abhi data browser me hai.
- `legacy/App.original.jsx`: purani poori file ki hifazati copy.
- `supabase/migrations/`: server ke database ki 3 SQL files (tables, sale bill ka server code, super admin).
- `tests/`: server ke 37 test (ye main apne computer par chalata hoon, aap ko chalane ki zaroorat nahi).
- `public/check.html`: ek chhota page jo bata deta hai ke aap ka Supabase server theek se tayyar hai.

**Abhi asli client ka data is par na rakhein.** Ye sirf pipeline (GitHub, Supabase, Cloudflare) ko jaanchne ka kadam hai. Software ab bhi purane tareeqe se browser me data rakhta hai; server se jodna Phase 1 me hoga.

## Step 1: GitHub par code rakhna (bina coding ke)
1. Is zip ko laptop par **Extract** karein.
2. GitHub me apni `aryanasoft` (private) repository kholein, **uploading an existing file** (ya "Add file" > "Upload files") dabayein.
3. Extract kiye hue folder ke **andar ki saari cheezein** (folders `src`, `public`, `supabase`, `tests` aur files `package.json`, `index.html`, `vite.config.js`, `README.md`, `.gitignore`, `.node-version`, `.env.example`) browser ki window me drag karke chhor dein. Folder ke upar wala folder nahi, uske **andar ka maal**.
4. Neeche **Commit changes** dabayein.
   - Agar `.gitignore` ya `.node-version` jaisi chhupi (dot wali) files drag me nazar na aayein, to pareshan na hon, baad me main bata dunga. Zaroori sirf `package.json`, `index.html`, `vite.config.js`, `src`, `public` hain.

## Step 2: Supabase me server banana
1. Supabase > aap ka project > left menu me **SQL Editor** > **New query**.
2. File `supabase/migrations/20261207000001_schema.sql` kholein (Notepad me), **poora** text copy karein, SQL Editor me paste karein, **Run** dabayein. Neeche "Success" aana chahiye.
3. Naya query kholein aur isi tarah `...000002_functions.sql` chalayein. Phir `...000003_platform_admin.sql`.
   **Tarteeb zaroori hai: 1, phir 2, phir 3.** Har file sirf **ek baar** chalayein.
4. **Project Settings > API** me do cheezein dekhein: **Project URL** aur **anon public** key.
   - `anon public` key public hoti hai, mujhe bhej sakte hain.
   - **`service_role` key aur database password kisi ko na dein, mujhe bhi nahi.**
5. `public/check.html` ko apne laptop par double-click se kholein, URL aur anon key paste karein, **Check karein** dabayein. Hara "THEEK HAI" aana chahiye.

## Step 3: Cloudflare par internet par chalana
1. Cloudflare > **Workers & Pages** > **Create** > **Pages** > **Connect to Git** > GitHub chunein > repository `aryanasoft`.
2. Settings:
   - Framework preset: **Vite** (ya None)
   - Build command: `npm run build`
   - Build output directory: `dist`
3. **Environment variables** me do jodein (abhi software inhe istemal nahi karta, lekin Phase 1 ke liye rakhein):
   - `VITE_SUPABASE_URL` = aap ka Project URL
   - `VITE_SUPABASE_ANON_KEY` = aap ki anon public key
4. **Save and Deploy**. 2 se 5 minute me ek `...pages.dev` link milega. Us par aap ki purani software khulni chahiye.

## Agar kuch ghalat ho
Cloudflare ya Supabase ka error ka text (ya screenshot) mujhe bhej dein, main theek karta hoon. Sab se mumkin pehla masla: Cloudflare build me kisi icon ka naam na milna (`lucide-react` ka version). Ye 1 minute ka fix hai.

## Aage (Phase 1)
Login ko Supabase se jodna, company banana, staff aur roles, super admin ki pehli screen.
