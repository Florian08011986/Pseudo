export interface LocalBridgeHealth {
  ok: boolean;
  excel?: string;
  dbAccessBlocked?: boolean;
}

/**
 * Checks whether Florian's Pseudonymisierer is reachable on 127.0.0.1:<port>.
 * Direct database read/write endpoints from browsers are hardcoded to HTTP 403
 * in the local Windows application for sensitive-environment protection.
 */
export async function checkLocalAppHealth(port: number): Promise<LocalBridgeHealth> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { method: 'GET' });
    if (!res.ok) return { ok: false };
    const data = (await res.json()) as {
      status?: string;
      excel?: string;
      db_access_blocked?: boolean;
    };
    return {
      ok: data.status === 'ok',
      excel: data.excel,
      dbAccessBlocked: data.db_access_blocked ?? true,
    };
  } catch {
    return { ok: false };
  }
}

export interface KuckuckGateHealth {
  ok: boolean;
  klassen?: number;
  speicher?: string;
}

/**
 * Checks whether kuckuck_gate_server.py is reachable on loopback 127.0.0.1:<port>
 * (default 8086). Never connects to non-loopback hosts.
 */
export async function checkKuckuckGateHealth(port = 8086): Promise<KuckuckGateHealth> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/zustand`, { method: 'GET' });
    if (!res.ok) return { ok: false };
    const data = (await res.json()) as {
      klassen?: number;
      speicher?: string;
    };
    return {
      ok: true,
      klassen: data.klassen,
      speicher: data.speicher,
    };
  } catch {
    return { ok: false };
  }
}
