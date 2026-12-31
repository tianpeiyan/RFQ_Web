# RFQ 日报网站

提供办公内网匿名模式和云端个人登录模式，均支持阅读日报和共享划词评论。使用 Node.js 24 内置的 HTTP 与 SQLite 模块，无需安装 npm 依赖。日报由外部任务生成，网站按请求读取。仓库只提供网站源码与测试。

## Windows Server 云端模式

以下是隔离环境的配置示例。使用当前维护的 Node.js 24，进入仓库目录后，在本机 PowerShell 中配置同一组环境变量。示例域名为占位符，实际代理和部署留待 D4。服务运行不需要 Playwright 或 npm 安装。

```powershell
$env:RFQ_REPORT_DIR = 'C:\RFQ Demo\模拟日报'
$env:RFQ_STATE_DIR = 'C:\RFQ Demo\私有状态'
$env:RFQ_PORT = '18787'
$env:RFQ_PUBLIC_ORIGIN = 'https://rfq.example.com'
New-Item -ItemType Directory -Force -Path $env:RFQ_REPORT_DIR | Out-Null
node .\server.mjs --cloud --init-admin
```

1. 使用两个不同的本机绝对路径。日报目录需已存在，服务账号需要读取权限。状态目录可自动创建，仅部署人员及服务账号应拥有访问权限，服务账号需能读写。避免将状态目录置于网站静态目录中。
2. 初始化只在交互式终端中执行一次，在两个无回显提示中输入相同的管理员密码。初始用户名为 `admin`，无默认密码。初始化成功即退出，重复运行会报错，不能重置密码。不要把密码放入命令、文件、环境变量或聊天记录。
3. 确认初始化成功后，在同一 PowerShell 窗口运行下方命令。重新打开窗口需重新设置四项变量。仅启动服务不创建管理员，未初始化时业务和注册均不可用。

```powershell
node .\server.mjs --cloud
```

云端只监听 `127.0.0.1`，端口取 1–65535。外部源是小写 HTTPS 域名，可含非默认端口，不含路径、尾斜线或查询参数。禁止混用 `--lan`、`--remember-office` 或 `RFQ_LAN_IP`。本地启动检测到外部源或同目录账号库时会拒绝匿名启动。请勿在同一份状态目录上同时运行匿名和云端服务。

### 同机 HTTPS 入口

Caddyfile 示例只用于说明同机反向代理，未附带任何实际站点配置。

```caddyfile
rfq.example.com {
    reverse_proxy 127.0.0.1:18787
}
```

保留外部 `Host`（包括非默认端口）、浏览器原始 `Origin`、Cookie、Set-Cookie、Content-Type、X-RFQ-Request 和 X-RFQ-Batch。不要替浏览器补写 Origin。Node 按配置验证 Host 和 HTTPS 来源，写入必须同源且使用 JSON 及自定义请求头。由同机代理设置 `X-Forwarded-Proto: https` 和单个客户端 IP 的 `X-Forwarded-For`，不直接信任客户端传入的转发头。示例按单层代理设计，详见 [Caddy 请求头默认行为](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults)。不要缓存页面和 API，也不要记录请求体、Cookie 或 Set-Cookie。仅允许可信日报模板，原有日报脚本在站点同源环境执行。

### 账号和数据

