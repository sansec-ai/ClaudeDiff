#!/bin/bash

# 读取标准输入的 JSON
input_json=$(cat)

if [ -z "$input_json" ]; then
    echo "Error: No JSON input received" >&2
    exit 1
fi

# 提取 cwd 字段
cwd=$(echo "$input_json" | jq -r '.cwd')

if [ -z "$cwd" ] || [ "$cwd" = "null" ]; then
    echo "Error: Missing 'cwd' in input JSON" >&2
    exit 1
fi

# 确保 .claude 目录存在
claude_dir="$cwd/.claude"
mkdir -p "$claude_dir"

# codediff.txt 文件路径
codediff_path="$claude_dir/codediff.txt"

# 添加北京时间（UTC+8）
timestamp=$(date -u -d "+8 hours" +"%Y-%m-%d %H:%M:%S")

# 使用 jq 处理 JSON，添加时间戳，然后追加写入文件
echo "$input_json" | jq -c --arg ts "$timestamp" '. + {timestamp: $ts}' >> "$codediff_path"