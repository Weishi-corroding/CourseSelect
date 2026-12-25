import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveRuntimeFeatures } from "../server/config";
import { createRuntimePool } from "../server/runtime-pool";
import { createBackend } from "../server/app";
import type { DesktopView } from "../shared/types";

describe("runtime mode and feature toggles", () => {
  it("resolves client and server defaults based on mode and publicOrigin", () => {
    expect(resolveRuntimeFeatures({}, {}, "win32")).toEqual({
      mode: "client",
      minInterval: 0,
      adminExemptMinInterval: false,
      enableVpn: true,
      enableDirectLogin: true,
    });
    expect(resolveRuntimeFeatures({}, {}, "linux")).toEqual({
      mode: "client",
      minInterval: 0,
      adminExemptMinInterval: false,
      enableVpn: false,
      enableDirectLogin: true,
    });
    expect(
      resolveRuntimeFeatures(
        { publicOrigin: "https://course.wishsite.test" },
        {},
        "linux",
      ),
    ).toEqual({
      mode: "server",
      minInterval: 0.5,
      adminExemptMinInterval: true,
      enableVpn: false,
      enableDirectLogin: false,
    });
  });

  it("allows env overrides for server-only and client-only feature flags", () => {
    expect(
      resolveRuntimeFeatures(
        {},
        {
          COURSESELECT_MODE: "server",
          COURSESELECT_MIN_INTERVAL: "0",
          COURSESELECT_ADMIN_EXEMPT_MIN_INTERVAL: "false",
          COURSESELECT_ENABLE_VPN: "true",
          COURSESELECT_ENABLE_DIRECT_LOGIN: "1",
        },
        "linux",
      ),
    ).toEqual({
      mode: "server",
      minInterval: 0,
      adminExemptMinInterval: false,
      enableVpn: true,
      enableDirectLogin: true,
    });

    expect(
      resolveRuntimeFeatures(
        {},
        {
          COURSESELECT_MODE: "client",
          COURSESELECT_MIN_INTERVAL: "0.75",
          COURSESELECT_ENABLE_VPN: "0",
          COURSESELECT_ENABLE_DIRECT_LOGIN: "false",
        },
        "win32",
      ),
    ).toEqual({
      mode: "client",
      minInterval: 0.75,
      adminExemptMinInterval: false,
      enableVpn: false,
      enableDirectLogin: false,
    });
  });

  it("rejects invalid env configuration values", () => {
    expect(() =>
      resolveRuntimeFeatures({}, { COURSESELECT_MODE: "hybrid" }, "linux"),
    ).toThrow("client 或 server");
    expect(() =>
      resolveRuntimeFeatures({}, { COURSESELECT_MIN_INTERVAL: "-1" }, "linux"),
    ).toThrow("非负数字");
    expect(() =>
      resolveRuntimeFeatures(
        {},
        { COURSESELECT_ENABLE_DIRECT_LOGIN: "maybe" },
        "linux",
      ),
    ).toThrow("布尔值");
  });

  it("rejects mismatched mode and publicOrigin in createBackend", async () => {
    const directory = await mkdtemp(join(tmpdir(), "course-mode-"));
    try {
      await expect(
        createBackend({
          directory,
          mode: "client",
          publicOrigin: "https://course.wishsite.test",
          gatewayKey: "a".repeat(64),
          policyUrl: "http://127.0.0.1:4317/internal/cas/access",
        }),
      ).rejects.toThrow("client 模式不能配置公开域名");

      await expect(
        createBackend({
          directory,
          mode: "server",
        }),
      ).rejects.toThrow("server 模式必须配置公开域名");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("enforces directLogin toggle and exposes features in runtime state", async () => {
    const directory = await mkdtemp(join(tmpdir(), "course-features-"));
    try {
      const features = resolveRuntimeFeatures(
        {
          mode: "server",
          enableDirectLogin: false,
          enableVpn: false,
          minInterval: 0.5,
          adminExemptMinInterval: true,
        },
        {},
        "linux",
      );
      const pool = createRuntimePool(
        directory,
        true,
        undefined,
        async () => ({ allowed: true, admin: false }),
        features,
      );
      const entry = await pool.get("fixture", "a".repeat(64));
      const state = await entry.runtime.dispatch<DesktopView>("/state");
      expect(state.features).toEqual({
        mode: "server",
        directLogin: false,
        vpn: false,
        minInterval: 0.5,
      });
      expect(state.vpn).toBeUndefined();
      await expect(
        entry.runtime.dispatch("/desktop/account-save", {
          username: "fixture",
          password: "fixture-password",
          connectionMode: "direct",
        }),
      ).rejects.toThrow("未启用直连登录");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
