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
