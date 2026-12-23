# -*- coding: utf-8 -*-
"""JSON 读写小工具：原子写入 + 容错读取。

直接 `open(path, "w")` 会先截断原文件，若 json.dump 中途失败（磁盘满、
数据不可序列化）磁盘上就只剩半个 JSON，原有数据一起丢。这里统一改走
"同目录临时文件 → fsync → os.replace"，写入失败时目标文件保持原样。
"""

import json
import os
import tempfile


def read_json(filepath):
    """Read JSON from ``filepath`` and propagate actionable parse/I/O errors."""
    with open(filepath, "r", encoding="utf-8") as f:
        return json.load(f)


def atomic_write_json(data, filepath, indent=2):
    """原子地把 data 写成 filepath 处的 JSON 文件。失败时抛异常且不动原文件。"""
    directory = os.path.dirname(filepath) or "."
    os.makedirs(directory, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(dir=directory, prefix=".tmp_", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=indent)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, filepath)
    except BaseException:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise


def load_json_or_none(filepath):
    """读取 JSON 文件；不存在、读不了或内容损坏时返回 None。"""
    if not os.path.exists(filepath):
        return None
    try:
        return read_json(filepath)
    except (OSError, ValueError):
        return None
