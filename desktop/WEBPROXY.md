# WebProxy 登录与教务请求

桌面工作台默认使用 `https://webproxy.dhu.edu.cn`，也保留显式选择直连 CAS/JW 的选项。`/api/login`、`/api/desktop/account-save` 和 `/api/desktop/login-many` 接受 `connectionMode: "webproxy" | "direct"`；省略时沿用已有账号设置，新账号默认 WebProxy。账号页通过“更新所选账号登录态”按钮右侧的无边框下拉菜单指定本次批量登录的链路，仅更新所勾选账号。选择保存在账号中，后台请求与自动重登沿用该选择，修改后清除旧会话与待完成验证并要求重新登录，不自动回退。以下记录描述 WebProxy 链路；Python 历史客户端仍使用 WebProxy。PushPlus 通知保持其独立服务地址。

## 生产服务器出口

2026-12-07 确认学校 WebProxy 对公网服务器直连的 `/login` 和登录策略请求返回 HTTP 403“访问被拒绝”，发生在发送账号密码前；批量“更新登录态”将该异常统一记录为“登录失败，请检查密码或额外验证”，不能据此认定密码错误。

生产 `courseselect.service` 现复用 Zhihu/XxtSign 的 SSH 出口：公网服务器 `127.0.0.1:18443` 经反向隧道连接 `10.1.10.12` 上的 CONNECT 代理，代理只额外允许精确的 `webproxy.dhu.edu.cn:443`，不开放直连学校 CAS/JW。`/etc/systemd/system/courseselect.service.d/egress.conf` 设置 `HTTP_PROXY`、`HTTPS_PROXY` 为 `http://127.0.0.1:18443`，并以 `NODE_USE_ENV_PROXY=1` 启用 Node.js 24 原生环境代理。`NO_PROXY=127.0.0.1,localhost,::1,www.pushplus.plus` 保证回环及 PushPlus 不走该代理。

匿名检查保存在 `postman/collections/webproxy-connectivity/`：从同一出口运行 `postman collection run postman/collections/webproxy-connectivity --ignore-redirects --no-report-events`，2 个请求、5 项断言验证入口 302、登录策略 200 及有效 RSA 参数；不发送账号密码或验证码。该检查通过不代表用户已完成企业微信验证。变更后，使用服务器保存的凭据在隔离客户端实测已进入 `ACADEMIC_MFA_REQUIRED`，没有发送验证码或修改生产登录态。

## 从 login.har 得到的链路

原始 HAR 保留在本机并已加入 `.gitignore`。以下使用 HAR 的零起始条目号，省略密码、验证码、票据、Cookie 值和个人资料。

1. WebProxy `/login` 将请求带到代理后的 CAS 登录页。抓包未包含初始页面和普通登录策略请求，这部分已通过实际请求补充确认。
2. 条目 9：`POST /esc-sso/authn/login`，`authType=webLocalAuth`，`extendField.app=webproxy443`；密码按本次策略的 RSA 公钥执行 PKCS#1 v1.5 加密。
3. 条目 10–12：`/esc-sso/login?app=webproxy443` → `service=https://webproxy.dhu.edu.cn:443` → `mfaLogin.html`。`code=0` 只说明密码验证成功。
4. 条目 24：`/esc-sso/authn/policy/enhance` 返回 `webWorkWechatMsgAuth`、`appId` 和已编码的 `appUrl`。
5. 条目 28：`POST /esc-sso/message/code`，JSON 为 `{username, type: "workwechat"}`。这是企业微信验证码。
6. 条目 31：`POST /esc-sso/app/enhance/login`，JSON 包含 `authType=webWorkWechatMsgAuth`，`dataField={username,password:"",msgCode,vcode:"",appId,appUrl}`、`redirectUri:""`。动态码放在 `msgCode`，不做 RSA 加密；`appUrl` 沿用增强策略原值。
7. 条目 32–42：CAS service ticket → 代理后的 WebProxy `/login?cas_login=true` → `/wengine-vpn-token-login` → `/token-login` → 门户。票据和 VPN token 都是本次会话数据，不能重放旧 HAR 的值。
8. 条目 59：`GET /user/info` 验证门户账号，同时提供公开的 `wrdvpnKey/wrdvpnIV` 路由参数。随后向代理后的 CAS 请求 `service=https://jwgl.dhu.edu.cn/dhu/casLogin`，建立代理内部的教务会话。
9. 通过代理调用 `POST /dhu/studentui/initstudinfo`，确认 `success=true` 后建立教务会话。登录支持学号、手机号和身份证号，不要求输入标识与门户账号或 `studBasis.basisNo` 相同；后续课表与教学计划查询使用教务返回的实际学号，重启恢复会话后按需重新读取。

实际教务请求不在原 HAR 中，步骤 8–9 的教务部分来自本次实网验证。`/wengine-vpn/cookie` 是浏览器 JS 使用的代理 Cookie 桥；本次 HTTP 客户端无需模拟它，代理服务端维护上游会话。不能用“是否拿到教务域 JSESSIONID”判断 WebProxy 是否登录成功。

## 地址与会话

