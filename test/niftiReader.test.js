import { describe, it, expect, vi, afterEach } from 'vitest';
import { gzipSync } from 'fflate';
import { createPrimitivesFromNIFTI, createTextureFromNIFTI } from '../src/loaders/niftiReader';

const HEADER_SIZE = 352;
const dims = [4, 3, 2];
const count = dims[0] * dims[1] * dims[2];

const types = {
  uint8: { code: 2, TypedArray: Uint8Array },
  int16: { code: 4, TypedArray: Int16Array },
  float32: { code: 16, TypedArray: Float32Array },
};

//Minimal little endian NIfTI-1 file holding a 3D volume.
function createNIFTI(typeName, values) {
  const { code, TypedArray } = types[typeName];
  const voxels = new TypedArray(values);
  const bytes = new Uint8Array(HEADER_SIZE + voxels.byteLength);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 348, true);
  [3, ...dims, 1, 1, 1, 1].forEach((dim, i) => view.setInt16(40 + i * 2, dim, true));
  view.setInt16(70, code, true);
  view.setInt16(72, TypedArray.BYTES_PER_ELEMENT * 8, true);
  for (let i = 0; i < 8; i++) view.setFloat32(76 + i * 4, 1, true);
  view.setFloat32(108, HEADER_SIZE, true);
  bytes.set([0x6e, 0x2b, 0x31, 0x00], 344);
  bytes.set(new Uint8Array(voxels.buffer), HEADER_SIZE);
  return bytes;
}

//The normalisation used before the loader was optimised.
function referenceConversion(values) {
  let min = Infinity;
  let max = -Infinity;
  values.forEach((val) => {
    if (val < min) min = val;
    if (val > max) max = val;
  });
  const range = max - min;
  return Uint8Array.from(values, (val) => {
    const normalised = Math.max(0.0, Math.min(1.0, (val - min) / range));
    return Math.round(normalised * 255.0);
  });
}

function stubFetch(files) {
  const fetchMock = vi.fn(async (url) => new Response(files[url]));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const samples = {
  int16: Array.from({ length: count }, (_, i) => ((i * 37) % 1000) - 300),
  float32: Array.from({ length: count }, (_, i) => Math.sin(i) * 12.5 + (i === 5 ? NaN : 0)),
  uint8: Array.from({ length: count }, (_, i) => 10 + i * 3),
  'uint8 full range': Array.from({ length: count }, (_, i) =>
    i === 0 ? 0 : i === 1 ? 255 : i * 7,
  ),
};

describe('niftiReader', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  Object.entries(samples).forEach(([name, values]) => {
    const typeName = name.split(' ')[0];
    const stored = Array.from(new types[typeName].TypedArray(values));
    [false, true].forEach((compressed) => {
      it(`converts ${name} ${compressed ? 'gzipped ' : ''}volume as before`, async () => {
        const file = createNIFTI(typeName, values);
        stubFetch({ 'image.nii': compressed ? gzipSync(file) : file });
        const tArray = await createTextureFromNIFTI('image.nii');
        expect(tArray.size).toEqual({ width: dims[0], height: dims[1], depth: dims[2] });
        expect(Array.from(tArray.imageData)).toEqual(Array.from(referenceConversion(stored)));
      });
    });
  });

  it('returns undefined for a file that is not NIfTI', async () => {
    stubFetch({ 'image.nii': new Uint8Array(400) });
    expect(await createTextureFromNIFTI('image.nii')).toBeUndefined();
  });

  it('loads the mask once for a time series and keeps the frame order', async () => {
    const urls = [];
    const files = { 'mask.nii.gz': gzipSync(createNIFTI('uint8', samples.uint8)) };
    const expected = [];
    for (let i = 0; i < 7; i++) {
      const values = samples.int16.map((val) => (val * (i + 1)) % 500);
      urls.push(`frame${i}.nii.gz`);
      files[urls[i]] = gzipSync(createNIFTI('int16', values));
      expected.push(Array.from(referenceConversion(values)));
    }
    const fetchMock = stubFetch(files);
    const primitives = await createPrimitivesFromNIFTI(urls, true, 'mask.nii.gz', undefined, {
      timeEnabled: true,
    });
    expect(primitives.timeEnabled).toBe(true);
    expect(primitives.textureList.map((tArray) => Array.from(tArray.imageData))).toEqual(expected);
    const requested = fetchMock.mock.calls.map((call) => call[0]);
    expect(requested.filter((url) => url === 'mask.nii.gz').length).toBe(1);
    expect(requested.length).toBe(urls.length + 1);
  });
});
