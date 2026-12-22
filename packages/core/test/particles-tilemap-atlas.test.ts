import { describe, expect, it } from "bun:test";
import { createGame } from "../src/app/index.ts";
import { AssetFeature, AssetServer } from "../src/assets/index.ts";
import { Color, Mat4, Quat, Vec2, Vec3, Vec4 } from "../src/math/index.ts";
import {
  AtlasSprite,
  buildSpriteModelMatrix,
  buildTilemapChunkMeshes,
  Camera2D,
  Camera3D,
  createCheckerboardTexture,
  createGridSpriteAtlas,
  createSpriteAtlas,
  createTilemap,
  generateTilemapColliderRects,
  getAtlasRegion,
  GPU_DRAW_FLAG_ADDITIVE,
  GPU_DRAW_FLAG_ALPHA_BLEND,
  GPU_DRAW_FLAG_DOUBLE_SIDED,
  HeadlessRenderBackend,
  parseSpriteAtlasJson,
  ParticleEmitter,
  ParticlePool,
  ParticleStats,
  RenderBackendResource,
  RenderFeature,
  sampleColorCurve,
  sampleNumberCurve,
  setTile,
  Sprite,
  SpriteAtlas,
  Texture,
  TILE_EMPTY,
  TILE_FLIP_H,
  TILE_FLIP_V,
  Tilemap,
  Tilemap2D,
  type ExtractedCamera,
  type ExtractedSpriteDraw,
  type ParticleEmitterSnapshot,
  type TextureData
} from "../src/render/index.ts";
import type { Handle } from "../src/ecs/index.ts";
import { Transform, TransformFeature } from "../src/transform/index.ts";

