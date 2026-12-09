import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface NetworkAddressInfo {
  interfaceName: string;
  address: string;
  family: string;
  internal: boolean;
}

export interface SystemOverview {
  hostname: string;
  platform: string;
  arch: string;
  release: string;
  nodeVersion: string;
  isTermux: boolean;
  uptimeSeconds: number;
  cpu: {
    cores: number;
    model: string;
    loadAvg: [number, number, number];
    estimatedLoadPercent: number;
  };
  memory: {
    totalBytes: number;
    freeBytes: number;
    usedBytes: number;
    usedPercent: number;
  };
  storage: {
    totalBytes: number;
    freeBytes: number;
    availableBytes: number;
    usedBytes: number;
    usedPercent: number;
  };
  battery: {
    available: boolean;
    percentage: number | null;
    status: string | null;
    temperatureC: number | null;
  };
  network: NetworkAddressInfo[];
}

interface TermuxBatteryPayload {
  percentage?: number;
  status?: string;
  temperature?: number;
}

async function readTermuxBattery(): Promise<SystemOverview['battery']> {
  if (!process.env['TERMUX_VERSION']) {
    return {
      available: false,
      percentage: null,
      status: null,
      temperatureC: null,
    };
  }

  try {
    const { stdout } = await execFileAsync('termux-battery-status', [], {
      timeout: 1500,
    });
    const parsed = JSON.parse(stdout) as TermuxBatteryPayload;
    return {
      available: true,
      percentage:
        typeof parsed.percentage === 'number' ? parsed.percentage : null,
      status: typeof parsed.status === 'string' ? parsed.status : null,
      temperatureC:
        typeof parsed.temperature === 'number' ? parsed.temperature : null,
    };
  } catch {
    return {
      available: false,
      percentage: null,
      status: null,
      temperatureC: null,
    };
  }
}

interface CpuTotals {
  idle: number;
  total: number;
  coreCount: number;
}

let prevCpuTotals: CpuTotals | null = null;
let lastCpuLoadPercent = 0;

function readCpuTotals(cpus: os.CpuInfo[]): CpuTotals {
  let idle = 0;
  let total = 0;

  for (const cpu of cpus) {
    const { user, nice, sys, irq } = cpu.times;
    idle += cpu.times.idle;
    total += user + nice + sys + irq + cpu.times.idle;
  }

  return { idle, total, coreCount: cpus.length };
}

async function sampleSystemCpuPercent(cpus: os.CpuInfo[]): Promise<number> {
  if (cpus.length === 0) {
    return 0;
  }

  let curr = readCpuTotals(cpus);

  // On the first call or if online core count changed (e.g. Android CPU hotplug),
  // take a short 100ms delta sample so the result reflects current usage.
  if (
    !prevCpuTotals ||
    curr.coreCount !== prevCpuTotals.coreCount ||
    curr.total < prevCpuTotals.total
  ) {
    prevCpuTotals = curr;
    await new Promise((resolve) => setTimeout(resolve, 100));
    curr = readCpuTotals(os.cpus());
    if (curr.coreCount === 0) {
      return 0;
    }
  }

  const deltaTotal = curr.total - prevCpuTotals.total;
  const deltaIdle = curr.idle - prevCpuTotals.idle;

  if (deltaTotal <= 0) {
    return lastCpuLoadPercent;
  }

  if (deltaIdle < 0 || curr.coreCount !== prevCpuTotals.coreCount) {
    prevCpuTotals = curr;
    return lastCpuLoadPercent;
  }

  prevCpuTotals = curr;
  const percent = Math.round(((deltaTotal - deltaIdle) / deltaTotal) * 100);
  lastCpuLoadPercent = Math.min(100, Math.max(0, percent));
  return lastCpuLoadPercent;
}

export async function getSystemOverview(): Promise<SystemOverview> {
  const cpus = os.cpus();
  const cores = Math.max(cpus.length, 1);
  const load = os.loadavg();
  const estimatedLoadPercent = await sampleSystemCpuPercent(cpus);

  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const usedPercent =
    totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;

  const storageStats = fs.statfsSync(process.cwd());
  const storageTotalBytes = storageStats.bsize * storageStats.blocks;
  const storageFreeBytes = storageStats.bsize * storageStats.bfree;
  const storageAvailableBytes = storageStats.bsize * storageStats.bavail;
  const storageUsedBytes = Math.max(0, storageTotalBytes - storageFreeBytes);
  const storageUsedPercent =
    storageTotalBytes > 0
      ? Math.round((storageUsedBytes / storageTotalBytes) * 100)
      : 0;

  const network: NetworkAddressInfo[] = [];
  const interfaces = os.networkInterfaces();
  for (const [interfaceName, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        network.push({
          interfaceName,
          address: entry.address,
          family: entry.family,
          internal: entry.internal,
        });
      }
    }
  }

  const battery = await readTermuxBattery();

  return {
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    release: os.release(),
    nodeVersion: process.version,
    isTermux: Boolean(process.env['TERMUX_VERSION']),
    uptimeSeconds: Math.floor(os.uptime()),
    cpu: {
      cores,
      model: cpus[0]?.model ?? 'Unknown CPU',
      loadAvg: [load[0] ?? 0, load[1] ?? 0, load[2] ?? 0],
      estimatedLoadPercent,
    },
    memory: {
      totalBytes,
      freeBytes,
      usedBytes,
      usedPercent,
    },
    storage: {
      totalBytes: storageTotalBytes,
      freeBytes: storageFreeBytes,
      availableBytes: storageAvailableBytes,
      usedBytes: storageUsedBytes,
      usedPercent: storageUsedPercent,
    },
    battery,
    network,
  };
}
