import type { Course, Section } from "../../typescript/src/types";
import type { Notice } from "../shared/types";
type Catalog = { courses: Course[]; sections: Record<string, Section[]> };
export function createApiClient(
  fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
) {
  let csrf = "",
    boot: Promise<void> | undefined,
    catalogRef = "",
    etag = "",
    previousState: unknown,
    cursor = 0;
  const catalogs = new Map<string, Catalog>();
  async function checkLogin(response: Response) {
    if (response.status !== 401) return;
    const value = await response.clone().json().catch(() => ({}));
    if ((value.code === 'CAS_REQUIRED' || value.error?.code === 'CAS_REQUIRED') && typeof window !== 'undefined') window.location.assign('/auth/login?returnTo=' + encodeURIComponent(window.location.pathname + window.location.search));
  }
  async function bootstrap() {
    return (boot ??= (async () => {
      const response = await fetcher("/api/bootstrap", {
        cache: "no-store",
        credentials: "same-origin",
      });
      await checkLogin(response);
      if (!response.ok) throw new Error("无法连接 CourseSelect 后端。");
      const value = await response.json();
      csrf = value.csrf;
      cursor = value.noticeCursor;
    })().catch((error) => {
      boot = undefined;
      throw error;
    }));
  }
  async function send(
    path: string,
    body?: Record<string, unknown>,
    emptyCatalog = false,
  ): Promise<Response> {
    await bootstrap();
    const read = path === "/state" || path === "/timetables";
    const headers: Record<string, string> = {};
    if (catalogRef && !emptyCatalog) headers["X-Course-Catalog"] = catalogRef;
    if (path === "/state" && etag && !emptyCatalog)
      headers["If-None-Match"] = etag;
    if (!read) {
      headers["Content-Type"] = "application/json";
      headers["X-CSRF-Token"] = csrf;
    }
    const response = await fetcher("/api" + path, {
      method: read ? "GET" : "POST",
      headers,
      credentials: "same-origin",
      cache: "no-store",
      ...(read ? {} : { body: JSON.stringify(body ?? {}) }),
    });
    await checkLogin(response);
    if (response.status === 403) {
      boot = undefined;
      csrf = "";
      etag = "";
      const value = await response.clone().json().catch(() => ({}));
      throw new Error(value.error?.message || (typeof value.error === "string" ? value.error : "后端会话已失效，请刷新页面后重试。"));
    }
    if (response.status !== 304 && !response.ok) {
      const value = await response.json().catch(() => ({}));
      throw new Error(value.error?.message || value.error || "后端请求失败，请重试。");
    }
    return response;
  }
  async function request<T>(
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    let response = await send(path, body);
    if (response.status === 304 && previousState)
      return structuredClone(previousState) as T;
    if (response.status === 304) {
      etag = "";
      response = await send(path, body, true);
    }
    let value = await response.json();
    if (value.catalogRef) {
      if (value.courses && value.sections) {
        catalogs.set(value.catalogRef, {
          courses: value.courses,
          sections: value.sections,
        });
        if (catalogs.size > 3) catalogs.delete(catalogs.keys().next().value!);
      }
      let cached = catalogs.get(value.catalogRef);
      if (!cached) {
        response = await send("/state", undefined, true);
        value = await response.json();
        cached = { courses: value.courses, sections: value.sections };
        catalogs.set(value.catalogRef, cached);
      }
      catalogRef = value.catalogRef;
      value = { ...value, ...cached };
    }
    if (path === "/state") {
      etag = response.headers.get("etag") ?? "";
      previousState = structuredClone(value);
    }
    return value as T;
  }
  async function download(path: string) {
    const response = await send(path, {}),
      blob = await response.blob();
    const filename =
      /filename="([\w.-]+)"/.exec(
        response.headers.get("content-disposition") ?? "",
      )?.[1] ?? "courseselect-download";
    const url = URL.createObjectURL(blob),
      link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function notifications(): Promise<Notice[]> {
    await bootstrap();
    const response = await fetcher("/api/notices?after=" + cursor, {
      credentials: "same-origin",
      cache: "no-store",
    });
    await checkLogin(response);
    if (!response.ok) return [];
    const value = await response.json();
    cursor = value.cursor;
    return value.notices;
  }
  return { request, download, notifications };
}
export async function chooseImport(
  kind: "legacy" | "catalog",
): Promise<Record<string, unknown> | undefined> {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json";
  input.hidden = true;
  if (kind === "legacy") {
    input.setAttribute("webkitdirectory", "");
    input.multiple = true;
  }
  document.body.append(input);
  try {
    const files = await new Promise<File[] | undefined>((resolve) => {
      input.addEventListener(
        "change",
        () => resolve(input.files?.length ? [...input.files] : undefined),
        { once: true },
      );
      input.addEventListener("cancel", () => resolve(undefined), {
        once: true,
      });
      input.click();
    });
    if (!files) return;
    const parse = async (file: File) => {
      if (file.size > 80 * 1024 * 1024) throw new Error("导入文件过大。");
      try {
        return JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
      } catch {
        throw new Error("导入 JSON 格式无效。");
      }
    };
    if (kind === "catalog") return { catalog: await parse(files[0]) };
    const allowed = new Set([
      "accounts.json",
      "cookies.json",
      "courses.json",
      "delete_courses.json",
      "settings.json",
      "courses_full.json",
    ]);
    const values: Record<string, unknown> = {};
    let bytes = 0;
    for (const file of files) {
      if (
        !allowed.has(file.name) ||
        file.webkitRelativePath.split("/").length > 2
      )
        continue;
      if (file.name in values) throw new Error("目录中有重复配置文件。");
      bytes += file.size;
      if (bytes > 85 * 1024 * 1024) throw new Error("配置目录过大。");
      values[file.name] = await parse(file);
    }
    if (!Object.keys(values).length)
      throw new Error("该目录没有可导入的配置文件。");
    return { files: values };
  } finally {
    input.remove();
  }
}
