# 教学计划只读查询与解析

已新增请求和解析，没有添加或修改界面入口。此接口不自动轮询，不加入课程提交、退课、定时或通知流程；查询结果单独返回，不放入每秒 `/state`，也不持久化成绩副本。

## 调用

共享客户端：`AcademicClient.teachingPlan(studNo, scSemester)`。

桌面后端：`POST /api/teaching-plan`，遵循已有同源、Host、CSRF 校验。请求 JSON：

```json
{"accountId":"已有账号的 ID", "scSemester":"20262027s"}
```

`accountId` 省略时取当前账号；学号从该账号的 `username` 读取，客户端传入的 `studNo` 不覆盖账号身份。`scSemester` 是学年加 `a/s` 的学期代码，不能填写数字 termID，例如 `89`。

上游请求为 `POST https://jwgl.dhu.edu.cn/dhu/selectcourse/initTSCourses`，使用 URL 编码表单 `studNo=<账号学号>&scSemester=20262027s&type=selectCourse`，`Referer` 为 `/dhu/selectcourse/toSH`，保留 Origin、XHR 请求头，Cookie 从账号独立会话中取得。没有硬编码用户提供的 Cookie。登录过期沿用现有后端只读请求的自动登录与一次重试机制。

返回 `TeachingPlanResult` 包含 `accountId`、`studentNo`、`scSemester`、`checkedAt` 和解析后的 `data`。失败、HTML 登录页、无效 JSON、缺失关键结构均报错，不会返回假的“已完成”或空计划。

## 字段解释

| 上游字段 | 解析结果 | 解释与限制 |
| --- | --- | --- |
| `tsCourses.bigSortKinds` | `groups` | 培养方案大类顺序 |
| `tsCourses.tsCredits` | `requiredCredits` | 各大类及子类的要求学分，不是获得学分 |
| `tsCourseMapNoCagegory` | `coursesByGroup` | 按大类列出的具体培养方案课程；上游拼写如此 |
| `tsCourseMapWidthCategory` | `categoriesByGroup` | 各大类包含哪些课程类别；上游拼写如此 |
| `tsCategoryCourseMap` | `categoryRequirements` | 分类结构、课程列表和原 `scores` 值；样本均为 0，不能据此认定该类别没修过 |
| `categorySCGMap` | `recordedCoursesByCategory` | 按类别归集的课程，包括可能未出分的记录，不能直接当作已经完成 |
| `crScores` | `scoresByCourse` | 课程代码 → 多条 `[学期, 成绩, 学分, 未确定标记]`。第四项以 `serverFlag` 保留 |
| `scgMap` | `scgMap` | 样本为空，保留原结构，不推定含义 |
| `courseCategory` | `categoryNames` | 类别名称集合，不代表每一类均是此用户的毕业要求 |
| `otherScore` | `extraCourses` | 独立返回的其他课程成绩记录，不能直接当作已经获得的计划外学分 |
| `socialTestScore` | `socialTests` | 社会考试的名称、成绩、日期，成绩可能是字符串 |
| `creditReplacedSet` | `creditReplacements` | 保留原数组；样本为空，抵扣规则尚未证实 |
| `isArtMajor` | `isArtMajor` | 艺术专业标识 |
| `showDesc`、未知字段 | `raw` | 保留完整原始响应；不推定未知字段的业务含义 |

课程记录保留学分、建议学期、细分类别、专业方向和说明。`joinCredit`/`joinScorePoint` 的“是/否”分别映射为是否计入学分/绩点；它们不是该门课程是否已经通过的标记。计划中的 `1A`/`3B` 等建议修读阶段与成绩中的 `20252026a` 等实际学期保留为不同原始值。

## 本次用户样本分析

8 个大类、68 条未归类到子类别的计划课程记录，另有 10 条按类别归集的课程记录。这些来自不同索引，不能直接相加当作独立课程数。

| 大类 | 要求学分 |
| --- | ---: |
| 通识教育-必修课 | 55.5 |
| 通识教育-选修课 | 6 |
| 学科基础-必修课 | 33 |
| 学科基础-选修课 | 6 |
| 专业方向-必修课 | 9 |
| 专业方向-选修课 | 8 |
| 综合实践-必修课 | 4.5 |
| 实践教学-必修课 | 34 |
| 合计 | 156 |

子类学分要求是大类中的约束，例如公共外语类 4、体育类 4、四史教育类 1、劳动教育类 2；不再次加到 156 上。

`crScores` 包含 53 个课程代码、59 条记录。40 条记录已有成绩、19 条未出分；按课程代码观察，35 门具有成绩、18 门只有未出分记录。6 个代码各有重复记录：`126831`、`126832`、`220015`、`220017`、`231104`、`360181`。这些重复在样本中是相同元组，不能重复计学分；解析保留记录并报告重复代码，避免擅自覆盖历史成绩。

`otherScore` 中的软件测试与度量（`131591`）为 3 学分，但成绩为 `null`，不能算作已完成。`socialTestScore` 含一条大学英语四级考试记录。`creditReplacedSet` 与 `scgMap` 为空；全部成绩元组的第四项为 0，无法仅据此确定其含义。

当前 `summary` 提供要求学分总量、成绩记录/课程计数、未出分和重复情况。`completedCredits` 明确为 `null`，没有把选课中、未出分、重复记录或抵扣规则未知的数据当成已完成学分，也未判定毕业达标。须进一步核实学校的成绩通过、替代课程与分类归属规则后，才能计算可靠的完成率。

## 验证

项目内复用了原 academic Postman 模拟并增加该接口，所有账号和成绩均为虚构。运行：

```powershell
cd D:\Projects\CourseSelect
postman simulation run postman/simulations/academic.sim.yaml --port 4900 --no-history --output ndjson
# 另一终端
cd desktop
npm run check
npm test
```

集成测试校验真实 HTTP 表单、Cookie、Referer、CSRF、账号绑定、登录过期重试，以及 HTTP 错误、无效 JSON、拒绝响应和结构错误。完整用户响应还在本地直接解析核对，未复制到测试 fixture；源码和测试不包含用户 Cookie、密码或完整成绩明细。
