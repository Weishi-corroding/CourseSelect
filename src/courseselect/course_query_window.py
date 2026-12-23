# -*- coding: utf-8 -*-
"""
开课数据图形化查询工具 — Glassmorphism UI
读取 courses_full.json，提供多条件筛选：
  - 课程代码（前缀匹配）
  - 开课校区（松江 / 延安路）
  - 是否未录满
  - 上课时间（星期 + 节次）
"""

import sys
import os
import re
import time

from PyQt5.QtWidgets import (
    QApplication, QMainWindow, QWidget, QVBoxLayout, QHBoxLayout,
    QLabel, QLineEdit, QPushButton, QComboBox, QCheckBox, QSpinBox,
    QTreeView, QHeaderView, QFrame,
    QSizePolicy, QStatusBar, QAbstractItemView, QGroupBox,
    QGridLayout, QMessageBox, QFileDialog, QSplitter,
    QInputDialog, QAction, QDialog, QProgressBar, QTextEdit, QLayout,
)
from PyQt5.QtGui import QFont, QColor, QBrush, QCursor
from PyQt5.QtCore import Qt, QSize, pyqtSignal, QTimer
from .course_table_model import CourseTableModel, CourseTreeModel
from .ui_components import (workspace_style, InterruptibleThread, BufferedLogView, scrollable_content,
                            fit_window, install_interface_scale)
from functools import lru_cache
from .repositories import (
    data_path,
    ensure_data_dir,
    ensure_data_file,
    load_accounts,
    load_cookies_dict,
    read_json,
    selected_courses_for_user,
)

# ── 抓取课程线程 ─────────────────────────────────────────────────────
from .api.client.course_catalog import (
    fetch_course_list, fetch_course_timetable,
    cleanup_fetch_session, _parse_timetable_html, SessionExpired,
    load_existing_courses, merge_courses, save_json, normalize_course_snapshot,
)
# 自动重新登录依赖
from .api.client.course_selection import refresh_cookies_for_user


class FetchCoursesThread(InterruptibleThread):
    """后台抓取课程，完成后自动保存到 courses_full.json"""
    progress = pyqtSignal(str)
    progress_step = pyqtSignal(int, int, str)  # (current_1based, total, label)；total=0 表示忙碌/不确定
    finished_signal = pyqtSignal(object)  # dict: 完整数据
    error_signal = pyqtSignal(str)

    def __init__(self, cookie_str, course_codes=None, term_id=88, *,
                 skip_polite_wait=False, user_name=""):
        super().__init__()
        self.cookie_str = cookie_str
        self.user_name = user_name
        self.course_codes = course_codes   # None=全部, [list]=指定课程代码
        self.term_id = term_id
        self.skip_polite_wait = skip_polite_wait
        self._stop_requested = False

    def stop(self):
        """请求中断抓取；run() 主循环每次迭代检查此标志"""
        self._stop_requested = True
        super().stop()

    # ── 自动重新登录 ─────────────────────────────────────────────────
    def _relogin(self):
        """Refresh the currently selected account and replace this thread's Cookie."""
        if not self.user_name:
            raise RuntimeError("未选择账号，无法自动更新 Cookie")
        self.progress.emit(f"🔐 检测到 Cookie 失效，正在为「{self.user_name}」自动重新登录…")
        self.progress_step.emit(0, 0, f"🔐 正在重新登录（{self.user_name}）…")
        new_cookie_str = refresh_cookies_for_user(
            self.user_name, report_callback=self.progress.emit)
        if not new_cookie_str:
            raise RuntimeError(f"账号「{self.user_name}」自动更新 Cookie 失败，请检查账号密码")
        self.cookie_str = new_cookie_str
        self.progress.emit("✅ 重新登录成功，继续抓取…")

    def _call_with_relogin(self, fn, *args, **kwargs):
        """包裹 fetch_course_list / fetch_course_timetable：捕获 SessionExpired
        触发一次自动重登录后重试一次。重登失败或重试仍失败则向上抛。

        约定：被包裹的函数第一个位置参数必须是 cookie 字符串，由本方法
        从 self.cookie_str 实时注入——这样 _relogin 写入的新 cookie 才会
        被重试使用。"""
        try:
            return fn(self.cookie_str, *args, **kwargs)
        except SessionExpired:
            self._relogin()
            # 每个失败请求只重试一次；重试仍被重定向时交给外层报错，避免死循环。
            return fn(self.cookie_str, *args, **kwargs)

    def run(self):
        try:
            self.progress.emit("📡 正在获取课程列表...")
            self.progress_step.emit(0, 0, "📡 获取课程列表中...")
            courses = self._call_with_relogin(
                fetch_course_list, term_id=self.term_id,
            )
            if not courses:
                self.error_signal.emit(
                    "获取课程列表失败。\n\n"
                    "请检查网络或账号密码后重试；详细原因已写入运行日志。"
                )
                return

            # 标准化字段
            normalized = []
            for c in courses:
                normalized.append({
                    "id": c.get("id", ""),
                    "kcbh": c.get("kcbh", ""),
                    "kcmc": c.get("kcmc", ""),
                    "xf": c.get("xf", ""),
                    "orgname": c.get("orgname", ""),
                    "jxdg_url": c.get("jxdg_url", ""),
                    "jxrl_url": c.get("jxrl_url", ""),
                })

            # 如果指定了课程代码/编号，只抓取这些
            if self.course_codes is not None:
                known_kcbh = {c["kcbh"] for c in normalized}
                # 分离出已知的课程代码和待解析的编号
                kcbh_to_fetch = {c for c in self.course_codes if c in known_kcbh}
                unresolved = [c for c in self.course_codes if c not in known_kcbh]

                if unresolved:
                    self.progress.emit(f"🔍 正在解析课程编号(cttId): {unresolved}...")
                    ctt_map = self._build_ctt_map()
                    for code in unresolved:
                        if code in ctt_map:
                            kcbh = ctt_map[code]
                            kcbh_to_fetch.add(kcbh)
                            self.progress.emit(f"  cttId {code} → kcbh {kcbh}")
                        else:
                            self.error_signal.emit(
                                f"❌ 无法识别: {code}（不是课程代码，也非已知课程编号）")
                            return

                filtered = [c for c in normalized if c["kcbh"] in kcbh_to_fetch]
                skipped = len(normalized) - len(filtered)
                normalized = filtered
                if not normalized:
                    self.error_signal.emit("❌ 未找到指定的课程代码/编号")
                    return
                if skipped:
                    self.progress.emit(f"⏭️ 跳过了 {skipped} 门未匹配的课程")

            # 逐门获取详细开课信息
            total = len(normalized)
            self.progress.emit(f"🚀 开始获取 {total} 门课程的详细信息...")
            if self.skip_polite_wait:
                self.progress.emit("⚡ 极速模式已启用：跳过课程之间的礼貌等待")

            results = []
            cancelled = False
            for i, course in enumerate(normalized):
                if self._stop_requested or not self.is_running:
                    cancelled = True
                    self.progress.emit("⏹ 用户已取消抓取，停止后续请求")
                    break

                kcbh = course["kcbh"]
                kcmc = course["kcmc"]
                self.progress.emit(f"  [{i+1}/{total}] {kcbh} {kcmc}")
                self.progress_step.emit(i + 1, total, f"{kcbh} {kcmc}")

                timetable = self._call_with_relogin(
                    fetch_course_timetable, kcbh, term_id=self.term_id,
                )
                results.append({**course, "timetable": timetable})

                # 正常模式下礼貌等待，极速模式连续请求。
                if not self.skip_polite_wait and i < total - 1:
                    self.msleep(300)

            if cancelled or not self.is_running:
                # 取消时不写文件、不发 finished_signal；仅作为 error_signal 路径之外的中性结束
                self.error_signal.emit("⏹ 抓取已取消（未写入 courses_full.json）")
                return

            # 组装输出
            output = {
                "meta": {
                    "term_id": self.term_id,
                    "fetch_time": time.strftime("%Y-%m-%d %H:%M:%S"),
                    "total_courses": len(normalized),
                    "fetched_detail_count": len(results),
                },
                "courses": results,
            }

            # 保存到默认文件
            output_path = data_path("courses_full.json")
            if self.course_codes is not None:
                # 指定课程抓取保留同学期其余课程，不能混入旧学期班级。
                existing = load_existing_courses(output_path, term_id=self.term_id)
                if existing:
                    output["courses"] = merge_courses(existing, results)
                    output["meta"]["total_courses"] = len(output["courses"])
                    output["meta"]["refreshed_count"] = len(results)
                    output["meta"]["merged_with_existing"] = True
            save_json(output, output_path)

            total = len(output["courses"])
            if output["meta"].get("merged_with_existing"):
                self.progress.emit(
                    f"✅ 抓取完成！本次刷新 {len(results)} 门，"
                    f"{output_path} 现共 {total} 门课程（其余课程已保留）")
            else:
                self.progress.emit(f"✅ 抓取完成！{total} 门课程已保存到 {output_path}")
            self.finished_signal.emit(output)

        except Exception as e:
            self.error_signal.emit(f"❌ 抓取异常: {e}")
        finally:
            cleanup_fetch_session()

    def _build_ctt_map(self):
        """从现有的 courses_full.json 构建 cttId → kcbh 映射"""
        path = ensure_data_file("courses_full.json")
        if not os.path.exists(path):
            return {}
        try:
            data = read_json(path)
            mapping = {}
            for course in load_existing_courses(path, term_id=self.term_id) or []:
                kcbh = course.get("kcbh", "")
                tt = course.get("timetable")
                if not tt:
                    continue
                for cls in tt.get("classes", []):
                    ctt = cls.get("cttId")
                    if ctt:
                        mapping[str(ctt)] = kcbh
            return mapping
        except:
            return {}

