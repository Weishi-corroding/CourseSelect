export type RuntimeMode = "client" | "server";

export interface RuntimeFeatureOptions {
  mode?: RuntimeMode;
  minInterval?: number;
  adminExemptMinInterval?: boolean;
  enableVpn?: boolean;
  enableDirectLogin?: boolean;
}

export interface RuntimeFeatures {
  mode: RuntimeMode;
  minInterval: number;
  adminExemptMinInterval: boolean;
  enableVpn: boolean;
  enableDirectLogin: boolean;
}

function parseBoolEnv(name: string, raw: string | undefined): boolean | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const normalized = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  throw new Error(`${name} 必须为布尔值（true/false/1/0）。`);
}

function parseNumberEnv(name: string, raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${name} 必须为非负数字。`);
  }
  return parsed;
}

function parseModeEnv(raw: string | undefined): RuntimeMode | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "client" || normalized === "server") return normalized;
  throw new Error("COURSESELECT_MODE 仅支持 client 或 server。");
}

export function resolveRuntimeFeatures(
  options: RuntimeFeatureOptions & { publicOrigin?: string } = {},
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): RuntimeFeatures {
  const mode: RuntimeMode =
    options.mode ??
    parseModeEnv(env.COURSESELECT_MODE) ??
    (options.publicOrigin ? "server" : "client");

  const minInterval =
    options.minInterval ??
    parseNumberEnv("COURSESELECT_MIN_INTERVAL", env.COURSESELECT_MIN_INTERVAL) ??
    (mode === "server" ? 0.5 : 0);
  if (!Number.isFinite(minInterval) || minInterval < 0) {
    throw new Error("COURSESELECT_MIN_INTERVAL 必须为非负数字。");
  }

  const adminExemptMinInterval =
    options.adminExemptMinInterval ??
    parseBoolEnv(
      "COURSESELECT_ADMIN_EXEMPT_MIN_INTERVAL",
      env.COURSESELECT_ADMIN_EXEMPT_MIN_INTERVAL,
    ) ??
    (mode === "server");

  const enableVpn =
    options.enableVpn ??
    parseBoolEnv("COURSESELECT_ENABLE_VPN", env.COURSESELECT_ENABLE_VPN) ??
    (mode === "client" && (platform === "win32" || Boolean(env.COURSESELECT_ISEC2SOCKS_URL)));

  const enableDirectLogin =
    options.enableDirectLogin ??
    parseBoolEnv(
      "COURSESELECT_ENABLE_DIRECT_LOGIN",
      env.COURSESELECT_ENABLE_DIRECT_LOGIN,
    ) ??
    (mode === "client");

  return {
    mode,
    minInterval,
    adminExemptMinInterval,
    enableVpn,
    enableDirectLogin,
  };
}
