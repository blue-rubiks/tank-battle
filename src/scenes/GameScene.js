/**
 * 主遊戲場景
 * 整合所有遊戲系統
 */

import Phaser from 'phaser';
import { SCENES, GAME_CONFIG, TANK_CONFIG, EVENTS, DEPTHS, TILE_TYPES, POWERUP_TYPES } from '../utils/Constants';
import {
  PALETTE,
  HEX,
  TEXT_STYLES,
  drawPixelHeart,
  formatScore,
  formatStage
} from '../utils/UITheme';
import PlayerTank from '../entities/PlayerTank';
import EnemyTank from '../entities/EnemyTank';
import Bullet from '../entities/Bullet';
import PowerUp from '../entities/PowerUp';
import Base from '../entities/Base';
import BrickWall from '../entities/BrickWall';
import SteelWall from '../entities/SteelWall';
import Water from '../entities/Water';
import Ice from '../entities/Ice';
import Forest from '../entities/Forest';
import CollisionSystem from '../systems/CollisionSystem';
import EnemyAI from '../systems/EnemyAI';
import AIBlackboard from '../systems/AIBlackboard';
import GridMovement from '../utils/GridMovement';
import ObjectPool from '../utils/ObjectPool';
import AudioManager from '../managers/AudioManager';
import SaveManager from '../managers/SaveManager';

// 方向鍵讀取順序：timeDown 相同時依此順序取第一個
const PLAYER_INPUT_ORDER = ['up', 'down', 'left', 'right'];

export default class GameScene extends Phaser.Scene {
  // ==========================================
  // 生命週期方法
  // ==========================================

  // Stryker disable next-line BlockStatement: 清空建構子會因未呼叫 super() 在建立實例時就拋錯（無效的變異體）
  constructor() {
    super({ key: SCENES.GAME });
  }

  init(data) {
    this.currentLevel = data.level || 1;
    // 保存從上一關傳來的玩家狀態
    this.savedLives = data.lives || null;
    this.savedStarLevel = data.starLevel || null;
    // 沒有帶生命數進來（主選單、重新開始）= 新的一局；過關進下一關會帶生命數
    this.isNewGame = !data.lives;

    // 本關統計（關卡結束時寫入存檔）；遊玩時間只在 update 累加，暫停時不計
    this.playTime = 0;
    this.stageStats = { bulletsShot: 0, powerUpsCollected: 0 };

    // UI 顯示狀態
    this.uiVisible = true;
    this.uiElements = [];

    // 按下空白鍵後，等待下一次 update 處理的射擊
    this.fireRequested = false;

    // 是否已觸發過關 / 遊戲結束（只能觸發一次；Phaser 重新開始時沿用同一個實例，需在此重設）
    this.isEnding = false;
  }

  create() {
    // 設定物理世界邊界（限制坦克與子彈在 HUD 之間的可玩區域）
    this.physics.world.setBounds(
      0,
      GAME_CONFIG.PLAY_OFFSET_Y,
      GAME_CONFIG.WIDTH,
      GAME_CONFIG.PLAY_HEIGHT
    );

    // 初始化系統
    this.initializeSystems();

    // 載入關卡
    this.loadLevel();

    // 建立地圖
    this.createMap();

    // 建立基地
    this.createBase();

    // 建立玩家
    this.createPlayer();

    // 建立 UI
    this.createUI();

    // 設定輸入
    this.setupInput();

    // 啟動敵人生成
    this.startEnemySpawning();

    // 初始化 UI
    this.updateLevel(this.currentLevel);
    this.updateEnemies();

    // 播放開場音樂（音效管理器已於 initializeSystems 建立）
    this.audioManager.playJingle('gamestart');
  }

  // ==========================================
  // 系統初始化
  // ==========================================

  initializeSystems() {
    // 存檔管理器
    this.saveManager = new SaveManager();
    if (this.isNewGame) {
      this.saveManager.recordGameStart();
    }

    // 設定畫面的音量與難度（難度由 EnemyTank 讀取）
    const settings = this.saveManager.getSettings();
    this.difficulty = settings.difficulty;

    // 音效管理器
    this.audioManager = new AudioManager(this, settings);

    // 碰撞系統
    this.collisionSystem = new CollisionSystem(this);
    this.collisionSystem.init();

    // AI 黑板系統（敵人團隊協作）
    this.aiBlackboard = new AIBlackboard(this);

    // 子彈池
    this.bulletPool = new ObjectPool(
      () => new Bullet(this, 0, 0),
      20,
      50
    );

    // 子彈群組
    this.bullets = this.add.group();

    // 敵人群組
    this.enemies = this.add.group();

    // 道具群組
    this.powerUps = this.add.group();

    // 特殊地形群組
    this.iceTerrains = this.add.group();
    this.forestTerrains = this.add.group();

    // 遊戲狀態
    this.gameState = {
      score: 0,
      lives: 3,
      level: this.currentLevel,
      enemiesRemaining: 0,
      enemiesKilled: 0,
      isPaused: false,
      baseProtected: false
    };

    // 監聽事件（只監聽一次！）
    this.events.once('shutdown', this.shutdown, this);
    this.events.on(EVENTS.PLAYER_DESTROYED, this.onPlayerDestroyed, this);
    this.events.on(EVENTS.ENEMY_DESTROYED, this.onEnemyDestroyed, this);
    this.events.on(EVENTS.SCORE_CHANGED, this.updateScore, this);
    this.events.on(EVENTS.LIVES_CHANGED, this.updateLives, this);
  }

  loadLevel() {
    // 嘗試載入關卡資料
    const levelKey = `level_${this.currentLevel}`;

    // 檢查關卡資料是否存在
    if (this.cache.json.exists(levelKey)) {
      // 深拷貝：遊戲進行中會即時更新 map（牆壁破壞同步），
      // 不可直接修改 Phaser JSON cache 中的共享物件，否則重玩關卡時地圖會缺牆
      this.levelData = JSON.parse(JSON.stringify(this.cache.json.get(levelKey)));
    } else {
      // 使用預設關卡資料
      this.levelData = this.getDefaultLevelData();
    }

    // 計算敵人總數
    this.gameState.enemiesRemaining = this.levelData.enemyWaves.reduce(
      (sum, wave) => sum + wave.count,
      0
    );
  }

  getDefaultLevelData() {
    return {
      levelNumber: this.currentLevel,
      name: `Level ${this.currentLevel}`,

      playerSpawn: { x: 8, y: 24 },
      basePosition: { x: 12, y: 24 },

      enemySpawns: [
        { x: 0, y: 0 },
        { x: 12, y: 0 },
        { x: 24, y: 0 }
      ],

      enemyWaves: [
        { type: 'BASIC', count: 10 },
        { type: 'FAST', count: 3 }
      ],

      // 簡單的地圖（只有邊框和基地保護牆）
      map: this.generateSimpleMap(),

      specialRules: {
        maxEnemiesOnScreen: 3,
        baseProtection: false,
        timeLimit: 0
      }
    };
  }

