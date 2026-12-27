# yuyu-editor-app（羽瑜影音）

[English](#english)

在本機執行的影片編輯工具，同一份程式包成 Mac、Windows 和 Android 的 App。專案檔是看得懂的 JSON，不需要帳號，也不依賴網路。

## 專案報告

### 能做什麼
- 剪輯：分割、修剪、換順序、變速、倒放、定格、轉場、畫中畫、關鍵影格、圖層、坐標、複製貼上（可以貼到另一支影片）
- 文字與字幕：花字、動畫、最多三組字幕同時出現、SRT 匯入匯出、選一條音軌在本機聽寫成字幕、用 Claude 校對並逐句給建議（自備金鑰，可不用）
- 畫面：濾鏡、調色、特效、貼紙、畫筆、美顏、去背、目標追蹤、畫質修復
- 聲音：影片的聲音自動成一條音軌、配樂、音效、錄旁白、剪掉安靜的段落
- 輸出 720p 或 1080p 的 MP4；整個專案可以打包成 zip 搬到別台裝置

### 組成
| 位置 | 內容 |
|---|---|
| `src/core` | 專案檔、時間軸、字幕等純邏輯，不碰瀏覽器功能 |
| `src/engine` | 解碼、WebGL 合成、聲音、輸出；預覽和輸出走同一條路 |
| `src/ui` | React 介面 |
| `src/platform` | 檔案、語音、金鑰的平台介面，電腦和手機各一份實作 |
| `electron`、`android` | 兩個平台的外殼 |
| `native` | 以 whisper.cpp 做語音辨識，兩個平台共用 |
| `probe` | 檢查一台裝置能不能解碼、合成、輸出的小工具 |

### 隱私
影片和聲音都在裝置上處理。會連網的只有兩件事：下載語音模型，以及使用者填了金鑰之後把字幕文字送去校對。介面本身的連線由內容安全政策擋下。

## 架設 SOP

### 需要的工具
| 工具 | 版本 |
|---|---|
| Node.js | 見 `.nvmrc` |
| CMake | 3.22 以上 |
| Xcode（Mac 版） | 能建置 macOS 13.3 以上的程式 |
| Visual Studio Build Tools（Windows 版） | 2022 以上，勾選「使用 C++ 的桌面開發」；另外要有 Git for Windows |
| Android Studio（Android 版） | 內建的 JDK，加上 `android/variables.gradle` 指定的 SDK 與 NDK 28.2 |

### 開始
```bash
npm install
```
```bash
node node_modules/electron/install.js
```
語音辨識程式，Mac：
```bash
native/build_mac.sh
```
Windows：
```bash
node native/build_win.mjs
```
啟動：
```bash
npm start
```

### 測試
```bash
npm test
```
```bash
npm run typecheck
```
在真正的 App 裡用滑鼠操作（素材資料夾要有測試會用到的檔案，檔名見 `tests/ui/run.mjs`）：
```bash
npx electron tests/ui/run.mjs <輸出資料夾> <素材資料夾> desktop basic
```
電腦比較慢、測試一直逾時的話，把環境變數 `SLOW` 設成 `4` 之類的倍數，等待時間會跟著拉長。

### 建置安裝檔
版本號只寫在 `package.json`，檔案都放在 `release/`。

Mac（Intel 和 Apple 晶片）：
```bash
npm run mac
```
Windows（64 位元，Windows 10 1903 以上）：
```bash
npm run win
```
Android（arm64，Android 10 以上，要先有正式版的簽章）：
```bash
npm run apk
```
Android 版用自己的簽章檔簽章。在 `android/key.properties`（不進版控）寫這四個欄位，`storeFile` 可以是絕對路徑，或相對於 `android/`：
```properties
storeFile=/path/to/yuyu-editor-release.jks
storePassword=
keyAlias=yuyu-editor
keyPassword=
```
沒有這個檔案或少了欄位時會直接停下來，不會改用測試簽章。簽章檔要自己保管好：換了簽章檔，手機上要先移除舊版才能安裝，App 裡的影片會一起刪掉，所以要先把每支影片「整包備份」。

Mac 版沒有 Apple 開發者簽章，第一次開啟要在「系統設定 → 隱私權與安全性」按「強制打開」。

Windows 版也沒有簽章，執行安裝檔時如果跳出「Windows 已保護您的電腦」，按「其他資訊」再按「仍要執行」。

Windows 版附兩份語音辨識程式，會依 CPU 自動選擇。沒有 AVX2 的 CPU（例如較舊的 Pentium、Celeron）也能聽寫，但速度會慢很多，建議用最小的模型。

---

## English

A video editor that runs entirely on your own device, packaged for Mac, Windows and Android from one code base. Projects are readable JSON files; there is no account and no server.

### Project Report
- Editing: split, trim, reorder, speed, reverse, freeze, transitions, picture-in-picture, keyframes
- Layers, exact coordinates, copy and paste between projects
- Text and captions: styles, animation, up to three caption tracks at once, SRT, on-device speech recognition from the audio track you pick, optional correction with Claude (bring your own key)
- Picture: filters, colour, effects, stickers, drawing, retouching, background removal, tracking, restoration
- Sound: music, effects, voice-over, silence removal
- Exports 720p or 1080p MP4; a whole project can be packed into a zip and moved to another device

`src/core` holds pure logic, `src/engine` decoding, WebGL compositing, audio and export, `src/ui` the React interface, `src/platform` the per-platform file, speech and key access, `native` the whisper.cpp wrapper shared by both platforms.

Media never leaves the device. The only network use is downloading speech models and, if a key is set, sending caption text for correction.

### Setup Guide
Requires the Node.js version in `.nvmrc`, CMake 3.22+, Xcode for the Mac build, Visual Studio Build Tools 2022+ (C++ desktop workload) and Git for Windows for the Windows build, and Android Studio with NDK 28.2 for the Android build.

```bash
npm install
```
```bash
node node_modules/electron/install.js
```
Speech program, on Mac:
```bash
native/build_mac.sh
```
On Windows:
```bash
node native/build_win.mjs
```
Then:
```bash
npm start
```
Tests: `npm test`. Mac installers: `npm run mac`. Windows installer (64-bit, Windows 10 1903+): `npm run win`. Android APK (needs your own release signing): `npm run apk`. Output goes to `release/`.

The Android build is signed with your own key. Put these four fields in `android/key.properties` (not tracked by git); `storeFile` is an absolute path, or relative to `android/`:
```properties
storeFile=/path/to/yuyu-editor-release.jks
storePassword=
keyAlias=yuyu-editor
keyPassword=
```
The build stops if the file or a field is missing; it never falls back to the debug key. Keep the signing key safe: an app signed with a different key can only be installed after removing the old one, which also deletes the projects stored in the app, so back up every project first.

The Windows installer is unsigned: if SmartScreen appears, choose More info, then Run anyway. Speech recognition picks an AVX2 or a basic build to match the CPU; without AVX2 it works but is much slower.