DATA_FILE = data_path("courses_full.json")


class FetchProgressDialog(QDialog):
    """全量/指定课程抓取的实时进度弹窗。

    与工作台共用主题、界面缩放和屏幕尺寸适配。
    """
    def __init__(self, parent, thread):
        super().__init__(parent)
        self.thread = thread
        self.dark_mode = getattr(parent, 'dark_mode', True)
        self._finished = False  # 完成/出错后切换按钮行为

        self.setWindowTitle("课程数据抓取")
        self.setObjectName("FetchProgressDialog")
        fit_window(self, 0.52, 0.62)
        self.setWindowModality(Qt.ApplicationModal)
        # 去掉右上角关闭按钮，只能通过底部按钮关闭，防止误关闭后线程仍在跑
        self.setWindowFlags(
            (self.windowFlags() | Qt.WindowTitleHint)
            & ~Qt.WindowCloseButtonHint
        )

        layout = QVBoxLayout(self)
        layout.setContentsMargins(24, 22, 24, 22)
        layout.setSpacing(14)

        # 标题
        eyebrow = QLabel("COURSESELECT  /  DATA")
        eyebrow.setObjectName("Eyebrow")
        layout.addWidget(eyebrow)
        title = QLabel("抓取课程数据")
        title.setObjectName("Title")
        layout.addWidget(title)

        progress_card = QFrame()
        progress_card.setObjectName("Card")
        progress_layout = QVBoxLayout(progress_card)
        progress_layout.setContentsMargins(16, 14, 16, 14)
        progress_layout.setSpacing(12)

        # 当前状态（正在抓什么）
        self.status_label = QLabel("准备开始...")
        self.status_label.setWordWrap(True)
        self.status_label.setTextFormat(Qt.PlainText)
        progress_layout.addWidget(self.status_label)

        # 进度条 + 计数
        bar_row = QHBoxLayout()
        bar_row.setSpacing(10)
        self.progress_bar = QProgressBar()
        self.progress_bar.setRange(0, 0)  # 初始忙碌态
        self.progress_bar.setTextVisible(True)
        self.progress_bar.setFormat("%p%")
        bar_row.addWidget(self.progress_bar, 1)

        self.count_label = QLabel("— / —")
        self.count_label.setObjectName("Muted")
        self.count_label.setAlignment(Qt.AlignRight | Qt.AlignVCenter)
        bar_row.addWidget(self.count_label)
        progress_layout.addLayout(bar_row)
        layout.addWidget(progress_card)

        # 日志区
        log_title = QLabel("抓取日志")
        log_title.setObjectName("Muted")
        layout.addWidget(log_title)
        self.log_view = BufferedLogView()
        self.log_view.setMinimumHeight(100)
        self.log_view.setLineWrapMode(BufferedLogView.WidgetWidth)
        layout.addWidget(self.log_view, 1)

        # 底部按钮
        btn_row = QHBoxLayout()
        hint = QLabel("Ctrl + 滚轮缩放 · Ctrl + 0 恢复")
        hint.setObjectName("Muted")
        hint.setWordWrap(True)
        btn_row.addWidget(hint)
        btn_row.addStretch(1)
        self.btn = QPushButton("取消抓取")
        self.btn.setObjectName("Primary")
        self.btn.clicked.connect(self._on_btn_clicked)
        btn_row.addWidget(self.btn)
        layout.addLayout(btn_row)

        self._apply_style()

    # ── 槽函数 ───────────────────────────────────────────────────────
    def on_step(self, current, total, label):
        """结构化进度信号入口：current=1基索引，total=总数（0 表示未知/忙碌），label=当前条目"""
        if total > 0:
            if self.progress_bar.maximum() != total:
                self.progress_bar.setRange(0, total)
            self.progress_bar.setValue(current)
            self.count_label.setText(f"{current} / {total}")
            self.status_label.setText(f"正在抓取：{label}")
        else:
            # 维持忙碌态
            self.progress_bar.setRange(0, 0)
            self.count_label.setText("— / —")
            self.status_label.setText(label)

    def on_log(self, msg):
        """沿用工作台日志：批量刷新，翻阅历史时保留滚动位置。"""
        self.log_view.append(msg)

    def on_finished(self, _data):
        self._finished = True
        self.log_view.flush()
        # 进度条置满（若已知 total）
        if self.progress_bar.maximum() > 0:
            self.progress_bar.setValue(self.progress_bar.maximum())
        else:
            self.progress_bar.setRange(0, 1)
            self.progress_bar.setValue(1)
        self.status_label.setText("✅ 抓取完成")
        self.btn.setText("关闭")
        self.btn.setEnabled(True)
        # 允许窗口栏关闭按钮可用（如果系统重新加上）
        self.setWindowFlags(self.windowFlags() | Qt.WindowCloseButtonHint)
        self.show()  # 重应用 windowFlags 需要重新 show

    def on_error(self, msg):
        self._finished = True
        self.progress_bar.setRange(0, 1)
        self.progress_bar.setValue(0)
        self.status_label.setText("❌ 抓取中断 / 出错")
        self.log_view.append(msg)
        self.log_view.flush()
        self.btn.setText("关闭")
        self.btn.setEnabled(True)
        self.setWindowFlags(self.windowFlags() | Qt.WindowCloseButtonHint)
        self.show()

    def _on_btn_clicked(self):
        if self._finished:
            self.accept()
            return
        # 线程仍在跑 → 请求中断
        if self.thread is not None:
            try:
                self.thread.stop()
            except Exception:
                pass
        self.btn.setText("正在取消…")
        self.btn.setEnabled(False)
        self.status_label.setText("⏹ 正在取消，等待当前请求结束…")

    def closeEvent(self, event):
        # 只允许在 _finished 后通过窗口关闭按钮关闭
        if self._finished:
            event.accept()
        else:
            event.ignore()

    def keyPressEvent(self, event):
        # ESC 等同点击按钮：未完成时走"取消"，完成后才允许关闭
        if event.key() == Qt.Key_Escape:
            self._on_btn_clicked()
            return
        super().keyPressEvent(event)

    # ── 样式 ──────────────────────────────────────────────────────────
    def _apply_style(self):
        self.setStyleSheet(workspace_style(self.dark_mode))


