# course.wishsite.xyz

2026-12-22 单次选课并行调整已部署：源码 `f3d0cb4`，目录 `/opt/courseselect/releases/20261222-125707-f3d0cb4`，备份 `/opt/courseselect/backups/20261222-125707-f3d0cb4`。单次请求及验证码提交不再要求停止监控，允许同账号、同课程的监控正在查询或提交；独立记录，不接管或释放监控课程锁。74 项相关回归及本机含直连 75 项回归、类型检查通过，服务器逐文件校验、隔离预检和公网健康检查正常，未登录状态接口 401。未发送真实学校选退课请求。

2026-12-22 请求优先于保存已部署：源码 `09feb4d`，目录 `/opt/courseselect/releases/20261222-125340-09feb4d`，备份 `/opt/courseselect/backups/20261222-125340-09feb4d`。选课及换课退课发出前不等待保存，结果返回后再持久化；按候选优先级匹配到空位立即提交，不等后续课程查询，同课程仍复用一次余量查询。阻塞保存队列的测试覆盖捡漏、抢课和换课。桌面 79 项、共享核心 33 项、本机含直连 70 项相关回归及构建通过；隔离预检和健康正常。本机运行中的监控保留，未重启本机后端。

2026-12-22 捡漏计数与快速提交已部署：源码 `5d012b3`，目录 `/opt/courseselect/releases/20261222-123826-5d012b3`，备份 `/opt/courseselect/backups/20261222-123826-5d012b3`。捡漏任务按余量查询累计已检查次数，运行时每 100 次更新显示，停止或完成后显示实际总数，重启保留；抢课继续显示提交次数。发现空位后直接提交，换课在退课返回成功后直接提交目标，中间不查询已选或回读退课；失败或未知退课不会继续选课。桌面 172 项、共享模块 64 项、两项开发/生产浏览器回归及构建通过；本地桌面直连相关 85 项回归通过。服务器文件校验、隔离预检和健康检查正常，公开状态接口仍为 401。未发送真实学校选退课请求。

2026-12-22 清除成功任务按钮已部署：源码 `8bf29f5`，目录 `/opt/courseselect/releases/20261222-121058-8bf29f5`，备份 `/opt/courseselect/backups/20261222-121058-8bf29f5`。按钮按当前列表账号范围清理已完成计划，不要求勾选；单次记录、其他状态和正在收尾的任务保留。清理完成的前置退课记录时同步解除已完成依赖，避免影响后续计划。56 项相关回归、4 项开发/生产浏览器布局检查及构建通过，服务器预检和健康检查正常。

2026-12-22 卡片内提示与五秒自动隐藏已部署：源码 `c3708ce`，目录 `/opt/courseselect/releases/20261222-113644-c3708ce`，备份 `/opt/courseselect/backups/20261222-113644-c3708ce`。单次选课及验证码提交的成功、业务拒绝和请求错误显示在对应教学班卡片内，收到结果五秒后消失，再次提交重新计时，后台刷新不恢复旧提示。19 项组件回归、模拟器正常/验证码/拒绝三种生产浏览器流程（含真实五秒等待）与构建通过，服务器预检和健康检查正常。此前 `8f04468` 的数组消息识别修复也包含在本版本中。

2026-12-21 两种任务间隔与无并发上限已部署：源码 `93f3363`，目录 `/opt/courseselect/releases/20261221-235416-93f3363`，备份 `/opt/courseselect/backups/20261221-235416-93f3363`。移除并发数量输入和后台上限，旧配置中的上限失效；抢课间隔与捡漏间隔分别用于抢课重试、捡漏和升级查询。新增设置持久化并兼容旧间隔。59 项相关回归、浏览器检查及构建通过，服务器隔离预检和健康检查正常。

2026-12-21 单次提交与待选分离已部署：源码 `91996e0`，目录 `/opt/courseselect/releases/20261221-233936-91996e0`，备份 `/opt/courseselect/backups/20261221-233936-91996e0`。单次记录不再显示在待选列表或计数中，不复用或改动用户已有计划；显式加入待选才建立监控计划。验证码与待确认结果在课程页面处理，提交记录继续持久化以防重复发送。51 项相关回归、6 种单次提交场景、含验证码的生产浏览器验证及构建通过；服务器隔离预检和健康检查通过。