  generateSimpleMap() {
    // 建立 26x26 的空地圖
    const map = Array(26).fill(null).map(() => Array(26).fill(TILE_TYPES.EMPTY));

    // 基地周圍保護牆（磚牆）
    const baseX = 12;
    const baseY = 24;

    // 基地周圍一圈磚牆
    for (let x = baseX - 1; x <= baseX + 1; x++) {
      for (let y = baseY - 1; y <= baseY + 1; y++) {
        if (x === baseX && y === baseY) {
          map[y][x] = TILE_TYPES.BASE;
        } else {
          map[y][x] = TILE_TYPES.BRICK;
        }
      }
    }

    // 加入一些障礙物
    map[5][5] = map[5][6] = TILE_TYPES.BRICK;
    map[5][19] = map[5][20] = TILE_TYPES.BRICK;
    map[12][8] = map[12][9] = TILE_TYPES.STEEL;
    map[12][16] = map[12][17] = TILE_TYPES.STEEL;

    // 加入特殊地形用於測試
    // 水域（阻擋坦克）
    map[8][10] = map[8][11] = map[8][12] = TILE_TYPES.WATER;
    map[9][10] = map[9][11] = map[9][12] = TILE_TYPES.WATER;

    // 冰地（滑行效果）
    map[8][14] = map[8][15] = map[8][16] = TILE_TYPES.ICE;
    map[9][14] = map[9][15] = map[9][16] = TILE_TYPES.ICE;
    map[10][14] = map[10][15] = map[10][16] = TILE_TYPES.ICE;

    // 森林（視覺遮蔽）
    map[15][10] = map[15][11] = map[15][12] = TILE_TYPES.FOREST;
    map[16][10] = map[16][11] = map[16][12] = TILE_TYPES.FOREST;
    map[17][10] = map[17][11] = map[17][12] = TILE_TYPES.FOREST;

    return map;
  }

  // ==========================================
  // 實體創建
  // ==========================================

  createMap() {
    // 建立地圖背景（僅可玩區域）
    const bg = this.add.rectangle(
      0,
      GAME_CONFIG.PLAY_OFFSET_Y,
      GAME_CONFIG.WIDTH,
      GAME_CONFIG.PLAY_HEIGHT,
      0x000000
    );
    bg.setOrigin(0, 0);
    bg.setDepth(DEPTHS.BACKGROUND);

    // 根據地圖資料建立地圖元素
    const map = this.levelData.map;
    const tileSize = GAME_CONFIG.TILE_SIZE;
    const offsetY = GAME_CONFIG.PLAY_OFFSET_Y;

    for (let y = 0; y < map.length; y++) {
      // Stryker disable next-line EqualityOperator: 多讀一格為 undefined，不會建立任何物件（等價）
      for (let x = 0; x < map[y].length; x++) {
        const tileType = map[y][x];
        const worldX = x * tileSize + tileSize / 2;
        const worldY = y * tileSize + tileSize / 2 + offsetY;

        switch (tileType) {
        case TILE_TYPES.BRICK: {
          const brick = new BrickWall(this, worldX, worldY);
          this.collisionSystem.addWall(brick);
          break;
        }

        case TILE_TYPES.STEEL: {
          const steel = new SteelWall(this, worldX, worldY);
          this.collisionSystem.addWall(steel);
          break;
        }

        case TILE_TYPES.WATER: {
          const water = new Water(this, worldX, worldY);
          this.collisionSystem.addWall(water); // 水域阻擋坦克
          break;
        }

        case TILE_TYPES.ICE: {
          const ice = new Ice(this, worldX, worldY);
          this.iceTerrains.add(ice);
          break;
        }

        case TILE_TYPES.FOREST: {
          const forest = new Forest(this, worldX, worldY);
          this.forestTerrains.add(forest);
          break;
        }

        // TILE_TYPES.BASE：基地在 createBase() 中單獨建立
        }
      }
    }

    // 建立邊框（僅可玩區域）
    const graphics = this.add.graphics();
    graphics.lineStyle(4, 0x404040);
    graphics.strokeRect(0, GAME_CONFIG.PLAY_OFFSET_Y, GAME_CONFIG.WIDTH, GAME_CONFIG.PLAY_HEIGHT);
    graphics.setDepth(DEPTHS.MAP_UPPER);
  }

  createBase() {
    // 從關卡資料取得基地位置
    const basePos = this.levelData.basePosition;
    const tileSize = GAME_CONFIG.TILE_SIZE;
    const worldX = basePos.x * tileSize + tileSize / 2;
    const worldY = basePos.y * tileSize + tileSize / 2 + GAME_CONFIG.PLAY_OFFSET_Y;

    this.base = new Base(this, worldX, worldY);
    this.collisionSystem.addBase(this.base);
  }

  createPlayer() {
    const spawn = this.levelData.playerSpawn;
    const safeSpawn = this.findSafeSpawnPosition(spawn.x, spawn.y);
    const tileSize = GAME_CONFIG.TILE_SIZE;
    const worldX = safeSpawn.x * tileSize + tileSize / 2;
    const worldY = safeSpawn.y * tileSize + tileSize / 2 + GAME_CONFIG.PLAY_OFFSET_Y;

    this.player = new PlayerTank(this, worldX, worldY);

    // 恢復從上一關傳來的玩家狀態（生命數同步到遊戲狀態，HUD 依此繪製）
    if (this.savedLives !== null) {
      this.player.lives = this.savedLives;
      this.gameState.lives = this.savedLives;
    }
    if (this.savedStarLevel !== null) {
      // 恢復星星等級和對應的屬性
      this.player.starLevel = this.savedStarLevel;
      this._restoreStarUpgrades(this.player);
    }

    this.collisionSystem.addPlayer(this.player);
  }

  /**
   * 恢復星星升級效果
   * @param {PlayerTank} player - 玩家坦克
   * @private
   */
  _restoreStarUpgrades(player) {
    // 根據星星等級恢復對應的屬性
    switch (player.starLevel) {
    case 4:
      player.maxBullets = 3;
      // falls through — 繼續往下執行，累積所有效果
    case 3:
      player.bulletDamage = 2;
      // falls through — 繼續往下執行
    case 2:
      if (player.starLevel === 2) {
        player.maxBullets = 2;
      }
      // falls through — 繼續往下執行
    case 1:
      player.speed = player.baseSpeed * 1.3;
      break;
    }
  }

  // ==========================================
  // 輔助方法 - 安全生成位置檢查
  // ==========================================