DAY_MAP = {
    "一": 1, "二": 2, "三": 3, "四": 4, "五": 5,
    "六": 6, "日": 7,
}
DAY_REVERSE = {v: k for k, v in DAY_MAP.items()}
DAY_OPTIONS = ["全部", "周一", "周二", "周三", "周四", "周五", "周六", "周日"]

# ── 数据辅助函数 ──────────────────────────────────────────────────
def load_courses(filepath):
    return normalize_course_snapshot(read_json(filepath))


@lru_cache(maxsize=2048)
def parse_time_slot(text):
    """解析星期和节次，兼容点分隔、逗号和连续范围。"""
    normalized = str(text or "").strip().replace("星期", "周").replace("天", "日")
    m = re.search(r"周([一二三四五六日1-7])", normalized)
    if not m:
        return None, []
    day_token = m.group(1)
    day = DAY_MAP.get(day_token) or int(day_token)
    remainder = normalized
    periods = set()
    for start, end in re.findall(r"(\d{1,2})\s*[-~～至]\s*(\d{1,2})", remainder):
        first, last = int(start), int(end)
        periods.update(range(min(first, last), max(first, last) + 1))
    ranges_removed = re.sub(r"\d{1,2}\s*[-~～至]\s*\d{1,2}", "", remainder)
    periods.update(int(value) for value in re.findall(r"\d{1,2}", ranges_removed))
    return day, sorted(value for value in periods if 1 <= value <= 13)


@lru_cache(maxsize=2048)
def parse_weeks(text):
    """把 ``1-16周``、``1-16周(单)`` 等周次表示转换为周集合。"""
    normalized = str(text or "").strip().replace("，", ",").replace("－", "-")
    if not normalized:
        return None
    weeks = set()
    for start, end in re.findall(r"(\d{1,2})\s*[-~～至]\s*(\d{1,2})", normalized):
        first, last = int(start), int(end)
        weeks.update(range(min(first, last), max(first, last) + 1))
    ranges_removed = re.sub(r"\d{1,2}\s*[-~～至]\s*\d{1,2}", "", normalized)
    weeks.update(int(value) for value in re.findall(r"\d{1,2}", ranges_removed))
    if "单" in normalized:
        weeks = {week for week in weeks if week % 2 == 1}
    elif "双" in normalized:
        weeks = {week for week in weeks if week % 2 == 0}
    return frozenset(weeks) if weeks else None


def selected_course_schedules(courses):
    """从已选课程接口数据中提取可用于冲突判断的上课时间。"""
    schedules = []
    for course in courses or []:
        if not isinstance(course, dict):
            continue
        for index in range(1, 5):
            day, periods = parse_time_slot(course.get(f"classTime{index}", ""))
            if day is not None and periods:
                schedules.append((day, frozenset(periods), parse_weeks(course.get(f"useWeek{index}", ""))))
    return schedules


def schedule_conflicts_with_selected(schedule, selected_schedules):
    """星期、节次及周次均相交时判定冲突；缺失候选时间时不误删。"""
    if not isinstance(schedule, dict):
        return False
    day, periods = parse_time_slot(schedule.get("time_slot", ""))
    if day is None or not periods:
        return False
    candidate_weeks = parse_weeks(schedule.get("weeks", ""))
    candidate_periods = set(periods)
    for selected_day, selected_periods, selected_weeks in selected_schedules:
        if day != selected_day or not candidate_periods.intersection(selected_periods):
            continue
        if candidate_weeks is None or selected_weeks is None or candidate_weeks.intersection(selected_weeks):
            return True
    return False


