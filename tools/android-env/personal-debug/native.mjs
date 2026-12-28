// Android can strip debug sections when packaging. Compare the mapped executable
// bytes at their virtual addresses, and check page compatibility on every PT_LOAD.
function executableSegments(elf, machine) {
  if (elf.length < 64 || !elf.subarray(0, 7).equals(Buffer.from([127, 69, 76, 70, 2, 1, 1]))
    || elf.readUInt16LE(16) !== 3 || elf.readUInt16LE(18) !== machine || elf.readUInt16LE(54) !== 56) {
    throw new Error('Unexpected Android shared library');
  }
  const table = Number(elf.readBigUInt64LE(32)), count = elf.readUInt16LE(56);
  if (table < 64 || table + count * 56 > elf.length) throw new Error('Truncated program headers');
  const code = [];
  for (let i = 0; i < count; i++) {
    const p = table + i * 56;
    if (elf.readUInt32LE(p) !== 1) continue;
    const offset = elf.readBigUInt64LE(p + 8), address = elf.readBigUInt64LE(p + 16);
    const length = elf.readBigUInt64LE(p + 32), memory = elf.readBigUInt64LE(p + 40);
    const alignment = elf.readBigUInt64LE(p + 48);
    if (length > memory || offset + length > BigInt(elf.length) || alignment < 16384n
      || (alignment & (alignment - 1n)) !== 0n || address % alignment !== offset % alignment) {
      throw new Error('Invalid or misaligned Android load segment');
    }
    if (elf.readUInt32LE(p + 4) & 1) {
      if (!length) throw new Error('Empty executable segment');
      code.push({ address, bytes: elf.subarray(Number(offset), Number(offset + length)) });
    }
  }
  if (!code.length) throw new Error('Missing executable segment');
  return code;
}

export function verifyAndroidElf(abi, elf) {
  const machine = { 'arm64-v8a': 183, x86_64: 62 }[abi];
  return executableSegments(elf, machine);
}

export function verifyNativeCode(abi, aarLibrary, apkLibrary) {
  const before = verifyAndroidElf(abi, aarLibrary), after = verifyAndroidElf(abi, apkLibrary);
  if (before.length !== after.length || before.some(({ address, bytes }, i) =>
    address !== after[i].address || !bytes.equals(after[i].bytes))) throw new Error(`Packaged ${abi} executable code differs from native input`);
}
