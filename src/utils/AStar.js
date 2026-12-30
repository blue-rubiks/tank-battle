/**
 * A* 尋路算法實現
 * 用於敵人 AI 尋找到達目標的最佳路徑
 */

import { TILE_TYPES } from './Constants';

// 穿過一格磚牆的成本：高於繞過任何障礙物的步數（地圖僅 26×26）
const BRICK_DETOUR_COST = 100;

export default class AStar {
  /**
   * 尋找從起點到終點的路徑
   * @param {Object} start - 起點 {x, y}
   * @param {Object} goal - 終點 {x, y}
   * @param {Array} map - 地圖數據 (26x26)
   * @param {number} tileSize - 格子大小
   * @param {number} offsetY - 遊戲場 Y 偏移
   * @param {number} brickCost - 穿過一格磚牆的成本；預設 Infinity（不可通過）
   * @returns {Array} 路徑數組 [{x, y}, ...]
   */
  static findPath(start, goal, map, tileSize = 32, offsetY = 0, brickCost = Infinity) {
    // 轉換世界座標到格子座標（扣除遊戲場 Y 偏移）
    const startNode = {
      x: Math.floor(start.x / tileSize),
      y: Math.floor((start.y - offsetY) / tileSize)
    };

    const goalNode = {
      x: Math.floor(goal.x / tileSize),
      y: Math.floor((goal.y - offsetY) / tileSize)
    };

    // 檢查起點和終點是否有效
    if (!this.isValidNode(startNode, map) || !this.isValidNode(goalNode, map)) {
      return null;
    }

    // 開放列表和關閉列表
    // Stryker disable next-line ArrayDeclaration: 多一個無效元素只會多一次空轉迭代（等價）
    const openList = [];
    const closedList = new Set();

    // 初始化起點
    const startPathNode = {
      ...startNode,
      g: 0, // 從起點到當前點的成本
      h: this.heuristic(startNode, goalNode), // 從當前點到終點的估計成本
      parent: null
    };

    openList.push(startPathNode);

    // 評估值 f = g + h（由 g、h 即時計算，更新 g 時不需另外同步）
    const f = node => node.g + node.h;

    // A* 主循環
    while (openList.length > 0) {
      // 找到 f 值最小的節點
      let currentIndex = 0;
      for (let i = 1; i < openList.length; i++) {
        // Stryker disable next-line EqualityOperator: 同分時改選後者，只影響選中哪一條同樣最短的路徑（等價）
        if (f(openList[i]) < f(openList[currentIndex])) {
          currentIndex = i;
        }
      }

      const current = openList[currentIndex];

      // 到達目標
      if (current.x === goalNode.x && current.y === goalNode.y) {
        return this.reconstructPath(current, tileSize, offsetY);
      }

      // 從開放列表移除，加入關閉列表
      openList.splice(currentIndex, 1);
      closedList.add(`${current.x},${current.y}`);

      // 檢查鄰居
      const neighbors = this.getNeighbors(current, map, brickCost);

      for (const neighbor of neighbors) {
        const neighborKey = `${neighbor.x},${neighbor.y}`;

        // 已經在關閉列表中，跳過
        if (closedList.has(neighborKey)) {
          continue;
        }

        // 計算從起點到鄰居的成本
        const gScore = current.g + (map[neighbor.y][neighbor.x] === TILE_TYPES.BRICK ? brickCost : 1);

        // 檢查是否已經在開放列表中
        const existingNode = openList.find(
          node => node.x === neighbor.x && node.y === neighbor.y
        );

        if (!existingNode) {
          // 新節點，加入開放列表
          const h = this.heuristic(neighbor, goalNode);
          openList.push({
            ...neighbor,
            g: gScore,
            h: h,
            parent: current
          });
          continue;
        }

        // 找到更好的路徑，更新節點
        // Stryker disable next-line EqualityOperator: 同長度時改換父節點，只影響選中哪一條同樣最短的路徑（等價）
        if (gScore < existingNode.g) {
          existingNode.g = gScore;
          existingNode.parent = current;
        }
      }
    }

    // 沒有找到路徑
    return null;
  }

  /**
   * 啟發式函數（曼哈頓距離）
   * @param {Object} a - 節點 A
   * @param {Object} b - 節點 B
   * @returns {number} 距離
   */
  static heuristic(a, b) {
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  }

