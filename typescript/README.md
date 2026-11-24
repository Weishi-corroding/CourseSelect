# CourseSelect React + TypeScript 迁移模块

从现有 Python 项目的 CAS 登录、教务查询、表格解析和选课流程移植，保留原 PyQt 程序及其数据文件。此模块不读取桌面 `accounts.json`、`cookies.json` 或日志。

`src/client.ts` 通过可注入的 Fetch 传输访问 CAS 与教务；每个选课人有独立 CookieJar。`src/manager.ts` 管理多账号、课程缓存、待选任务、余量监控、验证码与持久化防重。`src/CourseSelectPanel.tsx` 提供 React 页面，宿主只需传入 `request()` 和 `onError()`。宿主必须提供加密的 `SecureStore`、原生网络和本地通知，不提供明文浏览器存储降级。

当前迁移覆盖：CAS RSA 登录、多个选课人、可选加密保存密码并只在明确过期后重登、已选课程、分页课程目录、按需班级/课表查询、代码/名称/教师/校区/余量筛选、待选与手机捡漏监控、手动图片验证码、明确确认退课与换课。不复制固定验证码、笼统匹配 `true` 判成功或网络异常后盲目重发写请求的做法。

换课会先重新查询目标余量，确认后退旧课再选新课，两步不是原子操作；结果不确定时停止，保留账本并要求查询已选课程。当前未实现 Windows 版的并发高频抢课、多候选自动退旧课升级和定时启动。班级详情按需读取，教师/校区/余量过滤只针对已加载的班级。

Android 集成位置为 `D:\Code\XxtSign\app\mobile`。该应用通过 `tools/sync-course-select.mjs` 将本模块源码复制进自身仓库，构建不依赖桌面工程绝对路径；更新移植模块后再执行同步。账号密码与 Cookie 不进入源码快照。

```powershell
npm ci
npm run check
npm test
```

模拟验证不能证明当前教务选课权限或真实验证码策略。开发测试不应自动修改真实选课记录。
