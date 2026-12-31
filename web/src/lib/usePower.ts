import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import {
  applyTariff,
  estimateCost,
  estimateWallWatts,
  isTariffOutdated,
  loadPowerConfig,
  nodeCpuPercent,
  savePowerConfig,
  type EacTariff,
  type PowerConfig,
} from './power';
import type { ProxmoxNode, RrdResponse, RrdSample } from '../types';

const HISTORY_REFRESH_MS = 5 * 60 * 1000;

export type TariffSource = 'remote' | 'bundled' | 'unavailable';

/** Saved power settings, kept on the newest EAC rates while auto-sync is on. */
export function usePowerConfig() {
  const [cfg, setCfg] = useState<PowerConfig>(loadPowerConfig);
  const [syncing, setSyncing] = useState(false);
  const [sourceUrl, setSourceUrl] = useState('');

  useEffect(() => savePowerConfig(cfg), [cfg]);

  const syncTariff = useCallback(async (force = false): Promise<{ source: TariffSource; tariff: EacTariff }> => {
    setSyncing(true);
    try {
      const res = await api<{ source?: TariffSource; tariff?: EacTariff | null }>(`/api/power/eac-rate${force ? '?refresh=1' : ''}`);
      const tariff = res?.tariff;
      if (!tariff) throw new Error('No EAC tariff data available.');
      // A slow automatic check must not overwrite rates typed in the meantime.
      setCfg((prev) => (force || prev.autoSyncEac ? applyTariff(prev, tariff) : prev));
      setSourceUrl(tariff.sourceUrl || '');
      return { source: res.source || 'bundled', tariff };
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
  /** Last 24 hours, for the graph. */
  day: RrdSample[];
  /** Average CPU % to bill on, and how many days it covers. Null until Proxmox has answered. */
  average: { cpuPercent: number; days: number } | null;
}

async function fetchHistory(node: string, timeframe: 'day' | 'month'): Promise<RrdResponse | null> {
  try {
    return await api<RrdResponse>(`/api/nodes/${encodeURIComponent(node)}/rrd?timeframe=${timeframe}`);
  } catch {
    return null;
  }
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
  const [history, setHistory] = useState<CpuHistory>({ day: [], average: null });
  useEffect(() => {
    if (!node) return;
    let cancelled = false;
    const load = async () => {
      const [day, month] = await Promise.all([fetchHistory(node, 'day'), fetchHistory(node, 'month')]);
      if (cancelled || (!day && !month)) return;
      setHistory((prev) => ({
        day: day?.samples || prev.day,
        average: averageOf(month) || averageOf(day) || prev.average,
      }));
    };
    load();
    const timer = window.setInterval(load, HISTORY_REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [node]);
  return history;
}

/** Watts now plus the long-run monthly cost, for the Overview tile. */
export function usePowerEstimate(node?: ProxmoxNode | null) {
  const { cfg } = usePowerConfig();
  const { average } = useCpuHistory(node?.node);
  const liveCpu = nodeCpuPercent(node);
  return useMemo(
    () => ({
      watts: estimateWallWatts(liveCpu, cfg),
      monthlyEur: estimateCost(estimateWallWatts(average?.cpuPercent ?? liveCpu, cfg), cfg).monthlyEur,
      measured: cfg.mode === 'measured',
      tariffOutdated: isTariffOutdated(cfg),
    }),
    [cfg, liveCpu, average]
  );
}
