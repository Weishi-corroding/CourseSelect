"""Shared widgets and presentation for the desktop tools."""
from collections import deque
import threading
import re
import weakref

from PyQt5.QtCore import QThread, QTimer, pyqtSlot, QObject, QEvent, Qt
from PyQt5.QtWidgets import (QPlainTextEdit, QApplication, QWidget, QLayout,
                             QScrollArea, QVBoxLayout, QDialog, QHeaderView,
                             QMessageBox, QInputDialog, QFileDialog)


def scrollable_content(content):
    """Keep layout-sized content accessible when the viewport is smaller."""
    area = QScrollArea()
    area.setWidgetResizable(True)
    area.setFrameShape(QScrollArea.NoFrame)
    if not content.objectName():
        content.setObjectName("ResponsiveContent")
    area.setWidget(content)
    return area


def fit_window(window, width_fraction=0.86, height_fraction=0.86):
    screen = window.screen() or QApplication.primaryScreen()
    rect = screen.availableGeometry()
    window.resize(round(rect.width() * width_fraction), round(rect.height() * height_fraction))
    window.move(rect.center() - window.rect().center())


class InterfaceScale(QObject):
    """Application-wide logical-pixel zoom; Qt still handles monitor DPI."""
    def __init__(self, app):
        super().__init__(app)
        self.app = app
        rect = app.primaryScreen().availableGeometry()
        self.scale = max(0.65, min(1.0, rect.width() / 1440, rect.height() / 900))
        self._sizes = weakref.WeakKeyDictionary()
        self._layouts = weakref.WeakKeyDictionary()
        self._headers = weakref.WeakKeyDictionary()
        self._applying = False
        self.app.setProperty("interfaceScale", self.scale)
        app.installEventFilter(self)

    def apply(self, root):
        if self._applying:
            return
        self._applying = True
        try:
            widgets = [root] + root.findChildren(QWidget)
            for widget in widgets:
                # Layout-owned minimums are recalculated by Qt, not design constants.
                scale_callback = getattr(widget, "interface_scale_changed", None)
                if widget.property("interfaceScaleAware") and callable(scale_callback):
                    scale_callback()
                elif widget.layout() is None and not widget.isWindow():
                    if widget not in self._sizes:
                        self._sizes[widget] = (widget.minimumWidth(), widget.minimumHeight(),
                                               widget.maximumWidth(), widget.maximumHeight())
                    low_w, low_h, high_w, high_h = self._sizes[widget]
                    widget.setMinimumSize(round(low_w * self.scale), round(low_h * self.scale))
                    widget.setMaximumSize(*(round(v * self.scale) if v < 16777215 else v
                                            for v in (high_w, high_h)))
                if hasattr(widget, 'dark_mode') and widget.styleSheet():
                    widget.setStyleSheet(workspace_style(widget.dark_mode))
                if isinstance(widget, QHeaderView) and widget.orientation() == Qt.Vertical:
                    if widget not in self._headers:
                        self._headers[widget] = widget.defaultSectionSize()
                    widget.setDefaultSectionSize(round(self._headers[widget] * self.scale))
                elif isinstance(widget, QHeaderView):
                    previous = self._headers.get(widget, 1.0)
                    for index in range(widget.count()):
                        if widget.sectionResizeMode(index) == QHeaderView.Interactive:
                            widget.resizeSection(index, round(widget.sectionSize(index) * self.scale / previous))
                    self._headers[widget] = self.scale
            for layout in root.findChildren(QLayout):
                if layout not in self._layouts:
                    margins = layout.contentsMargins()
                    self._layouts[layout] = ((margins.left(), margins.top(), margins.right(), margins.bottom()), layout.spacing())
                margins, spacing = self._layouts[layout]
                layout.setContentsMargins(*(round(v * self.scale) for v in margins))
                if spacing >= 0:
                    layout.setSpacing(round(spacing * self.scale))
                layout.invalidate()
            for layout in reversed(root.findChildren(QLayout)):
                layout.activate()
        finally:
            self._applying = False

    def set_scale(self, scale):
        self.scale = max(0.65, min(1.5, round(scale, 2)))
        self.app.setProperty("interfaceScale", self.scale)
        for window in self.app.topLevelWidgets():
            if isinstance(window, (QMessageBox, QInputDialog, QFileDialog)):
                continue
            self.apply(window)

    def eventFilter(self, obj, event):
        if event.type() == QEvent.KeyPress and event.modifiers() & Qt.ControlModifier and event.key() == Qt.Key_0:
            self.set_scale(1.0)
            return True
        if event.type() == QEvent.Wheel and event.modifiers() & Qt.ControlModifier:
            delta = event.angleDelta().y() or event.pixelDelta().y()
            if delta:
                self.set_scale(self.scale + (0.05 if delta > 0 else -0.05))
            event.accept()
            return True
        if event.type() == QEvent.Show and isinstance(obj, QWidget) and obj.isWindow():
            standard_dialog = isinstance(obj, (QMessageBox, QInputDialog, QFileDialog))
            if standard_dialog:
                # These dialogs calculate and constrain their own size during Show;
                # resizing them from inside that event can recurse in Qt.
                return super().eventFilter(obj, event)
            if (isinstance(obj, QDialog) and not obj.property("responsiveDialog")
                    and obj.layout()):
                obj.setProperty("responsiveDialog", True)
                content = QWidget()
                content.setLayout(obj.layout())
                outer = QVBoxLayout(obj)
                outer.setContentsMargins(0, 0, 0, 0)
                outer.addWidget(scrollable_content(content))
                obj.setMinimumSize(0, 0)
            self.apply(obj)
            if isinstance(obj, QDialog):
                rect = obj.screen().availableGeometry()
                obj.resize(min(obj.width(), round(rect.width() * 0.9)),
                           min(obj.height(), round(rect.height() * 0.9)))
                obj.move(rect.center() - obj.rect().center())
        return super().eventFilter(obj, event)


