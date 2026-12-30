/**
 * GameScene 遊戲場景單元測試
 * 測試安全生成位置檢查與經典道具掉落邏輯（真實實作）
 */

import GameScene from '../../src/scenes/GameScene';
import { TILE_TYPES } from '../../src/utils/Constants';

/**
 * 以真實 GameScene 建立只含關卡資料的場景替身
 */
const makeScene = (levelData) => {
  const scene = new GameScene();
  scene.levelData = levelData;
  return scene;
};

beforeEach(() => {
  // findSafeSpawnPosition 會輸出搜尋過程，測試中靜音
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('GameScene - 安全生成位置檢查', () => {

  describe('isPositionSafe', () => {
    test('空地 (0) 應該是安全的', () => {
      const map = [
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0]
      ];
      const scene = makeScene({ map });
      expect(scene.isPositionSafe(1, 1, map)).toBe(true);
    });

    test('冰地 (4) 應該是安全的', () => {
      const map = [
        [0, 0, 0],
        [0, 4, 0],
        [0, 0, 0]
      ];
      const scene = makeScene({ map });
      expect(scene.isPositionSafe(1, 1, map)).toBe(true);
    });

    test('森林 (5) 應該是安全的', () => {
      const map = [
        [0, 0, 0],
        [0, 5, 0],
        [0, 0, 0]
      ];
      const scene = makeScene({ map });
      expect(scene.isPositionSafe(1, 1, map)).toBe(true);
    });

    test('磚牆 (1) 應該是不安全的', () => {
      const map = [
        [0, 0, 0],
        [0, 1, 0],
        [0, 0, 0]
      ];
      const scene = makeScene({ map });
      expect(scene.isPositionSafe(1, 1, map)).toBe(false);
    });

    test('鋼牆 (2) 應該是不安全的', () => {
      const map = [
        [0, 0, 0],
        [0, 2, 0],
        [0, 0, 0]
      ];
      const scene = makeScene({ map });
      expect(scene.isPositionSafe(1, 1, map)).toBe(false);
    });

    test('水域 (3) 應該是不安全的', () => {
      const map = [
        [0, 0, 0],
        [0, 3, 0],
        [0, 0, 0]
      ];
      const scene = makeScene({ map });
      expect(scene.isPositionSafe(1, 1, map)).toBe(false);
    });

    test('基地 (6) 應該是不安全的', () => {
      const map = [
        [0, 0, 0],
        [0, 6, 0],
        [0, 0, 0]
      ];
      const scene = makeScene({ map });
      expect(scene.isPositionSafe(1, 1, map)).toBe(false);
    });
  });

  describe('findSafeSpawnPosition', () => {
    test('原始位置安全時，應該返回原始位置', () => {
      const map = [
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0]
      ];
      const scene = makeScene({ map });
      const result = scene.findSafeSpawnPosition(2, 2);
      expect(result).toEqual({ x: 2, y: 2 });
    });

    test('應該優先選擇最近的安全位置', () => {
      const map = [
        [0, 0, 0, 0, 0],
        [0, 1, 1, 1, 0],
        [0, 1, 1, 0, 0], // 右邊有空地
        [0, 1, 1, 1, 0],
        [0, 0, 0, 0, 0]
      ];
      const scene = makeScene({ map });
      const result = scene.findSafeSpawnPosition(2, 2);

      // 應該找到距離為 1 的位置 (3, 2)
      expect(result).toEqual({ x: 3, y: 2 });
    });

    test('應該輸出搜尋過程的提示', () => {
      const map = [
        [0, 0, 0],
        [0, 1, 0],
        [0, 0, 0]
      ];
      const scene = makeScene({ map });

      scene.findSafeSpawnPosition(1, 1);

      expect(console.warn).toHaveBeenCalledWith('⚠️ 玩家生成位置 (1, 1) 不安全，正在尋找替代位置...');
    });

    test('完全沒有安全位置時應該記錄錯誤', () => {
      const scene = makeScene({ map: [[1]] });

      scene.findSafeSpawnPosition(0, 0);

      expect(console.error).toHaveBeenCalledWith('❌ 無法找到安全生成位置，使用預設位置 (8, 24)');
    });

    test('完全沒有安全位置時，應該返回預設位置 (8, 24)', () => {
      // 創建一個小地圖，全部都是牆壁
      const map = [
        [1, 1, 1],
        [1, 1, 1],
        [1, 1, 1]
      ];
      const scene = makeScene({ map });
      const result = scene.findSafeSpawnPosition(1, 1);

      // 應該返回預設位置
      expect(result).toEqual({ x: 8, y: 24 });
    });
  });
});

describe('GameScene - 經典道具掉落機制', () => {
  test('擊毀 20 個敵人時，只有第 4、11、18 個會掉落道具', () => {
    const map = Array(26).fill(null).map(() => Array(26).fill(TILE_TYPES.EMPTY));
    const scene = makeScene({ map });
    const dropsAt = [];
    scene.gameState = { enemiesKilled: 0, enemiesRemaining: 20 };
    scene.enemyQueue = [];
    scene.updateEnemies = jest.fn();
    scene.levelComplete = jest.fn();
    scene.spawnPowerUp = jest.fn(() => dropsAt.push(scene.gameState.enemiesKilled));

    for (let i = 0; i < 20; i++) {
      scene.onEnemyDestroyed();
    }

    expect(dropsAt).toEqual([4, 11, 18]);
  });
});
