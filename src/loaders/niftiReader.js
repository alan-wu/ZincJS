import * as nifti from 'nifti-reader-js';
import * as THREE from 'three/webgpu';
import { TextureArray } from '../texture/textureArray';
import { TextureSlides } from '../primitives/textureSlides';

const defaultTextureSettings = {
  id: 'mesh-location-orientation',
  locations: [
    {
      identifier: 1,
      label: 'original',
      orientation: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
      position: [0, 0, 0],
      scale: [1, 1, 1],
      flipY: false,
      flipZ: false,
      reference_point: 'corner',
    },
  ],
  settings: {
    slides: [
      {
        direction: 'x',
        value: 0.5,
      },
      {
        direction: 'y',
        value: 0.5,
      },
      {
        direction: 'z',
        value: 0.5,
      },
    ],
  },
  type: 'slides',
};

const defaultOptions = {
  hideBlackPixel: true,
  keepScalePosition: true,
  filterByValue: true,
  timeEnabled: false,
};

/*
const exampleSettings = {
  v1: {
    "id": "mesh-location-orientation",
    "locations": [
      {
        "identifier": 1,
        "label": "original",
        "orientation": [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
        "position": [-283, -363, 1090],
        "scale": [540, 540, 276],
        "flipY": false,
        "reference_point": "corner"
      }
    ],
    "settings": {
      "slides": [
        {
          "direction": "x",
          "value": 0.5
        },
        {
          "direction": "y",
          "value": 0.5
        },
        {
          "direction": "z",
          "value": 0.45
        }
      ]
    },
    "type": "slides"
  },
  v2: {
    "id": "mesh-location-orientation",
    "locations": [
      {
        "identifier": 1,
        "label": "original",
        "orientation": [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
        "position": [-183, -343, 1034],
        "scale": [520, 520, 235],
        "flipY": false,
        "reference_point": "corner"
      }
    ],
    "settings": {
      "slides": [
        {NIFTI
          "direction": "x",
          "value": 0.5
        },
        {
          "direction": "y",
          "value": 0.5
        },
        {
          "direction": "z",
          "value": 0.45
        }
      ]
    },
    "type": "slides"
  }
}
*/

const GZIP_MAGIC = [0x1f, 0x8b];

async function fetchWholeBuffer(url) {
  const response = await fetch(url);
  const data = await response.arrayBuffer();
  return nifti.isCompressed(data) ? nifti.decompress(data) : data;
}

