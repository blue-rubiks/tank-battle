/**
 * 牆壁與地圖資料同步測試
 * 牆壁實體被摧毀時必須同步更新 levelData.map，
 * 否則 AI 走位判斷與尋路會把已轟穿的通道當成牆
 */

import BrickWall from '../../src/entities/BrickWall';
import SteelWall from '../../src/entities/SteelWall';
import GameScene from '../../src/scenes/GameScene';
import { TILE_TYPES, GAME_CONFIG } from '../../src/utils/Constants';

describe('牆壁與地圖資料同步', () => {
  describe('BrickWall', () => {
    let mockScene;

    beforeEach(() => {
      mockScene = {
        add: { existing: jest.fn() },
        setMapTileAt: jest.fn()
      };
    });

    test('磚牆被摧毀時應該將該格設為空地', () => {
      const wall = new BrickWall(mockScene, 80, 108);
      wall.takeDamage(1);

      expect(mockScene.setMapTileAt).toHaveBeenCalledWith(80, 108, TILE_TYPES.EMPTY);
      expect(wall.active).toBe(false);
    });
  });

  describe('SteelWall', () => {
    let mockScene;

    beforeEach(() => {
      mockScene = {
        add: { existing: jest.fn() },
        setMapTileAt: jest.fn()
      };
    });

    test('鋼牆被強化子彈（damage >= 2）摧毀時應該將該格設為空地', () => {
      const wall = new SteelWall(mockScene, 144, 172);
      wall.takeDamage(2);

      expect(mockScene.setMapTileAt).toHaveBeenCalledWith(144, 172, TILE_TYPES.EMPTY);
      expect(wall.active).toBe(false);
    });

    test('鋼牆不應該被普通子彈摧毀', () => {
      const wall = new SteelWall(mockScene, 144, 172);
      wall.takeDamage(1);

      expect(mockScene.setMapTileAt).not.toHaveBeenCalled();
      expect(wall.active).toBe(true);
    });
  });

  describe('GameScene.setMapTileAt', () => {
    let scene;
    const tileSize = GAME_CONFIG.TILE_SIZE;
    const offsetY = GAME_CONFIG.PLAY_OFFSET_Y;

    beforeEach(() => {
      scene = new GameScene();
      scene.levelData = {
        map: Array(26).fill(null).map(() => Array(26).fill(TILE_TYPES.BRICK))
      };
    });

    test('應該正確將世界座標轉為格子並更新地形', () => {
      // 格子 (2, 3) 的中心點
      const worldX = 2 * tileSize + tileSize / 2;
      const worldY = 3 * tileSize + tileSize / 2 + offsetY;

      scene.setMapTileAt(worldX, worldY, TILE_TYPES.EMPTY);

      expect(scene.levelData.map[3][2]).toBe(TILE_TYPES.EMPTY);
    });

    test.each([
      ['左', -1, 3],
      ['右', 26, 3],
      ['上', 3, -1],
      ['下', 3, 26]
    ])('只有一軸超出%s邊界時也不可寫入', (_label, gx, gy) => {
      const worldX = gx * tileSize + tileSize / 2;
      const worldY = gy * tileSize + tileSize / 2 + offsetY;

      expect(() => scene.setMapTileAt(worldX, worldY, TILE_TYPES.EMPTY)).not.toThrow();

      // 地圖列不可被延長或加入負索引
      scene.levelData.map.forEach(row => {
        expect(row).toHaveLength(26);
        expect(Object.keys(row)).toHaveLength(26);
        expect(row.every(tile => tile === TILE_TYPES.BRICK)).toBe(true);
      });
    });

    test.each([
      [0, 0],
      [25, 0],
      [0, 25],
      [25, 25]
    ])('四角格子 (%i, %i) 都可以寫入', (gx, gy) => {
      scene.setMapTileAt(gx * tileSize + tileSize / 2, gy * tileSize + tileSize / 2 + offsetY, TILE_TYPES.ICE);

      expect(scene.levelData.map[gy][gx]).toBe(TILE_TYPES.ICE);
    });

    test('沒有地圖資料時不應該造成錯誤', () => {
      scene.levelData = null;

      expect(() => {
        scene.setMapTileAt(100, 100, TILE_TYPES.EMPTY);
      }).not.toThrow();
    });
  });
});