describe("partsandpatterns/render SpriteAtlas, Tilemap2D, and ParticleEmitter (#40)", () => {
  it("slices grid atlases, parses TexturePacker JSON, and syncs AtlasSprite -> Sprite with flip/anchor", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame()
      .use(TransformFeature)
      .use(AssetFeature)
      .insertResource(RenderBackendResource, backend)
      .use(RenderFeature);

    game.start();
    const assets = game.world.requireResource(AssetServer);
    const tex = assets.add(Texture, createCheckerboardTexture(64, 64));

    // Grid atlas: 4x4 of 16x16 tiles with 0.5px inset
    const grid = createGridSpriteAtlas(tex, 64, 64, 16, 16, { inset: 0.5 });
    expect(grid.orderedNames.length).toBe(16);
    const tile5 = getAtlasRegion(grid, 5)!; // row 1, col 1 -> (16, 16)
    expect(tile5.x).toBe(16);
    expect(tile5.y).toBe(16);
    expect(tile5.uvRect.x).toBeCloseTo(16.5 / 64, 5);
    expect(tile5.uvRect.y).toBeCloseTo(16.5 / 64, 5);
    expect(tile5.uvRect.z).toBeCloseTo(31.5 / 64, 5);
    expect(tile5.uvRect.w).toBeCloseTo(31.5 / 64, 5);

    // TexturePacker Hash JSON parsing
    const tpJson = JSON.stringify({
      frames: {
        hero_idle: { frame: { x: 0, y: 0, w: 32, h: 32 }, pivot: { x: 0.5, y: 0 } },
        hero_run: { frame: { x: 32, y: 0, w: 32, h: 32 } }
      },
      meta: { image: "hero.png", size: { w: 64, h: 32 } }
    });
    const tpAtlas = parseSpriteAtlasJson(tpJson, tex);
    expect(tpAtlas.texturePath).toBe("hero.png");
    expect(getAtlasRegion(tpAtlas, "hero_idle")!.uvRect.z).toBeCloseTo(0.5, 5);
    expect(getAtlasRegion(tpAtlas, "hero_run")!.uvRect.x).toBeCloseTo(0.5, 5);

    const atlasHandle = assets.add(SpriteAtlas, tpAtlas);
    game.world.spawn(Camera2D(), Transform());
    const spriteEnt = game.world.spawn(
      AtlasSprite({ atlas: atlasHandle, region: "hero_idle" }),
      Sprite({ width: 32, height: 32, anchor: new Vec2(0.5, 0), flipX: true, flipY: false }),
      Transform({ position: new Vec3(10, 20, 0) })
    );

    game.frame(1 / 60);
    const draw1 = backend.lastPacket!.sprites[0]!;
    expect(draw1.textureHandle).toBe(tex);
    expect(draw1.uvRect!.x).toBeCloseTo(0, 5);
    expect(draw1.uvRect!.z).toBeCloseTo(0.5, 5);
    expect(draw1.flipX).toBe(true);
    expect(draw1.anchor!.y).toBe(0);

    // Switch region to hero_run -> uvRect updates automatically
    game.world.get(spriteEnt, AtlasSprite)!.region = "hero_run";
    game.frame(1 / 60);
    const draw2 = backend.lastPacket!.sprites[0]!;
    expect(draw2.uvRect!.x).toBeCloseTo(0.5, 5);
    expect(draw2.uvRect!.z).toBeCloseTo(1.0, 5);
  });

  it("builds chunked Tilemap2D meshes with flip flags, frustum culling, live setTile rebuilds, and greedy colliders", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame()
      .use(TransformFeature)
      .use(AssetFeature)
      .insertResource(RenderBackendResource, backend)
      .use(RenderFeature);

    game.start();
    const assets = game.world.requireResource(AssetServer);
    const tex = assets.add(Texture, createCheckerboardTexture(64, 64));
    const atlasData = createSpriteAtlas(tex, 64, 64, {
      grass: { x: 0, y: 0, width: 16, height: 16 },
      stone: { x: 16, y: 0, width: 16, height: 16 }
    });
    const atlasHandle = assets.add(SpriteAtlas, atlasData);

    // 10x4 tilemap with chunkSize 4 -> 3x1 chunks horizontally; bottom row solid + L-shaped pillar
    const tiles = new Int32Array(10 * 4).fill(TILE_EMPTY);
    // Row 3 (bottom): tiles 0..9 solid
    for(let x = 0; x < 10; x++) tiles[3 * 10 + x] = x === 0 ? (0 | TILE_FLIP_H | TILE_FLIP_V) : 0;
    // Left wall: (0, 1) and (0, 2) solid
    tiles[1 * 10 + 0] = 1;
    tiles[2 * 10 + 0] = 1;

    const tmData = createTilemap({
      width: 10,
      height: 4,
      tileWidth: 1,
      tileHeight: 1,
      chunkSize: 4,
      layers: [{ name: "terrain", tiles, solid: true }]
    });

    // Verify chunk splitting (10 tiles across chunkSize 4 -> 3 chunks: cols 0..3, 4..7, 8..9)
    const chunks = buildTilemapChunkMeshes(tmData, atlasData, { originYUp: true });
    expect(chunks.length).toBe(3);
    expect(chunks[0]!.tileCount).toBe(6); // 4 bottom + 2 wall
    expect(chunks[1]!.tileCount).toBe(4);
    expect(chunks[2]!.tileCount).toBe(2);

    // Verify greedy collider merging collapses 12 solid tiles into exactly 2 AABBs!
    const rects = generateTilemapColliderRects(tmData, { originYUp: true });
    expect(rects.length).toBe(2);
    // Greedy top-down merge: left pillar (x=0..1, y=0..3) and remaining floor (x=1..10, y=0..1)
    const wall = rects.find(r => r.height === 3)!;
    const floor = rects.find(r => r.width === 9)!;
    expect(wall.width).toBe(1);
    expect(wall.x).toBe(0);
    expect(wall.y).toBe(0);
    expect(floor.height).toBe(1);
    expect(floor.x).toBe(1);
    expect(floor.y).toBe(0);

    // Spawn Tilemap2D and render
    const tmHandle = assets.add(Tilemap, tmData);
    game.world.spawn(Camera2D({ zoom: 50 }), Transform({ position: new Vec3(5, 2, 0) }));
    const tmEnt = game.world.spawn(
      Tilemap2D({ tilemap: tmHandle, atlas: atlasHandle }),
      Transform()
    );

    game.frame(1 / 60);
    // 3 chunk draws uploaded and visible
    expect(backend.lastPacket!.transparentMeshes.length).toBe(3);
    const uploadedBefore = backend.uploadedMeshes.size;
    expect(uploadedBefore).toBe(3);

    // Mutate tile via setTile -> version bumps, old chunk meshes deleted, new ones uploaded
    expect(setTile(tmData, 0, 5, 0, 1)).toBe(true);
    game.frame(1 / 60);
    expect(backend.uploadedMeshes.size).toBe(3);

    // Despawning Tilemap2D releases its GPU chunk meshes
    game.world.despawn(tmEnt);
    game.frame(1 / 60);
    expect(backend.uploadedMeshes.size).toBe(0);
  });

  it("simulates 2D and 3D ParticleEmitters with bursts, curves, gravity, and camera-facing billboarding", () => {
    // Curve helper unit checks
    expect(sampleNumberCurve([{ t: 0, value: 0 }, { t: 1, value: 2 }], 0.5)).toBeCloseTo(1, 5);
    const midCol = sampleColorCurve(
      [{ t: 0, value: Color.linear(1, 0, 0, 1) }, { t: 1, value: Color.linear(0, 0, 1, 0) }],
      0.5,
      Color.white(),
      Color.white()
    );
    expect(midCol.r).toBeCloseTo(0.5, 5);
    expect(midCol.b).toBeCloseTo(0.5, 5);
    expect(midCol.a).toBeCloseTo(0.5, 5);

    const backend = new HeadlessRenderBackend();
    const game = createGame()
      .use(TransformFeature)
      .use(AssetFeature)
      .insertResource(RenderBackendResource, backend)
      .use(RenderFeature);

    game.start();
    const assets = game.world.requireResource(AssetServer);
    const sparkTex = assets.add(Texture, createCheckerboardTexture(16, 16));

    // Rotated 3D camera looking at origin from (+5, +2, +5)
    const camRot = Quat.fromAxisAngle(new Vec3(0, 1, 0), Math.PI / 4);
    game.world.spawn(
      Camera3D(),
      Transform({ position: new Vec3(5, 2, 5), rotation: camRot })
    );

    // 3D particle emitter with initial burst + continuous rate + lifetime curves
    const emitter = game.world.spawn(
      Transform({ position: new Vec3(0, 1, 0) }),
      ParticleEmitter({
        mode: "3d",
        billboard: "camera",
        maxParticles: 64,
        rate: 20,
        bursts: [{ time: 0, count: 10 }],
        lifetimeMin: 0.5,
        lifetimeMax: 0.5,
        speedMin: 2,
        speedMax: 2,
        sizeMin: 1,
        sizeMax: 1,
        gravity: new Vec3(0, -10, 0),
        shape: { kind: "cone", angle: 0.3, radius: 0.2 },
        sizeOverLifetime: [{ t: 0, value: 1 }, { t: 1, value: 0.2 }],
        colorOverLifetime: [
          { t: 0, value: Color.linear(1, 0.8, 0.2, 1) },
          { t: 1, value: Color.linear(1, 0.1, 0.0, 0.2) }
        ],
        texture: sparkTex,
        seed: 1337
      })
    );

    // Step 0.1s: burst(10) + rate(20 * 0.1 = 2) = 12 particles
    game.frame(0.1);
    const stats1 = game.world.getResource(ParticleStats)!;
    expect(stats1.activeEmitters).toBe(1);
    expect(stats1.activeParticles).toBe(12);
    expect(backend.lastPacket!.sprites.length).toBe(12);

    // Verify camera-facing billboard basis matches camera's right vector (cos(pi/4), 0, -sin(pi/4))
    const p0 = backend.lastPacket!.sprites[0]!;
    expect(p0.textureHandle).toBe(sparkTex);
    expect(p0.blend).toBe("alpha");
    const m = p0.modelMatrix.data;
    expect(Math.abs(m[0]! - Math.SQRT1_2)).toBeLessThan(0.01);
    expect(Math.abs(m[2]! + Math.SQRT1_2)).toBeLessThan(0.01);

    // Trigger pendingBurst and verify count increases
    game.world.get(emitter, ParticleEmitter)!.pendingBurst = 5;
    game.world.get(emitter, ParticleEmitter)!.blend = "additive";
    game.frame(0.1);
    expect(game.world.getResource(ParticleStats)!.activeParticles).toBe(19); // 12 + 5 burst + 2 rate
    expect(backend.lastPacket!.sprites.every(sprite => sprite.blend === "additive")).toBe(true);

    // Stop playing and advance past lifetime -> all particles expire
    game.world.get(emitter, ParticleEmitter)!.playing = false;
    for(let f = 0; f < 6; f++) game.frame(0.1);
    expect(game.world.getResource(ParticleStats)!.activeParticles).toBe(0);
    expect(backend.lastPacket!.sprites.length).toBe(0);
  });
});

