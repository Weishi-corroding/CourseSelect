import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import CourseSelectPanel from "../../typescript/src/CourseSelectPanel";
import { semesterName } from "../../typescript/src/semester";
import Workspace from "./Workspace";
import type { DesktopView } from "../shared/types";
import { createApiClient, chooseImport } from "./api";
import Icon, { type IconName } from "./Icon";
import "./style.css";
const api = createApiClient();
const request = api.request;
const pages = [
  {
    key: "catalog",
    label: "课程与已选",
    title: "课程数据库",
    english: "Course catalog",
    description: "为下一学期，找到合适的课程。",
    icon: "catalog",
  },
  {
    key: "tasks",
    label: "任务工作台",
    title: "任务工作台",
    english: "Task workspace",
    description: "从一份清晰的计划开始。",
    icon: "tasks",
  },
  {
    key: "settings",
    label: "账号与设置",
    title: "账号与设置",
    english: "Accounts & preferences",
    description: "你的账号、偏好与数据，井然有序。",
    icon: "settings",
  },
  {
    key: "logs",
    label: "运行日志",
    title: "运行日志",
    english: "Activity",
    description: "每一次执行，都有迹可循。",
    icon: "logs",
  },
] as const;
function App() {
  const [error, setError] = useState(""),
    [view, setView] = useState<DesktopView>(),
    [page, setPage] = useState("catalog"),
    [busy, setBusy] = useState(false),
    [menuOpen, setMenuOpen] = useState(false),
    [mobile, setMobile] = useState(
      () => window.matchMedia("(max-width: 760px)").matches,
    ),
    [connected, setConnected] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const onError = useCallback(
    (error: unknown) =>
      setError(error instanceof Error ? error.message : "操作失败，请重试。"),
    [],
  );
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [page]);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const resize = () => {
      setMobile(media.matches);
      if (!media.matches) setMenuOpen(false);
    };
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  useEffect(() => {
    if (!menuOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const buttons = Array.from(
      document.querySelectorAll<HTMLButtonElement>("#app-navigation button"),
    );
    (
      buttons.find((button) => button.hasAttribute("aria-current")) ??
      buttons[0]
    )?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
      if (event.key === "Tab" && buttons.length) {
        const index = buttons.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        if (
          event.shiftKey
            ? index <= 0
            : index === buttons.length - 1 || index < 0
        ) {
          event.preventDefault();
          buttons[event.shiftKey ? buttons.length - 1 : 0].focus();
        }
      }
    };
    window.addEventListener("keydown", escape);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", escape);
      menuButton.current?.focus();
    };
  }, [menuOpen]);
  const refresh = useCallback(async () => {
    const next = await request<DesktopView>("/state");
    setView(next);
    setConnected(true);
    document.documentElement.dataset.theme = next.settings.theme;
  }, []);
  useEffect(() => {
    const update = () =>
      void refresh().catch((error) => {
        setConnected(false);
        onError(error);
      });
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [refresh, onError]);
  useEffect(() => {
    const timer = setInterval(
      () =>
        void api
          .notifications()
          .then((notices) => {
            if (
              "Notification" in window &&
              Notification.permission === "granted"
            )
              for (const notice of notices)
                new Notification(notice.title, { body: notice.body });
          })
          .catch(() => {}),
      2000,
    );
    return () => clearInterval(timer);
  }, []);
  const action = useCallback(
    async (path: string, body?: Record<string, unknown>) => {
      setBusy(true);
      setError("");
      try {
        if (path === "/browser/notifications") {
          if (!("Notification" in window))
            throw new Error("当前浏览器不支持系统通知。");
          await Notification.requestPermission();
        } else if (
          path === "/desktop/import-legacy" ||
          path === "/desktop/import-catalog"
        ) {
          const data = await chooseImport(
            path.endsWith("legacy") ? "legacy" : "catalog",
          );
          if (data) await request(path, data);
        } else if (
          [
            "/desktop/export-catalog",
            "/desktop/export-logs",
            "/desktop/backup",
          ].includes(path)
        )
          await api.download(path);
        else await request(path, body);
        await refresh();
        return true;
      } catch (e) {
        onError(e);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [refresh, onError],
  );
  const current = pages.find((item) => item.key === page) ?? pages[0];
  const person = view?.people.find(
    (person) => person.id === view.currentAccount,
  );
  const pending =
    view?.tasks.filter((task) => !["done", "failed"].includes(task.state))
      .length ?? 0;
  const sections = view
    ? Object.values(view.sections).reduce(
        (total, rows) => total + rows.length,
        0,
      )
    : 0;
  return (
    <div className={"app-shell" + (menuOpen ? " menu-open" : "")}>
      <a className="skip-link" href="#main-content">
        跳至内容
      </a>
      {menuOpen && (
        <button
          className="nav-scrim"
          aria-label="收起导航"
          onClick={() => setMenuOpen(false)}
        />
      )}
      <aside
        id="app-navigation"
        className="app-sidebar"
        aria-label="工作台导航"
        inert={mobile && !menuOpen}
        aria-hidden={mobile && !menuOpen ? true : undefined}
      >
        <div className="brand-lockup">
          <span className="brand-mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <div>
            <strong>CourseSelect</strong>
            <small>ACADEMIC WORKSPACE</small>
          </div>
        </div>
        <span className="nav-caption">工作空间</span>
        <nav className="desktop-nav" aria-label="桌面功能">
          {pages.map((item) => (
            <button
              aria-label={item.label}
              aria-current={page === item.key ? "page" : undefined}
              key={item.key}
              onClick={() => {
                setPage(item.key);
                setMenuOpen(false);
              }}
            >
              <Icon name={item.icon as IconName} />
              <span>{item.label}</span>
              {item.key === "tasks" && pending > 0 && (
                <b className="nav-count">{pending}</b>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-note">
          <span className="micro-label">THIS SEMESTER</span>
          <strong>{semesterName(view?.termId ?? 89)}</strong>
          <span>一门课，更多可能。</span>
        </div>
        <div className="sidebar-bottom">
          <div className={"connection" + (!connected ? " offline" : "")}>
            <i />
            <span>
              {connected ? "后端已连接" : view ? "连接已中断" : "正在连接"}
            </span>
            <span className="connection-detail">本机</span>
          </div>
          <div className="sidebar-signature">
            <span>东华大学 · 教务工作台</span>
            <span>01 / CS</span>
          </div>
        </div>
      </aside>
      <div className="app-main" inert={menuOpen}>
        <header className="app-topbar">
          <div className="topbar-location">
            <button
              className="icon-button mobile-menu"
              ref={menuButton}
              aria-label="展开导航"
              aria-controls="app-navigation"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(true)}
            >
              <Icon name="menu" />
            </button>
            <span>工作台</span>
            <Icon name="chevron" size={12} />
            <strong>{current.title}</strong>
          </div>
          <div className="topbar-actions">
            {busy && (
              <span className="busy-indicator" role="status">
                处理中
              </span>
            )}
            <button
              className="icon-button"
              aria-label={
                view?.settings.theme === "dark"
                  ? "切换浅色外观"
                  : "切换深色外观"
              }
              onClick={() =>
                void action("/desktop/settings", {
                  theme: view?.settings.theme === "dark" ? "light" : "dark",
                })
              }
            >
              <Icon
                name={view?.settings.theme === "dark" ? "sun" : "moon"}
                size={18}
              />
            </button>
            <button
              className="account-pill"
              onClick={() => setPage("settings")}
              aria-label="打开选课人设置"
            >
              <span className="avatar">
                {person ? (
                  person.name.slice(0, 1)
                ) : (
                  <Icon name="user" size={15} />
                )}
              </span>
              <span>{person?.name ?? "未添加账号"}</span>
              <Icon name="chevron" size={12} />
            </button>
          </div>
        </header>
        <main id="main-content" className="main-content">
          <section className="page-heading">
            <div>
              <div className="eyebrow">
                <span>{current.english}</span>
                <span className="heading-index">
                  0{pages.indexOf(current) + 1}
                </span>
              </div>
              <h1>{current.title}</h1>
              <p>{current.description}</p>
            </div>
            <div className="heading-side">
              <span className="semester-chip">
                <i />
                {semesterName(view?.termId ?? 89)}
              </span>
              {page === "tasks" && (
                <button
                  className="stop-control"
                  onClick={() => void action("/stop-all")}
                >
                  <Icon name="stop" size={14} />
                  全部停止
                </button>
              )}
            </div>
          </section>
          {page === "catalog" && (
            <div className="overview-strip" aria-label="课程概览">
              <div>
                <span>开设课程</span>
                <strong>
                  {view ? view.courses.length.toLocaleString("zh-CN") : "—"}
                  <small>门</small>
                </strong>
              </div>
              <div>
                <span>教学班</span>
                <strong>
                  {view ? sections.toLocaleString("zh-CN") : "—"}
                  <small>个</small>
                </strong>
              </div>
              <div>
                <span>待执行计划</span>
                <strong>
                  {pending}
                  <small>项</small>
                </strong>
              </div>
              <p>
                <span className="snapshot-symbol" aria-hidden="true">
                  ↗
                </span>
                {view ? "课程已就绪" : "正在准备课程"}
                <small>展开教学班，即刻开始规划</small>
              </p>
            </div>
          )}
          {error && (
            <div role="alert" className="error">
              {error}
              <button onClick={() => setError("")}>关闭</button>
            </div>
          )}
          <div className="desktop-shared" hidden={page !== "catalog"}>
            <CourseSelectPanel
              key={view?.currentAccount}
              request={request}
              onError={onError}
              onClearError={() => setError("")}
              platform="desktop"
              catalogInfo={view?.catalogInfo}
              onCatalogChange={() => void refresh().catch(onError)}
            />
          </div>
          {view && page !== "catalog" && (
            <Workspace view={view} request={request} act={action} page={page} />
          )}
          <footer className="app-footer">
            <span>
              CourseSelect <span className="footer-divider">/</span>{" "}
              专注每一次选择
            </span>
            <span>任务由后端持续运行 · 香港时间</span>
          </footer>
        </main>
      </div>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
