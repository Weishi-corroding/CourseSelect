"""Course rows are rendered on demand instead of allocating one widget item per cell."""
from PyQt5.QtCore import QAbstractTableModel, QModelIndex, Qt
from PyQt5.QtGui import QColor, QFont


class CourseTableModel(QAbstractTableModel):
    HEADERS = ("课程代码", "课程编号", "课程名称", "学分", "班级", "容量",
               "已申请", "已录取", "余量", "教师", "校区", "上课时间")
    KEYS = ("kcbh", "cttId", "kcmc", "xf", "classNo", "maxCnt",
            "applyCnt", "enrollCnt", None, "teacher", "campus", "schedule")
    NUMERIC_COLUMNS = {3, 5, 6, 7, 8}

    def __init__(self, parent=None):
        super().__init__(parent)
        self.rows = []
        self._sort_column = -1
        self._sort_order = Qt.AscendingOrder
        self.available_color = QColor("#69d7ad")
        self.full_color = QColor("#e997a0")
        self.bold_font = QFont()
        self.bold_font.setBold(True)

    def set_rows(self, rows):
        self.beginResetModel()
        self.rows = self._sorted_rows(rows)
        self.endResetModel()

    def _sort_value(self, row, column):
        value = max(0, row.get('maxCnt', 0) - row.get('enrollCnt', 0)) if column == 8 else row.get(self.KEYS[column], '')
        if column in self.NUMERIC_COLUMNS:
            try:
                return float(value)
            except (ValueError, TypeError):
                return 0.0
        return str(value) if value is not None else ''

    def _sorted_rows(self, rows):
        if self._sort_column < 0:
            return list(rows)
        return sorted(rows, key=lambda row: self._sort_value(row, self._sort_column),
                      reverse=self._sort_order == Qt.DescendingOrder)

    def sort(self, column, order=Qt.AscendingOrder):
        if not 0 <= column < len(self.KEYS):
            return
        self._sort_column, self._sort_order = column, order
        # Sort in Python once instead of Qt calling back into Python for every comparison.
        order_indices = sorted(range(len(self.rows)),
                               key=lambda i: self._sort_value(self.rows[i], column),
                               reverse=order == Qt.DescendingOrder)
        self.layoutAboutToBeChanged.emit()
        previous = self.persistentIndexList()
        positions = {old: new for new, old in enumerate(order_indices)}
        self.rows = [self.rows[i] for i in order_indices]
        self.changePersistentIndexList(previous, [self.index(positions[i.row()], i.column()) for i in previous])
        self.layoutChanged.emit()

    def set_dark_mode(self, dark):
        self.available_color = QColor("#69d7ad" if dark else "#16724f")
        self.full_color = QColor("#e997a0" if dark else "#a93246")
        if self.rows:
            self.dataChanged.emit(self.index(0, 8), self.index(len(self.rows) - 1, 8), [Qt.ForegroundRole])

    def rowCount(self, parent=QModelIndex()):
        return 0 if parent.isValid() else len(self.rows)

    def columnCount(self, parent=QModelIndex()):
        return 0 if parent.isValid() else len(self.HEADERS)

    def headerData(self, section, orientation, role=Qt.DisplayRole):
        if role == Qt.DisplayRole:
            return self.HEADERS[section] if orientation == Qt.Horizontal else section + 1

    def data(self, index, role=Qt.DisplayRole):
        if not index.isValid():
            return None
        row, column = self.rows[index.row()], index.column()
        if role in (Qt.DisplayRole, Qt.ToolTipRole, Qt.UserRole):
            value = max(0, row.get('maxCnt', 0) - row.get('enrollCnt', 0)) if column == 8 else row.get(self.KEYS[column], '')
            if role == Qt.UserRole and column in self.NUMERIC_COLUMNS:
                try:
                    return float(value)
                except (ValueError, TypeError):
                    return 0.0
            return str(value) if value is not None else ""
        if role == Qt.TextAlignmentRole:
            return int((Qt.AlignLeft if column in (2, 9, 11) else Qt.AlignHCenter) | Qt.AlignVCenter)
        if column == 8:
            available = row.get('maxCnt', 0) > row.get('enrollCnt', 0)
            if role == Qt.ForegroundRole:
                return self.available_color if available else self.full_color
            if role == Qt.FontRole and available:
                return self.bold_font
        return None


from PyQt5.QtGui import QStandardItem, QStandardItemModel, QBrush


class CourseTreeModel(QStandardItemModel):
    HEADERS = ("课程 / 班级", "课程代码", "教学班课程编号", "教师", "学分", "开课学院", "校区", "已录 / 容量", "余量", "上课安排")

    def __init__(self, parent=None):
        super().__init__(parent)
        self.rows = []
        self._dark = True
        self.setHorizontalHeaderLabels(self.HEADERS)

    def set_rows(self, rows, totals=None):
        self.clear()
        self.setHorizontalHeaderLabels(self.HEADERS)
        self.rows = list(rows)
        groups = {}
        for row in self.rows:
            groups.setdefault(str(row["kcbh"]), []).append(row)
        for code, sections in groups.items():
            first = sections[0]
            total = (totals or {}).get(code, len(sections))
            count = f"{total} 个教学班" if total == len(sections) else f"匹配 {len(sections)} / 共 {total} 个教学班"
            parent = self._items([f"{first['kcmc']}（{count}）", code, "", "", first.get("xf", ""), first.get("orgname", ""), "", "", "", ""])
            parent[0].setData(code, Qt.UserRole + 1)
            font = QFont(); font.setBold(True); parent[0].setFont(font)
            for row in sorted(sections, key=lambda item: (str(item.get("classNo", "")).zfill(8), str(item.get("cttId", "")))):
                enrolled, capacity = row.get("enrollCnt", 0), row.get("maxCnt", 0)
                values = [f"{row.get('classNo', '')} 班", code, row.get("cttId", ""), row.get("teacher", ""), row.get("xf", ""), row.get("orgname", ""), row.get("campus", ""), f"{enrolled} / {capacity}", max(0, capacity - enrolled), row.get("schedule", "")]
                items = self._items(values)
                items[0].setData(row, Qt.UserRole)
                parent[0].appendRow(items)
            self.appendRow(parent)
        self.set_dark_mode(self._dark)

    @staticmethod
    def _items(values):
        items = []
        for value in values:
            item = QStandardItem(str(value))
            item.setEditable(False)
            item.setToolTip(str(value))
            items.append(item)
        return items

    def section_at(self, index):
        if not index.isValid():
            return None
        return index.sibling(index.row(), 0).data(Qt.UserRole)

    def course_code(self, index):
        return index.sibling(index.row(), 0).data(Qt.UserRole + 1) if index.isValid() else None

    def set_dark_mode(self, dark):
        self._dark = dark
        for i in range(self.rowCount()):
            parent = self.item(i, 0)
            for j in range(parent.rowCount()):
                row = parent.child(j, 0).data(Qt.UserRole)
                available = row.get("maxCnt", 0) > row.get("enrollCnt", 0)
                color = ("#69d7ad" if dark else "#16724f") if available else ("#e997a0" if dark else "#a93246")
                parent.child(j, 8).setForeground(QBrush(QColor(color)))