it("shares a soft radial texture across untextured emitters and frames", () => {
  const backend = new HeadlessRenderBackend();
  const game = createGame().use(TransformFeature).use(AssetFeature)
    .insertResource(RenderBackendResource, backend).use(RenderFeature);
  game.start();
  game.world.spawn(Camera3D(), Transform.fromXYZ(0, 0, 5));
  for(const x of [-1, 1]) {
    game.world.spawn(ParticleEmitter({ rate: 0, pendingBurst: 1 }), Transform.fromXYZ(x, 0, 0));
  }
  game.frame(0.01);
  const sprites = backend.lastPacket!.sprites;
  expect(sprites).toHaveLength(2);
  const handle = sprites[0]!.textureHandle;
  expect(sprites[1]!.textureHandle).toBe(handle);
  const { pixels, width } = game.world.requireResource(AssetServer).ensureStore(Texture).get(handle)!;
  const center = width / 2;
  function alpha(x: number) {
    return pixels[(center * width + x) * 4 + 3]!;
  }
  expect(alpha(0)).toBe(0);
  expect(alpha(center / 2)).toBeGreaterThan(100);
  expect(alpha(center / 2)).toBeLessThan(155);
  expect(alpha(center)).toBeGreaterThan(250);
  game.frame(0.01);
  expect(backend.lastPacket!.sprites[0]!.textureHandle).toBe(handle);
});

