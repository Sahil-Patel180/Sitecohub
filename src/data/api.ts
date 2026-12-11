// All reads go to pre-aggregated views; the browser never touches base tables.
import { supabase } from '../lib/supabaseClient';
import type {
  Color, WebsiteData, WebsiteVersion, GlobalColor, RoleShare, ColorChange, FamilyTrendPoint, PageColor,
} from './types';

const FAMILY_LABEL: Record<string, string> = {
  'neutral-light': 'White', 'neutral-mid': 'Gray', 'neutral-dark': 'Black',
  red: 'Red', orange: 'Orange', yellow: 'Yellow', green: 'Green', teal: 'Cyan', cyan: 'Cyan',
  blue: 'Blue', purple: 'Purple', pink: 'Pink', brown: 'Brown',
};
const ROLE_LABEL: Record<string, string> = {
  background: 'Background', text: 'Text', border: 'Border', button_bg: 'Button', button_text: 'Button text',
  link: 'Link', icon_svg: 'Icon', gradient: 'Gradient', shadow: 'Shadow', outline: 'Outline', legacy: 'General',
};

export const familyLabel = (f?: string | null) => (f ? FAMILY_LABEL[f] ?? f : 'Custom');
export const roleLabel = (r?: string | null) => (r ? ROLE_LABEL[r] ?? r : '');

interface PaletteEntry { hex: string; share: number; role?: string; family?: string }

const toColor = (p: PaletteEntry): Color => ({
  hex: p.hex.toUpperCase(),
  name: familyLabel(p.family),
  usage: roleLabel(p.role),
  percentage: Math.round(p.share * 1000) / 10,
});

interface ApiSiteRow {
  id: number; slug: string; name: string; url: string; category: string | null; description: string | null;
  logo: string | null; style: string | null; quote: string | null; likes: number; primary_color_family: string | null;
  last_updated: string; palette: PaletteEntry[]; text_colors: PaletteEntry[]; all_colors: PaletteEntry[];
  versions: { version: number; date: string; palette: PaletteEntry[] }[]; pages_tracked: number;
}

function toWebsite(r: ApiSiteRow): WebsiteData {
  const top = (r.palette ?? []).slice(0, 8).map(toColor);
  const versions: WebsiteVersion[] = (r.versions ?? []).map((v) => {
    const colors = (v.palette ?? []).slice(0, 8).map(toColor);
    return { version: `v${v.version}`, date: v.date, colors, topColors: colors, allColors: (v.palette ?? []).map(toColor) };
  });
  return {
    id: r.slug,
    dbId: r.id,
    name: r.name,
    url: r.url,
    description: r.description ?? '',
    logo: r.logo ?? undefined,
    category: r.category ?? '',
    style: (r.style ?? 'Minimalist') as WebsiteData['style'],
    primaryColorFamily: familyLabel(r.primary_color_family),
    likes: r.likes ?? 0,
    topColors: top,
    allColors: (r.all_colors ?? []).map(toColor),
    textColors: (r.text_colors ?? []).map((c) => toColor({ ...c, role: 'text' })),
    trendingColors: [],
    lastUpdated: r.last_updated,
    versions,
    pagesTracked: r.pages_tracked ?? 0,
    quote: r.quote ?? undefined,
  };
}

export async function fetchSites(): Promise<WebsiteData[]> {
  const out: WebsiteData[] = [];
  // PostgREST caps rows per request; page through
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('api_sites').select('*').order('name').range(from, from + 999);
    if (error) throw error;
    out.push(...(data as ApiSiteRow[]).map(toWebsite));
    if (!data || data.length < 1000) break;
  }
  return out;
}

/** Most adopted tokens across all sites (any role), for "trending" badges and the Analytics page. */
export async function fetchGlobalColors(limit = 50, role?: string): Promise<GlobalColor[]> {
  let q = supabase.from('mv_color_global').select('token_hex, family, role, sites_using, adoption_pct, avg_share')
    .order('sites_using', { ascending: false }).limit(limit);
  if (role) q = q.eq('role', role);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []).map((r) => ({
    hex: r.token_hex.toUpperCase(), family: r.family, role: r.role, sitesUsing: r.sites_using,
    adoptionPct: Number(r.adoption_pct), avgShare: r.avg_share,
  }));
}

export async function fetchRoleDistribution(siteDbId: number): Promise<RoleShare[]> {
  const { data, error } = await supabase.from('mv_role_distribution').select('role, share').eq('site_id', siteDbId)
    .order('share', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function fetchRecentChanges(limit = 30, slug?: string): Promise<ColorChange[]> {
  let q = supabase.from('api_recent_changes').select('*').order('detected_at', { ascending: false }).limit(limit);
  if (slug) q = q.eq('slug', slug);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []).map((r) => ({
    id: r.id, detectedAt: r.detected_at, slug: r.slug, siteName: r.site_name, pageUrl: r.page_url,
    pageType: r.page_type, changeType: r.change_type, role: r.role,
    oldHex: r.old_hex, newHex: r.new_hex, oldShare: r.old_share, newShare: r.new_share,
    fromVersion: r.from_version, toVersion: r.to_version,
  }));
}

export async function fetchFamilyTrend(): Promise<FamilyTrendPoint[]> {
  const { data, error } = await supabase.from('mv_family_trend').select('*').order('month');
  if (error) throw error;
  return (data ?? []).map((r) => ({ month: r.month, family: familyLabel(r.family), avgShare: r.avg_share, sites: r.sites }));
}

export async function fetchPageCompare(siteDbId: number): Promise<PageColor[]> {
  const { data, error } = await supabase.from('mv_page_compare')
    .select('page_id, url, page_type, role, token_hex, share').eq('site_id', siteDbId);
  if (error) throw error;
  return (data ?? []).map((r) => ({ pageId: r.page_id, url: r.url, pageType: r.page_type, role: r.role, hex: r.token_hex.toUpperCase(), share: r.share }));
}

export async function fetchConsistency(siteDbId: number): Promise<{ pages: number; score: number } | null> {
  const { data } = await supabase.from('mv_site_consistency').select('pages, consistency_score').eq('site_id', siteDbId).maybeSingle();
  return data ? { pages: data.pages, score: data.consistency_score } : null;
}
