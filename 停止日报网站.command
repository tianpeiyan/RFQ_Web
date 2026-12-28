#!/bin/zsh
set -eu
name="local.$(/usr/bin/id -un).rfq-daily"
if /bin/launchctl print "gui/$(id -u)/$name" >/dev/null 2>&1; then
  /bin/launchctl remove "$name"
  echo "已停止日报网站，日报和评论均保留。"
else
  echo "没有正在运行的日报网站服务。"
fi
