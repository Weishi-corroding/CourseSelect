# CourseSelect

东华大学选课辅助桌面工具，提供账号管理、课程查询、课程计划、选课监控、捡漏监控和升级课程等功能。

最新 Windows 版本可在 [GitHub Releases](https://github.com/Weishi-corroding/CourseSelect/releases) 下载。

React + TypeScript 移植模块位于 [typescript/](typescript/README.md)，已接入 XxtSign Android 本地客户端；原 Windows 程序仍可独立使用。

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
  用 `accounts.json` 中的账号密码自动更新 Cookie 并继续监控，无需手动干预。

## Windows 直接使用

从 [Releases](https://github.com/Weishi-corroding/CourseSelect/releases) 下载 `CourseSelect-*-windows-x64.exe`，双击启动即可。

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
