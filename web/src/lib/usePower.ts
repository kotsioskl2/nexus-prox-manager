import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import {
  POWER_STORAGE_KEY,
  applyTariff,
  estimateCost,
  estimateWallWatts,
  formatTariffMonth,
  guestPath,
  hasCpuReading,
  isTariffOutdated,
  loadPowerConfig,
  nodeCpuPercent,
  savePowerConfig,
  type EacTariff,
  type PowerConfig,
} from './power';
import type { ProxmoxNode, ProxmoxResource, RrdResponse, RrdSample } from '../types';

const HISTORY_REFRESH_MS = 5 * 60 * 1000;
const HISTORY_RETRY_MS = 30 * 1000;

/** Saved power settings, kept on the newest EAC rates while auto-sync is on. */
export function usePowerConfig() {
  const [cfg, setCfg] = useState<PowerConfig>(loadPowerConfig);
  const [syncing, setSyncing] = useState(false);
  const [sourceUrl, setSourceUrl] = useState('');
  const fromOtherTab = useRef<PowerConfig | null>(null);

  useEffect(() => {
    // Writing back what another tab just saved could undo its next change.
    if (cfg !== fromOtherTab.current) savePowerConfig(cfg);
  }, [cfg]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === POWER_STORAGE_KEY) setCfg((fromOtherTab.current = loadPowerConfig()));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const syncTariff = useCallback(async (force = false): Promise<{ online: boolean; tariff: EacTariff }> => {
    setSyncing(true);
    try {
      const res = await api<{ online?: boolean; tariff?: EacTariff | null }>(`/api/power/eac-rate${force ? '?refresh=1' : ''}`);
      const tariff = res?.tariff;
      if (!tariff) throw new Error('No EAC tariff data available.');
      // A slow automatic check must not overwrite rates typed in the meantime.
      setCfg((prev) => (force || prev.autoSyncEac ? applyTariff(prev, tariff) : prev));
      setSourceUrl(tariff.sourceUrl || '');
      return { online: Boolean(res.online), tariff };
    } finally {
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    if (cfg.autoSyncEac) syncTariff().catch(() => { /* offline: keep the saved rates */ });
  }, [cfg.autoSyncEac, syncTariff]);

  return { cfg, setCfg, syncing, syncTariff, sourceUrl };
}

export interface CpuHistory {
  /** 'failed' = the average couldn't be loaded even once. After that, the last good one stays in use. */
  state: 'loading' | 'ready' | 'failed';
  /** Last 24 hours, for the graph. Null until loaded. */
  day: RrdSample[] | null;
  /** Average CPU % to bill on, and how many days it covers. Null when 'ready' means that Proxmox has no history yet. */
  average: { cpuPercent: number; days: number } | null;
}

const LOADING: CpuHistory = { state: 'loading', day: null, average: null };

function fetchHistory(path: string, timeframe: 'day' | 'month'): Promise<RrdResponse | null> {
  return api<RrdResponse>(`/api/${path}/rrd?timeframe=${timeframe}`).catch(() => null);
}

function averageOf(res: RrdResponse | null): CpuHistory['average'] {
  const samples = (res?.samples || []).filter((s) => s.cpuPercent != null && Number.isFinite(Number(s.cpuPercent)));
  if (samples.length < 2) return null;
  const mean = samples.reduce((sum, s) => sum + Number(s.cpuPercent), 0) / samples.length;
  return {
    cpuPercent: res?.summary?.cpuAvgPercent ?? mean,
    days: (samples[samples.length - 1].time - samples[0].time) / 86400000,
  };
}

/** CPU history from Proxmox itself: complete even if NEXUS was just installed or restarted. */
export function useCpuHistory(node?: string): CpuHistory {
  const [loaded, setLoaded] = useState({ node: '', history: LOADING });
  useEffect(() => {
    if (!node) return;
    let cancelled = false;
    let timer = 0;
    const load = async () => {
      const path = `nodes/${encodeURIComponent(node)}`;
      const [day, month] = await Promise.all([fetchHistory(path, 'day'), fetchHistory(path, 'month')]);
      if (cancelled) return;
      setLoaded((prev) => {
        const old = prev.node === node ? prev.history : LOADING;
        const average = month ? averageOf(month) || averageOf(day) : old.average || averageOf(day);
        const state = average || month || old.state === 'ready' ? 'ready' : 'failed';
        return { node, history: { state, average, day: day?.samples || old.day } };
      });
      timer = window.setTimeout(load, day && month ? HISTORY_REFRESH_MS : HISTORY_RETRY_MS);
    };
    load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [node]);
  return node && loaded.node === node ? loaded.history : LOADING;
}

/** CPU % the monthly cost is worked out from, or null while that isn't known. */
export function billedCpuPercent({ state, average }: CpuHistory, node?: ProxmoxNode | null): number | null {
  if (average) return average.cpuPercent;
  // A server set up minutes ago has no history, so this moment is the only figure there is.
  return state === 'ready' && hasCpuReading(node) ? nodeCpuPercent(node) : null;
}

/** Each guest's own average CPU % over the last 30 days. A guest is missing until loaded, or when Proxmox has none. */
export function useGuestAverages(guests: ProxmoxResource[]): Map<string, number> {
  const [averages, setAverages] = useState<Map<string, number>>(new Map());
  const paths = guests.map(guestPath).sort().join(' ');
  useEffect(() => {
    let cancelled = false;
    const list = paths.split(' ').filter(Boolean);
    Promise.all(list.map((path) => fetchHistory(`resources/${path}`, 'month'))).then((answers) => {
      if (cancelled) return;
      setAverages(new Map(list.flatMap((path, i) => {
        const cpu = answers[i]?.summary?.cpuAvgPercent;
        return cpu == null ? [] : [[path, cpu] as const];
      })));
    });
    return () => {
      cancelled = true;
    };
  }, [paths]);
  return averages;
}

/** Watts now plus the long-run monthly cost, for the Overview tile. */
export function usePowerEstimate(node?: ProxmoxNode | null) {
  const { cfg } = usePowerConfig();
  const history = useCpuHistory(node?.node);
  const measured = cfg.mode === 'measured';
  const cpu = measured ? 0 : billedCpuPercent(history, node);
  return {
    watts: estimateWallWatts(nodeCpuPercent(node), cfg),
    /** Null while the average load isn't known. */
    monthlyEur: cpu === null ? null : estimateCost(estimateWallWatts(cpu, cfg), cfg).monthlyEur,
    measured,
    /** Set when the rates are from an earlier month, e.g. "Dec 2026". */
    oldRates: isTariffOutdated(cfg) ? formatTariffMonth(cfg.tariffMonth) : '',
  };
}
