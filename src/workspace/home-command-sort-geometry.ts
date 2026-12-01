export interface HomeCommandPoint {
  x: number;
  y: number;
}

export interface HomeCommandRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * 抓取偏移：按下点相对被拖图标中心的距离。
 *
 * 2026-12-01 由 Square 的 getSquareBoardReorderOffset 移植：拖动时不能拿指针
 * 位置算插入点——指针通常按在图标边缘，图标中心早已越过隔壁时指针还没过，
 * 落点会「拖到重叠 80% 还不动」。算插入点一律用「指针 + 本偏移」换算出的
 * 图标中心。
 */
export function resolveHomeCommandGrabOffset(
  rect: HomeCommandRect,
  pointer: HomeCommandPoint
): HomeCommandPoint {
  return {
    x: rect.left + rect.width / 2 - pointer.x,
    y: rect.top + rect.height / 2 - pointer.y
  };
}

/** 插入点判定用的实际位置：拖动中换算成被拖图标的中心。 */
export function resolveHomeCommandDropPoint(
  pointer: HomeCommandPoint,
  grabOffset: HomeCommandPoint
): HomeCommandPoint {
  return {
    x: pointer.x + grabOffset.x,
    y: pointer.y + grabOffset.y
  };
}

/**
 * 主页图标网格的落点格号：返回 0..rects.length。
 *
 * 语义是**绝对位置**——落点落在哪一格，占位槽就应该被摆到哪一格；
 * 不是「插到某个邻居前面」。这点是 2026-12-01 第三次返工的关键：
 *
 * - 传进来的 `rects` 必须包含占位槽自己那一格（网格里真实存在的每一格），
 *   否则位置整体错位一格。
 * - 判定用「这一格的左右边界是否夹住落点」，同一行；跨行退回到行中线比较。
 * - 因为算出的是绝对值，落点落在某一格内结果恒定，不会出现「已经站在目标格
 *   前面所以 insertBefore 变空操作」的死区——那正是「盖住 130% 偶尔也不动」。
 *
 * 手感上「落点进入这一格」等价于被拖图标盖住这一格一半以上（同宽格），
 * 与用户「盖住一半就该换」的预期一致。
 */
export function resolveHomeCommandInsertionIndex(
  rects: HomeCommandRect[],
  point: HomeCommandPoint
): number {
  // 先按行把所有格子分组，再逐行判断：
  // 落点在某一行「行高范围内」就只在这一行里比；否则按行中线决定它在哪一行之前。
  for (let index = 0; index < rects.length; index += 1) {
    const rect = rects[index];
    const rowTop = rect.top;
    const rowBottom = rect.top + rect.height;
    // 落点在本行纵向范围内（含半格容差）：同行就按横向边界判定。
    if (point.y >= rowTop - rect.height * 0.5 && point.y < rowBottom + rect.height * 0.5) {
      if (point.x < rect.left + rect.width) {
        return index;
      }
      continue;
    }
    // 落点在本行上方：它属于更前面的一行，继续往后找。
    if (point.y < rowTop) {
      return index;
    }
  }
  return rects.length;
}
