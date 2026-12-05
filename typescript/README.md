# CourseSelect React + TypeScript 迁移模块

从现有 Python 项目的 CAS 登录、教务查询、表格解析和选课流程移植，保留原 PyQt 程序及其数据文件。此模块不读取桌面 `accounts.json`、`cookies.json` 或日志。

`src/client.ts` 通过可注入的 Fetch 传输仅访问 WebProxy，将 CAS 与教务地址映射到代理；每个选课人有独立 CookieJar。`src/manager.ts` 管理多账号、课程缓存、待选任务、余量监控、验证码与持久化防重。`src/CourseSelectPanel.tsx` 提供 React 页面，宿主只需传入 `request()` 和 `onError()`。宿主必须提供加密的 `SecureStore`、原生网络和本地通知，不提供明文浏览器存储降级。

当前迁移覆盖：WebProxy CAS RSA 登录与企业微信二次验证、多个选课人、可选加密保存密码并只在明确过期后重登、已选课程、完整课程与班级本地查询、代码/名称/教师/校区/时间/余量筛选、待选与捡漏监控、手动图片验证码、明确确认退课与换课。不复制固定验证码、笼统匹配 `true` 判成功或网络异常后盲目重发写请求的做法。

查询页按课程展示，可分别展开/收起教学班；每页 20/50/100 门课程，移除原前 100 门限制。课程摘要显示名称、代码、学分、学院与班级匹配数，班级明确显示教学班课程编号 `cttId`、教师、课表、已录/容量和余量，隐藏选课范围及申请人数。内置与公开网页一致的 termID 89、2027 春学期快照，共 1643 门课程、2997 个教学班，无需登录即可查询。展开与组合筛选全部在本地完成，校区与时间须匹配同一条排课记录。人数标注快照时间；登录后可手动刷新单门课程。快照以 SHA256 修订号识别，旧反向人数缓存升级时替换为完整正确快照；同一修订号下保留手动刷新的班级缓存。已选课表学期不会改写课程目录学期。

待选与监控列表统一显示“课程名称 · 教师 · 课程编号”，加入待选与换课仍以具体教学班 `cttId` 为标识。

公开开课详情的 HTML 第 6、7、8 列依次为允许最大人数、申请人数、已录人数，规范化为 `capacity`、`applied`、`enrolled`。旧 Python JSON 的 `enrollCnt` 与 `applyCnt` 历史命名恰好反向，不能按键名直接移植其语义；本模块依据官方表头解析原始 HTML。

换课会先重新查询目标余量，确认后退旧课再选新课，两步不是原子操作；结果不确定时停止，保留账本并要求查询已选课程。Android 基础执行器保持原有串行余量监控；工作台后端 `../desktop/server/runtime.ts` 实现并发抢课、多候选捡漏与升级、定时启动、前置退课和批量登录。两端共享 AcademicClient、HTML/已选解析器、课程过滤及公开快照，工作台调度在 Node.js 后端独立运行。

新的前后端工作台位于 `../desktop/`，React 页面经 HTTP API 访问 Node.js 后端，不依赖 Electron、EXE 或 Python。更新公开快照使用 `node import-snapshot.mjs <public-course-query/catalog.json>`，再按需要同步 Android 源码。工作台课程查询使用后端缓存及浏览器内存复用。

Android 集成位置为 `D:\Code\XxtSign\app\mobile`。该应用通过 `tools/sync-course-select.mjs` 将本模块源码复制进自身仓库，构建不依赖桌面工程绝对路径；更新移植模块后再执行同步。账号密码与 Cookie 不进入源码快照。

已选查询会按账号保存带学期编号、更新时间和课程周次的 `SavedTimetable`，通过 `/timetable/semester` 保存学期锚点，通过只读 `/timetables` 提供隔离的课表快照。课程目录查询的学期与已选课表学期分开保存；切换实际已选学期时清除旧锚点，要求重新确认。

`src/timetable.ts` 解析单双周、周次范围、星期和连续/不连续节次，按香港时间计算最后一次实际下课时间，输出未结课、已结课或状态待确认。课表缺失或无法解析时不会假定仍在上课。Android 使用该快照限制作业范围，并提供学习通教学班关联和一键加入签到监控；不读取桌面 JSON 凭据。

```powershell
npm ci
npm run check
npm test
```

模拟验证不能证明当前教务选课权限或真实验证码策略。开发测试不应自动修改真实选课记录。

本分支没有直连登录或请求降级。`/login` 在密码验证后可能返回 `loginChallenge`；宿主通过 `/login/code` 和 `/login/verify` 完成企业微信验证，`/login/cancel` 取消。待验证 Cookie 仅保留内存，普通持久化只保存已完成会话。后台遇到 MFA 暂停，旧直连 Cookie 需重登。详见 [WebProxy 协议与验证](../desktop/WEBPROXY.md)。
