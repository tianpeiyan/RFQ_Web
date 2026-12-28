#!/bin/zsh
set -eu
cd -- "$(dirname "$0")"
name="local.$(/usr/bin/id -un).rfq-daily"
url="http://127.0.0.1:8787/"

check_page() {
  local html
  html="$(/usr/bin/curl --noproxy '*' -fsS --max-time 3 "$1" 2>/dev/null)" || return 1
  [[ "$html" == *'id="reportNav"'* ]]
}

if ! check_page "$url"; then
  nodebin="$HOME/.local/nodejs/node-v24.24.0/bin/node"
  if [[ ! -x "$nodebin" ]]; then
    nodebin="$(command -v node || true)"
  fi
  if [[ ! -x "$nodebin" ]]; then
    echo "没有找到 Node.js。请使用支持 node:sqlite 的 Node.js 24。"
    exit 1
  fi
  if [[ ! -r "$PWD/server.mjs" ]]; then
    echo "请将启动文件留在日报网站的 rfq-web 目录里。"
    exit 1
  fi
  if ! /bin/launchctl print "gui/$(id -u)/$name" >/dev/null 2>&1; then
    /bin/launchctl submit -l "$name" -- "$nodebin" "$PWD/server.mjs" --lan
  fi
  for attempt in {1..20}; do
    if check_page "$url"; then break; fi
    sleep 0.25
  done
fi

if ! check_page "$url"; then
  echo "日报暂时没能打开。请检查日报目录和 8787 端口，或先双击“停止日报网站”再重新打开。"
  exit 1
fi
if [[ -s .state/office-ip ]]; then
  office="$(<.state/office-ip)"
  if [[ "$office" == <->.<->.<->.<-> ]] && /sbin/ifconfig | /usr/bin/awk -v ip="$office" '$1=="inet" && $2==ip {ok=1} END {exit !ok}' && check_page "http://$office:8787/"; then
    computer="$(/usr/sbin/scutil --get LocalHostName 2>/dev/null | /usr/bin/tr '[:upper:]' '[:lower:]' || true)"
    named="http://$computer.local:8787/"
    if [[ -n "$computer" ]] && check_page "$named"; then
      url="$named"
      echo "同一办公网的固定首页  $url"
    else
      echo "本机暂时无法验证 .local 名称，先打开本机页面。"
    fi
    echo "当前内网 IP 地址  http://$office:8787/（跨网长期使用前请在路由器保留此 IP）"
  else
    echo "办公网暂不可用，当前仅打开本机页面。接回已登记的网络后，网站会自动重试。"
  fi
fi
echo "日报已启动。可以关闭终端窗口。"
if [[ "$#" == 0 ]]; then /usr/bin/open "$url"; fi