@lru_cache(maxsize=4096)
def detect_campus(classroom, selection_scope=""):
    """优先根据教室名判断校区，无法识别时使用选课范围字段兜底。"""
    location = str(classroom or "").strip()
    if (location.startswith("松") or
            any(keyword in location for keyword in (
                "松江", "大学生体育中心", "刘翔体育场", "学院楼", "图文",
                "化工楼", "复材大楼", "综合实验楼", "工程训练中心",
            ))):
        return "松江"
    if (location.startswith("延") or "延安路" in location or
            re.match(r"^[1-4]教", location) or
            "逸夫楼" in location or re.match(r"^逸\d", location) or
            "中南楼" in location or location.startswith(("中南", "中北")) or
            re.match(r"^3[北南主]", location) or
            any(keyword in location for keyword in ("旭日楼", "管理楼", "IECB"))):
        return "延安路"

    scope = str(selection_scope or "").strip()
    if "松江" in scope:
        return "松江"
    if "延安路" in scope:
        return "延安路"
    return ""


def detect_campus_from_major(suggested_major):
    """从「建议优选专业」字段抽取校区。

    部分课程（尤其是公共课）此列存的是 "延安路校区" / "松江校区" 这类
    明确的校区名；对专业课则可能是具体专业名（如 "信息工程"），抽不到
    返回 ''，由调用方回退到 detect_campus 用教室兜底。
    """
    if not suggested_major:
        return ""
    s = suggested_major
    if "松江" in s:
        return "松江"
    if "延安路" in s:
        return "延安路"
    return ""


def class_campus(cls):
    """优先按教室判断，无法识别时使用抓取到的选课范围字段。"""
    selection_scope = cls.get("selection_scope", "") or cls.get("suggested_major", "")
    for sch in (cls.get("schedule") or []):
        c = detect_campus(sch.get("classroom", ""), selection_scope)
        if c:
            return c
    return detect_campus("", selection_scope)


# ── 查询引擎 ──────────────────────────────────────────────────────
class CourseQueryEngine:
    def __init__(self, data):
        self.courses = normalize_course_snapshot(data).get("courses", [])
        self._selection_scopes_ready = False

    def _ensure_selection_scopes(self):
        """为旧版数据从 raw_html 恢复抓取时未保存的选课范围字段。"""
        if self._selection_scopes_ready:
            return
        for course in self.courses:
            timetable = course.get("timetable") or {}
            classes = timetable.get("classes") or []
            needs_scope = [
                cls for cls in classes
                if "selection_scope" not in cls
                and not any(
                    detect_campus(sch.get("classroom", ""))
                    for sch in (cls.get("schedule") or [])
                )
            ]
            if not needs_scope:
                continue
            raw_html = timetable.get("raw_html", "")
            if "松江" not in raw_html and "延安路" not in raw_html:
                continue
            parsed = _parse_timetable_html(raw_html)
            scopes = {
                str(cls.get("cttId", "")): cls.get("selection_scope", "")
                for cls in parsed
            }
            for cls in needs_scope:
                cls["selection_scope"] = scopes.get(str(cls.get("cttId", "")), "")
        self._selection_scopes_ready = True

    def query(self, course_code_prefix="", course_name_keyword="", campus="", only_available=False,
              day_filter=0, period_filter=0, teacher_keyword="", selected_courses=None):
        """
        核心筛选逻辑。
        day_filter: 0=全部, 1-7=周一到周日
        period_filter: 0=全部, 1-13=具体节次
        teacher_keyword: 教师姓名部分匹配（不区分大小写，作用在班级层级）
        """
        results = []
        teacher_kw = teacher_keyword.strip().lower()
        selected_schedules = selected_course_schedules(selected_courses)
        if campus:
            self._ensure_selection_scopes()

        for course in self.courses:
            kcbh = course.get("kcbh", "")
            kcmc = course.get("kcmc", "")
            xf = course.get("xf", "")
            orgname = course.get("orgname", "")

            # 课程代码前缀匹配
            if course_code_prefix:
                if not kcbh.startswith(course_code_prefix):
                    continue

            # 课程名称部分匹配
            if course_name_keyword:
                if course_name_keyword not in kcmc:
                    continue

            timetable = course.get("timetable")
            if not timetable:
                continue
            classes = timetable.get("classes", [])
            if not classes:
                continue

            for cls in classes:
                apply_cnt = cls.get("applyCnt", 0)
                enroll_cnt = cls.get("enrollCnt", 0)
                max_cnt = cls.get("maxCnt", 0)

                # 教师姓名部分匹配（班级粒度，不区分大小写）
                if teacher_kw:
                    teacher_name = (cls.get("teacher_name", "") or "").lower()
                    if teacher_kw not in teacher_name:
                        continue

                # 未录满筛选
                if only_available and enroll_cnt >= max_cnt:
                    continue

                # 解析调度信息
                schedules = cls.get("schedule", [])
                schedules = schedules or []
                selection_scope = cls.get("selection_scope", "") or cls.get("suggested_major", "")

                if selected_courses is not None and any(
                        schedule_conflicts_with_selected(schedule, selected_schedules)
                        for schedule in schedules):
                    continue

                # 时间筛选：只要该班级任一 schedule 匹配即保留
                if day_filter > 0 or period_filter > 0:
                    matched = False
                    for sch in schedules:
                        day, periods = parse_time_slot(sch.get("time_slot", ""))
                        campus_sch = detect_campus(sch.get("classroom", ""), selection_scope)

                        # 校区筛选（从 schedule 的教室判断）
                        if campus and campus_sch != ("" if campus == "unknown" else campus):
                            continue

                        # 星期匹配
                        if day_filter > 0:
                            if day != day_filter:
                                continue

                        # 节次匹配
                        if period_filter > 0:
                            if period_filter not in periods:
                                continue

                        matched = True
                        break

                    if not matched:
                        if day_filter > 0 or period_filter > 0:
                            continue
                else:
                    # 校区筛选（无时间筛选时，班级级别优先 suggested_major 字段）
                    if campus:
                        campuses = [detect_campus(sch.get("classroom", ""), selection_scope) for sch in schedules] or [detect_campus("", selection_scope)]
                        if ("" if campus == "unknown" else campus) not in campuses:
                            continue

                # 构建显示用时间字符串
                time_str = " | ".join(
                    f"{s.get('weeks','')} {s.get('time_slot','')} @{s.get('classroom','')}"
                    for s in schedules
                ) if schedules else "无排课信息"

                results.append({
                    "kcbh": kcbh,
                    "kcmc": kcmc,
                    "xf": xf,
                    "id": course.get("id", ""),
                    "orgname": orgname,
                    "classNo": cls.get("classNo", ""),
                    "cttId": cls.get("cttId", ""),
                    "maxCnt": max_cnt,
                    "enrollCnt": enroll_cnt,
                    "applyCnt": apply_cnt,
                    "teacher": cls.get("teacher_name", ""),
                    "schedule": time_str,
                    "campus": class_campus(cls),
                })

        return results


