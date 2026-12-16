import * as THREE from 'three/webgpu';
import SpriteTextModule from 'three-spritetext';
import { requestRenderAll } from './renderRequests';
const SpriteText = SpriteTextModule.default || SpriteTextModule;

/*
 * Text sprites (labels, marker numbers) are drawn on a canvas by
 * three-spritetext. To keep the text sharp the canvas resolution is chosen
 * from the size of the text on screen instead of a fixed font size, and it
 * is redrawn once web fonts have finished loading.
 */

//Canvas pixels per screen pixel, a little oversampling smooths the edges
const OVERSAMPLE = 1.5;
//Limits of the font size the canvas is drawn with, this is the resolution of
//the text and not its size on screen
const MIN_CANVAS_FONT_SIZE = 16;
const MAX_CANVAS_FONT_SIZE = 256;
//Only redraw when the screen scale has changed by more than this ratio
const RESCALE_THRESHOLD = 0.1;

/*
 * Screen pixels per unit of sprite height. Text sprites do not use size
 * attenuation, their height is in view units at a distance of one, so this
 * is viewportHeight * pixelRatio / (2 * tan(fov / 2)). Default to a 1000
 * pixels viewport with the 40 degrees field of view used by the scenes.
 */
let pixelsPerUnit = 1000 / (2 * Math.tan((20 * Math.PI) / 180));
//pixelsPerUnit only follows the significant changes to avoid redrawing the
//canvases, the minimum size on screen requires the exact value.
let cssPixelsPerUnit = pixelsPerUnit;
//Minimum height on screen, in CSS pixels, of the text sprites which have
//opted in with clampMinSize
let minPixelHeight = 10;

//Weak references to every live text sprite, so they can be redrawn
const sprites = new Set();
let fontListenerAdded = false;

const fontSizeForHeight = (height) => {
  const size = Math.round(height * pixelsPerUnit * OVERSAMPLE);
  return Math.min(Math.max(size, MIN_CANVAS_FONT_SIZE), MAX_CANVAS_FONT_SIZE);
};

/*
 * Text sprites are a fixed fraction of the viewport height, they become
 * unreadable in a small viewport. The nominal height is the one requested by
 * the caller, sprites which have opted in are drawn larger than it when it
 * is less than the minimum height on screen.
 */
const drawnHeightFor = (sprite) => {
  const { nominalHeight, clampMinSize } = sprite.userData;
  return clampMinSize ? Math.max(nominalHeight, minPixelHeight / cssPixelsPerUnit) : nominalHeight;
};

/*
 * The canvas matches the on screen size so mipmaps are not required,
 * they blur the text when it is shrunk.
 */
const applyTextureSettings = (sprite) => {
  const texture = sprite.material?.map;
  if (texture) {
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.anisotropy = 1;
  }
};

/*
 * SpriteText redraws its canvas and creates a new texture in every setter,
 * set all font properties before a single redraw instead.
 */
const setFont = (sprite, fontFace, fontSize, fontWeight) => {
  if ('_fontFace' in sprite && typeof sprite._genCanvas === 'function') {
    sprite._fontFace = fontFace;
    sprite._fontSize = fontSize;
    sprite._fontWeight = fontWeight;
    sprite._genCanvas();
  } else {
    sprite.fontFace = fontFace;
    sprite.fontSize = fontSize;
    sprite.fontWeight = fontWeight;
  }
};

/*
 * Redraw the sprite at the resolution required for its drawn height.
 */
const refreshTextSprite = (sprite, drawnHeight, force = false) => {
  const fontSize = fontSizeForHeight(drawnHeight);
  if (force || fontSize !== sprite.fontSize) {
    //Not the textHeight setter of SpriteText, it would redraw the canvas twice
    sprite._textHeight = drawnHeight;
    setFont(sprite, sprite.fontFace, fontSize, sprite.fontWeight);
    applyTextureSettings(sprite);
  }
};

/*
 * Bring the sprite to its drawn height without redrawing the canvas. A
 * sprite at its minimum size has the same size on screen and the same
 * canvas in any viewport, only its scale changes.
 */
const rescaleTextSprite = (sprite, drawnHeight) => {
  const ratio = drawnHeight / sprite.textHeight;
  if (ratio !== 1) {
    sprite._textHeight = drawnHeight;
    sprite.scale.x *= ratio;
    sprite.scale.y *= ratio;
  }
};

const forEachSprite = (callback) => {
  sprites.forEach((ref) => {
    const sprite = ref.deref();
    if (sprite) {
      callback(sprite);
    } else {
      sprites.delete(ref);
    }
  });
};

const redrawAll = () => {
  forEachSprite((sprite) => refreshTextSprite(sprite, drawnHeightFor(sprite), true));
  requestRenderAll();
};

/*
 * The canvas is drawn with a fallback font if a web font has not been
 * loaded yet, redraw once it is available.
 */
