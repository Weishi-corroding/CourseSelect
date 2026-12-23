# CourseSelect

东华大学课程查询与选课工具。桌面工作台现使用 React 前端 + Node.js TypeScript 后端，通过浏览器访问，与 Android 共享课程模块。

## WebProxy 分支

桌面工作台支持选择直连 CAS/JW 或 WebProxy，默认 WebProxy。账号页在“更新所选账号登录态”按钮右侧选择链路，课程页添加账号时也可选择；批量登录将选择保存到所选账号，自动重登沿用账号设置。切换链路会清除当前会话，需重新登录。WebProxy 支持企业微信二次验证，门户与教务身份均校验成功后才建立会话。详见 [登录链路、接口和复测说明](desktop/WEBPROXY.md)。

## TypeScript 前后端工作台

源码和运行说明位于 [desktop/](desktop/README.md)，共享模块位于 [typescript/](typescript/README.md)。不再使用 Electron 或 EXE，前端通过 HTTP API 访问后端；需要 Node.js 22.12+。

内置 termID 89、2027 春学期的 1643 门课程与 2997 个教学班。无需登录即可查询；点击课程展开本地教学班，不发送详情请求，筛选覆盖全部数据。班级显示教学班课程编号、教师、校区、课表、已录人数、容量与余量。已录人数是快照值，可登录教务后手动刷新。查询与分页不消耗服务器流量。

多账号、自动重登、待选/待退、并发抢课、多候选捡漏与升级、定时、验证码、PushPlus、日志、主题及课程抓取均保留，见 [功能对照](desktop/PARITY.md)。账号与会话由后端加密保存，旧配置通过浏览器选择并上传到本机后端。加入计划不会自动提交；关闭网页后任务继续运行，停止后端才会停止任务，未知结果保留账本并要求回查。

```powershell
cd typescript
npm ci
cd ..\desktop
npm ci
npm run dev
```

## 旧 Python 客户端（保留历史源码）

以下为旧 Python 程序的历史功能和源码运行资料；当前工作台使用上面的 TypeScript 前后端流程。

## 功能

- 管理多个选课人及其登录 Cookie。
- 可按当前账号查询教务系统中的已选课程（只读，不修改选课记录）。
- 拉取学期课程与课表数据，自动按服务器总记录分页获取。
- 按课程代码、名称、教师、校区、上课时间和剩余名额查询课程。
- 将课程班级（`cttId`）加入待选或待删除计划；列表支持 Ctrl 多选和 Delete 删除。
- 对待选课程并发选课，支持验证码输入和 PushPlus 通知。
  支持捡漏模式：监控待选课程的目标班级，在出现空位时尝试选课。
- 支持升级模式：可设置多个备选班级，任一班级出现空位即可尝试升级。
- 登录态失效时自动重新登录：请求被跳回统一登录页即判定 Cookie 过期，
  使用已保存密码尝试 WebProxy 重登；学校要求企业微信验证码时需手动完成验证。

## 旧 Python 使用说明（历史）

旧版本曾通过 EXE 分发；当前已停止该构建方式，使用前文的 TypeScript 前后端工作台。

首次使用前，依次完成：

1. 在当前账号下添加选课人。
2. 更新该选课人的 Cookie。
3. 在“课程查询”中获取课程数据。
4. 查询课程并加入待选计划，再按需启动选课或捡漏监控。

## 从源码运行

需要 Python 3.10 或更高版本。

```bash
git clone https://github.com/Weishi-corroding/CourseSelect.git
cd CourseSelect
python -m pip install -r requirements.txt
python -m courseselect
```

课程数据也可以单独抓取：

```bash
python -m courseselect.course_fetcher
```

## 课程查询

课程查询页会读取 `data/courses_full.json`。可直接在界面内点击获取课程，或运行 `python -m courseselect.course_fetcher` 生成数据文件。

查询结果按课程分组，每页 20/50/100 门课程，点击课程展开具体教学班。班级列直接显示教学班课程编号 `cttId`、教师、校区、课表、已录/容量和余量；选择具体班级后可加入待选，选择课程父行不会误加入整门课。待选列表显示课程名称、教师和课程编号。教师、校区、星期、节次和余量条件在班级层面组合筛选，分页不会拆开同一课程的班级。

人数按官方 HTML“容量、申请、已录”顺序解析；Python 新文件标记 `count_schema=2`，`applyCnt` 表示申请、`enrollCnt` 表示已录。旧文件加载时优先按原始 HTML 校正，没有原始 HTML 的旧格式按历史列映射升级一次，避免重复交换。界面隐藏申请人数，不再通过旧反向字段计算余量。界面新建查询默认学期为 89，加载其他学期文件后会自动切换至对应学期。

抓取前可在课程查询页顶部修改“学期编号”（教务系统的 `termId`，界面默认 89，命令行可通过 `--term 89` 指定）。“重新抓取全部”和“抓取指定课程”均使用该编号，抓取期间不可修改。指定课程仅与同一学期的本地数据合并；不同学期或未标明学期的旧数据不会混入本次结果。命令行可使用 `python course_fetcher.py --term 89` 指定学期。

支持松江与延安路校区筛选。地点识别覆盖松江、大学生体育中心、刘翔体育场、学院楼、图文信息大楼、化工楼、复材大楼、综合实验楼、工程训练中心，以及延安路、1—4 教、逸夫楼、中南楼、中北楼、旭日楼、管理楼和 IECB 等地点。

勾选“跳过礼貌等待”后，课程抓取会连续请求课程详情；默认模式会在请求之间保留短暂等待。

## 本地数据文件

| 文件 | 作用 |
| --- | --- |
| `data/accounts.json` | 选课人账号信息 |
| `data/cookies.json` | Cookie 缓存 |
| `data/courses.json` | 各选课人的待选课程班级 |
| `data/delete_courses.json` | 各选课人的待删除课程班级 |
| `data/courses_full.json` | 课程查询和监控使用的课程与课表数据 |
| `data/settings.json` | 本地界面与运行设置 |

首次启动新版应用时，根目录中的旧版 JSON 文件会自动复制到 `data/`；之后所有读写均使用 `data/`。

## 项目结构

| 路径 | 作用 |
| --- | --- |
| `src/courseselect/api/client/` | 教务系统、验证码及通知 HTTP 客户端 |
| `src/courseselect/config/` | 应用设置模型、默认值与保存逻辑 |
| `src/courseselect/repositories/` | 运行数据路径、原子 JSON 读写与目录导入 |
| `src/courseselect/*.py` | 应用入口、业务编排与界面代码 |
| `scripts/` | 教学计划下载、构建等维护脚本 |
| `tests/` | 离线单元测试与回归测试 |
| `src/courseselect/assets/` | 随应用安装和打包的静态资源 |
| `packaging/` | PyInstaller 打包配置 |
| `data/` | 本地运行数据与版本化教学计划快照 |
| `pyproject.toml` | 项目元数据、依赖和命令行入口 |

安装后也可以直接运行 `courseselect`，或用
`courseselect-fetch-courses` 抓取课程数据。Windows 打包命令为：

```powershell
.\scripts\build.ps1
```

“文件 → 导入配置目录”既可以选择 `data/` 本身，也可以选择包含 `data/`
的项目目录。导入会先验证全部源文件，再写入账号、Cookie、待选/待退、
已选课程缓存、完整课程数据和界面设置；导入完成后会刷新设置与课程查询。

## 开发验证

```bash
python -m unittest discover -s tests -q
```

## 许可证

本项目未附带许可证文件。使用者应自行遵守学校选课系统的规则与要求。
