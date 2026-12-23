# -*- coding: utf-8 -*-
"""
无界面多线程抢课触发验证码测试
"""
import os
import sys, os, json, time, random, threading
from datetime import datetime
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from core import sccourse

# ========== 配置 ==========
COOKIE = os.environ.get("COURSESELECT_TEST_COOKIE", "")
COURSES = ["290494", "290479", "288815"]
THREAD_COUNT = 3
INTERVAL = 1.0
JITTER = 0.6
LOG_FILE = f"headless_test_{datetime.now().strftime('%Y%m%d_%H%M%S')}.log"

total_requests = 0
captcha_events = []
captcha_triggered = threading.Event()
all_done = threading.Event()
stats_lock = threading.Lock()

# 解决GBK编码问题
if sys.stdout.encoding and sys.stdout.encoding.upper() in ("GBK", "GB2312", "CP936"):
    import io
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
    sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding="utf-8", errors="replace")

def log(msg):
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] {msg}"
    try:
        print(line)
    except:
        print(line.encode("utf-8", errors="replace").decode("utf-8", errors="replace"))
    with open(LOG_FILE, "a", encoding="utf-8") as f:
        f.write(line + "\n")

def worker(wid, course_id):
    global total_requests
    seq = 0
    cap_count = 0

    log(f"[W{wid}|{course_id}] 启动")

    while not all_done.is_set():
        try:
            seq += 1
            t0 = time.time()
            result = sccourse(COOKIE, course_id)
            elapsed = int((time.time() - t0) * 1000)
            rs = str(result).strip()

            with stats_lock:
                total_requests += 1
                n = total_requests

            is_cap = False
            try:
                o = json.loads(rs)
                if isinstance(o, dict):
                    msg = o.get("msg", "")
                    cap_type = str(o.get("capType", ""))
                    if msg == "F" or cap_type == "Empty":
                        is_cap = True
            except: pass

            tag = " <<<CAPTCHA" if is_cap else ""
            log(f"[W{wid}|{course_id}] #{n} elapsed={elapsed}ms{tag}")
            for line in rs.split("\n"):
                log(f"  |{line}")
            log("  ---")

            if is_cap:
                cap_count += 1
                with stats_lock:
                    captcha_events.append({
                        "worker": wid,
                        "course": course_id,
                        "seq": n,
                        "time": datetime.now().strftime("%H:%M:%S.%f")[:-3],
                        "elapsed_ms": elapsed,
                        "response": rs,
                    })
                log(f"[W{wid}|{course_id}] captcha #{cap_count} (total captcha: {len(captcha_events)})")
                captcha_triggered.set()

                if len(captcha_events) >= 10:
                    log(f"Target reached: 10 captcha events. Stopping all threads.")
                    all_done.set()
                    break

            if not all_done.is_set():
                j = random.uniform(0, INTERVAL * JITTER)
                time.sleep(INTERVAL + j)

        except Exception as e:
            log(f"[W{wid}|{course_id}] ERROR: {e}")
            time.sleep(2)

    log(f"[W{wid}|{course_id}] ended (seq={seq}, captcha={cap_count})")


def main():
    log("=" * 70)
    log("HEADLESS CONCURRENT CAPTCHA TEST")
    log(f"Cookie: {COOKIE[:60]}...")
    log(f"Courses: {COURSES}")
    log(f"Threads: {THREAD_COUNT}, Interval: {INTERVAL}s, Jitter: +/-{JITTER*100:.0f}%")
    log(f"Stop condition: 10 captcha events")
    log("=" * 70)

    threads = []
    for wid, cid in enumerate(COURSES[:THREAD_COUNT]):
        t = threading.Thread(target=worker, args=(wid, cid), daemon=True)
        t.start()
        threads.append(t)
        time.sleep(0.3)

    try:
        all_done.wait(timeout=600)
    except KeyboardInterrupt:
        log("User interrupted")
        all_done.set()

    for t in threads:
        t.join(timeout=3)

    log("\n" + "=" * 70)
    log("TEST REPORT")
    log("=" * 70)
    log(f"Total requests: {total_requests}")
    if captcha_events:
        log(f"First captcha at: request #{captcha_events[0]['seq']}")
    log(f"Total captcha: {len(captcha_events)}")
    if total_requests > 0:
        log(f"Captcha rate: {len(captcha_events)/total_requests*100:.2f}%")
    log("")
    log("Captcha events detail:")
    for i, ev in enumerate(captcha_events):
        log(f"  #{i+1:2d}: W{ev['worker']}[{ev['course']}] req={ev['seq']} time={ev['time']} elapsed={ev['elapsed_ms']}ms")
    log("")
    log(f"Full log saved to: {LOG_FILE}")
    log("=" * 70)


if __name__ == "__main__":
    main()