2026-12-21 日志滚动更新已部署：源码 `4e68350`，目录 `/opt/courseselect/releases/20261221-233015-4e68350`，备份 `/opt/courseselect/backups/20261221-233015-4e68350`。进入日志页默认显示底部；处于底部时跟随新记录，向上翻阅时保留阅读位置，再次进入日志页回到底部。生产构建、开发/生产两项浏览器回归、服务器文件校验及隔离预检通过，健康正常。

2026-12-21 已部署 WebProxy 分支提交 `119f1a6`，版本目录 `/opt/courseselect/releases/20261221-230129-119f1a6`。发布包括智能排课与手机课表改进、任务右侧独立模式菜单、同课程候选合并捡漏、默认加密保存密码、手机号/身份证号登录别名、真实学号查询与网络错误说明；选课明确拒绝时直接展示教务返回的 `msg/message`。不包含直连登录、登录链路下拉菜单或直连会话支持；本地桌面工作区保留这些改动。

验收：桌面 138 项、共享模块 57 项、Python 25 项回归及开发/生产模式共 20 项浏览器检查通过，两端类型检查和生产构建通过。服务器逐文件校验及隔离预检通过，读取 1643 门课程、2997 个教学班。公网健康 200，首页登录跳转 303，未登录业务接口 401；既有 CAS 保护、服务器加密数据与 SSH 出口配置保留。备份 `/opt/courseselect/backups/20261221-230129-119f1a6` 包含原应用指针、环境、systemd 配置与持久化数据；原版本为 `/opt/courseselect/releases/20261212-123058-44fdd80`。发布未发送企业微信验证码或执行真实选退课。

2026-12-07 出口修复：学校 WebProxy 拒绝公网服务器直连（HTTP 403），已复用现有 Zhihu/XxtSign SSH 出口。公网服务器新增 `courseselect.service.d/egress.conf` 并重启选课服务，启用 Node.js 24 的环境代理；出口机 CONNECT 代理仅新增精确的 `webproxy.dhu.edu.cn:443`。直连学校 CAS/JW 及无关域名仍被代理拒绝，学习通和知乎现有 CONNECT 测试通过。匿名实网检查 2 个请求、5 项断言通过，退出码 0；服务器相同环境的隔离账号实测密码验证通过并进入企业微信 MFA，未自动发码、未写生产会话、未提交选退课。公网健康、现有 CAS 访问保护及各服务正常。

