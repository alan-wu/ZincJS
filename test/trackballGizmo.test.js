import * as THREE from 'three/webgpu';
import { it, expect, beforeAll } from 'vitest';
import { create as createGPU, globals as gpuGlobals } from 'webgpu';
import { TrackballGizmo } from '../src/trackballGizmo';

//Renders the gizmo with a real headless WebGPU device (same approach as
//webgpuShaderBuild.test.js) and checks what actually ends up on screen. The
//pivot sphere is depth tested against the scene drawn before it, which only
//a real render can show.

const SIZE = 256;

function createFakeCanvasContext(device, width, height) {
  let texture;
  return {
    configure(descriptor) {
      if (texture) texture.destroy();
      texture = device.createTexture({
        size: [width, height],
        format: descriptor.format,
        usage: descriptor.usage,
      });
    },
    unconfigure() {
      if (texture) {
        texture.destroy();
        texture = undefined;
      }
    },
    getCurrentTexture() {
      return texture;
    },
  };
}

let renderer;
let target;

beforeAll(async () => {
  Object.assign(globalThis, gpuGlobals);
  const gpu = createGPU([]);
  navigator.gpu = gpu;
  const adapter = await gpu.requestAdapter();
  const device = await adapter.requestDevice();
  renderer = new THREE.WebGPURenderer({ device, context: createFakeCanvasContext(device, 4, 4) });
  await renderer.init();
  renderer.setSize(4, 4);
  target = new THREE.RenderTarget(SIZE, SIZE);
});

const readPixels = async () => {
  const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE);
  return (x, y) => {
    const i = (Math.round(y) * SIZE + Math.round(x)) * 4;
    return [pixels[i], pixels[i + 1], pixels[i + 2]];
  };
};

//The pivot sphere is orange, darker on its shaded side, unlike the grey
//plane or the white background. No ring passes near the centre from the
//camera used here.
const isOrange = ([r, , b]) => r - b > 40;
//The Y ring is green
const isGreen = ([r, g, b]) => g - r > 30 && g - b > 30;

//Draw an opaque grey plane at the given distance along the view, facing
//the camera or tilted away from it, then the gizmo at the origin, as the
//scene renders them. The origin is 10 from the camera.
const renderOverPlane = async (planeDistance, tiltDegrees = 0) => {
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  //Diagonal view, so no great circle is seen edge on through the centre
  camera.position.set(1, 1, 1).setLength(10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(100, 100),
    new THREE.MeshBasicMaterial({ color: 0x808080 }),
  );
  plane.position.copy(camera.position).setLength(10 - planeDistance);
  plane.lookAt(camera.position);
  plane.rotateX(THREE.MathUtils.degToRad(tiltDegrees));
  const occluders = new THREE.Scene();
  occluders.add(plane);

  //The scene renders without clearing between passes
  renderer.autoClear = false;
  renderer.setRenderTarget(target);
  renderer.setClearColor(0xffffff, 1);
  renderer.clear();
  renderer.render(occluders, camera);
  const gizmo = new TrackballGizmo();
  gizmo.update(camera, new THREE.Vector3(), 80, SIZE);
  gizmo.visible = true;
  gizmo.render(renderer, camera);
  const pixel = await readPixels();
  renderer.setRenderTarget(null);
  renderer.autoClear = true;
  gizmo.dispose();
  plane.geometry.dispose();
  plane.material.dispose();

  //The near point of the Y ring, at the bottom of its ellipse
  const worldRadius = (80 * 2 * 10 * Math.tan(THREE.MathUtils.degToRad(20))) / SIZE;
  const ringPoint = new THREE.Vector3(0.5, 0, 0.866).multiplyScalar(worldRadius).project(camera);
  const ring = { x: ((ringPoint.x + 1) * SIZE) / 2, y: ((1 - ringPoint.y) * SIZE) / 2 };
  let ringVisible = false;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      if (isGreen(pixel(ring.x + dx, ring.y + dy))) ringVisible = true;
    }
  }
  return { pixel, centre: pixel(SIZE / 2, SIZE / 2), ringVisible };
};

it('hides the pivot sphere behind a structure in front of it', async () => {
  //Plane halfway between the camera and the pivot
  const { centre, ringVisible } = await renderOverPlane(5);
  expect(isOrange(centre)).toBe(false);
  //The plane is drawn there instead
  expect(centre[0]).toBeLessThan(100);
  //The great circles are drawn over everything
  expect(ringVisible).toBe(true);
});

it('shows the pivot sphere in front of a structure behind it', async () => {
  //Plane further away than the pivot
  const { centre, ringVisible } = await renderOverPlane(15);
  expect(isOrange(centre)).toBe(true);
  expect(ringVisible).toBe(true);
});

it('shows the whole pivot sphere when the pivot is on a tilted surface', async () => {
  //The pivot lies on a surface tilted 50 degrees from facing the camera,
  //without pulling the sphere forward the side of it nearer the edge where
  //the surface comes towards the camera would be buried
  const { pixel } = await renderOverPlane(10, 50);
  //The pivot is at 128, 128, between pixels. Pixels whose centres are about
  //3.5 from it, the edge of the 4 pixel sphere, where the buried crescent
  //would be.
  const edge = [
    [127, 124],
    [128, 124],
    [127, 131],
    [128, 131],
    [124, 127],
    [124, 128],
    [131, 127],
    [131, 128],
    [125, 125],
    [130, 125],
    [125, 130],
    [130, 130],
  ];
  for (const [x, y] of edge) {
    expect(isOrange(pixel(x, y)), `pixel ${x}, ${y}`).toBe(true);
  }
});
