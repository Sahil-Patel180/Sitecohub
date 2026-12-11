import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY env vars.');
}

// Public client: anon key, read-only access to api_* and mv_* views (see RLS migration).
export const supabase = createClient(supabaseUrl, supabaseAnonKey, { auth: { persistSession: false } });
