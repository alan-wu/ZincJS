import * as THREE from 'three/webgpu';
import { color, mix, normalView, vec3 } from 'three/tsl';

const SEGMENTS = 128;
//Radius of the pivot sphere in pixels
const DOT_PIXELS = 4;
//How far the pivot sphere is pulled towards the camera, in sphere radii. A
//pivot picked on a surface is half buried in it otherwise. A sphere centred
//on a surface tilted by an angle needs radius * tan(angle) to show whole,
//1.5 covers surfaces tilted by up to about 56 degrees.
const SPHERE_DEPTH_OFFSET = 1.5;

const createCircleGeometry = () => {
  const positions = new Float32Array((SEGMENTS + 1) * 3);
  for (let i = 0; i <= SEGMENTS; i++) {
    const theta = (i / SEGMENTS) * Math.PI * 2;
    positions[i * 3] = Math.cos(theta);
    positions[i * 3 + 1] = Math.sin(theta);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geometry;
};

const overlayMaterialSettings = {
  depthTest: false,
  depthWrite: false,
  transparent: true,
};

//Orange sphere lit from the upper left, there are no lights in the scene
//it is drawn in.
const createSphereMaterial = () => {
  const material = new THREE.MeshBasicNodeMaterial({ depthWrite: false });
  const light = normalView.dot(vec3(-0.4, 0.6, 0.7).normalize()).saturate();
  material.colorNode = mix(color(0xa04a00), color(0xffb066), light);
  return material;
};

/**
 * Graphics shown while the camera is rotated about a picked pivot. It draws
 * a small sphere at the pivot and three great circles fixed to the world
 * axes which turn with the model as the camera rotates.
 *
 * The great circles live in their own scene and are drawn after the main
 * scene with a camera whose clipping planes enclose them, so they are never
 * clipped or hidden by the model. The sphere is drawn with the camera of the
 * main scene against its depth, so it is hidden by anything in front of the
 * pivot. It is pulled slightly towards the camera so a pivot on a surface is
 * not half buried in it.
 *
 * @private
 */
const TrackballGizmo = function () {
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  const pivotScene = new THREE.Scene();
  const overlayCamera = new THREE.PerspectiveCamera();
  const circle = createCircleGeometry();
  const materials = [];
  const _forward = new THREE.Vector3();
  const _toCamera = new THREE.Vector3();
  let worldRadius = 0;
  let pivotDepth = 0;
  this.visible = false;

  const createLoop = (color, opacity) => {
    const material = new THREE.LineBasicMaterial({ color, opacity, ...overlayMaterialSettings });
    materials.push(material);
    return new THREE.Line(circle, material);
  };

  //Great circles in the YZ, XZ and XY planes, coloured as the X, Y and Z axes
  const ringX = createLoop(0xd62728, 0.8);
  ringX.rotation.y = Math.PI / 2;
  const ringY = createLoop(0x2ca02c, 0.8);
  ringY.rotation.x = Math.PI / 2;
  const ringZ = createLoop(0x1f77b4, 0.8);
  group.add(ringX, ringY, ringZ);

  group.name = 'greatCircles';
  scene.add(group);

  const sphereMaterial = createSphereMaterial();
  materials.push(sphereMaterial);
  const sphereGeometry = new THREE.SphereGeometry(1, 24, 16);
  const sphere = new THREE.Mesh(sphereGeometry, sphereMaterial);
  sphere.name = 'pivotSphere';
  pivotScene.add(sphere);

  /**
   * Place the gizmo at the pivot with its radius given in pixels.
   *
   * @param {THREE.PerspectiveCamera} camera - Camera viewing the scene.
   * @param {THREE.Vector3} pivot - Centre of the rotation.
   * @param {Number} radiusPixels - Radius of the great circles in pixels.
   * @param {Number} viewportHeight - Height of the viewport in pixels.
   */
  this.update = (camera, pivot, radiusPixels, viewportHeight) => {
    camera.getWorldDirection(_forward);
    pivotDepth = _forward.dot(group.position.copy(pivot).sub(camera.position));
    group.position.copy(pivot);
    if (!(pivotDepth > 0) || !(viewportHeight > 0)) {
      worldRadius = 0;
      return;
    }
    const worldPerPixel =
      (2 * pivotDepth * Math.tan(THREE.MathUtils.DEG2RAD * camera.fov * 0.5)) /
      (camera.zoom * viewportHeight);
    worldRadius = radiusPixels * worldPerPixel;
    group.scale.setScalar(worldRadius);
    group.updateMatrixWorld(true);
    //Pulled towards the camera along its line of sight, so it stays centred
    //on the pivot on screen, and made smaller in proportion so it stays the
    //same size on screen.
    const pivotRadius = DOT_PIXELS * worldPerPixel;
    const distance = _toCamera.copy(camera.position).sub(pivot).length();
    const offset = Math.min(SPHERE_DEPTH_OFFSET * pivotRadius, distance * 0.5);
    sphere.position.copy(pivot).addScaledVector(_toCamera.normalize(), offset);
    sphere.scale.setScalar((pivotRadius * (distance - offset)) / distance);
    sphere.updateMatrixWorld();
  };

  /**
   * Draw the gizmo on top of what has already been rendered.
   *
   * @param {THREE.WebGPURenderer} renderer
   * @param {THREE.PerspectiveCamera} camera - Camera viewing the scene.
   */
  this.render = (renderer, camera) => {
    if (!this.visible || !(worldRadius > 0)) return;
    overlayCamera.copy(camera);
    //Enclose the great circles
    const extent = worldRadius * 1.1;
    overlayCamera.near = Math.max(pivotDepth - extent, pivotDepth * 1e-3);
    overlayCamera.far = pivotDepth + extent;
    overlayCamera.updateProjectionMatrix();
    renderer.render(scene, overlayCamera);
    //Same camera as the main scene, so the depth test against what it has
    //drawn is valid
    renderer.render(pivotScene, camera);
  };

  this.dispose = () => {
    circle.dispose();
    sphereGeometry.dispose();
    materials.forEach((material) => material.dispose());
  };
};

export { TrackballGizmo };