  /**
   * 尋找安全的生成位置
   * @param {number} x - 原始 x 座標
   * @param {number} y - 原始 y 座標
   * @returns {{x: number, y: number}} 安全的生成位置
   */
  findSafeSpawnPosition(x, y) {
    const map = this.levelData.map;

    // 檢查原始位置是否安全
    if (this.isPositionSafe(x, y, map)) {
      return { x, y };
    }

    // 如果不安全，在周圍尋找安全位置
    console.warn(`⚠️ 玩家生成位置 (${x}, ${y}) 不安全，正在尋找替代位置...`);

    // 搜尋範圍逐漸擴大
    for (let radius = 1; radius <= 5; radius++) {
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dy = -radius; dy <= radius; dy++) {
          // 只檢查當前半徑邊緣的點（避免重複檢查）
          if (Math.abs(dx) === radius || Math.abs(dy) === radius) {
            const newX = x + dx;
            const newY = y + dy;

            if (this.isPositionSafe(newX, newY, map)) {
              return { x: newX, y: newY };
            }
          }
        }
      }
    }

    // 如果還是找不到，使用預設安全位置
    console.error('❌ 無法找到安全生成位置，使用預設位置 (8, 24)');
    return { x: 8, y: 24 };
  }

  /**
   * 將世界座標對應的地圖格子設為指定地形
   * 牆壁實體與 levelData.map 必須保持同步，AI 走位判斷與尋路都依賴 map
   * @param {number} worldX - 世界 X 座標
   * @param {number} worldY - 世界 Y 座標
   * @param {number} tileType - TILE_TYPES 地形類型
   */
  setMapTileAt(worldX, worldY, tileType) {
    if (!this.levelData || !this.levelData.map) return;

    const map = this.levelData.map;
    const tileSize = GAME_CONFIG.TILE_SIZE;
    const gridX = Math.floor(worldX / tileSize);
    const gridY = Math.floor((worldY - GAME_CONFIG.PLAY_OFFSET_Y) / tileSize);

    if (gridY < 0 || gridY >= map.length || gridX < 0 || gridX >= map[0].length) {
      return;
    }

    map[gridY][gridX] = tileType;
  }

  /**
   * 檢查位置是否安全（可以生成坦克）
   * @param {number} x - x 座標
   * @param {number} y - y 座標
   * @param {Array} map - 地圖數據
   * @returns {boolean} 是否安全
   */
  isPositionSafe(x, y, map) {
    // 超出地圖時為 undefined（不安全）
    const tileType = GridMovement.tileAt(map, x, y);

    // 安全的地形類型：空地(0)、冰地(4)、森林(5)
    const safeTiles = [TILE_TYPES.EMPTY, TILE_TYPES.ICE, TILE_TYPES.FOREST];

    return safeTiles.includes(tileType);
  }

  createUI() {
    // 載入最高分（顯示於頂列右側）
    this.highScore = this.saveManager ? this.saveManager.getHighScore() : 0;

    // 計算最大敵人總數（用於敵人格網）
    this.totalEnemyCount = this.gameState.enemiesRemaining;

    const W = GAME_CONFIG.WIDTH;
    const H = GAME_CONFIG.HEIGHT;
    const TOP_H = 44;
    const BOT_H = 36;

    // ===== 頂部 HUD 條 =====
    this.createTopBar(W, TOP_H);

    // ===== 底部狀態條 =====
    this.createBottomBar(W, H, BOT_H);
  }

  // Stryker disable all : 純繪圖（座標 / 尺寸 / 顏色 / 字型 / 動畫參數），無可由單元測試驗證的邏輯
  /**
   * 建立頂部 HUD 條（44px）
   * 結構：[STAGE chip] [SCORE / HI] [LIVES hearts] [ENEMY GRID]
   */
  createTopBar(width, height) {
    // 背景（漸層黑，完全不透明因為位於遊戲場上方）
    const bg = this.add.rectangle(0, 0, width, height, PALETTE.BG_1, 1).setOrigin(0);
    bg.setDepth(DEPTHS.UI).setScrollFactor(0);
    bg.__baseAlpha = 1;
    this.uiElements.push(bg);

    // 上半段較亮的線條（漸層感）
    const highlight = this.add.rectangle(0, 0, width, 1, 0x1a1a1a, 1).setOrigin(0);
    highlight.setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(highlight);

    // 底部金色分隔線
    const sep = this.add.rectangle(0, height - 2, width, 2, PALETTE.GOLD_DEEP).setOrigin(0);
    sep.setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(sep);

    let cursorX = 14;
    const midY = height / 2;

    // ----- STAGE 標籤（金底黑字）-----
    const stageW = 132;
    const stageBg = this.add.rectangle(cursorX, midY, stageW, 24, PALETTE.GOLD).setOrigin(0, 0.5);
    stageBg.setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(stageBg);

    this.stageChipText = this.add.text(cursorX + stageW / 2, midY, `STAGE ${formatStage(this.currentLevel)}`, {
      fontFamily: TEXT_STYLES.LABEL_SMALL.fontFamily,
      fontSize: '10px',
      color: HEX.BG_0
    }).setOrigin(0.5).setLetterSpacing(3).setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(this.stageChipText);

    cursorX += stageW + 22;

    // ----- SCORE 區塊 -----
    const scoreLbl = this.add.text(cursorX, midY - 8, 'SCORE', {
      fontFamily: TEXT_STYLES.LABEL_SMALL.fontFamily,
      fontSize: '9px',
      color: HEX.INK_2
    }).setOrigin(0, 0.5).setLetterSpacing(2).setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(scoreLbl);

    this.scoreText = this.add.text(cursorX, midY + 9, '0', {
      fontFamily: TEXT_STYLES.VALUE.fontFamily,
      fontSize: '13px',
      color: HEX.GOLD_2
    }).setOrigin(0, 0.5).setLetterSpacing(1).setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(this.scoreText);

    cursorX += 130;

    // ----- HI score -----
    const hiLbl = this.add.text(cursorX, midY - 8, 'HI', {
      fontFamily: TEXT_STYLES.LABEL_SMALL.fontFamily,
      fontSize: '9px',
      color: HEX.INK_2
    }).setOrigin(0, 0.5).setLetterSpacing(2).setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(hiLbl);

    this.hiScoreText = this.add.text(cursorX, midY + 9, formatScore(this.highScore), {
      fontFamily: TEXT_STYLES.LABEL_SMALL.fontFamily,
      fontSize: '11px',
      color: HEX.INK_1
    }).setOrigin(0, 0.5).setLetterSpacing(1).setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(this.hiScoreText);

    cursorX += 120;

    // ----- LIVES（愛心列）-----
    const livesAreaX = cursorX;
    const livesDivider = this.add.rectangle(livesAreaX - 10, midY, 1, 26, PALETTE.GOLD_DEEP).setOrigin(0.5);
    livesDivider.setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(livesDivider);

    const livesLbl = this.add.text(livesAreaX, midY, 'LIVES', {
      fontFamily: TEXT_STYLES.LABEL_SMALL.fontFamily,
      fontSize: '9px',
      color: HEX.INK_2
    }).setOrigin(0, 0.5).setLetterSpacing(2).setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(livesLbl);

    // "LIVES" letterSpacing 2、9px 字體 ≈ 5*9 + 4*2 = 53px → 預留 64
    this.livesAnchorX = livesAreaX + 64;
    this.livesAnchorY = midY;
    this.livesGraphics = this.add.graphics();
    this.livesGraphics.setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(this.livesGraphics);

    // 生命超過 3 條時顯示於第一顆愛心右側（「♥ ×4」），寬度不超出 3 顆愛心的範圍
    this.livesCountText = this.add.text(this.livesAnchorX + 27, midY, '', {
      fontFamily: TEXT_STYLES.VALUE.fontFamily,
      fontSize: '12px',
      color: HEX.DANGER
    }).setOrigin(0, 0.5).setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(this.livesCountText);
    this.renderLives(this.gameState.lives);

    // 愛心列實際結束於 anchor + 3*21 + 2*6 = anchor + 75
    // 分隔線位於 cursorX - 10，需確保 cursorX - 10 > 75，否則第三顆愛心右側會被分隔線蓋住
    cursorX = this.livesAnchorX + 92;

    // ----- ENEMY GRID（敵人剩餘格網，5×3）-----
    const enemyAreaX = cursorX;
    const enemyDivider = this.add.rectangle(enemyAreaX - 10, midY, 1, 26, PALETTE.GOLD_DEEP).setOrigin(0.5);
    enemyDivider.setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(enemyDivider);

    this.enemyGridLabel = this.add.text(enemyAreaX, midY, '敵 0/0', {
      fontFamily: TEXT_STYLES.LABEL_SMALL.fontFamily,
      fontSize: '11px',
      color: HEX.INK_1,
      padding: { x: 0, y: 2 }
    }).setOrigin(0, 0.5).setLetterSpacing(2).setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(this.enemyGridLabel);

    // 11px 下「敵 11/15」實際渲染寬度約 90~100px，預留 110 避免與敵人格網重疊
    this.enemyGridAnchorX = enemyAreaX + 110;
    this.enemyGridAnchorY = midY;
    this.enemyGridGraphics = this.add.graphics();
    this.enemyGridGraphics.setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(this.enemyGridGraphics);
    this.renderEnemyGrid();

    // 為了讓 levelText 變更不會 NPE，保留一個 dummy（指向同一 stage chip 文字）
    this.levelText = this.stageChipText;
  }

  // Stryker restore all
  // Stryker disable all : 純繪圖（座標 / 尺寸 / 顏色 / 字型 / 動畫參數），無可由單元測試驗證的邏輯
  /**
   * 建立底部狀態條
   */
  createBottomBar(width, mainHeight, height) {
    const y = mainHeight - height;

    const bg = this.add.rectangle(0, y, width, height, PALETTE.BG_1, 1).setOrigin(0);
    bg.setDepth(DEPTHS.UI).setScrollFactor(0);
    bg.__baseAlpha = 1;
    this.uiElements.push(bg);

    const sep = this.add.rectangle(0, y, width, 2, PALETTE.GOLD_DEEP).setOrigin(0);
    sep.setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(sep);

    const midY = y + height / 2;

    // 左：鍵盤提示（中文用 Cubic 11，11px 為其 native 像素尺寸才銳利）
    const left = this.add.text(14, midY, '[TAB] HUD · [P] 暫停 · [SPC] 射擊', {
      fontFamily: TEXT_STYLES.LABEL_SMALL.fontFamily,
      fontSize: '11px',
      color: HEX.INK_1,
      padding: { x: 0, y: 2 }
    }).setOrigin(0, 0.5).setLetterSpacing(2).setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(left);

    // 中：擊殺數 / 時間
    // 左側鍵盤提示右緣約 x=393、右側 AUTO-SAVE 左緣約 x=698；
    // KILLS 兩位數時寬約 109px、TIME 寬約 131px，兩者需錯開，否則擊殺數 ≥ 10 會蓋住 TIME
    this.killsText = this.add.text(width / 2, midY, 'KILLS · 0', {
      fontFamily: TEXT_STYLES.LABEL_SMALL.fontFamily,
      fontSize: '9px',
      color: HEX.INK_2
    }).setOrigin(0, 0.5).setLetterSpacing(2).setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(this.killsText);

    this.timerText = this.add.text(width / 2 + 130, midY, 'TIME · 00:00', {
      fontFamily: TEXT_STYLES.LABEL_SMALL.fontFamily,
      fontSize: '9px',
      color: HEX.INK_2
    }).setOrigin(0, 0.5).setLetterSpacing(2).setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(this.timerText);

    // 右：自動存檔狀態
    const right = this.add.text(width - 14, midY, '● AUTO-SAVE', {
      fontFamily: TEXT_STYLES.LABEL_SMALL.fontFamily,
      fontSize: '9px',
      color: HEX.PHOSPHOR
    }).setOrigin(1, 0.5).setLetterSpacing(2).setDepth(DEPTHS.UI).setScrollFactor(0);
    this.uiElements.push(right);
  }

  // Stryker restore all
  /**
   * 渲染愛心生命列
   */
  renderLives(lives) {
    if (!this.livesGraphics) return;
    this.livesGraphics.clear();

    const max = 3;
    const scale = 3;
    const heartW = 7 * scale;
    const gap = 6;
    const count = lives || 0;
    // 超過 3 條畫不下：改成 1 顆愛心加上「×N」，否則多出的命在 HUD 上看不到
    const overflow = count > max;
    const slots = overflow ? 1 : max;
    this.livesCountText.setText(overflow ? `×${count}` : '');

    for (let i = 0; i < slots; i++) {
      const cx = this.livesAnchorX + heartW / 2 + i * (heartW + gap);
      const cy = this.livesAnchorY;
      if (i < count) {
        this.livesGraphics.fillStyle(PALETTE.DANGER, 1);
        drawPixelHeart(this.livesGraphics, cx, cy, scale, true);
      } else {
        this.livesGraphics.fillStyle(PALETTE.DANGER, 0.18);
        drawPixelHeart(this.livesGraphics, cx, cy, scale, false);
      }
    }
  }

  /**
   * 渲染敵人剩餘格網（5 欄 × 3 列 = 最多 15）
   * 大於 15 時延伸至 4 列；4 列已是 44px HUD 的極限，大於 20 時改為增加欄數
   */
  renderEnemyGrid() {
    if (!this.enemyGridGraphics) return;
    this.enemyGridGraphics.clear();

    const total = this.totalEnemyCount || 0;
    const remaining = this.gameState.enemiesRemaining || 0;
    const dead = Math.max(0, total - remaining);

    if (this.enemyGridLabel) {
      this.enemyGridLabel.setText(`敵 ${remaining}/${total}`);
    }

    const cols = Math.max(5, Math.ceil(total / 4));
    const rows = Math.max(3, Math.ceil(total / cols));
    const cellSize = 8;
    const gap = 3;

    for (let i = 0; i < total; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const cx = this.enemyGridAnchorX + col * (cellSize + gap);
      const cy = this.enemyGridAnchorY - ((rows - 1) * (cellSize + gap)) / 2 + row * (cellSize + gap);

      const isDead = i < dead;
      if (isDead) {
        // 已擊敗：暗色空格
        this.enemyGridGraphics.lineStyle(1, PALETTE.GOLD_DEEP, 0.6);
        this.enemyGridGraphics.strokeRect(cx - cellSize / 2, cy - cellSize / 2, cellSize, cellSize);
      } else {
        // 存活：亮金實心
        this.enemyGridGraphics.fillStyle(PALETTE.GOLD_3, 1);
        this.enemyGridGraphics.fillRect(cx - cellSize / 2, cy - cellSize / 2, cellSize, cellSize);
        this.enemyGridGraphics.lineStyle(1, PALETTE.GOLD, 1);
        this.enemyGridGraphics.strokeRect(cx - cellSize / 2, cy - cellSize / 2, cellSize, cellSize);
      }
    }
  }

  // ==========================================
  // UI 控制
  // ==========================================

  /**
   * 切換 UI 顯示/隱藏（HUD 條）
   */
  toggleUI() {
    this.uiVisible = !this.uiVisible;

    // 切換所有 UI 元素的可見性，帶有漸變動畫
    // 注意：rectangle 使用獨立 alpha；graphics 也支援 alpha；text 同樣
    this.uiElements.forEach((element) => {
      // 對於原本就是半透明的條形背景，需保留其 baseAlpha
      const targetAlpha = this.uiVisible ? (element.__baseAlpha != null ? element.__baseAlpha : 1) : 0;
      this.tweens.add({
        targets: element,
        alpha: targetAlpha,
        duration: 200,
        // Stryker disable next-line StringLiteral: 緩動曲線（純視覺）
        ease: 'Power2'
      });
    });

    const message = this.uiVisible ? 'HUD 已顯示' : 'HUD 已隱藏';
    this.showToggleMessage(message);
  }

  /**
   * 顯示切換訊息
   */
  showToggleMessage(message) {
    // 如果已有提示訊息，先清除
    if (this.toggleMessage) {
      this.toggleMessage.destroy();
    }

    // Stryker disable all : 純繪圖（座標 / 尺寸 / 顏色 / 字型 / 動畫參數），無可由單元測試驗證的邏輯
    // 創建提示訊息（顯示於可玩區域底部上方）
    this.toggleMessage = this.add.text(
      GAME_CONFIG.WIDTH / 2,
      GAME_CONFIG.PLAY_OFFSET_Y + GAME_CONFIG.PLAY_HEIGHT - 50,
      message,
      {
        fontFamily: 'Courier New, monospace',
        fontSize: '20px',
        fontStyle: 'bold',
        fill: '#FFCC00',
        stroke: '#000000',
        strokeThickness: 3,
        backgroundColor: '#000000',
        padding: { x: 15, y: 8 }
      }
    );
    this.toggleMessage.setOrigin(0.5);
    this.toggleMessage.setDepth(DEPTHS.UI + 1);
    this.toggleMessage.setScrollFactor(0);
    this.toggleMessage.setAlpha(0);

    // 淡入動畫
    this.tweens.add({
      targets: this.toggleMessage,
      alpha: 1,
      duration: 200,
      ease: 'Power2'
    });

    // Stryker restore all
    // 1.5 秒後淡出並銷毀（已被新訊息取代時，交給新訊息自己的計時）
    const shown = this.toggleMessage;
    this.time.delayedCall(1500, () => {
      if (this.toggleMessage !== shown) return;
      this.tweens.add({
        targets: shown,
        alpha: 0,
        duration: 300,
        // Stryker disable next-line StringLiteral: 緩動曲線（純視覺）
        ease: 'Power2',
        onComplete: () => {
          shown.destroy();
          // 淡出期間若已顯示新訊息，保留新訊息
          if (this.toggleMessage === shown) this.toggleMessage = null;
        }
      });
    });
  }

  /**
   * 顯示道具獲取提示
   * @param {string} powerUpType - 道具類型
   */
  showPowerUpMessage(powerUpType) {
    const config = POWERUP_TYPES[powerUpType];
    if (!config) return;

    // 構建道具名稱的中文對照
    const powerUpNames = {
      'HELMET': '頭盔',
      'GRENADE': '手榴彈',
      'CLOCK': '時鐘',
      'TANK': '坦克',
      'STAR': '星星',
      'SHOVEL': '鐵鍬'
    };

    const name = powerUpNames[powerUpType] || powerUpType;
    const description = config.description;

    // 構建完整訊息
    let message = `獲得道具：${name}`;

    // 特殊處理：星星升級顯示等級資訊
    if (powerUpType === 'STAR' && this.player && this.player.starLevel) {
      const starLevel = this.player.starLevel;
      const starEffects = {
        1: '移動速度提升',
        2: '可發射 2 顆子彈',
        3: '子彈可破壞鋼牆',
        4: '裝甲坦克！最大火力'
      };
      message += `\n⭐ Level ${starLevel}：${starEffects[starLevel]}`;
    } else if (config.duration > 0) {
      message += `\n${description}（${config.duration / 1000}秒）`;
    } else if (powerUpType !== 'TANK') {
      // 沒有持續時間的道具（坦克是永久加命，不標示）
      message += `\n${description}（立即生效）`;
    } else {
      message += `\n${description}`;
    }

    // 如果已有道具提示訊息，先清除
    if (this.powerUpMessage) {
      this.powerUpMessage.destroy();
    }

    // Stryker disable all : 純繪圖（座標 / 尺寸 / 顏色 / 字型 / 動畫參數），無可由單元測試驗證的邏輯
    // 創建道具提示訊息（可玩區域上方置中顯示）
    this.powerUpMessage = this.add.text(
      GAME_CONFIG.WIDTH / 2,
      GAME_CONFIG.PLAY_OFFSET_Y + 36,
      message,
      {
        fontFamily: 'Courier New, monospace',
        fontSize: '22px',
        fontStyle: 'bold',
        fill: '#00FF00',
        stroke: '#000000',
        strokeThickness: 4,
        backgroundColor: '#000000DD',
        padding: { x: 20, y: 12 },
        align: 'center'
      }
    );
    this.powerUpMessage.setOrigin(0.5);
    this.powerUpMessage.setDepth(DEPTHS.UI + 2);
    this.powerUpMessage.setScrollFactor(0);
    this.powerUpMessage.setAlpha(0);

    // 淡入動畫 + 輕微彈跳效果
    this.tweens.add({
      targets: this.powerUpMessage,
      alpha: 1,
      y: GAME_CONFIG.PLAY_OFFSET_Y + 56,
      duration: 300,
      ease: 'Back.easeOut'
    });

    // Stryker restore all
    // 2.5 秒後淡出並銷毀（已被新訊息取代時，交給新訊息自己的計時）
    const shown = this.powerUpMessage;
    this.time.delayedCall(2500, () => {
      if (this.powerUpMessage !== shown) return;
      this.tweens.add({
        targets: shown,
        alpha: 0,
        // Stryker disable next-line ArithmeticOperator: 淡出位移（純視覺）
        y: GAME_CONFIG.PLAY_OFFSET_Y + 36,
        duration: 300,
        // Stryker disable next-line StringLiteral: 緩動曲線（純視覺）
        ease: 'Power2',
        onComplete: () => {
          shown.destroy();
          // 淡出期間若已顯示新訊息，保留新訊息
          if (this.powerUpMessage === shown) this.powerUpMessage = null;
        }
      });
    });
  }

  // ==========================================
  // 輸入處理
  // ==========================================

  setupInput() {
    // 鍵盤輸入
    this.cursors = this.input.keyboard.createCursorKeys();
    this.fireKey = this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.SPACE);
    this.pauseKey = this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.P);
    this.toggleUIKey = this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.TAB);

    // 用事件記下「按過」而非在 update 輪詢 JustDown：
    // 低幀率時按下與放開可能落在同一幀，輪詢會漏掉這一發
    this.fireKey.on('down', () => {
      this.fireRequested = true;
    });

    // 暫停（場景暫停後 update 不再執行，先停掉引擎聲）
    // 恢復後按鍵狀態已重設，仍按著 P 時的自動重複會被當成新的一次按下，必須略過
    this.pauseKey.on('down', (key, event) => {
      if (event.repeat) return;
      this.audioManager.setLoop('move', false);
      this.scene.pause();
      this.scene.launch(SCENES.PAUSE);
    });

    // 切換 UI 顯示（按 Tab 鍵）
    this.toggleUIKey.on('down', () => {
      this.toggleUI();
    });
  }

  // ==========================================
  // 敵人生成管理
  // ==========================================

  startEnemySpawning() {
    this.enemyQueue = [];

    // 建立敵人佇列
    this.levelData.enemyWaves.forEach(wave => {
      for (let i = 0; i < wave.count; i++) {
        this.enemyQueue.push(wave.type);
      }
    });

    // 洗牌（Fisher-Yates；sort 搭配隨機比較函式的結果並非均勻分布）
    Phaser.Utils.Array.Shuffle(this.enemyQueue);

    // 記錄最大同時敵人數
    this.maxEnemiesOnScreen = this.levelData.specialRules?.maxEnemiesOnScreen || 3;

    // 開始生成
    this.spawnNextEnemy();
  }

  spawnNextEnemy() {
    if (this.enemyQueue.length === 0) return;

    // 檢查同時敵人數限制
    const activeEnemies = this.enemies.getChildren().filter(e => e.active).length;
    if (activeEnemies >= this.maxEnemiesOnScreen) {
      // 等待 500ms 後重試
      this.time.delayedCall(500, () => this.spawnNextEnemy());
      return;
    }

    // 挑選未被坦克佔據的出生點：直接疊生在玩家身上時，
    // 兩個不可推動的 body 深度重疊，物理引擎無法分離
    const spawnPoint = this.findFreeSpawnPoint();
    if (!spawnPoint) {
      // 所有出生點都被佔據，稍後重試（不消耗佇列）
      this.time.delayedCall(500, () => this.spawnNextEnemy());
      return;
    }

    const type = this.enemyQueue.shift();

    const enemy = new EnemyTank(this, spawnPoint.x, spawnPoint.y, type);
    const ai = new EnemyAI(this, enemy);
    enemy.setAI(ai);

    this.enemies.add(enemy);
    this.collisionSystem.addEnemy(enemy);

    // 繼續生成下一個（原版為 190 − 4 × 關卡 影格，第 1～5 關約 3.1～2.8 秒）
    if (this.enemyQueue.length > 0) {
      this.time.delayedCall(3000, () => this.spawnNextEnemy());
    }
  }

  /**
   * 從關卡出生點中挑選一個沒有坦克佔據的位置（隨機順序）
   * @returns {{x: number, y: number}|null} 世界座標，全部被佔據時回傳 null
   */
  findFreeSpawnPoint() {
    const tileSize = GAME_CONFIG.TILE_SIZE;
    const clearance = tileSize * 1.5;

    const spawns = [...this.levelData.enemySpawns];
    Phaser.Utils.Array.Shuffle(spawns);

    for (const spawn of spawns) {
      const worldX = spawn.x * tileSize + tileSize / 2;
      const worldY = spawn.y * tileSize + tileSize / 2 + GAME_CONFIG.PLAY_OFFSET_Y;

      if (this.isSpawnPointFree(worldX, worldY, clearance)) {
        return { x: worldX, y: worldY };
      }
    }

    return null;
  }

  /**
   * 檢查出生點周圍是否沒有任何坦克
   * @param {number} worldX - 世界 X 座標
   * @param {number} worldY - 世界 Y 座標
   * @param {number} clearance - 最小淨空距離
   * @returns {boolean}
   */
  isSpawnPointFree(worldX, worldY, clearance) {
    const tanks = [];

    if (this.player && this.player.active) {
      tanks.push(this.player);
    }
    this.enemies.getChildren().forEach(enemy => {
      if (enemy.active) {
        tanks.push(enemy);
      }
    });

    return tanks.every(tank =>
      Phaser.Math.Distance.Between(worldX, worldY, tank.x, tank.y) >= clearance
    );
  }

  // ==========================================
  // 遊戲物件創建（子彈、道具）
  // ==========================================

  createBullet(x, y, direction, speed, damage, owner) {
    const bullet = this.bulletPool.get();

    // 重要：先加入群組（bulletGroup 會創建 physics body）
    this.bullets.add(bullet);
    this.collisionSystem.addBullet(bullet);  // 這裡 bulletGroup.add() 會創建 body

    // 然後再發射（此時 body 已存在）
    bullet.fire(x, y, direction, speed, damage, owner);

    return bullet;
  }

  spawnPowerUp(x, y, type) {
    // 隨機選擇道具類型（如果沒指定）
    if (!type) {
      const types = ['TANK', 'STAR', 'HELMET', 'SHOVEL', 'CLOCK', 'GRENADE'];
      type = Phaser.Utils.Array.GetRandom(types);
    }

    const powerUp = new PowerUp(this, x, y, type);
    this.powerUps.add(powerUp);
    this.collisionSystem.addPowerUp(powerUp);
  }

  activateBaseProtection(duration) {
    if (!this.base || this.base.isDestroyed) return;

    // 防護中重複拾取：只重設計時器（鋼牆已存在，原牆紀錄保留第一次的）
    // 不可重建牆，否則會把第一次的鋼牆誤存成「原牆」、原磚牆紀錄遺失
    // （baseProtected 與計時器同時設定、同時清除，防護中必定有計時器）
    if (this.gameState.baseProtected) {
      this.baseProtectionTimer.remove(false);
      this.baseProtectionTimer = this.time.delayedCall(duration, () => this._endBaseProtection());
      return;
    }

    this.gameState.baseProtected = true;

    // 建立防護牆（鋼牆）
    const basePos = this.levelData.basePosition;
    const tileSize = GAME_CONFIG.TILE_SIZE;
    this.baseProtectionWalls = [];
    // Stryker disable next-line ArrayDeclaration: 多出的無效紀錄在恢復時找不到對應工廠而被略過（等價）
    this.savedBaseWalls = []; // 保存原本的牆

    // 基地周圍一圈變成鋼牆
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue; // 跳過基地本身

        // Stryker disable next-line ArithmeticOperator: dx / dy 在 -1~1 對稱走訪，正負互換得到同一組格子（等價）
        const mapX = basePos.x + dx;
        // Stryker disable next-line ArithmeticOperator: 同上
        const mapY = basePos.y + dy;
        const worldX = mapX * tileSize + tileSize / 2;
        const worldY = mapY * tileSize + tileSize / 2 + GAME_CONFIG.PLAY_OFFSET_Y;

        // 查找並移除原本的牆
        // 牆壁座標必定落在格子中心，< 1 與 <= 1 的容差判斷等價
        const existingWall = this.collisionSystem.wallGroup.getChildren().find(wall =>
          wall.active &&
          // Stryker disable next-line EqualityOperator: 見上
          Math.abs(wall.x - worldX) < 1 &&
          // Stryker disable next-line EqualityOperator: 見上
          Math.abs(wall.y - worldY) < 1
        );

        if (existingWall) {
          // 保存原牆資訊以便恢復（type: 'brick' / 'steel' / 'water'）
          this.savedBaseWalls.push({
            x: worldX,
            y: worldY,
            type: existingWall.type
          });
          existingWall.destroy(); // 移除原本的牆
        }

        // 創建鋼牆（並同步地圖資料）
        const steel = new SteelWall(this, worldX, worldY);
        this.collisionSystem.addWall(steel);
        this.setMapTileAt(worldX, worldY, TILE_TYPES.STEEL);
        this.baseProtectionWalls.push(steel);
      }
    }

    // 持續時間結束後移除鋼牆並恢復原牆
    this.baseProtectionTimer = this.time.delayedCall(duration, () => this._endBaseProtection());
  }

  /**
   * 結束基地防護：移除防護鋼牆並恢復原本的牆
   * @private
   */
  _endBaseProtection() {
    this.gameState.baseProtected = false;
    this.baseProtectionTimer = null;

    // 移除鋼牆
    if (this.baseProtectionWalls) {
      this.baseProtectionWalls.forEach(wall => {
        if (wall.active) wall.destroy();
      });
      this.baseProtectionWalls = [];
    }

    // 依原類型恢復牆壁（並同步地圖資料）
    if (this.savedBaseWalls) {
      const wallFactories = {
        brick: { create: (x, y) => new BrickWall(this, x, y), tile: TILE_TYPES.BRICK },
        steel: { create: (x, y) => new SteelWall(this, x, y), tile: TILE_TYPES.STEEL },
        water: { create: (x, y) => new Water(this, x, y), tile: TILE_TYPES.WATER }
      };

      this.savedBaseWalls.forEach(wallInfo => {
        const factory = wallFactories[wallInfo.type];
        if (factory) {
          const wall = factory.create(wallInfo.x, wallInfo.y);
          this.collisionSystem.addWall(wall);
          this.setMapTileAt(wallInfo.x, wallInfo.y, factory.tile);
        }
      });
      // Stryker disable next-line ArrayDeclaration: 多出的無效紀錄在恢復時找不到對應工廠而被略過（等價）
      this.savedBaseWalls = [];
    }
  }

  // ==========================================
  // 遊戲事件處理
  // ==========================================

  respawnPlayer() {
    if (!this.player || this.player.lives <= 0) return;

    // 重置玩家狀態
    const spawn = this.levelData.playerSpawn;
    const safeSpawn = this.findSafeSpawnPosition(spawn.x, spawn.y);
    const tileSize = GAME_CONFIG.TILE_SIZE;
    const worldX = safeSpawn.x * tileSize + tileSize / 2;
    const worldY = safeSpawn.y * tileSize + tileSize / 2 + GAME_CONFIG.PLAY_OFFSET_Y;

    // 建立新的玩家坦克
    this.player = new PlayerTank(this, worldX, worldY);
    this.player.lives = this.gameState.lives;
    this.player.score = this.gameState.score;
    this.collisionSystem.addPlayer(this.player);
  }

  onEnemyDestroyed() {
    this.gameState.enemiesRemaining--;
    this.gameState.enemiesKilled++;
    this.updateEnemies();

    // 經典模式：道具只來自第 4、11、18 輛敵人，沒有隨機掉落
    const powerUpTriggers = [4, 11, 18];
    if (powerUpTriggers.includes(this.gameState.enemiesKilled)) {
      // getRandomEmptyPosition 找不到空位時會退回地圖中央，必定有位置
      const pos = this.getRandomEmptyPosition();
      const tileSize = GAME_CONFIG.TILE_SIZE;
      const worldX = pos.x * tileSize + tileSize / 2;
      const worldY = pos.y * tileSize + tileSize / 2 + GAME_CONFIG.PLAY_OFFSET_Y;
      // 不指定類型，讓 spawnPowerUp 隨機選擇
      this.spawnPowerUp(worldX, worldY);
    }

    // 檢查關卡是否完成
    if (this.gameState.enemiesRemaining <= 0 && this.enemyQueue.length === 0) {
      this.levelComplete();
    }
  }

  getRandomEmptyPosition() {
    const map = this.levelData.map;
    const emptyPositions = [];

    // 掃描地圖找出所有安全的空位置
    for (let y = 2; y < map.length - 2; y++) {
      for (let x = 2; x < map[0].length - 2; x++) {
        if (this.isPositionSafe(x, y, map)) {
          emptyPositions.push({ x, y });
        }
      }
    }

    // 如果找到空位置，隨機選擇一個
    if (emptyPositions.length > 0) {
      return Phaser.Utils.Array.GetRandom(emptyPositions);
    }

    // 找不到空位置時，返回地圖中央
    console.warn('⚠️ 找不到空位置生成道具，使用中央位置');
    return { x: 13, y: 13 };
  }

  onPlayerDestroyed(isGameOver) {
    this.gameState.lives = this.player ? this.player.lives : 0;

    if (isGameOver) {
      this.gameOver();
    }
  }

  // ==========================================
  // UI 更新方法
  // ==========================================

  updateScore(score) {
    this.gameState.score = score;
    if (this.scoreText) {
      this.scoreText.setText(formatScore(score));
    }
    // 達到舊高分時更新顯示（避免 HI 比 SCORE 還低）
    if (this.hiScoreText && score > (this.highScore || 0)) {
      this.highScore = score;
      this.hiScoreText.setText(formatScore(score));
      this.hiScoreText.setColor(HEX.GOLD_2);
    }
  }

  updateLives(lives) {
    this.gameState.lives = lives;
    this.renderLives(lives);
  }

  updateEnemies() {
    this.renderEnemyGrid();

    // 擊殺數同步顯示於底部狀態條
    if (this.killsText) {
      this.killsText.setText(`KILLS · ${this.gameState.enemiesKilled || 0}`);
    }
  }

  updateLevel(level) {
    if (this.stageChipText) {
      this.stageChipText.setText(`STAGE ${formatStage(level)}`);
    }
  }

  // ==========================================
  // 遊戲狀態轉換
  // ==========================================

  levelComplete() {
    if (this.isEnding) return;
    this.isEnding = true;

    this.scene.start(SCENES.LEVEL_COMPLETE, {
      score: this.player ? this.player.score : this.gameState.score,
      level: this.currentLevel,
      lives: this.player ? this.player.lives : this.gameState.lives,
      starLevel: this.player ? this.player.starLevel : 0
    });
  }

  gameOver() {
    // 玩家陣亡時事件監聽與 PlayerTank 都會呼叫；重複執行時
    // 第二次的 isNewHighScore 必為 false，會覆蓋掉新紀錄
    if (this.isEnding) return;
    this.isEnding = true;

    const finalScore = this.player ? this.player.score : this.gameState.score;

    // 更新最高分
    const isNewHighScore = this.saveManager.updateHighScore(finalScore);

    this.scene.start(SCENES.GAME_OVER, {
      score: finalScore,
      level: this.currentLevel,
      isNewHighScore: isNewHighScore
    });
  }

  // ==========================================
  // 視覺效果方法
  // ==========================================

  // Stryker disable all : 純繪圖（座標 / 尺寸 / 顏色 / 字型 / 動畫參數），無可由單元測試驗證的邏輯
  createExplosion(x, y) {
    // 播放爆炸音效
    if (this.audioManager && this.audioManager.playSFX) {
      this.audioManager.playSFX('explosion', 0.85);
    }

    // 創建多層爆炸效果，更像經典坦克大戰
    const colors = [0xFF6600, 0xFF9900, 0xFFCC00, 0xFFFFFF];
    const sizes = [24, 20, 16, 12];

    colors.forEach((color, index) => {
      const explosion = this.add.circle(x, y, sizes[index], color);
      explosion.setDepth(DEPTHS.EFFECT);
      explosion.setAlpha(0.9);

      this.tweens.add({
        targets: explosion,
        scale: 2.5 - index * 0.3,
        alpha: 0,
        duration: 400 - index * 50,
        delay: index * 50,
        ease: 'Power2',
        onComplete: () => explosion.destroy()
      });
    });

    // 添加爆炸粒子
    for (let i = 0; i < 8; i++) {
      const angle = (Math.PI * 2 / 8) * i;
      const distance = 30;
      const particleX = x + Math.cos(angle) * 5;
      const particleY = y + Math.sin(angle) * 5;

      const particle = this.add.rectangle(particleX, particleY, 4, 4, 0xFFAA00);
      particle.setDepth(DEPTHS.EFFECT);

      this.tweens.add({
        targets: particle,
        x: x + Math.cos(angle) * distance,
        y: y + Math.sin(angle) * distance,
        alpha: 0,
        duration: 300,
        ease: 'Power2',
        onComplete: () => particle.destroy()
      });
    }
  }

  createHitEffect(x, y) {
    // 播放擊中音效
    if (this.audioManager && this.audioManager.playSFX) {
      this.audioManager.playSFX('hit', 0.6);
    }

    // 改進擊中特效：閃光 + 小爆裂
    const colors = [0xFFFFFF, 0xFFFF00, 0xFFAA00];

    colors.forEach((color, index) => {
      const hit = this.add.circle(x, y, 8 - index * 2, color);
      hit.setDepth(DEPTHS.EFFECT);

      this.tweens.add({
        targets: hit,
        scale: 2,
        alpha: 0,
        duration: 150 - index * 30,
        delay: index * 20,
        ease: 'Power2',
        onComplete: () => hit.destroy()
      });
    });

    // 添加擊中火花
    for (let i = 0; i < 4; i++) {
      const angle = (Math.PI * 2 / 4) * i + Math.PI / 4;
      const spark = this.add.rectangle(x, y, 2, 6, 0xFFFF00);
      spark.setDepth(DEPTHS.EFFECT);
      spark.setRotation(angle);

      this.tweens.add({
        targets: spark,
        x: x + Math.cos(angle) * 15,
        y: y + Math.sin(angle) * 15,
        alpha: 0,
        duration: 200,
        ease: 'Power2',
        onComplete: () => spark.destroy()
      });
    }
  }

  createSpark(x, y) {
    const spark = this.add.circle(x, y, 5, 0xFFFFFF);
    spark.setDepth(DEPTHS.EFFECT);

    this.tweens.add({
      targets: spark,
      alpha: 0,
      duration: 150,
      onComplete: () => spark.destroy()
    });
  }

  createCollectEffect(x, y) {
    const effect = this.add.circle(x, y, 16, 0x00FF00);
    effect.setDepth(DEPTHS.EFFECT);

    this.tweens.add({
      targets: effect,
      scale: 2,
      alpha: 0,
      duration: 400,
      onComplete: () => effect.destroy()
    });
  }

  // Stryker restore all
  // ==========================================
  // 道具效果方法
  // ==========================================

  destroyAllEnemies() {
    this.enemies.getChildren().forEach(enemy => {
      if (enemy.active && !enemy.isDestroyed) {
        // 使用 takeDamage 而不是直接 destroy，確保觸發正確的事件流程
        // 這樣會觸發 ENEMY_DESTROYED 事件，更新計數器
        enemy.takeDamage(9999);
      }
    });
  }

  freezeAllEnemies(duration) {
    this.enemies.getChildren().forEach(enemy => {
      if (enemy.active) {
        enemy.setFrozen(duration);
      }
    });
  }

  // ==========================================
  // 遊戲循環與更新
  // ==========================================

  update(time, delta) {
    // 更新 AI 黑板
    if (this.aiBlackboard) {
      this.aiBlackboard.update();
    }

    // 暫停時場景不會 update，因此遊玩時間不含暫停
    this.playTime += delta;

    // 更新底部時間顯示（每 ~250ms 更新一次以節省繪製）
    if (this.timerText) {
      if (!this._lastTimerTick || time - this._lastTimerTick > 250) {
        const totalSec = Math.floor(this.playTime / 1000);
        const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
        const s = String(totalSec % 60).padStart(2, '0');
        this.timerText.setText(`TIME · ${m}:${s}`);
        this._lastTimerTick = time;
      }
    }

    // 更新玩家
    let playerMoving = false;
    if (this.player && this.player.active) {
      playerMoving = this.handlePlayerInput();
      this.player.update(time, delta);
    }
    // 按住方向鍵時持續播放引擎聲；放開或陣亡時停止
    this.audioManager.setLoop('move', playerMoving);

    // 更新敵人
    this.enemies.getChildren().forEach(enemy => {
      if (enemy.active) {
        enemy.update(time, delta);
      }
    });

    // 更新地形效果
    this.updateTerrainEffects();

    // 清理無效子彈
    // getChildren() 回傳內部陣列，迭代中 remove 會跳過元素，先複製
    const bullets = [...this.bullets.getChildren()];
    bullets.forEach(bullet => {
      if (!bullet.active) {
        this.bulletPool.release(bullet);
        this.bullets.remove(bullet, false, false);
      }
    });
  }

  handlePlayerInput() {
    const inputDirection = this.resolveInputDirection();

    if (inputDirection) {
      this.applyPlayerGridLock(inputDirection);
    } else {
      this.player.stop();
    }

    if (this.fireRequested) {
      this.fireRequested = false;
      if (this.player.shoot()) {
        this.recordStat('bulletsShot');
      }
    }

    return inputDirection !== null;
  }

  /**
   * 解析方向鍵輸入：多鍵同時按住時，最後按下的鍵優先
   *
   * 舊版採固定優先序（上 > 下 > 左 > 右），「按著上再壓右」要等放開上鍵才會轉，
   * 反向操作卻會立刻轉，手感不對稱而卡頓。改以 Key.timeDown 判定最後按下者；
   * timeDown 相同（或不存在）時維持上下左右的順序，行為可預期。
   *
   * @returns {string|null} 方向，沒有按鍵時為 null
   */
  resolveInputDirection() {
    let latest = null;

    for (const direction of PLAYER_INPUT_ORDER) {
      const key = this.cursors[direction];
      if (key.isDown && (!latest || key.timeDown > latest.timeDown)) {
        latest = { direction, timeDown: key.timeDown };
      }
    }

    return latest ? latest.direction : null;
  }

  /**
   * 玩家 grid-lock 移動：垂直軸鎖在車道中心，轉彎需對齊路口（turn buffering）
   *
   * 取代舊的「速度 + 轉角吸附」混合模型：直行時零修正（消除側拉違和），
   * 轉彎時走到路口才轉並把殘留偏移精準收斂到車道中心，手感乾淨可預測。
   * 前進的撞牆交給物理碰撞處理；敵人仍走 applyCornerSlide，不受此影響。
   *
   * @param {string} inputDirection - 玩家輸入方向
   */
  applyPlayerGridLock(inputDirection) {
    const player = this.player;
    const currentDir = player.direction;

    // 目前行進軸座標距最近車道中心的偏移（轉角緩衝判定用）
    const movingVertically = GridMovement.axisOf(currentDir) === 'vertical';
    const travelOffset = movingVertically
      ? player.y - GridMovement.snapYToGrid(player.y)
      : player.x - GridMovement.snapXToGrid(player.x);

    // 是否正沿目前方向前進（怠速或撞牆 → 速度趨近 0 → 允許立即轉向，避免卡死）
    const velocity = player.body.velocity;
    const advancing = movingVertically
      ? Math.abs(velocity.y) > 1
      : Math.abs(velocity.x) > 1;

    const moveDirection = GridMovement.resolveGridDirection(
      currentDir,
      inputDirection,
      travelOffset,
      advancing,
      TANK_CONFIG.GRID_TURN_TOLERANCE
    );

    player.move(moveDirection);

    // 垂直軸鎖定車道中心
    const lock = GridMovement.lockToLane(player, moveDirection, TANK_CONFIG.GRID_LANE_GLIDE);
    // Stryker disable next-line ConditionalExpression: 有輸入方向時 lock 恆有值（防禦性判斷，等價）
    if (lock) {
      player[lock.axis] += lock.amount;
    }
  }

  /**
   * 轉角滑動輔助：移動時將坦克往通道中心線微調
   * 26px 車身過 32px 縫隙需要 ±3px 對準精度，沒有輔助時極易卡在牆角
   * @param {Tank} tank - 坦克
   * @param {string} direction - 移動方向
   */
  applyCornerSlide(tank, direction) {
    const map = this.levelData && this.levelData.map;
    const slide = GridMovement.calculateCornerSlide(tank, direction, map);

    if (slide) {
      if (slide.axis === 'x') {
        tank.x += slide.amount;
      } else {
        tank.y += slide.amount;
      }
    }
  }

  /**
   * 更新地形效果
   * 處理冰地滑行和森林遮蔽效果
   */
  updateTerrainEffects() {
    // 收集所有坦克
    const tanks = [];
    if (this.player && this.player.active) {
      tanks.push(this.player);
    }
    this.enemies.getChildren().forEach(enemy => {
      if (enemy.active) {
        tanks.push(enemy);
      }
    });

    // 進出判定必須先聚合「所有」地形 tile 的重疊結果再執行一次：
    // 逐 tile 判定時，站在 A 冰塊上但迭代到不重疊的 B 冰塊會被誤判離開，
    // 同一幀內 enter/exit 互踩，最終狀態取決於 tile 迭代順序
    const iceTiles = this.iceTerrains.getChildren();
    const forestTiles = this.forestTerrains.getChildren();

    tanks.forEach(tank => {
      // 冰地滑行效果
      const touchingIce = iceTiles.find(ice => ice.isOverlapping(tank));
      if (touchingIce && !tank.onIce) {
        touchingIce.onTankEnter(tank);
      } else if (!touchingIce && tank.onIce && iceTiles.length > 0) {
        iceTiles[0].onTankExit(tank);
      }

      // 森林遮蔽效果
      const touchingForest = forestTiles.find(forest => forest.isOverlapping(tank));
      if (touchingForest && !tank.inForest) {
        touchingForest.onTankEnter(tank);
      } else if (!touchingForest && tank.inForest && forestTiles.length > 0) {
        forestTiles[0].onTankExit(tank);
      }
    });
  }

  // ==========================================
  // 場景清理
  // ==========================================

  /**
   * 累加本關統計（射擊數、拾取道具數）
   * @param {string} key - stageStats 的欄位
   */
  recordStat(key) {
    this.stageStats[key]++;
  }

  /**
   * 把本關統計寫入存檔
   * 過關、遊戲結束、從暫停選單重新開始或回主選單都會經過 shutdown，每關只寫一次
   */
  saveStageStatistics() {
    this.saveManager.updateStatistics({
      enemiesDestroyed: this.gameState.enemiesKilled,
      bulletsShot: this.stageStats.bulletsShot,
      powerUpsCollected: this.stageStats.powerUpsCollected,
      playTime: Math.round(this.playTime / 1000)
    });
  }

  shutdown() {
    if (this.saveManager) {
      this.saveStageStatistics();
    }

    // 清理事件監聽
    this.events.off(EVENTS.PLAYER_DESTROYED);
    this.events.off(EVENTS.ENEMY_DESTROYED);
    this.events.off(EVENTS.SCORE_CHANGED);
    this.events.off(EVENTS.LIVES_CHANGED);

    // 清理物件池
    if (this.bulletPool) {
      this.bulletPool.clear();
    }

    // 清理 AI 黑板
    if (this.aiBlackboard) {
      this.aiBlackboard.clear();
    }

    // 停止循環音效（引擎聲）
    if (this.audioManager) {
      this.audioManager.destroy();
    }
  }
}
