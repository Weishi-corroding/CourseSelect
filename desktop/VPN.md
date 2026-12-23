# 桌面端共享 VPN

账号与设置页提供独立的“VPN 登录”卡片。选择已有教务账号后，后端读取其已加密保存的密码，向本机 isec2socks 登录 `vvpn.dhu.edu.cn`；验证码也在该卡片输入。

VPN 是桌面实例的共享网络连接。连接成功后，所有账号访问 CAS、教务与 WebProxy 的请求都经过同一个 SOCKS5 隧道，各账号的 CookieJar、教务登录态与任务仍独立。原来的“直连 / WebProxy”下拉菜单没有新增 VPN 选项，也不会因为连接 VPN 而修改任何账号的登录模式。

VPN 登录与取消不停止监控、不提交选课、不替账号执行教务登录。首次等待 VPN 验证时保留原网络；隧道建立后启用共享代理。已启用的 VPN 意外掉线会阻止教务请求自动转向公网；点击“断开 VPN”后才恢复原有连接方式。非学校的通知流量保持原路由。

## 本机依赖

- Docker Desktop 的 WSL2/Linux 容器运行 `D:\Projects\isec2socks`。
- 管理接口 `http://127.0.0.1:31081`，SOCKS5 `127.0.0.1:31080`，只监听本机。
- Windows 本地后端默认启用入口；公开部署的用户运行池不启用此本机共享入口。
- 可通过 `COURSESELECT_ISEC2SOCKS_URL`、`COURSESELECT_VPN_SOCKS_PORT` 调整本机地址。管理接口仅接受 localhost/127.0.0.1 的 HTTP 根地址。

对本机 isec2socks 的 `setup/vpn` 做了一处配套修正：启动辅助代理、查询和断开不再强制要求配置文件保存密码，只有命令行登录才检查所需凭据；二次验证码不作为启动脚本的必填静态配置。修正已复制到当前容器，并构建到本地镜像。

桌面端只调用 `/api/vpn/connect`、`input`、`status` 和 `off`，不会向 isec2socks 的配置写入接口保存密码。其 `VPN_HOST` 环境设置也使原程序不把手动验证码写回配置文件。原有选课应用密码加密存储不变。

HTTPS 使用 SOCKS 内的 DNS 解析，Node 按原学校域名验证 TLS 证书；不关闭证书校验。Undici 连接池复用 HTTPS 连接，不为每个教务请求查询 VPN 状态；后台两秒一次检查连接。请求失败不在传输层重放 POST，也没有连接公网的备用传输。

## 检查

```powershell
cd D:\Projects\CourseSelect\desktop
npm run build
npx vitest run tests/vpn.test.ts tests/vpn-ui.test.ts tests/connection-mode.test.ts tests/workspace.test.ts
# 登录 VPN 后，仅执行无 Cookie 的只读 HTTPS 连通性检查
node --import tsx scripts/vpn-readonly.ts
```

覆盖共享隧道、Cookie 分离、十个并行请求、人工验证码、过期和取消、断线无公网回退、单次 POST 不重发、独立入口与已有连接选项保持不变。测试使用内存内虚构响应，不启动 Postman 教务模拟器。

本轮构建通过，185 项桌面端单元与回归测试通过。`tests/http.test.ts` 和 `tests/webproxy.test.ts` 依赖未启动的外部教务模拟器，因此没有完成它们的 HTTP 合同回归；未启动此前暂缓的模拟器。
