import * as THREE from 'three/webgpu';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { JSONLoader } from '../src/loaders/JSONLoader';
import { PrimitivesLoader } from '../src/loaders/primitivesLoader';
import { Geometry } from '../src/primitives/geometry';
import { Region } from '../src/region';
import {
  updateMorphColorAttribute,
  getCircularTexture,
  removeVertexAtIndex,
} from '../src/utilities';
import {
  fontSizeForHeight,
  getTextPixelsPerUnit,
  registerTextSprite,
  releaseTextSprite,
  getTextMinPixelHeight,
  setTextMinPixelHeight,
  setTextPixelsPerUnit,
  setTextSpriteHeight,
} from '../src/textSprite';
import { Pointset } from '../src/primitives/pointset';
import { Lines2 } from '../src/primitives/lines2';

const bit = (...positions) => positions.reduce((v, p) => v | (1 << p), 0);

const createMorphColourGeometry = (localTimeEnabled = false) => {
  const loader = new JSONLoader();
  const json = {
    metadata: { formatVersion: 3 },
    vertices: [0, 0, 0, 1, 0, 0, 1, 1, 0],
    colors: [0xff0000, 0x00ff00, 0x0000ff],
    faces: [bit(), 0, 1, 2],
    morphColors: [
      { name: 'anim000001', colors: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      { name: 'anim000002', colors: [0, 0, 1, 1, 0, 0, 0, 1, 0] },
      { name: 'anim000003', colors: [0, 1, 0, 0, 0, 1, 1, 0, 0] },
    ],
    materials: [{ colorDiffuse: [1, 1, 1], opacity: 1 }],
  };
  const { geometry } = loader.parse(json, '');
  const zincGeometry = new Geometry();
  zincGeometry.createMesh(geometry, undefined, {
    localTimeEnabled,
    localMorphColour: true,
    colour: 0xffffff,
    opacity: 1,
  });
  return zincGeometry;
};

describe('morph colour upload caching', () => {
  it('only re-uploads morphColor0/1 when the keyframe pair changes', () => {
    const morph = createMorphColourGeometry().getMorph();
    const geometry = morph.geometry;
    const influences = morph.morphTargetInfluences;
    influences.fill(0);
    influences[0] = 0.7;
    influences[1] = 0.3;
    updateMorphColorAttribute(geometry, morph);
    const attribute0 = geometry.getAttribute('morphColor0');
    const attribute1 = geometry.getAttribute('morphColor1');
    const version0 = attribute0.version;
    const version1 = attribute1.version;
    const mix = morph.material.userData.uniforms.morphColorMix;
    expect(mix.value).toBeCloseTo(0.3);

    //Same pair, only the blend changes: no upload
    influences[0] = 0.4;
    influences[1] = 0.6;
    updateMorphColorAttribute(geometry, morph);
    expect(attribute0.version).toBe(version0);
    expect(attribute1.version).toBe(version1);
    expect(mix.value).toBeCloseTo(0.6);

    //Next pair: both attributes change
    influences.fill(0);
    influences[1] = 0.5;
    influences[2] = 0.5;
    updateMorphColorAttribute(geometry, morph);
    expect(attribute0.version).toBeGreaterThan(version0);
    expect(attribute1.version).toBeGreaterThan(version1);
    expect(Array.from(attribute0.array)).toEqual(
      Array.from(geometry.morphAttributes.color[1].array),
    );
    expect(Array.from(attribute1.array)).toEqual(
      Array.from(geometry.morphAttributes.color[2].array),
    );
  });

  it('colour only playback does not invalidate the bounding box', () => {
    const zincGeometry = createMorphColourGeometry();
    zincGeometry.setDuration(0.3);
    zincGeometry.getBoundingBox();
    expect(zincGeometry.boundingBoxUpdateRequired).toBe(false);
    zincGeometry.render(0.05, true);
    expect(zincGeometry.boundingBoxUpdateRequired).toBe(false);
    zincGeometry.setMorphTime(0.1);
    expect(zincGeometry.boundingBoxUpdateRequired).toBe(false);
  });
});

describe('vertex morph playback', () => {
  it('still invalidates the bounding box', () => {
    const { geometry } = new JSONLoader().parse(
      {
        metadata: { formatVersion: 3 },
        vertices: [0, 0, 0, 1, 0, 0, 1, 1, 0],
        faces: [bit(), 0, 1, 2],
        morphTargets: [
          { name: 'anim000001', vertices: [0, 0, 0, 1, 0, 0, 1, 1, 0] },
          { name: 'anim000002', vertices: [0, 0, 0, 2, 0, 0, 2, 2, 0] },
        ],
        materials: [{ colorDiffuse: [1, 1, 1], opacity: 1 }],
      },
      '',
    );
    const zincGeometry = new Geometry();
    zincGeometry.createMesh(geometry, undefined, {
      localTimeEnabled: true,
      localMorphColour: false,
      colour: 0xffffff,
      opacity: 1,
    });
    zincGeometry.setDuration(0.2);
    zincGeometry.getBoundingBox();
    expect(zincGeometry.boundingBoxUpdateRequired).toBe(false);
    zincGeometry.render(0.05, true);
    expect(zincGeometry.boundingBoxUpdateRequired).toBe(true);
  });
});

describe('ZincObject.getClosestVertexIndex', () => {
  it('can return the first vertex', () => {
    const geometry = new THREE.BufferGeometry();
    //Vertex 0 sits at the centre of the bounding box
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, -1, -1, 0, 1, 1, 0], 3),
    );
    const zincGeometry = new Geometry();
    zincGeometry.createMesh(geometry, undefined, {
      localTimeEnabled: false,
      localMorphColour: false,
      colour: 0xffffff,
      opacity: 1,
    });
    expect(zincGeometry.getClosestVertexIndex()).toBe(0);
  });
});

