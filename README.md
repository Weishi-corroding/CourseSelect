# Cadence

东华大学课程查询、智能排课、多学期课表、考试查询与选课监控工作台（Node.js / TypeScript + React）。

## 主要特性

- **多学期课程库**：内置课程快照，支持离线展开、筛选、排序与导出 JSON；登录后可实时刷新教学班余量或抓取完整学期目录。
- **智能排课与多学期课表**：支持最多 12 门课程生成无冲突排课方案；已选课程支持列表与网格课表切换（含移动端周课表与单日视图）。
- **选课与监控工作台**：支持单次选课、捡漏合并监控、直接抢课、换课与退课；验证码与不确定状态安全暂停，不盲目重发。
- **考试查询**：按账号与学期查询教务公布的考试日期、时间与考场。
- **双模式运行（`client` / `server`）**：支持本机单用户桌面模式（含可选直连与本机共享 VPN）与服务器多用户 CAS 托管模式，通过环境变量开关服务器专属限制。

## 快速开始

需要 Node.js 22.12+：

```powershell
cd typescript
npm ci
cd ..\desktop
npm ci
npm run dev
```

启动后访问 `http://127.0.0.1:4320`。生产构建请运行 `npm run build` 后 `npm start`。

## 环境变量与模式开关

| 变量 | 说明 | `client` 默认值 | `server` 默认值 |
| --- | --- | --- | --- |
| `COURSESELECT_MODE` | 运行模式：`client` 或 `server` | `client`（未设公开域名） | `server`（已设公开域名） |
| `COURSESELECT_MIN_INTERVAL` | 任务最小间隔下限（秒），`0` 为不限制 | `0` | `0.5` |
| `COURSESELECT_ADMIN_EXEMPT_MIN_INTERVAL` | 是否仅允许 CAS 管理员免除最小间隔 | `false` | `true` |
| `COURSESELECT_ENABLE_VPN` | 启用本机共享 VPN（`isec2socks`） | Windows / 配置了 URL 时 `true` | `false` |
| `COURSESELECT_ENABLE_DIRECT_LOGIN` | 允许直连 CAS/教务登录 | `true` | `false` |

更多使用说明见 [desktop/README.md](desktop/README.md)，服务器部署与运维指南见 [AGENTS.md](AGENTS.md)。
