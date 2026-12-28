import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { debugEnvironment } from './isolation.mjs';
import { verifyAndroidElf } from './native.mjs';

// Test the stock CMake ABI sources without invoking a build scheduler or executing Android code.
if (process.platform !== 'win32' || process.argv.length !== 2) throw new Error('Expected the Windows NDK probe without arguments');
const scratch = resolve(import.meta.dirname, '../../../.tmp');
mkdirSync(scratch, { recursive: true });
if (realpathSync.native(scratch) !== scratch) throw new Error('Unexpected scratch location');
const root = mkdtempSync(join(scratch, 'cet078-ndk-'));
console.log('Private ABI probe', root);
const env = debugEnvironment(root, 'D:/dev/jdk-17', 'D:/dev/android-sdk', '', '');
for (const dir of [env.HOME, env.TEMP]) mkdirSync(dir);
const llvm = join(env.ANDROID_HOME, 'ndk/27.1.12297006/toolchains/llvm/prebuilt/windows-x86_64');
const modules = join(env.ANDROID_HOME, 'cmake/3.22.1/share/cmake-3.22/Modules');
for (const [abi, target] of [['arm64-v8a', 'aarch64-none-linux-android24'], ['x86_64', 'x86_64-none-linux-android24']]) {
  for (const [name, compiler] of [['CMakeCCompilerABI.c', 'clang.exe'], ['CMakeCXXCompilerABI.cpp', 'clang++.exe']]) {
    const out = join(root, `${abi}-${name}.elf`);
    const flags = [`--target=${target}`, `--sysroot=${join(llvm, 'sysroot')}`, '-g', '-DANDROID', '-fdata-sections',
      '-ffunction-sections', '-funwind-tables', '-fstack-protector-strong', '-no-canonical-prefixes',
      '-D__BIONIC_NO_PAGE_SIZE_MACRO', '-D_FORTIFY_SOURCE=2', '-Wformat'];
    for (const args of [['-fPIE', '-c', join(modules, name), '-o', out + '.o'],
      ['-Wl,-z,max-page-size=16384', '-Wl,--build-id=sha1', '-Wl,--no-rosegment', '-Wl,--no-undefined-version',
        '-Wl,--fatal-warnings', '-Wl,--no-undefined', out + '.o', '-o', out]]) {
      const child = spawnSync(join(llvm, 'bin', compiler), [...flags, ...args], {
        cwd: root, env, stdio: ['ignore', 'inherit', 'inherit'], timeout: 60000,
      });
      if (child.status !== 0) throw child.error ?? new Error(`NDK probe failed for ${abi} ${name}`);
    }
    const elf = readFileSync(out);
    verifyAndroidElf(abi, elf);
    if (!elf.includes('INFO:sizeof_dptr[08]') || !elf.includes('INFO:byte_order[LITTLE_ENDIAN]')) throw new Error('Unexpected compiler ABI');
    console.log('Verified Android ABI and 16 KiB load alignment', abi, name, elf.length);
  }
}
