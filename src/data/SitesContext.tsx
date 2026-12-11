import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { fetchSites, fetchGlobalColors } from './api';
import type { WebsiteData } from './types';

interface SitesState {
  sites: WebsiteData[];
  trendingHex: Set<string>;   // top 50 globally adopted tokens
  loading: boolean;
  error: string | null;
}

const SitesContext = createContext<SitesState>({ sites: [], trendingHex: new Set(), loading: true, error: null });

export function SitesProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SitesState>({ sites: [], trendingHex: new Set(), loading: true, error: null });

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchSites(), fetchGlobalColors(50)])
      .then(([sites, global]) => {
        if (!cancelled) setState({ sites, trendingHex: new Set(global.map((g) => g.hex)), loading: false, error: null });
      })
      .catch((e: unknown) => {
        if (!cancelled) setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) }));
      });
    return () => { cancelled = true; };
  }, []);

  return <SitesContext.Provider value={state}>{children}</SitesContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const useSites = () => useContext(SitesContext);
