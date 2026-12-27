/**
 * All tunable numbers live here. Game logic and rendering read from this
 * object; nothing else should hard-code gameplay values.
 *
 * World units: 1 unit = 1 meter. Terrain uses 2 m horizontal voxel columns
 * across a 1000x1000 m theatre (500x500 grid = 250,000 columns, 8x8 = 64 chunks):
 *   - West (Mountains): tall snow-capped ridges & passes blocking radar LOS
 *   - Center (Jungle): dense tree canopy hiding low threats + open clearings
 *   - East (Beach & Sea): open sight lines over ocean + wave clutter delay
 * North (where threats arrive) is low z; the city sits in the south at high z.
 */
export const CONFIG = {
  terrain: {
    /** World width & depth in meters. */
    width: 1000,
    depth: 1000,
    /** Horizontal size of each terrain block in meters (500x500 grid). */
    cellSize: 2,
    /** Chunk size in grid cells (64x64 cells = 128x128 m; 8x8 = 64 chunks). */
    chunkCells: 64,
    seed: 1337,
    baseHeight: 8,
    baseNoise: 8,
    baseNoiseScale: 0.0092,
    minHeight: 2,
    maxHeight: 136,
    /** Sea surface height in meters (river bed carves down to 2 m, river surface sits at ~4.1 m). */
    seaLevel: 4,
    riverBedHeight: 2,
    riverWaterY: 4.1,
    /** Biome boundaries along world X (meters). */
    mountainMaxX: 410,
    jungleMaxX: 685,
    /** Tree canopy height (meters) added to radar LOS occlusion in jungle cells. */
    jungleCanopyHeight: 24,
    /** Sea-skimming altitude (meters) below which ocean wave clutter delays radar lock. */
    seaClutterMaxAlt: 40,
    /** Seconds of continuous radar LOS needed over sea to cut through wave clutter. */
    seaClutterDelaySec: 2.2,
    /** Seeded ridged-noise mountain range parameters (varied heights, widths, shapes & passes). */
    ridge: {
      centerZ: 255,
      wobbleAmp: 46,
      wobbleFreq: 0.0082,
      width: 58,
      minPeak: 72,
      maxPeak: 126,
      peakNoiseScale: 0.0075,
      ridgedScale: 0.0115,
      warpScale: 0.0055,
      warpAmp: 54,
      jagged: 0.36,
      jaggedNoiseScale: 0.028,
      /** Secondary foothills/massifs spawned deterministically from the map seed. */
      massifCount: 5,
      massifMinHeight: 34,
      massifMaxHeight: 74,
    },
    /** Pass count & sizing carved cleanly through the seeded northern/western mountain range. */
    passes: [
      { x: 140, halfWidth: 16, flatWidth: 22 },
      { x: 306, halfWidth: 16, flatWidth: 22 },
    ],
    /** River channel carved from the western/central mountains down to the eastern sea. */
    river: {
      headwaterWidth: 16,
      valleyWidth: 28,
      mouthWidth: 42,
      bankWidth: 24,
      samples: 84,
      scrollSpeed: 0.55,
    },
    /** Reserved flat pads for city, airport (runway+hangars), and power plant (kept flat on every seed). */
    flatPads: {
      airport: {
        x: 315,
        z: 865,
        halfW: 86,
        halfD: 44,
        blend: 24,
        groundHeight: 8,
      },
      powerPlant: {
        x: 660,
        z: 865,
        halfW: 44,
        halfD: 38,
        blend: 22,
        groundHeight: 8,
      },
    },
    /** Valley & coastal outlook knolls (baseline reference; actual massifs are seeded per map). */
    hills: [
      { x: 506, z: 416, height: 32, radius: 26 },
      { x: 676, z: 542, height: 24, radius: 24 },
      { x: 706, z: 742, height: 20, radius: 22 },
    ],
    /** Open clearings carved inside the jungle canopy for radar & launcher placement. */
    jungleClearings: [
      { x: 472, z: 292, radius: 48 },
      { x: 588, z: 372, radius: 52 },
      { x: 562, z: 530, radius: 56 },
      { x: 442, z: 485, radius: 48 },
      { x: 520, z: 720, radius: 64 },
    ],
    /** Mountain wall along the far-west edge only (east opens to the sea). */
    sideWallWidth: 64,
    sideWallHeight: 86,
    sideWallNoiseScale: 0.022,
    /** Flattened plateau the city is built on. */
    cityFlatRadius: 72,
    cityGroundHeight: 8,
  },

  city: {
    x: 500,
    z: 875,
    /** Radius of the city's hit volume (meters). */
    hitRadius: 34,
    /** Scale applied to the instanced voxel city model. */
    modelScale: 5.8,
    /** City survives 3 hits; the 4th hit loses. */
    maxHealth: 4,
  },

  /** Hard playable airspace envelope so missiles & interceptors never fly off-screen. */
  airspace: {
    /** Hard maximum altitude (meters) enforced on all missiles and interceptors. */
    maxAltitude: 155,
  },

  /** Logistics depot near the city where resupply trucks spawn. */
  depot: {
    x: 500,
    z: 812,
    snapRadius: 44,
    modelScale: 3.4,
  },

  /** Road & bridge network rules, costs, and resupply truck tuning (20-40 s typical trips). */
  roads: {
    /** Maximum allowed terrain slope (rise / run, ~23 deg) for ground roads. */
    maxSlope: 0.42,
    /** Road cost in dollars per meter of ground road. */
    roadCostPerMeter: 0.25,
    /** Bridge cost in dollars per meter over river + flat bridge engineering surcharge. */
    bridgeCostPerMeter: 1.5,
    bridgeBaseCost: 90,
    /** Minimum segment length when clicking points (meters). */
    minSegmentLength: 14,
    /** Snap radius to existing road nodes or depot (meters). */
    nodeSnapRadius: 28,
    /** Distance within which a road node services a launcher (meters). */
    launcherConnectRadius: 46,
    /** Hit radius for enemy missiles targeting intact bridges (meters). */
    bridgeHitRadius: 20,
    /** Width of rendered road & bridge decks (meters). */
    roadWidth: 8,
    bridgeWidth: 10,
  },

  resupply: {
    /** Truck driving speed (m/s): +35% faster (21.6 m/s, ~18-32 s typical trips). */
    truckSpeed: 21.6,
    /** Base time spent reloading a launcher once the truck arrives (seconds). */
    reloadTimeSec: 6.0,
    /** Delay before dispatching a replacement truck if one is destroyed (seconds). */
    truckRespawnDelaySec: 4.0,
    /** Radius within which explosions/impacts destroy a resupply truck (meters). */
    truckHitRadius: 16,
  },

  /** 7D Airport (runway, terminal, tower, hangars, civilian airliners & Rafale patrols). */
  airport: {
    x: 315,
    z: 865,
    groundY: 8,
    runwayZ: 880,
    runwayStartX: 242,
    runwayEndX: 388,
    runwayWidth: 18,
    runwayHitRadius: 24,
    buildings: [
      { id: 'terminal', name: 'Airport Terminal', x: 315, z: 840, hitRadius: 18 },
      { id: 'tower', name: 'Control Tower', x: 364, z: 840, hitRadius: 13 },
      { id: 'hangars', name: 'Aircraft Hangars', x: 266, z: 840, hitRadius: 18 },
    ],
    civilianSpeed: 54,
    civilianCruiseAlt: 66,
    rafaleSpeed: 82,
    rafaleCruiseAlt: 82,
    planeHitRadius: 9.0,
  },

  /** 7D Power Plant (damage slows radar refresh & launcher reload). */
  powerPlant: {
    x: 660,
    z: 865,
    groundY: 8,
    hitRadius: 26,
    maxHealth: 2,
    /** Radar scan interval multiplier when damaged (1 hit) or offline (0 HP). */
    damagedRadarRefreshMult: 2.2,
    offlineRadarRefreshMult: 3.4,
    /** Launcher reload speed multiplier when damaged or offline. */
    damagedReloadSpeedMult: 0.5,
    offlineReloadSpeedMult: 0.3,
  },

  /** 7D Score table (intercepts add, infrastructure & civilian losses deduct). */
  scoring: {
    interceptReal: 150,
    decoyWasted: -50,
    cityHit: -400,
    planeLost: -300,
    powerPlantHit: -250,
    runwayHit: -200,
    airportBuildingHit: -150,
    bridgeDestroyed: -100,
    truckDestroyed: -75,
  },

  camera: {
    fovDeg: 50,
    /** Initial point the camera orbits around (raised y for fuller vertical airspace framing). */
    target: { x: 500, y: 26, z: 540 },
    initialYawDeg: 0,
    initialPitchDeg: 52,
    minPitchDeg: 22,
    maxPitchDeg: 85,
    initialDistance: 780,
    minDistance: 70,
    maxDistance: 1480,
    near: 1.5,
    far: 4500,
    dragRotateSpeed: 0.006,
    clickDragThreshold: 3,
    wheelZoomSpeed: 0.0015,
    pinchZoomSpeed: 0.012,
    wheelRotateSpeed: 0.004,
    keyRotateSpeedDeg: 90,
    keyTiltSpeedDeg: 45,
    keyPanSpeed: 0.85,
    damping: 18,
    panMargin: 60,
  },

  /** Distance-based LOD thresholds (meters from camera to chunk/orbit target). */
  lod: {
    /** Chunk switches LOD0 (2m) -> LOD1 (4m) beyond this distance from camera. */
    chunkLod1Dist: 460,
    /** Chunk switches LOD1 (4m) -> LOD2 (8m) beyond this distance from camera. */
    chunkLod2Dist: 820,
    /** Hysteresis band (meters) to avoid rapid LOD popping while panning. */
    chunkHysteresis: 40,
    /** Hide small props (boulders & tree trunks) when zoomed past this camera distance. */
    hideSmallPropsDist: 560,
    /** Hide ground blob shadows when zoomed past this camera distance. */
    hideBlobShadowsDist: 520,
    /** Swap detailed 3D placed units to crisp tactical icons beyond this camera distance. */
    unitIconDist: 520,
  },

  render: {
    skyColor: 0x8fb4d9,
    fogNear: 1550,
    fogFar: 3600,
    shadowMapSize: 2048,
    sunDirection: { x: -0.5, y: 1.0, z: 0.35 },
    maxPixelRatio: 1,
    presets: {
      high: {
        resolutionScale: 1.0,
        antialias: true,
        shadows: true,
      },
      low: {
        resolutionScale: 0.75,
        antialias: false,
        shadows: false,
      },
    },
  },

  sim: {
    fixedDt: 1 / 60,
    maxFrameDt: 0.1,
    slowMoScale: 0.25,
  },

  missiles: {
    count: 14,
    /** Base cruise speed in meters per second. */
    speed: 64,
    /** Standard low cruise altitude (clears jungle canopy while hidden by mountain ridges). */
    flightAltitude: 36,
    hitRadius: 3.2,
    spawnSeed: 2026,
    firstSpawnDelay: 1.0,
    spawnIntervalMin: 1.6,
    spawnIntervalMax: 2.7,
    diveStartDistance: 95,
    targetY: 20,
    modelScale: 4.5,
    trailPoints: 30,
    clickPickRadiusPx: 54,
  },

  economy: {
    /** Budget for building a multi-biome layered defence network across 1000x1000 m. */
    startingBudget: 3200,
    minUnitSpacing: 24,
    cityNoBuildPadding: 14,
  },

  /** Data-driven radar variants (rescaled for 1000x1000 m theatre). */
  radars: {
    search: {
      name: 'Long-Range Search',
      shortName: 'Search',
      description: 'Wide 360° regional sweep; slower position updates.',
      modelId: 'radar-search',
      cost: 220,
      range: 285,
      dishHeight: 16,
      fovDeg: 360,
      scanIntervalSec: 0.42,
      decoyRevealMult: 1.0,
      spinSpeed: 1.1,
      modelScale: 3.4,
      colorHex: 0x38bdf8,
    },
    'fire-control': {
      name: 'Fire Control',
      shortName: 'Fire Ctrl',
      description: 'Narrow 105° beam (press X to aim); pinpoint tracking & 2.2× faster decoy/dodge ID.',
      modelId: 'radar-fire-control',
      cost: 200,
      range: 275,
      dishHeight: 20,
      fovDeg: 105,
      scanIntervalSec: 0.05,
      decoyRevealMult: 2.2,
      spinSpeed: 0.0,
      modelScale: 3.4,
      colorHex: 0x60a5fa,
    },
    mobile: {
      name: 'Mobile Radar',
      shortName: 'Mobile',
      description: 'Compact, affordable 360° gap-filler radar; fits easily into jungle clearings.',
      modelId: 'radar-mobile',
      cost: 120,
      range: 190,
      dishHeight: 12,
      fovDeg: 360,
      scanIntervalSec: 0.22,
      decoyRevealMult: 1.25,
      spinSpeed: 2.6,
      modelScale: 3.1,
      colorHex: 0x22d3ee,
    },
  },

  /** Data-driven threat variants (rescaled for 1000x1000 m clearance & pacing). */
  threats: {
    ballistic: {
      name: 'Ballistic',
      modelId: 'threat-ballistic',
      speed: 84,
      baseAlt: 42,
      arcPeak: 78,
      verticalAmp: 1.6,
      verticalCycles: 1.0,
      lateralAmp: 3.5,
      lateralCycles: 1.0,
      hitRadius: 3.5,
      damage: 1,
      isDecoy: false,
      revealTrackTime: 0,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 4.9,
      trailHeadHex: 0xff6b35,
    },
    cruise: {
      name: 'Cruise',
      modelId: 'threat-cruise',
      speed: 64,
      baseAlt: 32,
      arcPeak: 0,
      verticalAmp: 3.2,
      verticalCycles: 3.5,
      lateralAmp: 7.5,
      lateralCycles: 3.0,
      hitRadius: 3.2,
      damage: 1,
      isDecoy: false,
      revealTrackTime: 0,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 4.5,
      trailHeadHex: 0xffb703,
    },
    hypersonic: {
      name: 'Hypersonic Glider',
      modelId: 'threat-hypersonic',
      speed: 78,
      baseAlt: 40,
      arcPeak: 12,
      verticalAmp: 9.0,
      verticalCycles: 3.4,
      lateralAmp: 11.0,
      lateralCycles: 3.0,
      hitRadius: 3.2,
      damage: 1,
      isDecoy: false,
      revealTrackTime: 0,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 4.6,
      trailHeadHex: 0xf43f5e,
    },
    evasive: {
      name: 'Evasive Striker',
      modelId: 'threat-evasive',
      speed: 70,
      baseAlt: 36,
      arcPeak: 5,
      verticalAmp: 4.2,
      verticalCycles: 2.6,
      lateralAmp: 6.0,
      lateralCycles: 2.2,
      hitRadius: 3.2,
      damage: 1,
      isDecoy: false,
      revealTrackTime: 0,
      maxDodges: 2,
      dodgeTriggerDist: 66,
      dodgeCooldownSec: 1.75,
      dodgeSpeedLoss: 0.22,
      dodgeImpulse: 34,
      dodgeDurationSec: 0.36,
      dodgeRevealTrackTime: 1.6,
      modelScale: 4.6,
      trailHeadHex: 0xf97316,
    },
    decoy: {
      name: 'Decoy',
      modelId: 'threat-decoy',
      speed: 66,
      baseAlt: 34,
      arcPeak: 4,
      verticalAmp: 4.5,
      verticalCycles: 3.0,
      lateralAmp: 7.0,
      lateralCycles: 2.5,
      hitRadius: 3.0,
      damage: 0,
      isDecoy: true,
      revealTrackTime: 2.2,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 4.4,
      trailHeadHex: 0xf59e0b,
    },
  },

  /** Data-driven interceptor / launcher variants (rescaled for 1000x1000 m). */
  interceptorVariants: {
    short: {
      name: 'Short-Range (Iron Dome)',
      shortName: 'Short',
      description: 'Cheap & agile point defence; great around the city, clearings & sea approaches.',
      hotkey: '1',
      modelId: 'ic-short',
      launcherModelId: 'launcher-short',
      cost: 130,
      ammoPerLauncher: 5,
      range: 195,
      maxAltitude: 80,
      speed: 128,
      turnRateRad: 6.4,
      fuelSec: 6.0,
      hitRadius: 2.8,
      maxFlightTime: 6.0,
      modelScale: 4.8,
      launcherScale: 3.4,
      colorHex: 0x4ade80,
      trailHeadHex: 0x4ade80,
    },
    long: {
      name: 'Long-Range (S-400 / Patriot)',
      shortName: 'Long',
      description: 'Regional S-400/Patriot battery with 285 m reach and 112 m mid-altitude ceiling.',
      hotkey: '2',
      modelId: 'ic-long',
      launcherModelId: 'launcher-long',
      cost: 220,
      ammoPerLauncher: 4,
      range: 285,
      maxAltitude: 112,
      speed: 158,
      turnRateRad: 5.0,
      fuelSec: 8.2,
      hitRadius: 3.1,
      maxFlightTime: 8.2,
      modelScale: 5.2,
      launcherScale: 3.6,
      colorHex: 0x38bdf8,
      trailHeadHex: 0x38bdf8,
    },
    high: {
      name: 'High-Altitude (S-400)',
      shortName: 'High-Alt',
      description: 'Heavy 8x8 S-400 TEL battery with 160 m ceiling built to intercept high ballistic arcs.',
      hotkey: '3',
      modelId: 'ic-high',
      launcherModelId: 'launcher-high',
      cost: 270,
      ammoPerLauncher: 3,
      range: 360,
      maxAltitude: 160,
      speed: 198,
      turnRateRad: 4.2,
      fuelSec: 9.8,
      hitRadius: 3.1,
      maxFlightTime: 9.8,
      modelScale: 5.6,
      launcherScale: 1.45,
      colorHex: 0xc084fc,
      trailHeadHex: 0xc084fc,
    },
  },

  /** Legacy defaults pointing to standard variants for helper compatibility. */
  radar: {
    cost: 220,
    range: 285,
    dishHeight: 16,
    modelScale: 3.4,
    spinSpeed: 1.4,
  },

  launcher: {
    cost: 220,
    range: 285,
    ammoPerLauncher: 4,
    modelScale: 3.6,
  },

  interceptors: {
    speed: 158,
    turnRateRad: 5.0,
    hitRadius: 3.1,
    maxFlightTime: 8.2,
    lastKnownArriveRadius: 10.0,
    modelScale: 5.2,
    trailPoints: 26,
    autoFireCooldown: 0.42,
  },

  explosions: {
    duration: 0.9,
    particleCount: 16,
    interceptShake: 1.6,
    cityHitShake: 4.2,
  },
} as const;

export type GameConfig = typeof CONFIG;
