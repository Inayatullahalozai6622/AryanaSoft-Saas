// Supabase se rabta. URL aur anon key .env file ya Cloudflare ke "Environment variables" se aati hain.
// (anon key public hoti hai, theek hai. service_role key KABHI yahan ya GitHub me nahi.)
import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabase = url && key ? createClient(url, key) : null;