// Fetch the file and inflate it with the native DecompressionStream while
// it is still downloading. This keeps the inflation off the main thread.
async function fetchStreamedBuffer(url) {
  const response = await fetch(url);
  const reader = response.body.getReader();
  // Read enough to sniff the gzip magic number, the file extension cannot be
  // trusted as the server may have already decoded the content.
  const head = [];
  let headLength = 0;
  let finished = false;
  while (headLength < GZIP_MAGIC.length && !finished) {
    const { done, value } = await reader.read();
    if (done) {
      finished = true;
    } else if (value.length) {
      head.push(value);
      headLength += value.length;
    }
  }
  const magic = [];
  head.forEach((chunk) => chunk.forEach((byte) => magic.length < 2 && magic.push(byte)));
  const isGzip = magic[0] === GZIP_MAGIC[0] && magic[1] === GZIP_MAGIC[1];
  const source = new ReadableStream({
    start(controller) {
      head.forEach((chunk) => controller.enqueue(chunk));
      if (finished) controller.close();
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
      } else {
        controller.enqueue(value);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  const body = isGzip ? source.pipeThrough(new DecompressionStream('gzip')) : source;
  return new Response(body).arrayBuffer();
}

async function fetchNIFTIBuffer(url) {
  if (typeof DecompressionStream !== 'undefined' && typeof ReadableStream !== 'undefined') {
    try {
      return await fetchStreamedBuffer(url);
    } catch (error) {
      // Fall through to the synchronous reader which is more tolerant.
    }
  }
  return fetchWholeBuffer(url);
}

async function readNIFTI(url) {
  const buffer = await fetchNIFTIBuffer(url);
  if (nifti.isNIFTI(buffer)) {
    return { niftiHeader: nifti.readHeader(buffer), buffer };
  }
  return { niftiHeader: undefined, buffer: undefined };
}

function getTypedArrayConstructor(datatypeCode) {
  switch (datatypeCode) {
    case nifti.NIFTI1.TYPE_UINT8:
      return Uint8Array;
    case nifti.NIFTI1.TYPE_INT8:
      return Int8Array;
    case nifti.NIFTI1.TYPE_UINT16:
      return Uint16Array;
    case nifti.NIFTI1.TYPE_INT16:
      return Int16Array;
    case nifti.NIFTI1.TYPE_UINT32:
      return Uint32Array;
    case nifti.NIFTI1.TYPE_INT32:
      return Int32Array;
    case nifti.NIFTI1.TYPE_FLOAT32:
      return Float32Array;
    case nifti.NIFTI1.TYPE_FLOAT64:
      return Float64Array;
    default:
      throw new Error('Unsupported NIfTI data type');
  }
}

// View the voxels in place when possible, copying a whole volume is costly.
function getRawData(niftiHeader, buffer) {
  const TypedArray = getTypedArrayConstructor(niftiHeader.datatypeCode);
  const offset = niftiHeader.vox_offset;
  const bytesPerElement = TypedArray.BYTES_PER_ELEMENT;
  if (Number.isInteger(offset) && offset % bytesPerElement === 0 && offset <= buffer.byteLength) {
    const available = Math.floor((buffer.byteLength - offset) / bytesPerElement);
    const expected = niftiHeader.dims[1] * niftiHeader.dims[2] * niftiHeader.dims[3];
    return new TypedArray(buffer, offset, Math.min(available, expected));
  }
  return new TypedArray(nifti.readImage(niftiHeader, buffer));
}

function convertNiftiToUint8Array(niftiHeader, buffer) {
  const rawData = getRawData(niftiHeader, buffer);

  let min = Infinity;
  let max = -Infinity;

  const len = rawData.length;
  for (let i = 0; i < len; i++) {
    const val = rawData[i];
    if (val < min) min = val;
    if (val > max) max = val;
  }

  // Already spanning the full range, the normalisation will not change it.
  if (rawData instanceof Uint8Array && min === 0 && max === 255) {
    return rawData;
  }

  const uint8Data = new Uint8Array(len);
  const range = max - min;

  // The values are within 0 to 255 by construction and storing into an Uint8Array
  // truncates, adding 0.5 rounds it to the nearest. NaN is stored as 0.
  for (let i = 0; i < len; i++) {
    uint8Data[i] = ((rawData[i] - min) / range) * 255.0 + 0.5;
  }

  return uint8Data;
}

function createSources(niftiHeader, buffer, maskHeader, maskBuffer) {
  if (buffer && niftiHeader?.dims && niftiHeader.dims[0] === 3) {
    const width = niftiHeader.dims[1];
    const height = niftiHeader.dims[2];
    const depth = niftiHeader.dims[3];
    let isRGB = false;
    if (
      niftiHeader.intent_code === 1007 ||
      niftiHeader.intent_code === 1008 ||
      niftiHeader.datatypeCode === 128 ||
      niftiHeader.datatypeCode === 2304
    ) {
      isRGB = true;
    }
    const typedData = convertNiftiToUint8Array(niftiHeader, buffer);
    let maskData = undefined;
    if (maskHeader && maskBuffer) {
      const maskWidth = maskHeader.dims[1];
      const maskHeight = maskHeader.dims[2];
      const maskDepth = maskHeader.dims[3];
      if (maskWidth === width && maskHeight === height && maskDepth === depth) {
        maskData = convertNiftiToUint8Array(maskHeader, maskBuffer);
      }
    }

    return {
      data: typedData,
      maskData: maskData,
      width,
      height,
      depth,
      isRGB,
    };
  }
  return undefined;
}

function getSFormTransformation(header, options) {
  if (header?.affine && header.dims) {
    const affine = header.affine;
    const position = [0, 0, 0];
    const scale = [0, 0, 0];
    position[0] = affine[0][3];
    position[1] = affine[1][3];
    position[2] = affine[2][3];
    scale[0] = affine[0][0] * header.dims[1];
    scale[1] = affine[1][1] * header.dims[2];
    scale[2] = affine[2][2] * header.dims[3];
    if (options.keepScalePosition) {
      scale[0] = Math.abs(scale[0]);
      scale[1] = Math.abs(scale[1]);
      scale[2] = Math.abs(scale[2]);
    }
    return { position, scale };
  }
  return { position: undefined, scale: undefined };
}

function getTransformationFromHeader(header, options) {
  if (header) {
    if (header.sform_code) {
      return getSFormTransformation(header, options);
    }
  }

  return { position: undefined, scale: undefined };
}

function createDataTexture(data, width, height, depth, isRGB) {
  const dataTexture = new THREE.Data3DTexture(data, width, height, depth);
  dataTexture.anisotropy = 4;
  if (!isRGB) {
    dataTexture.format = THREE.RedFormat;
  }
  dataTexture.colorSpace = THREE.NoColorSpace;
  dataTexture.minFilter = THREE.NearestFilter;
  dataTexture.magFilter = THREE.NearestFilter;
  dataTexture.needsUpdate = true;
  return dataTexture;
}

function createTextureArray(sources) {
  if (sources?.data) {
    const tArray = new TextureArray();
    const dataTexutre = createDataTexture(
      sources.data,
      sources.width,
      sources.height,
      sources.depth,
    );
    tArray.setDataTexture(dataTexutre);
    tArray.size = {
      width: sources.width,
      height: sources.height,
      depth: sources.depth,
    };
    tArray.isLoading = false;
    return tArray;
  }
  return undefined;
}

function createTexturePrimitives(niftiHeader, sources, useHeaderInfo, textureSettings, optionsIn) {
  if (sources?.data) {
    const options = { ...defaultOptions };
    if (optionsIn) {
      Object.assign(options, optionsIn);
    }
    const newTexture = new TextureSlides();
    const tArray = createTextureArray(sources);
    if (tArray) {
      newTexture.groupName = 'Images';
      newTexture.morph.renderOrder = 1;
      newTexture.texture = tArray;
      const settings = structuredClone(defaultTextureSettings);
      Object.assign(settings, textureSettings);
      //The following will allow the dimension and upset to be
      //set using the information from the header
      if (useHeaderInfo && niftiHeader) {
        const { position, scale } = getTransformationFromHeader(niftiHeader, options);
        if (position && scale) {
          settings.locations[0].scale = scale;
          settings.locations[0].position = position;
        }
      }
      newTexture.initialise(settings, undefined);
      newTexture.showEdges(0x999999);
      if (sources.maskData && !options.timeEnabled) {
        const maskTexture = createDataTexture(
          sources.maskData,
          sources.width,
          sources.height,
          sources.depth,
          false,
        );
        newTexture.setMask(maskTexture);
      }
      newTexture.setNumberOfChannels(sources.isRGB ? 3 : 1);

      return newTexture;
    }
  }
  return undefined;
}

async function getImagesFromURL(url, maskURL) {
  const [image, mask] = await Promise.all([
    readNIFTI(url),
    maskURL ? readNIFTI(maskURL) : undefined,
  ]);
  const niftiHeader = image.niftiHeader;
  const sources = createSources(niftiHeader, image.buffer, mask?.niftiHeader, mask?.buffer);
  return { sources, niftiHeader };
}

// Number of time frames to download and process at the same time.
const FRAMES_BATCH_SIZE = 4;

async function createPrimitivesFromNIFTI(url, useHeaderInfo, maskURL, textureSettings, optionsIn) {
  let timeEnabled = false;
  let textureP = undefined;
  let firstURL = url;
  if (Array.isArray(url)) {
    firstURL = url[0];
    if (url.length > 1 && optionsIn?.timeEnabled) {
      timeEnabled = true;
    }
  }
  if (typeof firstURL === 'string') {
    const { sources, niftiHeader } = await getImagesFromURL(firstURL, maskURL);
    textureP = createTexturePrimitives(
      niftiHeader,
      sources,
      useHeaderInfo,
      textureSettings,
      optionsIn,
    );
  }
  if (timeEnabled && textureP) {
    for (let i = 1; i < url.length; i += FRAMES_BATCH_SIZE) {
      const tArrays = await Promise.all(
        url.slice(i, i + FRAMES_BATCH_SIZE).map((frameURL) => createTextureFromNIFTI(frameURL)),
      );
      tArrays.forEach((tArray) => textureP.addTextureArray(tArray));
    }
    textureP.timeEnabled = true;
  }

  return textureP;
}

// The mask is only used by the primitives, it is not loaded for a texture.
async function createTextureFromNIFTI(url) {
  const { sources } = await getImagesFromURL(url);
  return createTextureArray(sources);
}

export { createPrimitivesFromNIFTI, createTextureFromNIFTI };