def install_interface_scale():
    app = QApplication.instance()
    if not hasattr(app, 'interface_scale'):
        app.interface_scale = InterfaceScale(app)
    return app.interface_scale


class InterruptibleThread(QThread):
    """Wake polling delays immediately when a task is stopped."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self.is_running = True
        self._stop_event = threading.Event()

    def msleep(self, milliseconds):
        self._stop_event.wait(max(0, milliseconds) / 1000)

    def stop(self):
        self.is_running = False
        self._stop_event.set()


class BufferedLogView(QPlainTextEdit):
    """Bound memory and batch updates without moving a reader's scroll position."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self.setReadOnly(True)
        self.setMaximumBlockCount(3000)
        self.setUndoRedoEnabled(False)
        self._pending = deque(maxlen=3000)
        self._timer = QTimer(self)
        self._timer.setInterval(100)
        self._timer.timeout.connect(self.flush)
        self._timer.start()

    @pyqtSlot(str)
    def append(self, message):
        self._pending.append(str(message))

    def flush(self):
        if not self._pending:
            return
        scrollbar = self.verticalScrollBar()
        position = scrollbar.value()
        follow = position >= scrollbar.maximum() - 2
        text = "\n".join(self._pending)
        self._pending.clear()
        self.appendPlainText(text)
        scrollbar.setValue(scrollbar.maximum() if follow else position)

    def clear(self):
        self._pending.clear()
        super().clear()