# ── UI ─────────────────────────────────────────────────────────────
class CourseQueryUI(QWidget):
    """Reusable course query workspace, embeddable in the main application."""

    def __init__(self, parent=None, *, embedded=False, cookie_provider=None,
                 course_add_callback=None):
        super().__init__(parent)
        self.data = None
        self.engine = None
        self.dark_mode = True
        self.fetch_thread = None
        self._closing = False
        self.embedded = embedded
        self.cookie_provider = cookie_provider
        self.course_add_callback = course_add_callback
        self._query_groups = []
        self._query_results = []
        self._query_page = 1
        self._expanded_codes = set()

        self.setObjectName("CourseQueryPanel")
        self.setWindowTitle("📖 开课数据查询工具")
        if not embedded:
            install_interface_scale()
            fit_window(self)

        self._setup_ui()
        self._apply_style()
        self._show_status("就绪 · 文件尚未加载")

    # ── UI 构建 ────────────────────────────────────────────────
    def _setup_ui(self):
        outer_layout = QVBoxLayout(self)
        outer_layout.setContentsMargins(0, 0, 0, 0)
        content = QWidget()
        outer_layout.addWidget(scrollable_content(content))
        main_layout = QVBoxLayout(content)
        main_layout.setSizeConstraint(QLayout.SetMinAndMaxSize)
        main_layout.setContentsMargins(0 if self.embedded else 25, 12 if self.embedded else 20,
                                       0 if self.embedded else 25, 0 if self.embedded else 20)
        main_layout.setSpacing(12)

        # ── 标题 ──
        if not self.embedded:
            title = QLabel("开课数据查询")
            title.setObjectName("Title")
            title.setFont(QFont("Microsoft YaHei UI", 22, QFont.Bold))
            title.setAlignment(Qt.AlignLeft)
            main_layout.addWidget(title)

        action_layout = QHBoxLayout()
        self.load_button = QPushButton("导入数据")
        self.load_button.clicked.connect(self._do_load)
        action_layout.addWidget(self.load_button)
        action_layout.addWidget(QLabel("学期编号:"))
        self.term_input = QSpinBox()
        self.term_input.setButtonSymbols(QSpinBox.NoButtons)
        self.term_input.setRange(1, 2147483647)
        self.term_input.setValue(89)
        self.term_input.setMinimumWidth(95)
        self.term_input.setToolTip("教务系统的 termId，用于全部抓取和指定课程抓取")
        action_layout.addWidget(self.term_input)
        self.fetch_all_button = QPushButton("重新抓取全部")
        self.fetch_all_button.clicked.connect(self._do_fetch_all)
        action_layout.addWidget(self.fetch_all_button)
        self.fetch_specific_button = QPushButton("抓取指定课程")
        self.fetch_specific_button.clicked.connect(self._do_fetch_specific)
        action_layout.addWidget(self.fetch_specific_button)
        self.fetch_buttons = (self.fetch_all_button, self.fetch_specific_button)
        action_layout.addStretch()
        self.status_label = QLabel()
        self.status_label.setObjectName("Muted")
        action_layout.addWidget(self.status_label)
        main_layout.addLayout(action_layout)

        # ── 筛选面板 ──
        filter_group = QGroupBox("筛选条件")
        filter_group.setFont(QFont("Microsoft YaHei UI", 11, QFont.Bold))
        filter_layout = QGridLayout(filter_group)
        filter_layout.setSpacing(12)
        filter_layout.setContentsMargins(15, 20, 15, 15)

        # 第一行：课程代码 / 课程名称 / 未录满
        filter_layout.addWidget(QLabel("课程代码:"), 0, 0)
        self.code_input = QLineEdit()
        self.code_input.setPlaceholderText("前缀匹配，如 030")
        self.code_input.setFont(QFont("Microsoft YaHei UI", 11))
        self.code_input.setMinimumHeight(34)
        self.code_input.returnPressed.connect(self._do_query)
        filter_layout.addWidget(self.code_input, 0, 1)

        filter_layout.addWidget(QLabel("课程名称:"), 0, 2)
        self.name_input = QLineEdit()
        self.name_input.setPlaceholderText("部分匹配，如 电路")
        self.name_input.setFont(QFont("Microsoft YaHei UI", 11))
        self.name_input.setMinimumHeight(34)
        self.name_input.returnPressed.connect(self._do_query)
        filter_layout.addWidget(self.name_input, 0, 3)

        self.avail_check = QCheckBox("仅显示未录满")
        self.avail_check.setFont(QFont("Microsoft YaHei UI", 11))
        filter_layout.addWidget(self.avail_check, 0, 4, 1, 2)

        # 第二行：上课时间 / 节次 / 开课校区
        filter_layout.addWidget(QLabel("上课时间:"), 1, 0)
        self.day_combo = QComboBox()
        self.day_combo.addItems(DAY_OPTIONS)
        self.day_combo.setFont(QFont("Microsoft YaHei UI", 11))
        self.day_combo.setMinimumHeight(34)
        filter_layout.addWidget(self.day_combo, 1, 1)

        filter_layout.addWidget(QLabel("第"), 1, 2)
        self.period_combo = QComboBox()
        self.period_combo.addItems(["全部"] + [f"{i}节" for i in range(1, 14)])
        self.period_combo.setFont(QFont("Microsoft YaHei UI", 11))
        self.period_combo.setMinimumHeight(34)
        filter_layout.addWidget(self.period_combo, 1, 3)

        filter_layout.addWidget(QLabel("开课校区:"), 1, 4)
        self.campus_combo = QComboBox()
        self.campus_combo.addItems(["全部", "松江", "延安路", "校区未提供"])
        self.campus_combo.setFont(QFont("Microsoft YaHei UI", 11))
        self.campus_combo.setMinimumHeight(34)
        filter_layout.addWidget(self.campus_combo, 1, 5)

        # 第三行：教师姓名
        filter_layout.addWidget(QLabel("教师姓名:"), 2, 0)
        self.teacher_input = QLineEdit()
        self.teacher_input.setPlaceholderText("部分匹配，如 王")
        self.teacher_input.setFont(QFont("Microsoft YaHei UI", 11))
        self.teacher_input.setMinimumHeight(34)
        self.teacher_input.returnPressed.connect(self._do_query)
        filter_layout.addWidget(self.teacher_input, 2, 1)

        self.no_conflict_check = QCheckBox("仅显示与当前已选课程时间无冲突")
        self.no_conflict_check.setFont(QFont("Microsoft YaHei UI", 11))
        self.no_conflict_check.setToolTip("使用“查询已选课程”成功后保存的当前账号课表进行判断")
        filter_layout.addWidget(self.no_conflict_check, 2, 2, 1, 4)

        # 按钮行
        btn_layout = QHBoxLayout()
        btn_layout.addStretch()

        self.query_btn = QPushButton("查询课程")
        self.query_btn.setObjectName("Primary")
        self.query_btn.setFont(QFont("Microsoft YaHei UI", 13, QFont.Bold))
        self.query_btn.setCursor(QCursor(Qt.PointingHandCursor))
        self.query_btn.setMinimumSize(140, 42)
        self.query_btn.clicked.connect(self._do_query)
        btn_layout.addWidget(self.query_btn)

        self.reset_btn = QPushButton("重置条件")
        self.reset_btn.setFont(QFont("Microsoft YaHei UI", 13))
        self.reset_btn.setCursor(QCursor(Qt.PointingHandCursor))
        self.reset_btn.setMinimumSize(120, 42)
        self.reset_btn.clicked.connect(self._do_reset)
        btn_layout.addWidget(self.reset_btn)

        self.add_course_btn = QPushButton("加入待选")
        self.add_course_btn.clicked.connect(self._add_selected_course)
        self.add_course_btn.setVisible(self.course_add_callback is not None)
        btn_layout.addWidget(self.add_course_btn)

        main_layout.addWidget(filter_group)
        main_layout.addLayout(btn_layout)

        # ── 结果统计 ──
        self.count_label = QLabel("共查询到 0 条结果")
        self.count_label.setFont(QFont("Microsoft YaHei UI", 12))
        main_layout.addWidget(self.count_label)

        # ── 结果表格 ──
        self.table = QTreeView()
        self.table_model = CourseTreeModel(self)
        self.table.setModel(self.table_model)
        self.table.setWordWrap(False)
        self.table.setUniformRowHeights(True)
        self.table.setExpandsOnDoubleClick(False)
        self.table.setFont(QFont("Microsoft YaHei UI", 10))
        self.table.setAlternatingRowColors(True)
        self.table.setSelectionBehavior(QAbstractItemView.SelectRows)
        self.table.setSelectionMode(QAbstractItemView.ExtendedSelection)
        self.table.setEditTriggers(QAbstractItemView.NoEditTriggers)
        self.table.clicked.connect(self._on_course_clicked)
        self.table.doubleClicked.connect(lambda index: self._add_selected_course() if self.table_model.section_at(index) else None)
        self.table.expanded.connect(lambda index: self._expanded_codes.add(self.table_model.course_code(index)))
        self.table.collapsed.connect(lambda index: self._expanded_codes.discard(self.table_model.course_code(index)))

        headers = [
            ("课程 / 班级", 300), ("课程代码", 90), ("教学班课程编号", 120), ("教师", 90),
            ("学分", 50), ("开课学院", 130), ("校区", 70), ("已录 / 容量", 100), ("余量", 60), ("上课安排", 350),
        ]
        self.header = self.table.header()
        for i, (_, w) in enumerate(headers):
            self.header.setSectionResizeMode(i, QHeaderView.Interactive)
            self.table.setColumnWidth(i, w)
        # 上课时间列可伸缩
        self.header.setSectionResizeMode(9, QHeaderView.Stretch)

        self.table.sortByColumn(0, Qt.AscendingOrder)
        self.table.setMinimumHeight(100)
        main_layout.addWidget(self.table, 1)

        pager = QHBoxLayout()
        self.page_label = QLabel()
        pager.addWidget(self.page_label, 1)
        self.sort_combo = QComboBox()
        self.sort_combo.addItems(["课程代码", "课程名称", "班级余量优先"])
        self.sort_combo.currentIndexChanged.connect(self._sort_query_results)
        pager.addWidget(self.sort_combo)
        self.page_size_combo = QComboBox()
        for size in (20, 50, 100):
            self.page_size_combo.addItem(f"每页 {size} 门课程", size)
        self.page_size_combo.currentIndexChanged.connect(self._sort_query_results)
        pager.addWidget(self.page_size_combo)
        self.previous_page = QPushButton("上一页")
        self.previous_page.clicked.connect(lambda: self._change_query_page(-1))
        pager.addWidget(self.previous_page)
        self.next_page = QPushButton("下一页")
        self.next_page.clicked.connect(lambda: self._change_query_page(1))
        pager.addWidget(self.next_page)
        main_layout.addLayout(pager)

    # ── 样式 ────────────────────────────────────────────────────
    def _apply_style(self):
        self.setStyleSheet(workspace_style(self.dark_mode))
        self.table_model.set_dark_mode(self.dark_mode)

    def set_dark_mode(self, dark_mode):
        self.dark_mode = dark_mode
        self._apply_style()

    def _show_status(self, message, timeout=0):
        self.status_label.setText(message)

    def _fetch_identity(self):
        if self.cookie_provider is not None:
            return self.cookie_provider()
        cookies_dict = load_cookies_dict()
        if cookies_dict:
            user = next(iter(cookies_dict))
            return user, cookies_dict[user]
        accounts = load_accounts()
        return (accounts[0].get("name", ""), "") if accounts else ("", "")

    # ── 抓取操作 ─────────────────────────────────────────────────
    def _build_fetch_confirmation(self, summary):
        """Build a readable native message box without rewriting its Qt layout."""
        dialog = QMessageBox(self)
        dialog.setIcon(QMessageBox.Question)
        dialog.setWindowTitle("确认抓取")
        dialog.setText(summary)
        dialog.setInformativeText("常规模式会在每门课程详情之间等待 0.3 秒。")
        fast_mode = QCheckBox("跳过礼貌等待，连续拉取课程列表和课表信息")
        fast_mode.setToolTip("启用后将不再等待，直到抓取完成或手动取消。")
        dialog.setCheckBox(fast_mode)
        dialog.setStandardButtons(QMessageBox.Yes | QMessageBox.No)
        dialog.setDefaultButton(QMessageBox.No)
        app = QApplication.instance()
        scale = float(app.property("interfaceScale") or 1.0) if app else 1.0
        screen = dialog.screen() or QApplication.primaryScreen()
        available = screen.availableGeometry()
        dialog.setMinimumSize(
            min(max(460, round(520 * scale)), round(available.width() * 0.85)),
            min(max(210, round(230 * scale)), round(available.height() * 0.75)),
        )
        return dialog, fast_mode

    def _confirm_fetch_options(self, summary):
        """显示抓取确认框，并返回是否跳过课程间的礼貌等待。"""
        dialog, fast_mode = self._build_fetch_confirmation(summary)
        if dialog.exec_() != QMessageBox.Yes:
            return None
        return fast_mode.isChecked()

    def _do_fetch_all(self):
        """抓取全部课程"""
        skip_polite_wait = self._confirm_fetch_options(
            f"即将从教务系统重新抓取学期 {self.term_input.value()} 的全部课程详细开课信息。\n"
            "此过程需要较长时间，请确保网络连接正常。"
        )
        if skip_polite_wait is None:
            return
        self._start_fetch(skip_polite_wait=skip_polite_wait)

    def _do_fetch_specific(self):
        """弹出对话框让用户输入课程代码或编号，只抓取这几门"""
        code_text, ok = QInputDialog.getText(
            self, "抓取指定课程",
            "输入课程代码(kcbh)或课程编号(cttId)，多个用逗号或空格分隔：\n"
            "（输编号会自动查找对应的课程代码）:",
            text=""
        )
        if not ok or not code_text.strip():
            return
        codes = [c.strip() for c in code_text.replace(",", " ").split() if c.strip()]
        if not codes:
            return
        skip_polite_wait = self._confirm_fetch_options(
            f"即将抓取学期 {self.term_input.value()} 的 {len(codes)} 门指定课程详细信息：\n"
            f"{'、'.join(codes[:10])}{'...' if len(codes) > 10 else ''}"
        )
        if skip_polite_wait is None:
            return
        self._start_fetch(course_codes=codes, skip_polite_wait=skip_polite_wait)

    def _start_fetch(self, course_codes=None, *, skip_polite_wait=False):
        """启动抓取线程"""
        if self.fetch_thread is not None:
            return
        user, cookie_str = self._fetch_identity()
        if not user:
            QMessageBox.warning(self, "未选择账号", "请先在工作台选择账号。")
            return

        # 禁用菜单防止重复点击
        self._set_fetch_menu_enabled(False)

        # 创建并启动线程
        self.fetch_thread = FetchCoursesThread(
            cookie_str, course_codes=course_codes, term_id=self.term_input.value(),
            skip_polite_wait=skip_polite_wait, user_name=user,
        )

        # 进度弹窗
        self.fetch_dialog = FetchProgressDialog(self, self.fetch_thread)

        # 文本进度：同时进状态栏 / count_label / 弹窗日志
        self.fetch_thread.progress.connect(self._on_fetch_progress)
        self.fetch_thread.progress.connect(self.fetch_dialog.on_log)
        # 结构化进度 → 弹窗进度条
        self.fetch_thread.progress_step.connect(self.fetch_dialog.on_step)
        # 终态：弹窗自己切按钮、主窗口走既有处理
        self.fetch_thread.finished_signal.connect(self.fetch_dialog.on_finished)
        self.fetch_thread.error_signal.connect(self.fetch_dialog.on_error)
        self.fetch_thread.finished_signal.connect(self._on_fetch_finished)
        self.fetch_thread.error_signal.connect(self._on_fetch_error)
        self.fetch_thread.finished.connect(self._fetch_stopped)
        self.fetch_thread.start()
        self.fetch_dialog.show()
        self._show_status(f"正在抓取课程数据 · 学期：{self.fetch_thread.term_id} · 账号：{user}")

    def _fetch_stopped(self):
        self.fetch_thread.deleteLater()
        self.fetch_thread = None
        self._set_fetch_menu_enabled(True)
        if self._closing:
            QTimer.singleShot(0, self.close)

    def closeEvent(self, event):
        if self.fetch_thread is not None and self.fetch_thread.isRunning():
            self._closing = True
            self.fetch_thread.stop()
            self._show_status("正在停止抓取，等待当前请求结束…")
            event.ignore()
            return
        self._closing = False
        event.accept()

    def _on_fetch_progress(self, msg):
        """抓取进度更新"""
        self._show_status(msg)
        # 也输出到 count_label 方便查看
        self.count_label.setText(msg)

    def _on_fetch_finished(self, data):
        """抓取完成"""
        self._show_status(f"抓取完成 · 共 {len(data.get('courses', []))} 门课程")
        # 自动加载抓取结果
        self._load_file(ensure_data_file("courses_full.json"))

    def _on_fetch_error(self, msg):
        """抓取出错"""
        self._show_status("抓取出错")
        QMessageBox.critical(self, "抓取出错", msg)

    def _set_fetch_menu_enabled(self, enabled):
        """切换抓取菜单的启用状态"""
        for button in self.fetch_buttons:
            button.setEnabled(enabled)
        self.term_input.setEnabled(enabled)

    # ── 操作 ────────────────────────────────────────────────────
    def _do_load(self):
        path, _ = QFileDialog.getOpenFileName(
            self, "打开课程数据文件", ensure_data_dir(),
            "JSON 文件 (*.json);;所有文件 (*)"
        )
        if path:
            self._load_file(path)

    def reload_default_data(self):
        """Reload the canonical course catalog after a repository import."""
        path = ensure_data_file("courses_full.json")
        self.data = None
        self.engine = None
        if os.path.exists(path):
            self._load_file(path)
        else:
            self.table_model.set_rows([])
            self.count_label.setText("⚠️ 请先加载数据文件")
            self._show_status("默认课程数据文件不存在")

    def _load_file(self, path):
        try:
            self.data = load_courses(path)
            self.engine = CourseQueryEngine(self.data)
            term_id = self.data.get("meta", {}).get("term_id")
            if str(term_id).isdigit():
                self.term_input.setValue(int(term_id))
            self._show_status(
                f"已加载：{os.path.basename(path)} · {len(self.data.get('courses', []))} 门课程")
            self._do_query()
        except Exception as e:
            QMessageBox.critical(self, "加载错误", f"无法加载文件:\n{e}")

    def _do_query(self):
        if self.engine is None:
            # 自动加载默认文件
            if os.path.exists(DATA_FILE):
                self._load_file(DATA_FILE)
                return
            else:
                self.count_label.setText("⚠️ 请先加载数据文件")
                return

        prefix = self.code_input.text().strip()
        name_keyword = self.name_input.text().strip()
        teacher_keyword = self.teacher_input.text().strip()
        campus_text = self.campus_combo.currentText()
        campus = "unknown" if campus_text == "校区未提供" else campus_text if campus_text != "全部" else ""
        only_avail = self.avail_check.isChecked()
        selected_courses = None
        if self.no_conflict_check.isChecked():
            user, _cookie = self._fetch_identity()
            selected_courses = selected_courses_for_user(user) if user else None
            if selected_courses is None:
                self.table_model.set_rows([])
                message = "当前账号尚无已选课程缓存，请先点击“查询已选课程”"
                self.count_label.setText(f"⚠️ {message}")
                self._show_status(message)
                return

        day_text = self.day_combo.currentText()
        day = 0 if day_text == "全部" else DAY_OPTIONS.index(day_text)

        period_text = self.period_combo.currentText()
        period = 0 if period_text == "全部" else int(period_text.replace("节", ""))

        results = self.engine.query(
            course_code_prefix=prefix,
            course_name_keyword=name_keyword,
            campus=campus,
            only_available=only_avail,
            day_filter=day,
            period_filter=period,
            teacher_keyword=teacher_keyword,
            selected_courses=selected_courses,
        )

        self._populate_table(results)

    def _do_reset(self):
        self.code_input.clear()
        self.name_input.clear()
        self.teacher_input.clear()
        self.campus_combo.setCurrentIndex(0)
        self.avail_check.setChecked(False)
        self.no_conflict_check.setChecked(False)
        self.day_combo.setCurrentIndex(0)
        self.period_combo.setCurrentIndex(0)
        self._do_query()

    def selected_courses_updated(self, user_name):
        """当前账号的已选课程缓存更新后立即刷新冲突筛选结果。"""
        current_user, _cookie = self._fetch_identity()
        if self.no_conflict_check.isChecked() and user_name == current_user:
            self._do_query()

    def current_account_changed(self):
        """切换账号时重新使用对应账号的已选课程缓存。"""
        if self.no_conflict_check.isChecked():
            self._do_query()

    def _add_selected_course(self):
        if self.course_add_callback is None:
            return
        indexes = self.table.selectionModel().selectedRows()
        if not indexes and self.table.currentIndex().isValid():
            indexes = [self.table.currentIndex()]
        sections = [self.table_model.section_at(index) for index in indexes]
        sections = [section for section in sections if section]
        if not sections:
            QMessageBox.information(self, "请选择教学班", "请先展开课程，再选择要加入待选的具体教学班。")
            return
        added = 0
        seen = set()
        for course in sections:
            course_id = str(course.get("cttId", "")).strip()
            if course_id and course_id not in seen and self.course_add_callback(course_id):
                added += 1
            seen.add(course_id)
        if added:
            self._show_status(f"已将 {added} 门课程加入待选计划")

    def _populate_table(self, results):
        self._query_results = results
        self._sort_query_results()

        # 统计
        total = len(results)
        total_cap = sum(r["maxCnt"] for r in results)
        total_enrolled = sum(r["enrollCnt"] for r in results)
        avail = sum(1 for r in results if r["maxCnt"] - r["enrollCnt"] > 0)

        prefix = self.code_input.text().strip()
        prefix_info = f" | 前缀: {prefix}" if prefix else ""
        rate_str = f"|  录取率: {total_enrolled / total_cap * 100:.1f}%" if total_cap > 0 else ""
        self.count_label.setText(
            f"匹配 {len(self._query_groups)} 门课程 · {total} 个教学班{prefix_info}  "
            f"| 未录满: {avail}  |  容量: {total_cap}  "
            f"| 已录取: {total_enrolled}  {rate_str}"
        )

        self._show_status(f"查询完成 · {total} 条结果 · {avail} 门可选")

    def _on_course_clicked(self, index):
        if self.table_model.course_code(index):
            parent = index.sibling(index.row(), 0)
            self.table.setExpanded(parent, not self.table.isExpanded(parent))

    def _sort_query_results(self, *_args):
        groups = {}
        for row in self._query_results:
            groups.setdefault(str(row["kcbh"]), []).append(row)
        self._query_groups = list(groups.values())
        mode = self.sort_combo.currentIndex()
        def sort_key(sections):
            first = sections[0]
            if mode == 2:
                return (-max(max(0, row["maxCnt"] - row["enrollCnt"]) for row in sections), str(first["kcbh"]))
            return (str(first["kcmc"] if mode == 1 else first["kcbh"]), str(first["kcbh"]))
        self._query_groups.sort(key=sort_key)
        self._query_page = 1
        self._render_query_page()

    def _change_query_page(self, delta):
        self._query_page += delta
        self._render_query_page()

    def _render_query_page(self):
        size = self.page_size_combo.currentData() or 20
        pages = max(1, (len(self._query_groups) + size - 1) // size)
        self._query_page = max(1, min(self._query_page, pages))
        start = (self._query_page - 1) * size
        groups = self._query_groups[start:start + size]
        totals = {str(course["kcbh"]): len((course.get("timetable") or {}).get("classes") or []) for course in self.engine.courses} if self.engine else {}
        self.table_model.set_rows([row for group in groups for row in group], totals)
        for i in range(self.table_model.rowCount()):
            index = self.table_model.index(i, 0)
            if self.table_model.course_code(index) in self._expanded_codes:
                self.table.setExpanded(index, True)
        self.page_label.setText(f"第 {self._query_page} / {pages} 页 · 共 {len(self._query_groups)} 门课程")
        self.previous_page.setEnabled(self._query_page > 1)
        self.next_page.setEnabled(self._query_page < pages)


def main():
    app = QApplication(sys.argv)
    app.setStyle("Fusion")
    win = CourseQueryUI()
    win.show()
    sys.exit(app.exec_())


if __name__ == "__main__":
    main()
