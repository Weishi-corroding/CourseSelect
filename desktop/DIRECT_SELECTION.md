# 教学班直接选课

`POST /api/select`，JSON 请求体：`{ "accountId": "已登录教务账号ID", "termId": 89, "cttId": "教学班课程编号", "confirm": true }`。沿用 CAS、同源与 `X-CSRF-Token` 校验；当前学期及教学班必须来自课程缓存。点击“选择课程”即为本次单次提交的确认，不再弹出确认框。

返回现有 DesktopView。任务保存到 `tasks`，`mode=direct`、`once=true`，仅调用一次学校 scSubmit，不先检查余量，不自动循环提交。成功后回读已选课程，回读成功才标记 done；要求图片验证码时标记 captcha，由卡片弹出输入框，沿用 `/api/captcha`、`/api/captcha-submit`。验证码提交同样只执行一次。明确拒绝后暂停，超时或结果不明标记 uncertain，保留记录并禁止重复发送，用户先回查已选课程。

未确认、未登录教务账号、学期已切换、教学班不存在、账号有正在运行的任务、同课程有待确认或验证码任务时返回现有 400 错误格式且不提交。未登录 CAS 返回 401，CSRF 不匹配返回 403。用户主动重新启动任务监控时清除 once，恢复原有监控行为。

验证仅针对新增路径，使用现有 Postman 本地 academic 模拟服务；不发送真实学校选课或退课请求，不运行全量回归。

复现：根目录运行 `postman simulation run postman/simulations/academic.sim.yaml --port 4915 --no-history --output ndjson`；desktop 目录运行 `npx tsx tests/direct-selection.ts`。该命令创建隔离临时数据，执行保存的 `postman/collections/direct-selection`（6 项断言），并检查成功、拒绝、未知、未回查到、验证码、并发六种场景，确认请求次数及真实表单序列化。CLI 未登录时只执行本地集合，不发布云工作区。UI 验证设置 `COURSESELECT_DIRECT_UI_DIR` 为生产构建目录后运行 `npx tsx tests/direct-selection.ts --ui-only`。
