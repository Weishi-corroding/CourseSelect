# VPN 直连试验入口（尚未部署）

WebProxy 仍是默认方式。账号与设置的“更新所选账号登录态”右侧增加无边框的“WebProxy / VPN 直连”菜单。VPN 网关固定为 `vvpn.dhu.edu.cn`，复用用户填写的教务账号和密码；不增加 VPN 密码字段。未配置本地 VPN broker 时选项禁用。

登录顺序：官方 iSecSP 登录 VPN → 如需企业微信验证码，在页面等待用户输入 → 隧道建立 → 经该隧道访问原始 CAS/JW 地址建立教务 Cookie。密码继续通过既有加密存储保存；不记住密码时，等待验证的临时凭据最多保留五分钟。密码经私有 Unix socket 和关闭回显的 PTY 输入官方客户端，不放入进程参数、环境变量、响应或 broker 日志。原始客户端输出不向网页返回。

真实 VPN 账号认证、学校当前验证码提示格式、隧道建立和 Linux 特权服务组合仍待人工验收。本次只进行本地代码、协议模拟和浏览器验证，不复制这些代码到服务器，不更改生产环境或发布分支。现有服务器的 iSecSP 2.5.0 试装为后续 Linux 验收提供基础。

## 多账号与资源

- 每个网站用户与教务账号的组合生成独立不透明标识，使用独立 iSecSP daemon、命名空间、根文件系统、路由、DNS、Cookie 和 HTTP 连接池。
- 每条隧道的用户态出口接入既有 `isecsp-lab` 外层网络命名空间，所有隧道共同受其上下行各 3 Mbps 的 `tap0` 规则约束，限速不会因账号数量倍增。
- broker、出口、账号 worker 和 daemon 全部属于 `isecsp-lab.slice`，共同受 256 MiB 内存、192 MiB 内存软阈值、25% 单核 CPU 和 128 个进程/线程的限制。
- 账号叠加层和日志位于既有 512 MiB 固定文件系统内；公共只读客户端镜像不重复解压。另有很小的 systemd 单元与 `/run` 下的 IPC 元数据。
- 最多为四个账号分配试验隧道；内存达到 192 MiB 或剩余磁盘不足 32 MiB 时拒绝新建。这不是选课请求并发上限，也不保证当前预算可同时建立四条真实隧道。单条隧道内的请求仍可并行。
- 已建立的学校 HTTPS 连接复用。TCP socket 通过 `SO_BINDTODEVICE` 绑定对应 VPN 虚拟网卡，并仅在该命名空间内添加学校地址路由；虚拟网卡丢失后不会使用公网出口重连。
- 只允许 HTTPS 的 `cas.dhu.edu.cn` 和 `jwgl.dhu.edu.cn`，保持 TLS 证书和主机名验证。该接口不提供公共代理；不读取其他用户 Cookie；POST 响应丢失后不在传输层重放。
- 超过十五分钟未使用的账号隧道会回收；验证取消、账号删除、切换登录方式和应用关闭会释放相应资源。重启会重新建立 VPN 身份，不把持久化教务 Cookie 当作隧道已连接的证据。

## 后续部署时的准备（本次没有执行）

需要 Ubuntu 24.04、Python 3.12、systemd、iproute2、已有 iSecSP 只读载荷和隔离网络。入口不会从非特权网站进程调用 shell、sudo 或 systemctl；受限 Unix broker 是唯一特权边界。

1. 将本目录的 `bridge.py` 作为 root 所有且网站用户不可写的文件放到 `/opt/isecsp/controller/bridge.py`。控制器代码也在受限文件系统内。
2. 核对 `/opt/isecsp/payload` 为完整客户端只读镜像，`/var/lib/isecsp-lab/storage.ext4` 大小为 512 MiB，`isecsp-lab.slice` 的 MemoryMax 为 256 MiB；外层 `tap0` 上下行各 3 Mbps。broker 启动时会检查这些前提。
3. 安装本目录的 `courseselect-vpn.service`。主管服务需要 host-visible 的挂载权限，不能给它添加会隐藏挂载的 `ProtectSystem` 或 `PrivateTmp`；这些限制已应用在账号 worker 上。服务只接受 `courseselect` UID 的本地 Unix socket 请求，并校验固定网关、账号标识和动作。
4. 在 CourseSelect 后端环境设置 `COURSESELECT_VPN_SOCKET=/run/courseselect-vpn/broker.sock`。默认不设置，因此现有 WebProxy 部署保持禁用状态。
5. 通过人工验收后再启用服务、更新后端。旧发布脚本对“无直连”字样的硬编码扫描需要按新允许范围调整；独立 broker 文件及单元需单独安装，不能只覆盖前端。

Linux worker 只支持能辨认出独立 VPN 虚拟网卡的连接方式；如果学校策略要求其他客户端交互、密码修改或不同 VPN 模式，会明确失败，不自动接受证书异常、改变学校安全策略或跳过验证。

## 验证

```powershell
# 仓库根目录：无需学校账号或 Linux 管理权限的控制逻辑测试
python -m unittest discover -s desktop/vpn -p 'test_*.py' -v

# desktop 目录
npm run build
npx --no-install vitest run tests/vpn.test.ts tests/workspace.test.ts
```

测试覆盖同账号同用户的稳定标识、不同账号和不同用户隔离、VPN 先于教务登录、人工 MFA、错误码脱敏、临时凭据过期、恢复后重登、断线不回退、TLS 和目标限制、请求池复用、十个并行请求，以及阻止命令或路径注入。Linux PTY 的实际提示交互、挂载及 cgroup 的真实多隧道资源占用仍需后续验收；模拟测试不等同于学校认证已通过。

本轮已通过：桌面端不依赖外部模拟器的 184 项回归、共享模块 31 项回归、Python 控制逻辑 16 项回归、开发和生产模式的 2 项浏览器入口检查，以及两端类型检查和前端生产构建。按用户要求未重新启动教务模拟器，完整 HTTP 合同回归和真实学校 VPN 认证未完成。权限检查错误原始消息与课程名日志也已同步到主工作区和 WebProxy 基线工作树；所有这些新改动均未部署。