def workspace_style(dark):
    """Opaque surfaces keep contrast predictable and avoid nested frame painting."""
    if dark:
        bg, surface, field = "#101722", "#182231", "#111b29"
        text, muted, border = "#edf2fa", "#9cacc2", "#2a3a50"
        accent, hover, selected = "#5b8cff", "#76a0ff", "#263d62"
    else:
        bg, surface, field = "#f3f6fb", "#ffffff", "#f8faff"
        text, muted, border = "#19283e", "#607189", "#dce4ef"
        accent, hover, selected = "#3267db", "#2457c4", "#e4edff"
    style = f'''
        QMainWindow, QDialog {{ background: {bg}; }}
        QWidget {{ color: {text}; font-family: "Microsoft YaHei UI"; font-size: 13px; }}
        QScrollArea, QWidget#CentralWidget, QWidget#ResponsiveContent {{ background: {bg}; border: none; }}
        QLabel {{ background: transparent; border: none; }}
        QFrame#Card, QGroupBox {{ background: {surface}; border: 1px solid {border}; border-radius: 12px; }}
        QGroupBox {{ margin-top: 12px; padding-top: 14px; }}
        QGroupBox::title {{ subcontrol-origin: margin; left: 16px; padding: 0 5px; }}
        QLabel#Eyebrow {{ color: {accent}; font-size: 11px; font-weight: bold; }}
        QLabel#Title {{ font-size: 28px; font-weight: bold; }}
        QLabel#Muted {{ color: {muted}; }}
        QLabel#Metric {{ font-size: 24px; font-weight: bold; }}
        QLabel#Status {{ color: {accent}; background: {selected}; border-radius: 8px; padding: 8px 14px; }}
        QMenuBar, QMenu {{ background: {surface}; border: 1px solid {border}; }}
        QMenuBar::item {{ padding: 8px 14px; background: transparent; }}
        QMenu::item {{ padding: 8px 26px; }}
        QMenuBar::item:selected, QMenu::item:selected {{ background: {selected}; }}
        QLineEdit, QTextEdit, QPlainTextEdit, QComboBox, QSpinBox {{ background: {field}; border: 1px solid {border}; border-radius: 7px; padding: 8px; selection-background-color: {accent}; }}
        QLineEdit:focus, QComboBox:focus, QPlainTextEdit:focus, QSpinBox:focus {{ border-color: {accent}; }}
        QComboBox::drop-down {{ border: none; width: 24px; }}
        QComboBox QAbstractItemView {{ background: {surface}; color: {text}; selection-background-color: {selected}; selection-color: {text}; }}
        QPushButton {{ background: {surface}; border: 1px solid {border}; border-radius: 7px; padding: 9px 16px; font-weight: bold; }}
        QPushButton:hover {{ background: {selected}; border-color: {accent}; }}
        QPushButton:focus {{ border: 2px solid {accent}; }}
        QPushButton#Primary {{ background: {accent}; color: white; border: none; }}
        QPushButton#Primary:hover {{ background: {hover}; }}
        QPushButton#Primary[running="true"] {{ background: #c94555; }}
        QPushButton#AddAccountButton {{ padding: 0; font-family: "Segoe UI"; font-size: 20px; }}
        QPushButton:disabled {{ color: {muted}; background: {field}; border-color: {border}; }}
        QListWidget, QTableView, QTreeView {{ background: {field}; alternate-background-color: {surface}; border: 1px solid {border}; border-radius: 8px; outline: none; gridline-color: {border}; selection-background-color: {selected}; selection-color: {text}; }}
        QListWidget::item {{ padding: 12px; border-bottom: 1px solid {border}; }}
        QListWidget::item:selected, QTableView::item:selected, QTreeView::item:selected {{ background: {selected}; color: {text}; }}
        QHeaderView::section {{ background: {surface}; color: {muted}; border: none; border-bottom: 1px solid {border}; padding: 10px 6px; font-weight: bold; }}
        QTableCornerButton::section {{ background: {surface}; border: none; }}
        QProgressBar {{ background: {field}; color: {text}; border: 1px solid {border}; border-radius: 6px; min-height: 22px; text-align: center; }}
        QProgressBar::chunk {{ background: {accent}; border-radius: 5px; }}
        QTabWidget::pane {{ border: none; }}
        QTabBar::tab {{ color: {muted}; background: transparent; padding: 12px 20px; border-bottom: 2px solid transparent; }}
        QTabBar::tab:selected {{ color: {accent}; border-bottom-color: {accent}; }}
        QScrollBar:vertical {{ background: transparent; width: 10px; margin: 0; }}
        QScrollBar::handle:vertical {{ background: {border}; border-radius: 5px; min-height: 30px; }}
        QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical {{ height: 0; }}
        QScrollBar::add-page:vertical, QScrollBar::sub-page:vertical {{ background: transparent; }}
        QStatusBar {{ color: {muted}; background: {surface}; border-top: 1px solid {border}; }}
        QToolTip {{ color: {text}; background: {surface}; border: 1px solid {border}; padding: 6px; }}
    '''
    app = QApplication.instance()
    scale = (app.property("interfaceScale") or 1.0) if app else 1.0
    return re.sub(r"(\d+)px", lambda match: f"{max(1, round(int(match[1]) * scale))}px", style)
