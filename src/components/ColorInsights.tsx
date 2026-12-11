// Analytics sections backed by Supabase views: top colors by role, family trend, recent changes.
import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { fetchGlobalColors, fetchRecentChanges, fetchFamilyTrend, roleLabel } from '../data/api';
import type { GlobalColor, ColorChange, FamilyTrendPoint } from '../data/types';

const ROLES = ['background', 'text', 'button_bg', 'link', 'border', 'icon_svg', 'gradient'];
const FAMILY_HEX: Record<string, string> = {
  White: '#e5e5e5', Gray: '#808080', Black: '#444444', Red: '#ef4444', Orange: '#f97316', Yellow: '#eab308',
  Green: '#22c55e', Cyan: '#06b6d4', Blue: '#3b82f6', Purple: '#a855f7', Pink: '#ec4899', Brown: '#a16207',
};
const CHANGE_LABEL: Record<ColorChange['changeType'], string> = {
  added: 'Added', removed: 'Removed', shifted: 'Shifted', share_change: 'Share changed',
};

const Swatch = ({ hex }: { hex: string | null }) =>
  hex ? <span className="inline-block w-4 h-4 rounded border border-[#333] align-middle" style={{ backgroundColor: hex }} title={hex} /> : null;

export default function ColorInsights() {
  const [role, setRole] = useState('background');
  const [colors, setColors] = useState<GlobalColor[]>([]);
  const [changes, setChanges] = useState<ColorChange[]>([]);
  const [trend, setTrend] = useState<FamilyTrendPoint[]>([]);

  useEffect(() => { fetchGlobalColors(20, role).then(setColors).catch(console.error); }, [role]);
  useEffect(() => {
    fetchRecentChanges(25).then(setChanges).catch(console.error);
    fetchFamilyTrend().then(setTrend).catch(console.error);
  }, []);

  // pivot family trend: one row per month, one key per family
  const { trendRows, families } = useMemo(() => {
    const byMonth = new Map<string, Record<string, number | string>>();
    const fams = new Set<string>();
    for (const p of trend) {
      fams.add(p.family);
      const row = byMonth.get(p.month) ?? { month: p.month.slice(0, 7) };
      row[p.family] = Math.round(p.avgShare * 1000) / 10;
      byMonth.set(p.month, row);
    }
    return { trendRows: [...byMonth.values()], families: [...fams] };
  }, [trend]);

  const maxAdoption = Math.max(1, ...colors.map((c) => c.adoptionPct));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 md:gap-8 mt-6 md:mt-8">
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="p-5 md:p-8 rounded-2xl bg-[#111] border border-[#222]">
        <h3 className="text-xl font-serif text-white mb-2">Most Used Colors by Role</h3>
        <p className="text-sm text-[#666] mb-4">Share of sites using each color, measured across all tracked pages.</p>
        <div className="flex flex-wrap gap-2 mb-5">
          {ROLES.map((r) => (
            <button key={r} onClick={() => setRole(r)}
              className={`px-3 py-1 rounded-full text-xs border ${r === role ? 'bg-white text-black border-white' : 'border-[#333] text-[#888] hover:text-white'}`}>
              {roleLabel(r)}
            </button>
          ))}
        </div>
        <div className="space-y-2">
          {colors.map((c) => (
            <div key={c.hex} className="flex items-center gap-3 text-sm">
              <Swatch hex={c.hex} />
              <span className="font-mono text-[#aaa] w-20">{c.hex}</span>
              <div className="flex-1 h-2 bg-[#1a1a1a] rounded">
                <div className="h-2 rounded bg-[#555]" style={{ width: `${(c.adoptionPct / maxAdoption) * 100}%` }} />
              </div>
              <span className="text-[#888] w-14 text-right">{c.adoptionPct}%</span>
            </div>
          ))}
          {colors.length === 0 && <p className="text-[#555] text-sm">No data yet for this role.</p>}
        </div>
      </motion.div>

      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="p-5 md:p-8 rounded-2xl bg-[#111] border border-[#222]">
        <h3 className="text-xl font-serif text-white mb-2">Color Family Trend</h3>
        <p className="text-sm text-[#666] mb-4">Average palette share per family across all sites, by month.</p>
        <div className="h-[300px]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={trendRows}>
              <XAxis dataKey="month" stroke="#555" fontSize={11} />
              <YAxis stroke="#555" fontSize={11} unit="%" />
              <Tooltip contentStyle={{ background: '#111', border: '1px solid #333' }} />
              <Legend />
              {families.map((f) => (
                <Line key={f} type="monotone" dataKey={f} stroke={FAMILY_HEX[f] ?? '#888'} dot={false} strokeWidth={2} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </motion.div>

      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="lg:col-span-2 p-5 md:p-8 rounded-2xl bg-[#111] border border-[#222]">
        <h3 className="text-xl font-serif text-white mb-2">Recent Color Changes</h3>
        <p className="text-sm text-[#666] mb-4">Confirmed changes from the latest crawls (a change must be seen on two runs).</p>
        <div className="divide-y divide-[#222]">
          {changes.map((c) => (
            <div key={c.id} className="py-3 flex flex-wrap items-center gap-3 text-sm">
              <span className="text-[#666] w-24">{new Date(c.detectedAt).toLocaleDateString()}</span>
              <span className="text-white w-40 truncate">{c.siteName}</span>
              <span className="text-[#888] w-28">{CHANGE_LABEL[c.changeType]}</span>
              <span className="text-[#888] w-24">{roleLabel(c.role)}</span>
              <span className="flex items-center gap-2">
                <Swatch hex={c.oldHex} />{c.oldHex && c.newHex && <span className="text-[#555]">→</span>}<Swatch hex={c.newHex} />
              </span>
              <span className="text-[#555] truncate flex-1">{new URL(c.pageUrl).pathname || '/'} · v{c.fromVersion ?? 0}→v{c.toVersion}</span>
            </div>
          ))}
          {changes.length === 0 && <p className="text-[#555] text-sm py-3">No changes recorded yet.</p>}
        </div>
      </motion.div>
    </div>
  );
}
