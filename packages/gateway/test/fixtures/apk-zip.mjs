import { crc32, deflateRawSync } from 'node:zlib';

function chunk(type, headerSize, size) {
  const bytes = Buffer.alloc(size);
  bytes.writeUInt16LE(type);
  bytes.writeUInt16LE(headerSize, 2);
  bytes.writeUInt32LE(size, 4);
  return bytes;
}

export function binaryManifest(root = 'manifest', versionCode, { major, versionCodeId = 0x0101021b } = {}) {
  const strings = [root, 'package', 'dev.dshmobile.fixture', 'application', 'android', 'http://schemas.android.com/apk/res/android',
    'versionCode', 'versionCodeMajor'];
  const values = strings.map(value => Buffer.concat([Buffer.from([value.length, value.length]), Buffer.from(value + '\0')]));
  const stringsStart = 28 + 4 * values.length;
  const unpadded = stringsStart + values.reduce((total, value) => total + value.length, 0);
  const pool = chunk(1, 28, (unpadded + 3) & ~3);
  pool.writeUInt32LE(values.length, 8);
  pool.writeUInt32LE(0x100, 16);
  pool.writeUInt32LE(stringsStart, 20);
  let position = stringsStart;
  for (const [index, value] of values.entries()) {
    pool.writeUInt32LE(position - stringsStart, 28 + index * 4);
    value.copy(pool, position);
    position += value.length;
  }
  const node = (type, name, size) => {
    const bytes = chunk(type, 16, size);
    bytes.writeUInt32LE(1, 8);
    bytes.writeUInt32LE(0xffffffff, 12);
    bytes.writeUInt32LE(0xffffffff, 16);
    bytes.writeUInt32LE(name, 20);
    return bytes;
  };
  const start = (name, attributes) => {
    const bytes = node(0x102, name, 36 + attributes * 20);
    bytes.writeUInt16LE(20, 24);
    bytes.writeUInt16LE(20, 26);
    bytes.writeUInt16LE(attributes, 28);
    return bytes;
  };
  const versions = [[6, versionCode, versionCodeId], [7, major, 0x01010576]].filter(([, value]) => value !== undefined);
  const manifest = start(0, 1 + versions.length);
  manifest.writeUInt32LE(0xffffffff, 36); // package has no namespace
  manifest.writeUInt32LE(1, 40);
  manifest.writeUInt32LE(2, 44);
  manifest.writeUInt16LE(8, 48);
  manifest[51] = 3; // TYPE_STRING
  manifest.writeUInt32LE(2, 52);
  const contents = [manifest, start(3, 0), node(0x103, 3, 24), node(0x103, 0, 24)];
  if (versions.length > 0) {
    const resourceMap = chunk(0x180, 8, 8 + strings.length * 4);
    for (const [index, [name, value, resourceId]] of versions.entries()) {
      const offset = 56 + index * 20;
      manifest.writeUInt32LE(5, offset); // android namespace URI
      manifest.writeUInt32LE(name, offset + 4);
      manifest.writeUInt32LE(0xffffffff, offset + 8);
      manifest.writeUInt16LE(8, offset + 12);
      manifest[offset + 15] = 0x10; // TYPE_INT_DEC
      manifest.writeUInt32LE(value, offset + 16);
      resourceMap.writeUInt32LE(resourceId, 8 + name * 4);
    }
    const namespace = (type) => {
      const bytes = node(type, 5, 24);
      bytes.writeUInt32LE(4, 16);
      return bytes;
    };
    contents.unshift(resourceMap, namespace(0x100));
    contents.push(namespace(0x101));
  }
  const body = Buffer.concat([pool, ...contents]);
  const header = chunk(3, 8, 8);
  header.writeUInt32LE(header.length + body.length, 4);
  return Buffer.concat([header, body]);
}

// ZIP with representative Android binary XML, for format and byte-distribution tests.
export function fakeApk(text, { manifest = binaryManifest(), deflated = false, dataDescriptor = false } = {}) {
  const name = Buffer.from('AndroidManifest.xml');
  const comment = Buffer.from(text);
  const data = deflated ? deflateRawSync(manifest) : manifest;
  const crc = crc32(manifest);
  const flags = dataDescriptor ? 8 : 0;
  const method = deflated ? 8 : 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(flags, 6);
  local.writeUInt16LE(method, 8);
  if (!dataDescriptor) {
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(manifest.length, 22);
  }
  local.writeUInt16LE(name.length, 26);
  const descriptor = Buffer.alloc(dataDescriptor ? 16 : 0);
  if (dataDescriptor) {
    descriptor.writeUInt32LE(0x08074b50);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(data.length, 8);
    descriptor.writeUInt32LE(manifest.length, 12);
  }
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(flags, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(manifest.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length + descriptor.length, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([local, name, data, descriptor, central, name, end, comment]);
}
