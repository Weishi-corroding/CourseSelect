# 已申请课程

学校 `POST /dhu/selectcourse/initSelCourses` 使用当前账号的 WebProxy 会话，表单为空。`enrollCourses` 仅表示已录取课程；`selectedCourses` 仅表示已申请课程，空数组表示当前无申请，不将申请混入课表或已录取列表。复用现有行解析器规范课程名称、课程代码、教学班编号、班序、教师、学分和上课安排。缓存按账号保存，申请数据标注学校返回的当前选课学期，不冒充历史申请。

本地 `POST /api/applications`：请求 `{accountId}`，返回现有 CourseSelectView，在账号上新增可选 `applications: {termId, checkedAt, courses, pendingWithdrawals}`。未加载申请字段与空列表分别显示；老缓存兼容。当前已选刷新也同步解析申请，不需要多发相同学校请求。

本地 `POST /api/applications/withdraw`：请求 `{accountId, termId, courseCode, classNo, confirm:true}`，沿用 CAS、同源和 CSRF 校验。先读取当前申请列表，验证学期和班级后调用 `cancelSC`，表单固定 `cancelType=2`；已录取退课及换课固定 `cancelType=1`，与 AGENTS.md 中的学校页面约定一致。用户确认撤销的是申请，按钮位于已申请列表中。成功响应后回查申请列表，移除后才确认完成；未知结果保留独立待确认记录，禁止自动或并发重复提交，不影响已录取退课记录。未确认、学期不符或班级不在申请中返回 400 且不提交。

申请成功回查与录取成功分别显示；申请记录不会被当作已录取课程写入课程表。验证只使用本地 Postman 模拟数据，不执行真实学校选课或退课。

复现：根目录运行 `postman simulation run postman/simulations/academic.sim.yaml --port 4916 --no-history --output ndjson`，desktop 目录运行 `npx tsx tests/applications.ts`。保存集合 `postman/collections/applications` 的 7 项断言通过；新增检查覆盖空/缺失申请列表、独立课程表、两种退课参数、拒绝/未知/回查未确认/响应丢失/并发退选、申请成功与录取成功的区分，以及桌面和共享 TypeScript 运行时。生产 UI 验证设置 `COURSESELECT_APPLICATIONS_UI_DIR` 为前端构建目录，再执行 `npx tsx tests/applications.ts --ui-only`，确认列表与课程表模式下申请区均位于下方，退选只移除申请。
