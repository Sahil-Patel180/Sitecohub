// Shapes used by the UI. Built from Supabase views in data/api.ts.
export interface Color {
  hex: string;
  name?: string;       // display family: Blue, White, Gray, ...
  usage?: string;      // role: Background, Text, Button, ...
  percentage: number;  // 0..100, one decimal
}

export interface WebsiteVersion {
  version: string;     // 'v3'
  date: string;
  colors: Color[];
  topColors?: Color[];
  textColors?: Color[];
  allColors?: Color[];
}

export interface WebsiteData {
  id: string;          // slug, used in ?site=
  dbId: number;
  name: string;
  url: string;
  description: string;
  logo?: string;
  category: string;
  style: 'Minimalist' | 'Dark Mode' | 'Colorful' | 'Gradient' | 'Clean';
  primaryColorFamily: string;
  likes: number;
  topColors: Color[];
  allColors: Color[];
  textColors: Color[];
  trendingColors: Color[];
  lastUpdated: string;
  versions: WebsiteVersion[];
  pagesTracked: number;
  quote?: string;
}

export interface GlobalColor { hex: string; family: string; role: string; sitesUsing: number; adoptionPct: number; avgShare: number }
export interface RoleShare { role: string; share: number }
export interface ColorChange {
  id: number; detectedAt: string; slug: string; siteName: string; pageUrl: string; pageType: string;
  changeType: 'added' | 'removed' | 'shifted' | 'share_change'; role: string;
  oldHex: string | null; newHex: string | null; oldShare: number | null; newShare: number | null;
  fromVersion: number | null; toVersion: number;
}
export interface FamilyTrendPoint { month: string; family: string; avgShare: number; sites: number }
export interface PageColor { pageId: number; url: string; pageType: string; role: string; hex: string; share: number }
