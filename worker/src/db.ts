import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config, requireDb } from './config.js';

let client: SupabaseClient | null = null;

export function db(): SupabaseClient {
  if (!client) {
    requireDb();
    client = createClient(config.supabaseUrl, config.serviceKey, { auth: { persistSession: false } });
  }
  return client;
}

export async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db().rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

export interface CrawlTask {
  id: number; run_id: number; site_id: number; page_id: number | null;
  kind: 'discover' | 'extract'; attempts: number;
}

export interface CrawlRun { id: number; mode: 'home' | 'full'; status: string }

export interface PageRow {
  id: number; site_id: number; url: string; page_type: string;
  precheck_hash: string | null; last_rendered_at: string | null;
  sites: { slug: string; root_url: string; max_pages: number };
}