describe('Region pickable flag', () => {
  it('is cleared for hidden regions so the pickable list is not rebuilt every pick', () => {
    const root = new Region(undefined, undefined);
    const child = root.createChild('hidden');
    const grandChild = child.createChild('nested');
    child.setVisibility(false);
    root.getPickableThreeJSObjects([], true);
    expect(root.checkPickableUpdateRequred(true)).toBe(false);
    expect(grandChild.pickableUpdateRequired).toBe(false);
    //Showing the region again requests a rebuild
    child.setVisibility(true);
    expect(root.checkPickableUpdateRequred(true)).toBe(true);
  });
});

describe('PrimitivesLoader', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const failAllDownloads = () => {
    vi.spyOn(THREE.FileLoader.prototype, 'load').mockImplementation(
      function (url, onLoad, onProgress, onError) {
        queueMicrotask(() => onError({ responseURL: url }));
      },
    );
  };

  it('reports indexed download failures and frees the download slots', async () => {
    failAllDownloads();
    const loader = new PrimitivesLoader();
    const onLoad = vi.fn();
    const onError = vi.fn();
    //More than the 20 concurrent downloads allowed
    for (let i = 0; i < 25; i++) {
      loader.load(`indexed_${i}.json`, onLoad, undefined, onError, { index: 0 });
    }
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(25));
    expect(onLoad).not.toHaveBeenCalled();
  });

  it('reports a failure once when loading from multiple sources', async () => {
    failAllDownloads();
    const loader = new PrimitivesLoader();
    const onLoad = vi.fn();
    const onError = vi.fn();
    loader.load(['a.json', 'b.json'], onLoad, undefined, onError, {});
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onLoad).not.toHaveBeenCalled();
  });

  it('parses inline primitives', () => {
    const loader = new PrimitivesLoader();
    const object = loader.parse({
      metadata: { formatVersion: 3 },
      vertices: [0, 0, 0, 1, 0, 0, 1, 1, 0],
      faces: [bit(), 0, 1, 2],
    });
    expect(object.geometry.getAttribute('position').count).toBe(3);
  });
});

const createPlainGeometry = (offset = 0) => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([offset, 0, 0, offset + 1, 0, 0, offset + 1, 1, 0], 3),
  );
  const zincGeometry = new Geometry();
  zincGeometry.createMesh(geometry, undefined, {
    localTimeEnabled: false,
    localMorphColour: false,
    colour: 0xffffff,
    opacity: 1,
  });
  return zincGeometry;
};