const waitForFont = (sprite) => {
  if (typeof document === 'undefined' || !document.fonts) {
    return;
  }
  if (!fontListenerAdded && document.fonts.addEventListener) {
    //Catch fonts from stylesheets added after the sprites are created
    document.fonts.addEventListener('loadingdone', redrawAll);
    fontListenerAdded = true;
  }
  const font = `${sprite.fontWeight} ${sprite.fontSize}px ${sprite.fontFace}`;
  try {
    if (!document.fonts.check(font)) {
      document.fonts
        .load(font)
        .then(() => {
          const drawnHeight = drawnHeightFor(sprite);
          refreshTextSprite(sprite, drawnHeight, true);
          requestRenderAll();
        })
        .catch(() => {});
    }
  } catch {
    //Invalid font string, keep the fallback font
  }
};

const registerTextSprite = (sprite) => {
  sprites.add(new WeakRef(sprite));
};

/**
 * Stop tracking a text sprite, call this when it is disposed.
 */
const releaseTextSprite = (sprite) => {
  sprites.forEach((ref) => {
    const trackedSprite = ref.deref();
    if (!trackedSprite || trackedSprite === sprite) {
      sprites.delete(ref);
    }
  });
};

/**
 * Create a text sprite rendered with a node material, the canvas resolution
 * is chosen from the size of the text on screen.
 *
 * @param {String} text - Text to display.
 * @param {Number} nominalHeight - Height of a line of text in view units, it
 * is drawn larger than this if the minimum size on screen applies.
 * @param {String} colour - CSS colour of the text.
 * @param {String} fontFace - Font family.
 * @param {Number|String} fontWeight - Font weight.
 * @param {Object} options - Optional settings.
 * @param {Boolean} options.clampMinSize - Do not let the text get smaller
 * than the minimum height on screen, see {@link setTextMinPixelHeight}.
 * @return {SpriteText}
 */
const createTextSprite = (text, nominalHeight, colour, fontFace, fontWeight, options = {}) => {
  const sprite = colour
    ? new SpriteText(text, nominalHeight, colour)
    : new SpriteText(text, nominalHeight);
  sprite.userData.nominalHeight = nominalHeight;
  sprite.userData.clampMinSize = options.clampMinSize === true;
  sprite._fontFace = fontFace;
  sprite._fontWeight = fontWeight;
  const drawnHeight = drawnHeightFor(sprite);
  refreshTextSprite(sprite, drawnHeight, true);
  //Replace the SpriteMaterial created by SpriteText with a node material
  //using the same canvas texture.
  const originalMaterial = sprite.material;
  sprite.material = new THREE.SpriteNodeMaterial({
    map: originalMaterial.map,
  });
  originalMaterial.map = null;
  originalMaterial.dispose();
  sprite.material.sizeAttenuation = false;
  applyTextureSettings(sprite);
  registerTextSprite(sprite);
  waitForFont(sprite);
  return sprite;
};

/**
 * Set the height of a text sprite and redraw it once at the matching
 * resolution. The sprite is drawn larger than this height if it has a
 * minimum size on screen.
 */
const setTextSpriteHeight = (sprite, nominalHeight) => {
  sprite.userData.nominalHeight = nominalHeight;
  const drawnHeight = drawnHeightFor(sprite);
  refreshTextSprite(sprite, drawnHeight, true);
};

/**
 * Update the number of screen pixels per unit of text height, e.g. when the
 * viewport is resized. Text sprites are redrawn if it has changed
 * significantly.
 *
 * @param {Number} value - viewportHeight * pixelRatio / (2 * tan(fov / 2))
 * @param {Number} pixelRatio - Screen pixels per CSS pixel, the minimum
 * height of the text is in CSS pixels.
 */
const setTextPixelsPerUnit = (value, pixelRatio = 1) => {
  if (!(value > 0) || !isFinite(value)) {
    return;
  }
  cssPixelsPerUnit = value / (pixelRatio > 0 ? pixelRatio : 1);
  const redraw = Math.abs(value / pixelsPerUnit - 1) > RESCALE_THRESHOLD;
  if (redraw) {
    pixelsPerUnit = value;
  }
  forEachSprite((sprite) => {
    const drawnHeight = drawnHeightFor(sprite);
    if (redraw) {
      refreshTextSprite(sprite, drawnHeight);
    }
    rescaleTextSprite(sprite, drawnHeight);
  });
  requestRenderAll();
};

const getTextPixelsPerUnit = () => pixelsPerUnit;

/**
 * Set the minimum height on screen of the text sprites created with
 * clampMinSize, e.g. labels. They are a fraction of the viewport height
 * and are not drawn smaller than this in a small viewport.
 *
 * @param {Number} value - Minimum height in CSS pixels, 0 to disable.
 */
const setTextMinPixelHeight = (value) => {
  if (value >= 0 && isFinite(value)) {
    minPixelHeight = value;
    forEachSprite((sprite) => {
      const drawnHeight = drawnHeightFor(sprite);
      refreshTextSprite(sprite, drawnHeight);
      rescaleTextSprite(sprite, drawnHeight);
    });
    requestRenderAll();
  }
};

const getTextMinPixelHeight = () => minPixelHeight;

export {
  applyTextureSettings as applyTextSpriteTextureSettings,
  createTextSprite,
  fontSizeForHeight,
  getTextMinPixelHeight,
  getTextPixelsPerUnit,
  refreshTextSprite,
  registerTextSprite,
  releaseTextSprite,
  setTextMinPixelHeight,
  setTextPixelsPerUnit,
  setTextSpriteHeight,
};