地址形式为 `https://webproxy.dhu.edu.cn/https/<IV十六进制 + AES-128-CFB(host)十六进制>/<path>?<query>`。只加密主机名，保留路径和查询；显式 443 端口的 `/https-443/` 路由也出现在 HAR 中。公开初始路由参数来自门户，代码不从 HAR 读取任何认证凭据，运行项目不需要 HAR 文件。

CAS 路由：`446a50612140233230323231314468551c396b0a0faca42deda1bb464c2c`。

教务路由：`446a5061214023323032323131446855152f7f4845a0b976a6a0aa1d0121c0`。

每个账号独立 CookieJar，持有代理域的 `wengine_vpn_ticketwebproxy_dhu_edu_cn` 等 Cookie。请求的 Origin 为代理入口，Referer 也使用代理 URL。所有跳转逐个校验，只允许三个学校主机，并在发送前映射到 WebProxy。选退课提交不自动跟随重定向或盲目重发。

旧直连会话在加载和导入时失效，课程、任务和账号配置保留。待验证会话只留在后端内存，重启后重新登录；验证码不会写入存储、日志或 API 响应。已完成会话沿用现有加密存储。

## 工作台接口契约

以下均为同源 JSON POST，要求页面的 `X-CSRF-Token`。响应沿用工作台状态格式。

| 路径 | 请求 | 结果 |
| --- | --- | --- |
| `/api/login` | `username,password,remember`，可选 `name` | 密码成功但需要 MFA 时返回 `signedIn=false` 与 `accounts[].loginChallenge`，不自动发码；无需 MFA 时直接完成账号校验 |
| `/api/login/code` | `accountId`，省略时为当前账号 | 发送企业微信动态码；返回更新后的 `sent/resendAt` |
| `/api/login/verify` | `accountId,code` | 验证六位码、完成 VPN token 链路和教务身份校验，再返回 `signedIn=true` |
| `/api/login/cancel` | `accountId` | 丢弃待验证会话，账号仍需登录 |

`loginChallenge={method:"workwechat",expiresAt,resendAt,sent}`，不包含 `appId/appUrl` 或会话凭据。发送冷却至少 30 秒；本地验证流程保留 5 分钟，学校可能提前使其失效。错误验证码返回 HTTP 400 并保留待验证状态；过期需重新登录。后台重登遇到 MFA 时暂停任务，不自动发验证码。

在“账号与设置”更新登录态，或在课程页面输入账号密码，随后点击“发送企业微信验证码”并提交收到的验证码。批量登录会分别展示每个账号待完成的验证。

Python 历史客户端的登录、抓取、查询、选退课和图片验证码同样经过 WebProxy。更新 Cookie 时弹出企业微信验证码输入框；没有交互回调的后台刷新在需要 MFA 时停止，不发送验证码。Python 明文配置仍属于历史格式，当前工作台会话继续采用加密存储。

## 验证与复测

本次使用指定账号完成了真实密码登录和企业微信验证，门户账号与教务身份匹配。Postman 学生信息与已选请求的 7 项断言、2027 春开课目录的 4 项断言通过，退出码均为 0；新的 TypeScript 客户端读取已选课程和 2027 春学生课表成功，历史 Python 代理传输读取已选和图片验证码成功。实网没有提交选课、退课或换课。

工作台 119 项、共享模块 48 项、Python 回归 33 项和新增 Python HTTP 集成 3 项测试通过；生产、开发模式共 14 项浏览器测试通过，包含通过真实本机后端和模拟上游完成的企业微信登录。类型检查与生产构建通过。

原始记录位于忽略的 `artifacts/webproxy/`：`result.json`、`typescript-result.json`、`catalog-result.json`。`session.json` 含临时会话 Cookie，不能提交或分享；Postman 临时环境用完即删除，运行禁用云端事件上报。

```powershell
# 项目根目录：重新登录，终端隐藏输入动态码
python webproxy_probe.py
# 可选：同时校验原始 HAR 的地址映射
python webproxy_probe.py --har login.har
# 复用本机临时会话，运行 7 项只读 Postman 断言
python webproxy_probe.py --resume --postman
# 新的 TypeScript 请求路径，复用上述本机会话
cd desktop
npx tsx scripts/webproxy-smoke.ts
```

模拟包含虚构账号、验证码和课程，覆盖 MFA、发送冷却、过期、错误验证码、门户账号别名、后台任务暂停、CSRF、重启、以及既有选退课结果确认逻辑。模拟通过只说明客户端在这些响应下行为正确，不证明真实选课权限。

```powershell
# 项目根目录，保持此进程运行
postman simulation run postman/simulations/academic.sim.yaml --port 4900 --no-history --output ndjson
# 另一个终端
cd desktop
npm run check
npm test
# 保持本地模拟运行；仅允许将教务请求送到本机模拟服务
$env:COURSESELECT_WEBPROXY_E2E='1'
npm run test:ui
cd ../typescript
npm run check
npm test
# 项目根目录：Python 代理登录、MFA 与历史请求适配的 HTTP 集成检查
cd ..
python -m unittest python_checks.webproxy -q
```
