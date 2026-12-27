// 建置 Windows 用的語音辨識程式：build/native/yuyu_speech-x64.exe，和比較快、但要 CPU 支援 AVX2 的 yuyu_speech_avx2-x64.exe。
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const here = import.meta.dirname;
const run = (command, args) => execFileSync(command, args, { cwd: here, stdio: 'inherit' });
// Windows 的終端機不一定找得到 sh，用 Git 內附的。不能透過 git alias 執行，否則 fetch.sh 會動到這個專案自己的 repo。
run(join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../bin/sh.exe'), ['fetch.sh']);
mkdirSync(join(here, '../build/native'), { recursive: true });
/** 執行檔會公開，裡面不能有這台電腦的帳號名稱。用位元組比對，不分大小寫和斜線的方向。 */
const bytes = (data) => Buffer.from(data).toString('latin1').toLowerCase().replaceAll('\\', '/');
const home = bytes(homedir());
for (const [name, fast] of [['yuyu_speech', 'OFF'], ['yuyu_speech_avx2', 'ON']]) {
  const out = join(here, `../dist/native-win-${name}`);
  run('cmake', ['-S', '.', '-B', out, '-A', 'x64', '-DGGML_SSE42=ON', ...['AVX', 'AVX2', 'FMA', 'F16C', 'BMI2'].map((x) => `-DGGML_${x}=${fast}`)]);
  run('cmake', ['--build', out, '--config', 'Release', '--target', 'yuyu_speech', '--parallel', '6', '--', '-verbosity:quiet', '-consoleLoggerParameters:ErrorsOnly']);
  const program = join(out, 'Release/yuyu_speech.exe');
  if (bytes(readFileSync(program)).includes(home)) throw new Error(`${name} 裡有使用者資料夾的路徑，刪掉 ${out} 再建一次；還是有的話，看 CMakeLists.txt 的 /d1trimfile`);
  copyFileSync(program, join(here, `../build/native/${name}-x64.exe`));
}
