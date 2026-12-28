/**
 * All tunable numbers live here. Game logic and rendering read from this
 * object; nothing else should hard-code gameplay values.
 *
 * World units: 1 unit = 1 meter. Experimental 4000x4000 m theatre using 4 m
 * horizontal voxel columns (1000x1000 grid = 1,000,000 columns, 8x8 = 64 chunks):
 *   - West (Mountains): tall snow-capped ridges & passes blocking radar LOS
 *   - Center (Jungle): dense tree canopy hiding low threats + open clearings
 *   - East (Beach & Sea): open sight lines over ocean + wave clutter delay
 * North (where threats arrive) is low z; the city sits in the south at high z.
 */
export const CONFIG = {
  terrain: {
    /** World width & depth in meters. */
    width: 4000,
    depth: 4000,
    /** Horizontal size of each terrain block in meters (1000x1000 grid). */
    cellSize: 4,
    /** Chunk size in grid cells (128x128 cells = 512x512 m; 8x8 = 64 chunks). */
    chunkCells: 128,
    seed: 1337,
    baseHeight: 12,
    baseNoise: 16,
    baseNoiseScale: 0.0023,
    minHeight: 4,
    maxHeight: 236,
    /** Sea surface height in meters (river bed carves down to 4 m, river surface sits at ~8.6 m). */
    seaLevel: 8,
    riverBedHeight: 4,
    riverWaterY: 8.6,
    /** Biome boundaries along world X (meters). */
    mountainMaxX: 1640,
    jungleMaxX: 2740,
    /** Tree canopy height (meters) added to radar LOS occlusion in jungle cells. */
    jungleCanopyHeight: 36,
    /** Sea-skimming altitude (meters) below which ocean wave clutter delays radar lock. */
    seaClutterMaxAlt: 96,
    /** Seconds of continuous radar LOS needed over sea to cut through wave clutter. */
    seaClutterDelaySec: 2.2,
    /** Seeded ridged-noise mountain range parameters (varied heights, widths, shapes & passes). */
    ridge: {
      centerZ: 1020,
      wobbleAmp: 184,
      wobbleFreq: 0.00205,
      width: 232,
      minPeak: 112,
      maxPeak: 212,
      peakNoiseScale: 0.00188,
      ridgedScale: 0.00288,
      warpScale: 0.00138,
      warpAmp: 216,
      jagged: 0.36,
      jaggedNoiseScale: 0.007,
      /** Secondary foothills/massifs spawned deterministically from the map seed. */
      massifCount: 5,
      massifMinHeight: 56,
      massifMaxHeight: 132,
    },
    /** Pass count & sizing carved cleanly through the seeded northern/western mountain range. */
    passes: [
      { x: 560, halfWidth: 64, flatWidth: 88 },
      { x: 1224, halfWidth: 64, flatWidth: 88 },
    ],
    /** River channel carved from the western/central mountains down to the eastern sea. */
    river: {
      headwaterWidth: 48,
      valleyWidth: 80,
      mouthWidth: 124,
      bankWidth: 68,
      samples: 120,
      scrollSpeed: 0.55,
    },
    /** Reserved flat pads for city, airport (runway+hangars), and power plant (kept flat on every seed). */
    flatPads: {
      airport: {
        x: 1260,
        z: 3460,
        halfW: 260,
        halfD: 130,
        blend: 84,
        groundHeight: 12,
      },
      powerPlant: {
        x: 2640,
        z: 3460,
        halfW: 130,
        halfD: 110,
        blend: 72,
        groundHeight: 12,
      },
    },
    /** Valley & coastal outlook knolls (baseline reference; actual massifs are seeded per map). */
    hills: [
      { x: 2024, z: 1664, height: 54, radius: 104 },
      { x: 2704, z: 2168, height: 42, radius: 96 },
      { x: 2824, z: 2968, height: 36, radius: 88 },
    ],
    /** Open clearings carved inside the jungle canopy for radar & launcher placement. */
    jungleClearings: [
      { x: 1888, z: 1168, radius: 192 },
      { x: 2352, z: 1488, radius: 208 },
      { x: 2248, z: 2120, radius: 224 },
      { x: 1768, z: 1940, radius: 192 },
      { x: 2080, z: 2880, radius: 256 },
    ],
    /** Mountain wall along the far-west edge only (east opens to the sea). */
    sideWallWidth: 256,
    sideWallHeight: 148,
    sideWallNoiseScale: 0.0055,
    /** Flattened plateau the 2x bigger city is built on (cleanly separated from airport, power plant & river). */
    cityFlatRadius: 310,
    cityGroundHeight: 12,
  },

  city: {
    x: 2000,
    z: 3500,
    /** 2x footprint dimensions (meters) with Downtown, Residential & Industrial districts. */
    footprintW: 340,
    footprintD: 260,
    /** Overall city approach hit radius (meters). */
    hitRadius: 110,
    /** Scale applied to legacy helpers. */
    modelScale: 15.0,
    /** Total city health = sum of all 3 district HPs (2 + 1 + 1 = 4). */
    maxHealth: 4,
    districts: [
      { id: 'downtown', name: 'Downtown', shortName: 'DT', x: 2000, z: 3485, hitRadius: 72, maxHp: 2 },
      { id: 'residential', name: 'Residential', shortName: 'RES', x: 1892, z: 3530, hitRadius: 68, maxHp: 1 },
      { id: 'industrial', name: 'Industrial', shortName: 'IND', x: 2108, z: 3510, hitRadius: 68, maxHp: 1 },
    ] as const,
  },

  /** Hard playable airspace envelope so missiles & interceptors never fly off-screen. */
  airspace: {
    /** Hard maximum altitude (meters) enforced on all missiles and interceptors. */
    maxAltitude: 340,
  },

  /** Logistics depot near the north edge of the 2x city where resupply trucks spawn. */
  depot: {
    x: 2000,
    z: 3236,
    snapRadius: 120,
    modelScale: 8.5,
  },

  /** Road & bridge network rules, costs, and resupply truck tuning (20-40 s typical trips). */
  roads: {
    /** Maximum allowed terrain slope (rise / run, ~23 deg) for ground roads. */
    maxSlope: 0.42,
    /** Road cost in dollars per meter of ground road. */
    roadCostPerMeter: 0.07,
    /** Bridge cost in dollars per meter over river + flat bridge engineering surcharge. */
    bridgeCostPerMeter: 0.42,
    bridgeBaseCost: 90,
    /** Minimum segment length when clicking points (meters). */
    minSegmentLength: 36,
    /** Snap radius to existing road nodes or depot (meters). */
    nodeSnapRadius: 76,
    /** Distance within which a road node services a launcher (meters). */
    launcherConnectRadius: 130,
    /** Hit radius for enemy missiles targeting intact bridges (meters). */
    bridgeHitRadius: 56,
    /** Width of rendered road & bridge decks (meters). */
    roadWidth: 20,
    bridgeWidth: 26,
  },

  resupply: {
    /** Truck driving speed (m/s): tuned for ~20-35 s trips across 4000x4000 m. */
    truckSpeed: 84,
    /** Base time spent reloading a launcher once the truck arrives (seconds). */
    reloadTimeSec: 6.0,
    /** Delay before dispatching a replacement truck if one is destroyed (seconds). */
    truckRespawnDelaySec: 4.0,
    /** Radius within which explosions/impacts destroy a resupply truck (meters). */
    truckHitRadius: 42,
  },

  /** 7D Airport (runway, terminal, tower, hangars, civilian airliners & Rafale patrols). */
  airport: {
    x: 1260,
    z: 3460,
    groundY: 12,
    runwayZ: 3500,
    runwayStartX: 1040,
    runwayEndX: 1480,
    runwayWidth: 44,
    runwayHitRadius: 64,
    buildings: [
      { id: 'terminal', name: 'Airport Terminal', x: 1260, z: 3392, hitRadius: 46 },
      { id: 'tower', name: 'Control Tower', x: 1384, z: 3392, hitRadius: 34 },
      { id: 'hangars', name: 'Aircraft Hangars', x: 1136, z: 3392, hitRadius: 46 },
    ],
    civilianSpeed: 168,
    civilianCruiseAlt: 150,
    rafaleSpeed: 265,
    rafaleCruiseAlt: 185,
    planeHitRadius: 24.0,
  },

  /** 7D Power Plant (damage slows radar refresh & launcher reload). */
  powerPlant: {
    x: 2640,
    z: 3460,
    groundY: 12,
    hitRadius: 68,
    maxHealth: 2,
    /** Radar scan interval multiplier when damaged (1 hit) or offline (0 HP). */
    damagedRadarRefreshMult: 2.2,
    offlineRadarRefreshMult: 3.4,
    /** Launcher reload speed multiplier when damaged or offline. */
    damagedReloadSpeedMult: 0.5,
    offlineReloadSpeedMult: 0.3,
  },

  /** 9C Coastal Port (docks, moving cranes, cargo ships & unloading income). */
  port: {
    quayX: 3248,
    z: 3160,
    groundY: 8,
    apronWidth: 96,
    quayHalfD: 155,
    berthsZ: [3060, 3160, 3260] as readonly number[],
    craneMaxHp: 2,
    craneHitRadius: 34,
    craneTrolleySpeed: 1.65,
    /** Max concurrent active cargo ships (approaching + docked + departing). */
    maxActiveShips: 2,
    initialSpawnDelaySec: 1.5,
    spawnIntervalSec: 16.0,
    shipSpeed: 28,
    shipApproachX: 3920,
    shipDockOffsetX: 54,
    unloadDurationSec: 12.0,
    /** Paid ONLY when unloading reaches 100%; balanced so losing port hurts but doesn't end the game. */
    paymentPerShip: 240,
    shipMaxHp: 2,
    shipHitRadius: 38,
  },

  /** 9E Buyable Friendly Air Force (Rafale interceptors & E-3 AWACS based at the airport). */
  airforce: {
    rafale: {
      cost: 360,
      maxCount: 8,
      speed: 280,
      cruiseAlt: 195,
      maxFuelSec: 95,
      rtbFuelSec: 22,
      ammo: 4,
      engageRange: 540,
      fireCooldownSec: 1.5,
      rearmTimeSec: 9.0,
      aamSpeed: 480,
      aamFuelSec: 6.5,
      aamBaseHitChance: 0.78,
      maxHp: 1,
      hitRadius: 24,
      patrolOrbitRadius: 220,
    },
    awacs: {
      cost: 440,
      maxCount: 2,
      speed: 145,
      cruiseAlt: 340,
      maxFuelSec: 240,
      rtbFuelSec: 32,
      radarRange: 1380,
      scanIntervalSec: 0.25,
      decoyRevealMult: 1.45,
      orbitRadius: 260,
      rearmTimeSec: 12.0,
      maxHp: 2,
      hitRadius: 34,
    },
  },

  /** 9E Single-Pass Cinematic Camera Director (Kill-Cam, Follow, Rafale Cockpit POV). */
  cameraDirector: {
    killCamTriggerDist: 165,
    killCamDurationSec: 1.65,
    killCamCooldownSec: 6.0,
    killCamSlowMoScale: 0.35,
    smoothLambda: 10,
    chaseBackDist: 68,
    chaseUpDist: 20,
    cockpitForwardOffset: 10,
    cockpitUpOffset: 3.4,
  },

  /** 10A-10D Naval Warfare (3 Destroyers + STOBAR Carrier, offshore sea to x = 5600 m). */
  naval: {
    /** Playable eastern sea boundary (extends +1,600 m offshore over the existing ocean plane). */
    seaMaxX: 5600,
    /** Coarse water-only A* navigation cell size (meters). */
    navCellSize: 40,
    /** Coastal clearance margin (meters) so warships stay safely off beaches, cliffs & docks. */
    coastClearanceM: 56,
    /** Sinking animation duration & vertical drop (seconds / meters). */
    sinkingDurationSec: 5.5,
    sinkDepthM: 42,
    /** Separation buffer between warship bounding radii (meters). */
    separationBufferM: 34,
    /** 10B Naval gun shell & Large Destroyer VLS cruise missile parameters. */
    shellSpeed: 340,
    shellGravity: 58,
    shellHitRadius: 28,
    cruiseMissileRange: 1750,
    cruiseMissileCooldownSec: 5.5,
    cruiseMissileDamage: 2,
    cruiseMissileSpeed: 215,
    cruiseMissileAlt: 42,
    /** Distance from Coastal Port quay within which a friendly Large DD rearms its 4 cruise missiles. */
    portRearmRadius: 360,
    portRearmTimeSec: 8.0,
    /** 10D Naval targeting, LOS mast height, carrier protection radius & Large DD anti-air SAMs. */
    shipEyeHeight: 22,
    carrierProtectRadius: 1400,
    largeAaRange: 1050,
    largeAaCooldownSec: 3.4,
    largeAaSpeed: 420,
    largeAaHitChance: 0.62,
    /** 10C Carrier Air Wing (4 Rafales per friendly carrier, 4 Su-57s per enemy carrier). */
    carrierAir: {
      launchIntervalSec: 3.2,
      rafaleSpeed: 275,
      su57Speed: 290,
      cruiseAlt: 185,
      maxFuelSec: 72,
      rtbFuelSec: 18,
      maxAmmo: 4,
      engageRange: 520,
      fireCooldownSec: 2.3,
      rearmTimeSec: 10.0,
      su57MaxHp: 2,
      rafaleMaxHp: 1,
    },
    /** Default enemy fleet composition in Setup (each adjustable 0..maxPerSide). */
    defaultEnemyCounts: {
      small: 2,
      medium: 1,
      large: 1,
      carrier: 0,
    },
    ships: {
      small: {
        id: 'small',
        name: 'Small Destroyer',
        shortName: 'DD-S',
        cost: 280,
        maxPerSide: 4,
        maxHp: 3,
        speed: 36,
        turnRateRad: 0.58,
        radius: 68,
        lengthM: 130,
        radarRange: 1050,
        visualRange: 520,
        gunRange: 620,
        gunCooldownSec: 2.2,
        gunDamage: 1,
        cruiseMissiles: 0,
        aircraftCapacity: 0,
        damagedOpsThreshold: 0,
      },
      medium: {
        id: 'medium',
        name: 'Medium Destroyer',
        shortName: 'DD-M',
        cost: 420,
        maxPerSide: 3,
        maxHp: 5,
        speed: 32,
        turnRateRad: 0.46,
        radius: 82,
        lengthM: 156,
        radarRange: 1350,
        visualRange: 580,
        gunRange: 760,
        gunCooldownSec: 1.9,
        gunDamage: 1,
        cruiseMissiles: 0,
        aircraftCapacity: 0,
        damagedOpsThreshold: 0,
      },
      large: {
        id: 'large',
        name: 'Large Destroyer',
        shortName: 'DD-L',
        cost: 620,
        maxPerSide: 2,
        maxHp: 7,
        speed: 28,
        turnRateRad: 0.36,
        radius: 98,
        lengthM: 186,
        radarRange: 1550,
        visualRange: 640,
        gunRange: 880,
        gunCooldownSec: 1.7,
        gunDamage: 1,
        cruiseMissiles: 4,
        aircraftCapacity: 0,
        damagedOpsThreshold: 0,
      },
      carrier: {
        id: 'carrier',
        name: 'Aircraft Carrier',
        shortName: 'CVN',
        cost: 950,
        maxPerSide: 1,
        maxHp: 12,
        speed: 22,
        turnRateRad: 0.22,
        radius: 156,
        lengthM: 308,
        radarRange: 1650,
        visualRange: 720,
        gunRange: 0,
        gunCooldownSec: 0,
        gunDamage: 0,
        cruiseMissiles: 0,
        aircraftCapacity: 4,
        damagedOpsThreshold: 4,
      },
    },
  },

  /** 7D/8D/9C/10A Score table (intercepts & enemy kills add, losses deduct). */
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
    unitDestroyed: -180,
    craneDestroyed: -120,
    shipDestroyed: -180,
    enemyShipSunk: 350,
    friendlyShipLost: -250,
  },

  camera: {
    fovDeg: 50,
    /** Initial point the camera orbits around (raised y for fuller vertical airspace framing). */
    target: { x: 2000, y: 60, z: 2160 },
    initialYawDeg: 0,
    initialPitchDeg: 52,
    minPitchDeg: 22,
    maxPitchDeg: 85,
    initialDistance: 2900,
    minDistance: 160,
    maxDistance: 5800,
    near: 4.0,
    far: 18000,
    dragRotateSpeed: 0.006,
    clickDragThreshold: 3,
    wheelZoomSpeed: 0.0015,
    pinchZoomSpeed: 0.012,
    wheelRotateSpeed: 0.004,
    keyRotateSpeedDeg: 90,
    keyTiltSpeedDeg: 45,
    keyPanSpeed: 0.85,
    damping: 18,
    panMargin: 240,
  },

  /** Distance-based LOD thresholds (meters from camera to chunk/orbit target). */
  lod: {
    /** Chunk switches LOD0 (4m) -> LOD1 (8m) beyond this distance from camera. */
    chunkLod1Dist: 1700,
    /** Chunk switches LOD1 (8m) -> LOD2 (16m) beyond this distance from camera. */
    chunkLod2Dist: 3100,
    /** Hysteresis band (meters) to avoid rapid LOD popping while panning. */
    chunkHysteresis: 150,
    /** Hide small props (boulders & tree trunks) when zoomed past this camera distance. */
    hideSmallPropsDist: 2100,
    /** Hide ground blob shadows when zoomed past this camera distance. */
    hideBlobShadowsDist: 1900,
    /** Swap detailed 3D placed units to crisp tactical icons beyond this camera distance. */
    unitIconDist: 1900,
  },

  render: {
    skyColor: 0x8fb4d9,
    fogNear: 5800,
    fogFar: 14500,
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
    /** Rare hypersonic glider cap per wave (at most 1-2 early on, 8C). */
    maxHypersonicPerWave: 1,
    /** 8D Launcher hunter caps so a single wave can never wipe out every defence. */
    maxHuntersPerWave: 2,
    maxHunterUnitFraction: 0.45,
    /** Hit radius (meters) for a launcher hunter impacting a radar or launcher. */
    unitHitRadius: 34,
    /** Selectable wave missile count presets. */
    waveCountOptions: [14, 22, 30, 40] as readonly number[],
    /** Selectable spawn frequency multipliers (higher = missiles arrive more frequently). */
    spawnRateOptions: [1.0, 1.5, 2.2, 3.0] as readonly number[],
    /** Base cruise speed in meters per second. */
    speed: 190,
    /** Standard low cruise altitude (clears jungle canopy while hidden by mountain ridges). */
    flightAltitude: 78,
    hitRadius: 8.5,
    spawnSeed: 2026,
    firstSpawnDelay: 1.0,
    spawnIntervalMin: 1.6,
    spawnIntervalMax: 2.7,
    diveStartDistance: 320,
    targetY: 36,
    modelScale: 11.5,
    trailPoints: 30,
    clickPickRadiusPx: 54,
  },

  economy: {
    /** Budget for building a multi-biome layered defence network across 4000x4000 m. */
    startingBudget: 3200,
    minUnitSpacing: 64,
    cityNoBuildPadding: 36,
  },

  /** Data-driven radar variants (rescaled for 4000x4000 m theatre, -30% range). */
  radars: {
    search: {
      name: 'Long-Range Search',
      shortName: 'Search',
      description: 'Wide 360° regional sweep; slower position updates.',
      modelId: 'radar-search',
      cost: 220,
      range: 785,
      dishHeight: 36,
      fovDeg: 360,
      scanIntervalSec: 0.42,
      decoyRevealMult: 1.0,
      spinSpeed: 1.1,
      modelScale: 8.5,
      colorHex: 0x38bdf8,
    },
    'fire-control': {
      name: 'Fire Control',
      shortName: 'Fire Ctrl',
      description: 'Narrow 105° beam (press X to aim); pinpoint tracking & 2.2× faster decoy/dodge ID.',
      modelId: 'radar-fire-control',
      cost: 200,
      range: 755,
      dishHeight: 42,
      fovDeg: 105,
      scanIntervalSec: 0.05,
      decoyRevealMult: 2.2,
      spinSpeed: 0.0,
      modelScale: 8.5,
      colorHex: 0x60a5fa,
    },
    mobile: {
      name: 'Mobile Radar',
      shortName: 'Mobile',
      description: 'Compact, affordable 360° gap-filler radar; fits easily into jungle clearings.',
      modelId: 'radar-mobile',
      cost: 120,
      range: 530,
      dishHeight: 28,
      fovDeg: 360,
      scanIntervalSec: 0.22,
      decoyRevealMult: 1.25,
      spinSpeed: 2.6,
      modelScale: 7.8,
      colorHex: 0x22d3ee,
    },
  },

  /** Data-driven threat variants (rescaled for 4000x4000 m clearance & pacing). */
  threats: {
    ballistic: {
      name: 'Ballistic',
      modelId: 'threat-ballistic',
      speed: 245,
      baseAlt: 92,
      arcPeak: 175,
      verticalAmp: 4.0,
      verticalCycles: 1.0,
      lateralAmp: 12.0,
      lateralCycles: 1.0,
      hitRadius: 9.0,
      damage: 1,
      isDecoy: false,
      isHypersonic: false,
      isHunter: false,
      revealTrackTime: 0,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 12.5,
      trailHeadHex: 0xff6b35,
    },
    cruise: {
      name: 'Cruise',
      modelId: 'threat-cruise',
      speed: 190,
      baseAlt: 68,
      arcPeak: 0,
      verticalAmp: 7.5,
      verticalCycles: 3.5,
      lateralAmp: 24.0,
      lateralCycles: 3.0,
      hitRadius: 8.5,
      damage: 1,
      isDecoy: false,
      isHypersonic: false,
      isHunter: false,
      revealTrackTime: 0,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 11.5,
      trailHeadHex: 0xffb703,
    },
    hypersonic: {
      name: 'Hypersonic Glider (Avangard)',
      modelId: 'threat-hypersonic',
      /** Fastest threat in the game (~1.6x ballistic 245 m/s = 392 m/s) with gentle sweeping weave (8C). */
      speed: 392,
      baseAlt: 124,
      arcPeak: 44,
      verticalAmp: 9.0,
      verticalCycles: 1.6,
      lateralAmp: 28.0,
      lateralCycles: 1.4,
      hitRadius: 8.5,
      damage: 1,
      isDecoy: false,
      isHypersonic: true,
      isHunter: false,
      revealTrackTime: 0,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 13.5,
      trailHeadHex: 0x38bdf8,
    },
    evasive: {
      name: 'Evasive Striker',
      modelId: 'threat-evasive',
      speed: 205,
      baseAlt: 78,
      arcPeak: 14,
      verticalAmp: 10.0,
      verticalCycles: 2.6,
      lateralAmp: 20.0,
      lateralCycles: 2.2,
      hitRadius: 8.5,
      damage: 1,
      isDecoy: false,
      isHypersonic: false,
      isHunter: false,
      revealTrackTime: 0,
      maxDodges: 2,
      dodgeTriggerDist: 210,
      dodgeCooldownSec: 1.75,
      dodgeSpeedLoss: 0.22,
      dodgeImpulse: 100,
      dodgeDurationSec: 0.36,
      dodgeRevealTrackTime: 1.6,
      modelScale: 12.0,
      trailHeadHex: 0xf97316,
    },
    decoy: {
      name: 'Decoy',
      modelId: 'threat-decoy',
      speed: 195,
      baseAlt: 72,
      arcPeak: 12,
      verticalAmp: 10.0,
      verticalCycles: 3.0,
      lateralAmp: 22.0,
      lateralCycles: 2.5,
      hitRadius: 8.0,
      damage: 0,
      isDecoy: true,
      isHypersonic: false,
      isHunter: false,
      revealTrackTime: 2.2,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 11.0,
      trailHeadHex: 0xf59e0b,
    },
    hunter: {
      name: 'Launcher Hunter (SEAD)',
      modelId: 'threat-hunter',
      speed: 220,
      baseAlt: 74,
      arcPeak: 18,
      verticalAmp: 6.0,
      verticalCycles: 2.2,
      lateralAmp: 16.0,
      lateralCycles: 2.0,
      hitRadius: 8.5,
      damage: 1,
      isDecoy: false,
      isHypersonic: false,
      isHunter: true,
      revealTrackTime: 0,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 12.2,
      trailHeadHex: 0xef4444,
    },
  },

  /** Data-driven interceptor / launcher variants (rescaled for 4000x4000 m, -30% range). */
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
      range: 530,
      maxAltitude: 170,
      speed: 400,
      turnRateRad: 6.4,
      fuelSec: 7.5,
      reactionTimeSec: 1.0,
      baseHitChance: 0.92,
      hitRadius: 7.5,
      maxFlightTime: 7.5,
      modelScale: 12.0,
      launcherScale: 8.5,
      colorHex: 0x4ade80,
      trailHeadHex: 0x4ade80,
    },
    long: {
      name: 'Long-Range (Patriot)',
      shortName: 'Long',
      description: 'Regional Patriot battery with 785 m reach and 240 m mid-altitude ceiling.',
      hotkey: '2',
      modelId: 'ic-long',
      launcherModelId: 'launcher-long',
      cost: 220,
      ammoPerLauncher: 4,
      range: 785,
      maxAltitude: 240,
      speed: 500,
      turnRateRad: 5.0,
      fuelSec: 10.0,
      reactionTimeSec: 1.0,
      baseHitChance: 0.86,
      hitRadius: 8.5,
      maxFlightTime: 10.0,
      modelScale: 13.0,
      launcherScale: 9.0,
      colorHex: 0x38bdf8,
      trailHeadHex: 0x38bdf8,
    },
    high: {
      name: 'High-Altitude (S-400)',
      shortName: 'High-Alt',
      description: 'Heavy 8x8 S-400 TEL battery with 340 m ceiling built to intercept high ballistic arcs.',
      hotkey: '3',
      modelId: 'ic-high',
      launcherModelId: 'launcher-high',
      cost: 270,
      ammoPerLauncher: 3,
      range: 995,
      maxAltitude: 340,
      speed: 620,
      turnRateRad: 4.2,
      fuelSec: 12.0,
      reactionTimeSec: 2.0,
      baseHitChance: 0.84,
      hitRadius: 8.5,
      maxFlightTime: 12.0,
      modelScale: 14.0,
      launcherScale: 3.6,
      colorHex: 0xc084fc,
      trailHeadHex: 0xc084fc,
    },
  },

  /** Legacy defaults pointing to standard variants for helper compatibility. */
  radar: {
    cost: 220,
    range: 785,
    dishHeight: 36,
    modelScale: 8.5,
    spinSpeed: 1.4,
  },

  launcher: {
    cost: 220,
    range: 785,
    ammoPerLauncher: 4,
    modelScale: 9.0,
  },

  interceptors: {
    speed: 500,
    turnRateRad: 5.0,
    hitRadius: 8.5,
    maxFlightTime: 10.0,
    lastKnownArriveRadius: 28.0,
    modelScale: 13.0,
    trailPoints: 26,
    autoFireCooldown: 0.42,
  },

  /** 8B probabilistic intercept odds (clamped to [35%, 90%]) & miss fly-past tuning. */
  hitProbability: {
    minChance: 0.35,
    maxChance: 0.90,
    /** Maximum accuracy drop at 100% of launcher range. */
    rangePenaltyMax: 0.22,
    /** Target speed reference (m/s) above which fast targets reduce hit probability. */
    speedRef: 185,
    /** Speed range above `speedRef` over which `speedPenaltyMax` applies. */
    speedSpan: 220,
    speedPenaltyMax: 0.20,
    /** Combined lateral+vertical weave amplitude (m) reaching `weavePenaltyMax`. */
    weaveRefAmp: 45,
    weavePenaltyMax: 0.14,
    /** Additional accuracy penalty against actively jinking or dodge-capable evasive threats. */
    evasiveActivePenalty: 0.16,
    evasiveCapablePenalty: 0.08,
    /** Duration (seconds) a missed interceptor flies past before self-destructing. */
    missFlyPastSec: 0.42,
  },

  explosions: {
    duration: 0.9,
    cityDuration: 1.35,
    particleCount: 16,
    interceptShake: 2.2,
    cityHitShake: 12.5,
  },

  /** Milestone 9 performance & stress-baseline parameters (9A-9G). */
  milestone9: {
    aiDecisionHz: 10,
    spatialGridCells: 16,
    stressEnemyJets: 12,
    stressFriendlyJets: 8,
    stressShips: 3,
    stressMaxMissiles: 40,
    stressSpawnRateMult: 3.0,
  },
} as const;

export type GameConfig = typeof CONFIG;