it("ParticlePool.extractPackedDraws matches extractDraws across billboard modes, curves, blend flags, skipping, and sort keys", () => {
  const camPos = new Vec3(3, 2, 7);
  const viewRot = Quat.fromAxisAngle(new Vec3(0, 1, 0), 0.4);
  const viewMat = Mat4.fromTRS(camPos, viewRot, new Vec3(1, 1, 1)).invert()!;
  const cam3d: ExtractedCamera = {
    kind: "3d",
    order: 0,
    viewMatrix: viewMat,
    projectionMatrix: Mat4.identity(),
    viewProjectionMatrix: Mat4.identity(),
    position: camPos,
    clearColor: Color.black()
  };
  const cam2d: ExtractedCamera = {
    kind: "2d",
    order: 0,
    viewMatrix: Mat4.identity(),
    projectionMatrix: Mat4.identity(),
    viewProjectionMatrix: Mat4.identity(),
    position: new Vec3(0, 0, 0),
    clearColor: Color.black()
  };

  function makePool(): ParticlePool {
    const pool = new ParticlePool(6, 42);
    pool.count = 5;
    // 0: normal particle
    pool.px[0] = 1; pool.py[0] = 2; pool.pz[0] = -3;
    pool.age[0] = 0.25; pool.lifetime[0] = 1; pool.baseSize[0] = 2; pool.rotation[0] = 0.5;
    // 1: skipped due to tiny size
    pool.px[1] = 0; pool.py[1] = 0; pool.pz[1] = 0;
    pool.age[1] = 0.5; pool.lifetime[1] = 1; pool.baseSize[1] = 1e-6; pool.rotation[1] = 0;
    // 2: skipped due to tiny alpha at end of lifetime
    pool.px[2] = 0; pool.py[2] = 0; pool.pz[2] = 0;
    pool.age[2] = 1; pool.lifetime[2] = 1; pool.baseSize[2] = 1; pool.rotation[2] = 0;
    // 3: mid-life particle
    pool.px[3] = -2; pool.py[3] = 0.5; pool.pz[3] = 4;
    pool.age[3] = 0.6; pool.lifetime[3] = 1; pool.baseSize[3] = 1.5; pool.rotation[3] = -0.3;
    // 4: clamped start (age = 0)
    pool.px[4] = 4; pool.py[4] = -1; pool.pz[4] = 1;
    pool.age[4] = 0; pool.lifetime[4] = 2; pool.baseSize[4] = 0.8; pool.rotation[4] = 1.1;
    return pool;
  }

  const baseSnap: ParticleEmitterSnapshot = {
    mode: "3d",
    simulationSpace: "local",
    billboard: "camera",
    blend: "alpha",
    playing: true,
    loop: true,
    duration: 1,
    maxParticles: 6,
    rate: 0,
    bursts: [],
    pendingBurst: 0,
    lifetimeMin: 1,
    lifetimeMax: 1,
    speedMin: 0,
    speedMax: 0,
    sizeMin: 1,
    sizeMax: 1,
    rotationMin: 0,
    rotationMax: 0,
    angularVelocityMin: 0,
    angularVelocityMax: 0,
    shape: { kind: "point" },
    gravityX: 0,
    gravityY: 0,
    gravityZ: 0,
    drag: 0,
    startColor: Color.linear(1, 0.5, 0.2, 1),
    endColor: Color.linear(0.1, 0.8, 1, 0),
    colorOverLifetime: null,
    sizeOverLifetime: [{ t: 0, value: 0.5 }, { t: 0.5, value: 1.5 }, { t: 1, value: 0.2 }],
    texture: 99 as Handle<TextureData>,
    uvRect: new Vec4(0.1, 0.2, 0.9, 0.8),
    seed: 1,
    worldMatrix: Mat4.fromTRS(
      new Vec3(10, -3, 2),
      Quat.fromAxisAngle(new Vec3(0, 0, 1), 0.25),
      new Vec3(1, 1, 1)
    ),
    layers: 0b010
  };

  const variants: Array<{ snap: ParticleEmitterSnapshot, cam: ExtractedCamera, label: string }> = [
    { snap: baseSnap, cam: cam3d, label: "3d-camera-alpha" },
    {
      snap: {
        ...baseSnap,
        billboard: "y-axis",
        blend: "additive",
        colorOverLifetime: [
          { t: 0.1, value: Color.linear(1, 0, 0, 1) },
          { t: 0.5, value: Color.linear(0, 1, 0, 0.8) },
          { t: 0.9, value: Color.linear(0, 0, 1, 0) }
        ]
      },
      cam: cam3d,
      label: "3d-yaxis-additive-curve"
    },
    {
      snap: {
        ...baseSnap,
        mode: "2d",
        simulationSpace: "world",
        billboard: "none",
        colorOverLifetime: [{ t: 0, value: Color.linear(0.3, 0.6, 0.9, 0.7) }]
      },
      cam: cam2d,
      label: "2d-world-single-key"
    }
  ];

  for(const { snap, cam } of variants) {
    const pool = makePool();
    const expected: ExtractedSpriteDraw[] = [];
    pool.extractDraws(snap, cam, expected);

    const floats = new Float32Array(24 * 8);
    const meta = new Uint32Array(2 * 8);
    const keys = new Float32Array(8);
    const offset = 1;
    const end = pool.extractPackedDraws(snap, cam, offset, floats, meta, keys);
    expect(end - offset).toBe(expected.length);

    const expectedFlags = GPU_DRAW_FLAG_DOUBLE_SIDED
      | GPU_DRAW_FLAG_ALPHA_BLEND
      | (snap.blend === "additive" ? GPU_DRAW_FLAG_ADDITIVE : 0);

    for(let i = 0; i < expected.length; i++) {
      const sp = expected[i]!;
      const model = buildSpriteModelMatrix(sp);
      const fOff = (offset + i) * 24;
      for(let j = 0; j < 16; j++) expect(floats[fOff + j]).toBeCloseTo(model[j]!, 5);
      expect(floats[fOff + 16]).toBeCloseTo(sp.color.r, 5);
      expect(floats[fOff + 17]).toBeCloseTo(sp.color.g, 5);
      expect(floats[fOff + 18]).toBeCloseTo(sp.color.b, 5);
      expect(floats[fOff + 19]).toBeCloseTo(sp.color.a, 5);
      expect(floats[fOff + 20]).toBeCloseTo(sp.uvRect!.x, 5);
      expect(floats[fOff + 21]).toBeCloseTo(sp.uvRect!.y, 5);
      expect(floats[fOff + 22]).toBeCloseTo(sp.uvRect!.z, 5);
      expect(floats[fOff + 23]).toBeCloseTo(sp.uvRect!.w, 5);
      expect(meta[(offset + i) * 2]).toBe(sp.textureHandle);
      expect(meta[(offset + i) * 2 + 1]).toBe(expectedFlags);

      if(cam.kind === "3d") {
        const dx = model[12]! - cam.position.x;
        const dy = model[13]! - cam.position.y;
        const dz = model[14]! - cam.position.z;
        expect(keys[offset + i]).toBeCloseTo(-(dx * dx + dy * dy + dz * dz), 4);
      } else {
        expect(keys[offset + i]).toBeCloseTo(sp.z, 5);
      }
    }

    // Respects output buffer capacity
    const tinyFloats = new Float32Array(24 * 2);
    const tinyMeta = new Uint32Array(2 * 2);
    const tinyKeys = new Float32Array(2);
    expect(pool.extractPackedDraws(snap, cam, 1, tinyFloats, tinyMeta, tinyKeys)).toBe(2);
  }
});