出口机修改前的代理文件备份为 `/root/xxtsign-egress-backup-20261207-173822/proxy.py`；公网服务配置备份为 `/opt/courseselect/backups/egress-20261207-174016/`。回滚时恢复代理文件并重启出口代理，移除此次新增的选课服务 `egress.conf`，执行 `systemctl daemon-reload` 和 `systemctl restart courseselect`。此次未切换应用版本或变更持久化数据。链路及复测见 [WebProxy 说明](WEBPROXY.md#生产服务器出口)。

2026-12-05 已发布：CourseSelect 提交 `f8200ba`，版本目录 `/opt/courseselect/releases/20261205-202430-f8200ba`；CAS 网关代码提交 `c9355f0`，版本目录 `/opt/xxtsign/releases/20261205-202430-c9355f0`。备份目录 `/opt/courseselect/backups/20261205-202430` 保留旧应用指针、Nginx、CAS 环境和服务器持久数据。

验收完成：两端 TypeScript 检查及生产构建通过；新增两个认证与隔离专项检查通过。服务器隔离环境使用虚构账号完成登录、回跳、受保护前端与课程读取、统一退出，确认 1643 门课程、2997 个教学班。公网验证课程根页面 303 到 CAS、未登录业务接口 401 CAS_REQUIRED、旧 `/course` 及其资源 410，健康检查及主站、笔记、签到服务正常。未上传本机私有运行数据，也未执行学校选课或退课请求。

部署来源为 `codex/webproxy-login`，React 前端与 TypeScript 后端分别构建、运行，不生成 EXE。原主站 `/course` 页面停用并返回 410。

入口通过现有 Wishsite CAS：Nginx 将整个课程域名转发给 CAS 服务，CAS 校验应用会话后通过回环 HTTP 转发到 CourseSelect。页面和静态资源均要求登录；仅 `GET/HEAD /api/health` 公开。会话过期时接口返回 `401 CAS_REQUIRED`，前端重新进入 `/auth/login`。学校教务系统继续使用 WebProxy 登录和企业微信验证。

CAS 服务环境新增：`XXT_COURSE_ORIGIN=https://course.wishsite.xyz`、`XXT_COURSE_UPSTREAM=http://127.0.0.1:4330`、`XXT_COURSE_GATEWAY_KEY`（服务器生成的 64 位十六进制随机密钥）。只登记精确的课程域名回调，不接受任意 service。

CourseSelect 环境：`PORT=4330`、`COURSESELECT_PUBLIC_ORIGIN=https://course.wishsite.xyz`、`COURSESELECT_GATEWAY_KEY`（与 CAS 相同）、`COURSESELECT_DATA_DIR=/var/lib/courseselect`。后端仅监听回环地址；拒绝不匹配的 Host、Origin、网关密钥和身份标头。每个已验证 CAS 用户的账号、密码、Cookie、课程缓存、通知、CSRF 和任务独立存放在 `users/<用户名哈希>/` 下，敏感配置使用该用户专属密钥加密。重启时恢复已有用户运行时。不要上传开发电脑 `.runtime`、账号配置、Cookie、HAR 或日志。

发布目录 `/opt/courseselect/releases/<版本>/` 保留 `desktop/server`、`desktop/shared`、`desktop/dist`、`typescript/src` 和 `src/courseselect/api/client/student-exams.mts` 的相对路径，并包含 `desktop` 与 `typescript` 下的 package 文件。服务器分别安装两个目录的生产依赖。systemd 使用独立 `courseselect` 用户从 `/opt/courseselect/current/desktop` 运行 `node --import tsx server/index.ts`，数据目录与程序目录分离。

验证：`npm run check`、`npx vitest run tests/cas-deployment.test.ts`；CAS 仓库执行新增的 `tests/cas-course.test.ts`。用临时数据检查两个用户隔离、CSRF、身份伪造拦截、登录回跳、一次性票据和退出撤销。生产构建输出到临时发布目录；逐文件及整包 SHA-256 校验后上传。备份旧 CAS 环境、Nginx 配置、旧版本指针及服务器持久数据，先隔离预检，再原子切换两个应用的 current 指针，重启并检查健康；失败恢复旧版本和路由。发布包及 Git 不含环境密钥和真实账户。


## 2026-12-07 账号有效期与应用授权

公开部署新增必填 `COURSESELECT_CAS_POLICY_URL=http://127.0.0.1:4317/internal/cas/access`。CAS 网关剥离客户端 `X-Course-Owner` 并重新注入不可变用户 ID；课程后端以此隔离数据与 CSRF。历史用户 ID 兼容原用户名摘要目录，删除重建同名用户使用新 ID，不继承旧数据。

每个上游 HTTP 请求（包含选退课、查询和通知）发送前向本机 CAS 检查课程权限，无正向缓存。每秒检查定时任务；账号过期、禁用、删除、撤权或检查服务不可用都会停止并持久化暂停全部任务、移除定时启动、停止抓取。恢复权限后保持暂停，用户手动启动。已发出的请求无法撤回，沿用原 pending/uncertain 处理避免自动重发。非公开本机运行继续支持独立使用。

检查：`npm run check && npm run build`，`npx vitest run tests/cas-deployment.test.ts tests/cas-policy.test.ts tests/backend.test.ts tests/runtime.test.ts tests/api-client.test.ts`。涵盖网关伪造、用户隔离、策略拒绝/故障、持久暂停、同名重建隔离及发出网络请求前重新校验；虚构账号，没有执行真实选退课。


发布验收：2026-12-07 已部署 `532c3bd` 到 `/opt/courseselect/releases/20261207-211613-532c3bd`，配套 CAS 为 `28a8aa0`、目录 `/opt/xxtsign/releases/20261207-211541-28a8aa0`。联合备份 `/root/wishsite-admin-backup-20261207-211541-28a8aa0/`。虚构账号在服务器隔离预检完成课程登录回跳、策略鉴权、只读课程状态及退出撤销；线上真实管理员只读复测同样通过，未执行真实选退课。课程专项 48 项通过，两端生产构建通过；原账号、课程持久文件及 SSH 出口配置保留。服务启动、公开健康、未登录保护正常。