  /**
   * 獲取有效鄰居
   * @param {Object} node - 當前節點
   * @param {Array} map - 地圖數據
   * @param {number} brickCost - 穿過磚牆的成本（Infinity = 不可通過）
   * @returns {Array} 鄰居數組
   */
  static getNeighbors(node, map, brickCost = Infinity) {
    const neighbors = [];
    const directions = [
      { x: 0, y: -1 }, // 上
      { x: 0, y: 1 },  // 下
      { x: -1, y: 0 }, // 左
      { x: 1, y: 0 }   // 右
    ];

    for (const dir of directions) {
      const neighbor = {
        x: node.x + dir.x,
        y: node.y + dir.y
      };

      const throughBrick = brickCost < Infinity && this.isValidNode(neighbor, map) &&
        map[neighbor.y][neighbor.x] === TILE_TYPES.BRICK;

      if (throughBrick || this.isWalkable(neighbor, map)) {
        neighbors.push(neighbor);
      }
    }

    return neighbors;
  }

  /**
   * 目標被磚牆圍住（例如基地）時，尋找走到磚牆前為止的路徑
   * 磚牆成本訂得很高，沿途能繞開的磚牆都會繞開，只在非穿過不可時才停在它前面
   * @param {Object} start - 起點 {x, y}
   * @param {Object} goal - 終點 {x, y}
   * @param {Array} map - 地圖數據
   * @param {number} tileSize - 格子大小
   * @param {number} offsetY - 遊戲場 Y 偏移
   * @returns {Array|null} 路徑；鋼牆 / 水域完全隔開，或已在磚牆前時為 null
   */
  static findPathToBrick(start, goal, map, tileSize, offsetY) {
    const path = this.findPath(start, goal, map, tileSize, offsetY, BRICK_DETOUR_COST);
    if (!path) return null;

    const brickIndex = path.findIndex(({ gridX, gridY }) => map[gridY][gridX] === TILE_TYPES.BRICK);
    const reachable = brickIndex === -1 ? path : path.slice(0, brickIndex);

    return reachable.length > 0 ? reachable : null;
  }

  /**
   * 檢查節點是否有效
   * @param {Object} node - 節點
   * @param {Array} map - 地圖數據
   * @returns {boolean}
   */
  static isValidNode(node, map) {
    return (
      node.x >= 0 &&
      node.x < map[0].length &&
      node.y >= 0 &&
      node.y < map.length
    );
  }

  /**
   * 檢查節點是否可行走
   * @param {Object} node - 節點
   * @param {Array} map - 地圖數據
   * @returns {boolean}
   */
  static isWalkable(node, map) {
    if (!this.isValidNode(node, map)) {
      return false;
    }

    const tileType = map[node.y][node.x];

    // 0: 空地
    // 1: 磚牆（不可通過）
    // 2: 鋼牆（不可通過）
    // 3: 水域（不可通過）
    // 4: 冰地（可通過）
    // 5: 森林（可通過）
    // 6: 基地（目標，可通過）

    // 可行走的地形：0(空地), 4(冰地), 5(森林), 6(基地)
    return tileType === 0 || tileType === 4 || tileType === 5 || tileType === 6;
  }

  /**
   * 重建路徑
   * @param {Object} node - 最終節點
   * @param {number} tileSize - 格子大小
   * @returns {Array} 世界座標路徑
   */
  static reconstructPath(node, tileSize, offsetY = 0) {
    const path = [];
    let current = node;

    while (current !== null) {
      // 轉換回世界座標（格子中心點，加回遊戲場 Y 偏移）
      path.unshift({
        x: current.x * tileSize + tileSize / 2,
        y: current.y * tileSize + tileSize / 2 + offsetY,
        gridX: current.x,
        gridY: current.y
      });
      current = current.parent;
    }

    // 移除第一個點（起點）；路徑至少包含終點本身
    path.shift();

    return path;
  }

  /**
   * 簡化路徑（移除不必要的中間點）
   * @param {Array} path - 原始路徑
   * @returns {Array} 簡化後的路徑
   */
  static simplifyPath(path) {
    if (!path || path.length <= 2) {
      return path;
    }

    // 第一次迭代方向必定改變，會自動放入起點；不可預先放入，否則起點重複
    const simplified = [];
    let lastDirection = null;

    for (let i = 1; i < path.length; i++) {
      const prev = path[i - 1];
      const curr = path[i];

      // 計算當前方向
      const dx = Math.sign(curr.x - prev.x);
      const dy = Math.sign(curr.y - prev.y);
      const currentDirection = `${dx},${dy}`;

      // 方向改變時才添加路徑點
      if (currentDirection !== lastDirection) {
        simplified.push(prev);
        lastDirection = currentDirection;
      }
    }

    // 添加最後一個點
    simplified.push(path[path.length - 1]);

    return simplified;
  }
}