describe('Region tree walk', () => {
  const createTree = () => {
    const root = new Region(undefined, undefined);
    const child = root.createChild('child');
    const grandChild = child.createChild('grandChild');
    const objects = [
      createPlainGeometry(0),
      createPlainGeometry(2),
      createPlainGeometry(4),
      createPlainGeometry(6),
    ];
    root.addZincObject(objects[0]);
    child.addZincObject(objects[1]);
    child.addZincObject(objects[2]);
    grandChild.addZincObject(objects[3]);
    return { root, objects };
  };

  it('renders every object in the tree exactly once', () => {
    const { root, objects } = createTree();
    const spies = objects.map((object) => vi.spyOn(object, 'render'));
    root.renderGeometries(1, 0, false, undefined, undefined, true);
    spies.forEach((spy) => expect(spy).toHaveBeenCalledTimes(1));
  });

  it('only renders the region itself without transverse', () => {
    const { root, objects } = createTree();
    const spies = objects.map((object) => vi.spyOn(object, 'render'));
    root.renderGeometries(1, 0, false, undefined, undefined, false);
    expect(spies[0]).toHaveBeenCalledTimes(1);
    spies.slice(1).forEach((spy) => expect(spy).not.toHaveBeenCalled());
  });

  it('getAllObjects returns the objects in tree order', () => {
    const { root, objects } = createTree();
    expect(root.getAllObjects(true)).toEqual(objects);
    expect(root.getAllObjects(false)).toEqual([objects[0]]);
  });

  it('getBoundingBox is the union of the whole tree', () => {
    const { root } = createTree();
    const box = root.getBoundingBox(true);
    expect(box.min.x).toBeCloseTo(0);
    expect(box.max.x).toBeCloseTo(7);
    expect(box.max.y).toBeCloseTo(1);
    //Only the root object
    expect(root.getBoundingBox(false).max.x).toBeCloseTo(1);
    expect(new Region(undefined, undefined).getBoundingBox(true)).toBeUndefined();
  });
});

