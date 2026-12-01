export function normalizeHomeCommandSourceLabel(sourceLabel: string): string {
  return sourceLabel
    .trim()
    .replace(/^(?:核心)?插件\s*[：:]\s*/u, "")
    .trim();
}

/**
 * 主页图标显示短名：宿主给核心插件命令加了自己的模块名前缀（如
 * 「快速切换: 打开快速切换」），第三方插件同理（如「EasySync: 立即同步」）。
 * 展示层清掉与来源标签重复的前缀，只留动作名；不改命令 ID 与执行语义。
 */
export function normalizeHomeCommandDisplayName(commandName: string, sourceLabel: string): string {
  const name = commandName.trim();
  const label = sourceLabel.trim();
  if (!name || !label) {
    return name;
  }
  for (const separator of [":", "："]) {
    const prefix = `${label}${separator}`;
    if (name.startsWith(prefix)) {
      return name.slice(prefix.length).trim() || name;
    }
  }
  return name;
}