- 管理员登录后，在右上角「账号 → 员工邀请码」生成一枚多人共用码。默认 48 小时、10 个成功注册名额，可设 1–720 小时、1–1000 人。打开面板可查到期时间和剩余名额。新码只在生成时显示，重新生成或作废立即使原码失效，不影响已有账号。
- 员工在登录页点「首次使用」，输入邀请码、用户名和密码，注册即登录。用户名 1–32 位，允许文字、数字、点、短横线和下划线，规范化后不区分大小写，保留管理员名。密码 10–128 个字符。后续换设备直接登录。有效的历史日期链接会回到该日报，默认显示北京时间今天。
- 普通会话使用浏览器会话 Cookie，服务端有效期 12 小时。勾选记住登录后有效期为 30 天。退出立即撤销当前会话。修改用户名或密码需验证当前密码，改密后所有设备重新登录。失效的页面收到 401 后清空并停止轮询，重新显示标签页前复核登录状态。前台另有每 15 秒的会话检查，其他设备上的撤销会有检测延迟。
- 仅管理员管理邀请码。所有登录用户共享同一份日报和匿名评论，可共同编辑、删除。沿用原 `comments.sqlite`，不加入身份字段。账号、邀请码和会话独立保存在 `auth.sqlite`。密码使用随机盐和 [Node.js scrypt](https://nodejs.org/docs/latest-v24.x/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback)（[参数参考](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt)），邀请码和会话令牌仅存摘要。停服后备份状态目录，并严格限制备份访问。
- 单进程按 5 分钟窗口限制失败和进行中的请求。同一客户端登录和注册各限 30 次，同一用户名登录及同一账号验证当前密码各限 8 次。共用出口的员工可能共享限额，缺少有效客户端 IP 时使用公共计数。成功释放本次名额，进程重启重置计数。持续有效的会话和邀请码存于 SQLite。

[模拟验收、桌面与手机截图、D4 复验清单](docs/d3/README.md)

## 本地开发

在独立工作副本中运行以下命令。使用临时目录和单独端口，不访问办公日报或评论数据库。

```sh
node --test
demo="$(mktemp -d)"
mkdir "$demo/reports"
RFQ_REPORT_DIR="$demo/reports" RFQ_STATE_DIR="$demo/state" RFQ_PORT=18787 node server.mjs
```

访问 `http://127.0.0.1:18787/`。空目录会显示等待页。要验证正文和评论，可以参考 `test/site.test.mjs` 中的模拟日报格式，在临时 reports 目录下放入符合日期与批次要求的测试文件。只使用可信模板，日报会在页面中执行自己的脚本。

生产部署与 GitHub 提交分开管理。公开版本的等待页使用通用标题，macOS 启停脚本按当前用户名确定服务名称。开发约定见 [AGENTS.md](AGENTS.md)。

## 办公内网日常使用

把首页发到企业微信群，大家收藏同一个地址。首页以 8787 和斜杠结尾，带有 day 参数的地址会固定显示某一天。双击 Mac 上的「启动日报网站.command」可以看到本机地址。

- 同一办公网里，优先使用 Mac 的本地主机名，格式为 `http://主机名.local:8787/`。电脑名称和端口保持不变时，换 IP 后仍可用原链接。电脑和网络需要支持 mDNS。
- 全公司跨网段使用时，建议让网管在 DHCP 服务器为这台 Mac 的办公网卡保留当前 IPv4 地址。用另一办公网的设备验证保留后的 IP 首页，再把这个首页作为群里唯一的链接。不同网段通常无法直接解析 .local 名称。

- 首页按北京时间显示今天的 RFQ。当天文件尚未生成时会提示等待，页面在前台时每 30 秒检查一次。右上角的日期菜单可以查看往期日报。
- 首页跨过午夜会自动切换日期。正在编辑评论时会等到编辑结束。主动选择的历史日期保持不变。
- 点击 RFQ 标题或「同项目」链接即可打开相应的阿里国际站原单。
- 在同一条 RFQ 中划选文字，点击「评论」，按回车保存。Shift + Enter 可换行。点击气泡可以修改或删除。
- 右上角「评论」汇总当天的反馈，点其中一条可跳回原文。页面停留在前台且未编辑时，每 6 秒同步一次。

## 内网和数据

所有能从内网打开网站的人，均可查看完整日报和历史记录。所有评论都匿名、共享，任何访问者都可以修改或删除。本地和内网模式不设账号，采用内网 HTTP。请将访客网络与办公网隔离，不要把网站映射到公网。

- Mac 需要开机、联网且保持唤醒。已单独配置登录启动项的 Mac 会在用户登录时启动服务。新克隆的仓库不包含本机登录项，未配置时可双击「启动日报网站.command」启动，双击「停止日报网站.command」关闭。关闭终端窗口不会停止服务。
- 两个办公网之间必须有到这台 Mac 的网络路径，并能连接 TCP 8787。网站接受来自不同 IPv4 私网的连接。若另一个办公网无法打开，请由公司网络管理员检查网段间路由和端口规则。
- 已登记办公网络的 Mac 每 15 秒检查一次网络。公司路由器分配新 IP 时，服务自动切换地址。离开已登记的网络后停止内网监听，回到该网络后自动恢复。换路由器、网络服务或网卡可能需要重新登记。网站不会改动路由器或 Mac 的 IP 配置。
- 原 HTML 保留在用户主目录的「Desktop/成果/RFQ/筛-RFQ」内，文件名为 YYYY-MM-DD.html。原筛选任务不变。评论单独保存在 .state/comments.sqlite，按采集批次区分。停服后再备份数据库。源码包不包含日报、评论或本机配置。
- 使用 Node.js 24 内置 HTTP 与 SQLite 模块。运行 node server.mjs 只在本机启动。全新部署到 Mac 时，先在办公网运行 node server.mjs --remember-office 本机当前IPv4，确认登记成功后再运行 node server.mjs --lan。登记信息保存在 .state/office-network.json，已登记时拒绝覆盖。重新登记前请先停服并将此文件移到备份位置。
- 已登记时以网络标识为准，.state/office-ip 只记录最近成功监听的办公网 IP。未登记时沿用手动配置，依次使用 RFQ_LAN_IP、.state/office-ip、首个合适的私网网卡。RFQ_REPORT_DIR、RFQ_STATE_DIR、RFQ_PORT 可指定路径和端口。
- 运行 node --test 测试本机功能。运行 RFQ_TEST_LAN=1 node --test 使用模拟日报和临时数据库，额外验证本机内网接口及两端评论同步。