describe('Region transformation', () => {
  it('is included in bounding boxes before anything is rendered', () => {
    const root = new Region(undefined, undefined);
    const child = root.createChild('child');
    const grandChild = child.createChild('grandChild');
    const zincGeometry = createPlainGeometry(0);
    grandChild.addZincObject(zincGeometry);
    //Translate by 10 in x on the child, scale by 2 on the grandchild
    child.setTransformation([1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    grandChild.setTransformation([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1]);
    const box = root.getBoundingBox(true);
    expect(box.min.x).toBeCloseTo(10);
    expect(box.max.x).toBeCloseTo(12);
    expect(box.max.y).toBeCloseTo(2);
    //Moving a parent region updates the boxes of nested objects
    child.setTransformation([1, 0, 0, 20, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const moved = root.getBoundingBox(true);
    expect(moved.min.x).toBeCloseTo(20);
    expect(moved.max.x).toBeCloseTo(22);
  });
});

describe('Marker screen position', () => {
  it('is only recalculated when the camera or the marker moves', () => {
    const zincGeometry = createPlainGeometry(0);
    zincGeometry.groupName = 'marked';
    const camera = new THREE.PerspectiveCamera();
    const options = {
      displayMarkers: true,
      camera: { cameraObject: camera },
      markerCluster: { markerUpdateRequired: false },
      markersList: {},
      ndcToBeUpdated: false,
    };
    //First update creates, positions and enables the marker
    zincGeometry.updateMarker(false, options);
    const updateNDC = vi.spyOn(zincGeometry.marker, 'updateNDC');
    //Clustering pending but nothing has moved
    options.markerCluster.markerUpdateRequired = true;
    zincGeometry.updateMarker(false, options);
    zincGeometry.updateMarker(false, options);
    expect(updateNDC).not.toHaveBeenCalled();
    //Camera has moved
    options.ndcToBeUpdated = true;
    options.markerCluster.markerUpdateRequired = false;
    zincGeometry.updateMarker(false, options);
    expect(updateNDC).toHaveBeenCalledTimes(1);
    expect(options.markerCluster.markerUpdateRequired).toBe(true);
    //Marker has moved
    options.ndcToBeUpdated = false;
    zincGeometry.markerUpdateRequired = true;
    zincGeometry.updateMarker(false, options);
    expect(updateNDC).toHaveBeenCalledTimes(2);
  });
});

describe('Pointset buffers', () => {
  const createPointset = (morphing) => {
    const json = {
      metadata: { formatVersion: 3 },
      vertices: [0, 0, 0, 1, 0, 0, 2, 0, 0],
      colors: [0xff0000, 0x00ff00, 0x0000ff],
      faces: [],
      materials: [{ colorDiffuse: [1, 1, 1], opacity: 1 }],
    };
    if (morphing) {
      json.morphTargets = [
        { name: 'anim_000', vertices: [0, 0, 0, 1, 0, 0, 2, 0, 0] },
        { name: 'anim_001', vertices: [10, 0, 0, 11, 0, 0, 12, 0, 0] },
      ];
      json.morphColors = [
        { name: 'anim_000', colors: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        { name: 'anim_001', colors: [0, 0, 1, 1, 0, 0, 0, 1, 0] },
      ];
    }
    const { geometry } = new JSONLoader().parse(json, '');
    const colorFrames = geometry.morphAttributes.color?.map((attribute) =>
      Array.from(attribute.array),
    );
    const pointset = new Pointset();
    pointset.createMesh(geometry, new THREE.PointsMaterial({ color: 0xffffff }), {
      localTimeEnabled: morphing,
      localMorphColour: morphing,
    });
    pointset.colorFrames = colorFrames;
    return pointset;
  };

  it('shares the CPU positions with the instance positions', () => {
    const mesh = createPointset(false).getMorph();
    expect(mesh.pointPositions).toBe(mesh.geometry.getAttribute('instancePosition').array);
  });

  it('blends positions and colours straight into the instance attributes', () => {
    const pointset = createPointset(true);
    pointset.duration = 10;
    const mesh = pointset.getMorph();
    pointset.setMorphTime(5);
    const instancePosition = mesh.geometry.getAttribute('instancePosition');
    expect(instancePosition.getX(0)).toBeCloseTo(5);
    expect(mesh.pointPositions[0]).toBeCloseTo(5);
    //Halfway between the two colour frames loaded from the file
    const [bottom, top] = pointset.colorFrames;
    for (let i = 0; i < 9; i++) {
      expect(mesh.instanceColor.array[i]).toBeCloseTo(0.5 * bottom[i] + 0.5 * top[i]);
    }
    //Make sure the frames differ so the blend is meaningful
    expect(bottom.slice(0, 9)).not.toEqual(top.slice(0, 9));
  });

  it('deletes a vertex once when the arrays are shared', () => {
    const pointset = createPointset(false);
    const mesh = pointset.getMorph();
    pointset.deleteVertices(0);
    expect(pointset.drawRange).toBe(2);
    expect(mesh.pointPositions[0]).toBeCloseTo(1);
    expect(mesh.pointPositions[3]).toBeCloseTo(2);
  });

  it('uses one circular texture for all pointsets', () => {
    expect(getCircularTexture()).toBe(getCircularTexture());
  });
});

describe('Text sprite resolution', () => {
  //A stand-in for SpriteText, which needs a real canvas
  const createFakeSprite = (textHeight, clampMinSize = false) => {
    const sprite = {
      _textHeight: textHeight,
      _fontFace: 'Asap',
      _fontSize: 1,
      _fontWeight: 500,
      get textHeight() {
        return this._textHeight;
      },
      get fontFace() {
        return this._fontFace;
      },
      get fontSize() {
        return this._fontSize;
      },
      get fontWeight() {
        return this._fontWeight;
      },
      material: { map: {} },
      userData: { nominalHeight: textHeight, clampMinSize },
      scale: { x: textHeight * 4, y: textHeight },
    };
    //Drawing the canvas sets the scale from the height
    sprite._genCanvas = vi.fn(() => {
      sprite.material.map = {};
      sprite.scale.x = sprite._textHeight * 4;
      sprite.scale.y = sprite._textHeight;
    });
    return sprite;
  };

  it('chooses the font size from the size of the text on screen', () => {
    const original = getTextPixelsPerUnit();
    setTextPixelsPerUnit(1000);
    //0.012 units -> 12 pixels on screen, oversampled by 1.5
    expect(fontSizeForHeight(0.012)).toBe(18);
    //Clamped to a readable minimum and a sensible maximum
    expect(fontSizeForHeight(0.0001)).toBe(16);
    expect(fontSizeForHeight(10)).toBe(256);
    setTextPixelsPerUnit(original);
  });

  it('redraws registered sprites only when the scale changes significantly', () => {
    const original = getTextPixelsPerUnit();
    setTextPixelsPerUnit(1000);
    const sprite = createFakeSprite(0.1);
    registerTextSprite(sprite);
    //Within the threshold, nothing to redraw
    setTextPixelsPerUnit(1050);
    expect(sprite._genCanvas).not.toHaveBeenCalled();
    setTextPixelsPerUnit(1500);
    expect(sprite._genCanvas).toHaveBeenCalledTimes(1);
    expect(sprite._fontSize).toBe(fontSizeForHeight(0.1));
    //Mipmaps would blur text drawn at screen resolution
    expect(sprite.material.map.generateMipmaps).toBe(false);
    releaseTextSprite(sprite);
    setTextPixelsPerUnit(3000);
    expect(sprite._genCanvas).toHaveBeenCalledTimes(1);
    setTextPixelsPerUnit(original);
  });

  describe('minimum size on screen', () => {
    const createClampedSprite = (textHeight) => createFakeSprite(textHeight, true);
    let originalPixelsPerUnit;
    let originalMinPixelHeight;
    const tracked = [];
    const track = (sprite) => {
      registerTextSprite(sprite);
      tracked.push(sprite);
      return sprite;
    };

    beforeEach(() => {
      originalPixelsPerUnit = getTextPixelsPerUnit();
      originalMinPixelHeight = getTextMinPixelHeight();
      setTextMinPixelHeight(10);
      setTextPixelsPerUnit(2000);
    });

    afterEach(() => {
      tracked.splice(0).forEach((sprite) => releaseTextSprite(sprite));
      setTextMinPixelHeight(originalMinPixelHeight);
      setTextPixelsPerUnit(originalPixelsPerUnit);
    });

    it('keeps the requested height while it is large enough', () => {
      //0.012 units -> 24 pixels on screen
      const sprite = track(createClampedSprite(0.012));
      setTextSpriteHeight(sprite, 0.012);
      expect(sprite._textHeight).toBe(0.012);
      expect(sprite._fontSize).toBe(36);
    });

    it('does not let the text get smaller than the minimum', () => {
      const sprite = track(createClampedSprite(0.012));
      setTextSpriteHeight(sprite, 0.012);
      //0.012 units -> 6 pixels on screen, less than the minimum of 10
      setTextPixelsPerUnit(500);
      expect(sprite._textHeight * 500).toBeCloseTo(10);
      expect(sprite.scale.y * 500).toBeCloseTo(10);
      expect(sprite.scale.x * 500).toBeCloseTo(40);
      expect(sprite._fontSize).toBe(16);
      //The minimum is in CSS pixels
      setTextPixelsPerUnit(1000, 2);
      expect(sprite._textHeight * 1000).toBeCloseTo(20);
      expect(sprite._fontSize).toBe(30);
    });

    it('only rescales the sprite while the minimum applies', () => {
      const sprite = track(createClampedSprite(0.012));
      setTextPixelsPerUnit(500);
      setTextSpriteHeight(sprite, 0.012);
      const drawn = sprite._genCanvas.mock.calls.length;
      [450, 300, 200, 100].forEach((pixelsPerUnit) => {
        setTextPixelsPerUnit(pixelsPerUnit);
        expect(sprite.scale.y * pixelsPerUnit).toBeCloseTo(10);
        expect(sprite.scale.x * pixelsPerUnit).toBeCloseTo(40);
      });
      expect(sprite._genCanvas).toHaveBeenCalledTimes(drawn);
      //Back to the requested height in a large viewport
      setTextPixelsPerUnit(2000);
      expect(sprite._textHeight).toBe(0.012);
      expect(sprite.scale.y).toBeCloseTo(0.012);
    });

    it('is applied to the height set later', () => {
      const sprite = track(createClampedSprite(0.012));
      setTextPixelsPerUnit(500);
      setTextSpriteHeight(sprite, 0.006);
      expect(sprite._textHeight * 500).toBeCloseTo(10);
      setTextSpriteHeight(sprite, 0.04);
      expect(sprite._textHeight).toBe(0.04);
    });

    it('ignores sprites which have not opted in', () => {
      const sprite = track(createFakeSprite(0.012));
      setTextSpriteHeight(sprite, 0.012);
      setTextPixelsPerUnit(500);
      expect(sprite._textHeight).toBe(0.012);
    });

    it('can be changed or disabled', () => {
      const sprite = track(createClampedSprite(0.012));
      setTextPixelsPerUnit(500);
      setTextSpriteHeight(sprite, 0.012);
      setTextMinPixelHeight(20);
      expect(sprite._textHeight * 500).toBeCloseTo(20);
      setTextMinPixelHeight(0);
      expect(sprite._textHeight).toBe(0.012);
    });
  });
});

describe('LOD secondary material', () => {
  it('is only created for transparent objects', () => {
    const zincGeometry = createPlainGeometry(0);
    expect(zincGeometry._lod._secondaryMaterial).toBeUndefined();
    zincGeometry.setAlpha(0.5);
    expect(zincGeometry._lod._secondaryMaterial).toBeDefined();
    //Colour changes still reach the transparent front faces
    zincGeometry.setColourHex(0xff0000);
    expect(zincGeometry._lod._secondaryMaterial.color.getHex()).toBe(0xff0000);
  });
});

describe('Lines2 buffers', () => {
  it('edits the positions in place', () => {
    const lines = new Lines2();
    lines.addLines(
      [
        [0, 0, 0],
        [1, 0, 0],
      ],
      0xffffff,
    );
    const geometry = lines.getMorph().geometry;
    const buffer = geometry.getAttribute('instanceStart').data;
    const version = buffer.version;
    lines.editVertices([[0, 5, 0]], 1);
    expect(geometry.getAttribute('instanceStart').data).toBe(buffer);
    expect(buffer.version).toBeGreaterThan(version);
    expect(lines.getVerticesByFaceIndex(0)[1]).toEqual([0, 5, 0]);
    lines.addLines(
      [
        [2, 0, 0],
        [3, 0, 0],
      ],
      0xffffff,
    );
    expect(geometry.getAttribute('instanceStart').data).toBe(buffer);
    expect(lines.getVerticesByFaceIndex(1)).toEqual([
      [2, 0, 0],
      [3, 0, 0],
    ]);
  });

  it('grows beyond the initial capacity', () => {
    const lines = new Lines2();
    const coords = [];
    for (let i = 0; i < 120; i++) {
      coords.push([i, 0, 0]);
    }
    lines.addLines(coords.slice(0, 2), 0xffffff);
    lines.addLines(coords.slice(2), 0xffffff);
    expect(lines.drawRange).toBe(120);
    expect(lines.getVerticesByFaceIndex(59)).toEqual([
      [118, 0, 0],
      [119, 0, 0],
    ]);
  });
});

describe('removeVertexAtIndex', () => {
  it('keeps the attribute when maintaining the length', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 1, 1, 2, 2, 2], 3),
    );
    const attribute = geometry.getAttribute('position');
    expect(removeVertexAtIndex(geometry, 0, true)).toBe(true);
    expect(geometry.getAttribute('position')).toBe(attribute);
    expect(Array.from(attribute.array)).toEqual([1, 1, 1, 2, 2, 2, 0, 0, 0]);
    expect(removeVertexAtIndex(geometry, 0, false)).toBe(true);
    expect(Array.from(geometry.getAttribute('position').array)).toEqual([2, 2, 2, 0, 0, 0]);
  });
});
