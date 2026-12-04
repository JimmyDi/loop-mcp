const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pngMetadataChunks = new Set(["eXIf", "tEXt", "zTXt", "iTXt"]);

const pngMetadata = (data) => {
  for (let offset = 8; offset + 12 <= data.length; ) {
    const size = data.readUInt32BE(offset);
    const type = data.toString("ascii", offset + 4, offset + 8);
    offset += size + 12;
    if (offset > data.length) break;
    if (pngMetadataChunks.has(type)) return true;
    if (type === "IEND" && offset === data.length) return false;
  }
  throw new Error("Unverifiable PNG");
};

const webpMetadata = (data) => {
  const end = data.readUInt32LE(4) + 8;
  if (end !== data.length) throw new Error("Unverifiable WebP");
  let offset = 12;
  while (offset + 8 <= end) {
    const type = data.toString("ascii", offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    offset += 8 + size + (size % 2);
    if (offset > end) break;
    if (type === "EXIF" || type === "XMP ") return true;
  }
  if (offset !== end) throw new Error("Unverifiable WebP");
  return false;
};

const jpegMetadata = (data) => {
  let offset = 2;
  while (offset + 1 < data.length) {
    if (data[offset++] !== 0xff) break;
    while (data[offset] === 0xff) offset += 1;
    const marker = data[offset++];
    if (marker === 0xd9) {
      if (offset === data.length) return false;
      break;
    }
    if (offset + 2 > data.length) break;
    const size = data.readUInt16BE(offset);
    if (size < 2 || offset + size > data.length) break;
    // APP1 is EXIF/XMP, APP13 is Photoshop/IPTC, COM is arbitrary text.
    if (marker === 0xe1 || marker === 0xed || marker === 0xfe) return true;
    offset += size;
    if (marker === 0xda) {
      offset = data.indexOf(0xff, offset);
      while (
        offset !== -1 &&
        (data[offset + 1] === 0 || (data[offset + 1] >= 0xd0 && data[offset + 1] <= 0xd7))
      ) {
        offset = data.indexOf(0xff, offset + 2);
      }
      if (offset === -1) break;
    }
  }
  throw new Error("Unverifiable JPEG");
};

export const imageMetadata = (path, data) => {
  if (data.subarray(0, 8).equals(pngSignature)) return pngMetadata(data);
  if (data[0] === 0xff && data[1] === 0xd8) return jpegMetadata(data);
  if (data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP") {
    return webpMetadata(data);
  }
  if (/\.(?:png|webp|jpe?g)$/i.test(path)) throw new Error("Unverifiable image");
  return false;
};
