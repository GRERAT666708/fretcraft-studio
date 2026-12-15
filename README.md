<div align="center">

# FretCraft Studio

**纯前端吉他视频智能扒谱 · 三档难度分级改编 · 动态实时指板工作台**

无需后端服务器、无需安装任何插件，上传演奏视频或音频，全程在浏览器本地完成音轨分离、AI 复音转谱、入门 / 中等 / 大师三档改编、真实吉他多采样试听与多格式导出。

[![Live Demo](https://img.shields.io/badge/在线体验-GitHub%20Pages-c85a17?style=for-the-badge)](https://grerat666708.github.io/fretcraft-studio/)
[![Zero Build](https://img.shields.io/badge/架构-零构建纯静态_HTML/ESM-15803d?style=for-the-badge)](#零构建部署到-github-pages)
[![Local AI](https://img.shields.io/badge/本地_AI-Spotify_Basic_Pitch_TF.js-14171f?style=for-the-badge)](#技术架构)
[![Unit Tests](https://img.shields.io/badge/自动化测试-20/20_Passing-0284c7?style=for-the-badge)](https://grerat666708.github.io/fretcraft-studio/tests/test.html)

**[立即打开在线工具 → https://grerat666708.github.io/fretcraft-studio/](https://grerat666708.github.io/fretcraft-studio/)**

</div>

---

## 界面示意图

### 1. 极简清透浅色画廊首屏 & 波形局部框选扒谱
> 支持拖拽上传 MP4 / MOV / WebM / MP3 / WAV / M4A，自动分离音轨并渲染波形；长 MV 可直接拖拽框选副歌或 Solo 片段点击 **「仅扒当前选区」** 提速 5~10 倍，同时内置 3 首演示曲目一键试听体验。

![FretCraft Studio 首屏与波形局部选区](./docs/screenshots/01-hero-waveform.png)

### 2. 动态实时玫瑰木指板 + Guitar Pro 级纸质六线谱（大师版）
> 播放时实时亮起当前左手把位框、发光按弦音名与推/滑/击/勾技巧标记、弦振动动画与下一拍预告点；下方纸质六线谱按小节密度自适应排版防重叠，带标准按拍连尾梁与扫弦箭头，底部磨砂玻璃悬浮条随时一键试听。

![动态实时吉他指板与大师版纸质六线谱](./docs/screenshots/02-master-fretboard-tab.png)

### 3. 一键切换「入门 / 中等 / 大师」三档改编 & 在线点击改谱
> 同一首高难独奏（实测 76 分大师级）一键切换为 **入门版（29 分）**，自动折叠至开放把位、大横按 `F` 自动替换为开放指型并给出 5 轴对比与智能变调夹（Capo）建议；点击任意品位数字即可在线 **同音换弦 / 改品 / 删错音 / 撤销**。

![入门版难度对比与在线音符微调](./docs/screenshots/03-beginner-editor.png)

### 4. 本地曲库（IndexedDB）· 工程备份 & 轻量分享链接
> 扒谱与手动微调后自动草稿保存至浏览器本地 **「我的曲库」**（支持收藏、重命名、检索、附带 22kHz 压缩原音开关、导出轻量 `.fretcraft.json` 工程文件以及一键生成 `#fc=...` 压缩谱面分享链接）。

![本地曲库滑出抽屉与工程持久化](./docs/screenshots/04-library-drawer.png)

### 5. 复杂乐队 MV 混合双引擎 4 轨音轨分离与混音台
> 内置零下载离线 4 轨立体声频谱分离，并支持按需加载 **ONNX 深度 AI 音轨分离（WebGPU/WASM，自动缓存至 IndexedDB 或导入本地 `.onnx`）**；分离出 **吉他 / 人声 / 鼓组 / 贝斯** 后支持实时 Solo/Mute 同步试听、分轨导出 WAV，并一键将纯净吉他轨送入 Basic Pitch 扒谱。

![4 轨音轨分离与交互式混音台](./docs/screenshots/05-stem-mixer.png)

### 6. 手机 / 平板竖屏深度触控 & 谱架专注模式
> 手机竖屏自动重排为单/双小节清晰大字六线谱、自动跟手横移指板、波形独立橘色 A/B 触控手柄、双行毛玻璃底部播放条（适配 iOS 安全区），并支持一键进入 **「谱架专注模式」**（自动启用 Screen Wake Lock 保持屏幕常亮）。

<p align="center">
  <img src="./docs/screenshots/06-mobile-portrait.png" alt="手机竖屏深度触控与谱架模式" width="360" />
</p>

---

## 核心特性

- **视频自动分离音频 & 波形局部扒谱**
  - 基于原生 Web Audio API 直接从视频与音频中分离音轨，全程本地运行不上传服务器；
  - 支持下载分离后的 16-bit `.wav` 音频，支持波形拖拽框选任意片段 **「仅扒当前选区」** 与 A-B 循环练习。
- **高精度本地 AI 复音扒谱（零外网 CDN 依赖）**
  - 仓库离线内置 TensorFlow.js（`vendor/tf.min.js`）与 Spotify Basic Pitch 轻量权重（`models/basic-pitch/`），并内置纯 JS DSP 极速兜底引擎；
  - 专为吉他优化的解码后处理：**持续余震串扰门控（Sustain-Continuation Gate）**、2~5 次倍频程泛音与半音串扰抑制、Krumhansl-Schmuckler 调性检测、扫弦聚合与防拍位漂移量化；
  - 可选场景预设（`纯吉他 / 指弹`、`弹唱去人声`、`完整乐队 / MV + HPSS 抑鼓`）与折叠式高级调参抽屉（起音灵敏度、音域过滤、最短音符去噪）。
- **和弦手型锚定把位求解 + 5 维度难度诊断 & 三档改编**
  - 自动识别每小节和弦并渲染 SVG 和弦图；Viterbi 动态规划指板求解器以当前小节和弦手型为锚点规划 6 弦品位与技巧（`h` / `p` / `s` / `b` / 横按）；
  - 5 轴综合难度诊断（左手跨度与横按 / 高把位与换把 / 复音密度 / 速度节奏 / 技巧复杂度）+ 智能 Capo 推荐；
  - 一键切换 **入门版（0–4品开放把位、去横按）** / **中等版（标准弹唱与指弹）** / **大师版（忠实还原完整复音）**。
- **真实吉他多采样音源 + 动态指板跟弹 + 在线微调与导出**
  - 离线内置 45 个真实录音吉他多音区采样（钢弦木吉他 / 古典尼龙弦 / 清音电吉他，合计仅 796 KB），叠加立体声木质录音室卷积混响、自然和弦扫弦微时差（Strum Roll）与强弱拍力度动态；
  - 支持点击指板任意品位直接弹响、**「吸顶跟弹」**、5 种常用调弦与 Capo 0–7 实时重排；
  - 支持点击六线谱音符在线微调（同音换高/低弦、品位增减、技巧修改、删错音、多步撤销）；
  - 支持导出 `.wav`、ASCII `.txt`、`.mid`、`.musicxml`（可直接导入 Guitar Pro 7/8 与 MuseScore）以及白底黑字打印 / PDF。
- **本地曲库 & 工程持久化 + 一键分享**
  - 顶栏滑出式 **「我的曲库」** 基于 IndexedDB 持久化存储谱面、手动微调与可选压缩原音（默认开启），改谱自动草稿保存，支持搜索、收藏、改名与本地空间占用统计；
  - 支持导出/导入几十 KB 的轻量级 `.fretcraft.json` 工程备份文件，以及一键生成 `#fc=...` 压缩吉他谱分享链接（打开链接即可直接真琴试听看谱）。
- **复杂乐队 MV 混合双引擎 4 轨音轨分离**
  - **内置离线 4 轨频谱分离**：零下载、纯浏览器立体声 STFT + 2D HPSS + 中置声道分解，秒级分离吉他/伴奏、人声、鼓组与贝斯；
  - **按需 ONNX 深度 AI 分离**：首次选用时按需加载 `onnxruntime-web`（优先 WebGPU / 兼容单线程 WASM，无需 COOP/COEP 头）与 HTDemucs ONNX 权重并缓存至 IndexedDB，同时支持导入本地 `.onnx` 模型文件，断网自动优雅回退；
  - 交互式 4 轨混音台支持 Solo/Mute/音量调节、分轨 WAV 导出、长 MV 自动片段提示及一键「用纯净吉他轨扒谱」。
- **手机 / 平板竖屏深度触控 & 谱架专注模式**
  - 波形区提供橘色可拖 A/B 触控手柄与「设起点 A / 设终点 B」快捷定位按钮；
  - 竖屏六线谱按屏宽自适应排版，动态指板播放时自动平滑跟手横移并可一键折叠，触屏点选音符弹出悬浮微调条，底部精简为双行毛玻璃播放条；
  - 一键切换 **「谱架专注模式」** 隐藏非练琴元素，并调用浏览器 Screen Wake Lock 自动保持屏幕常亮。

---

## 技术架构

```mermaid
flowchart LR
    A["视频 / 音频上传<br/>或内置演示曲目"] --> B["Web Audio 抽音<br/>+ 选区截取"]
    B --> C["吉他带通 / 去人声<br/>/ HPSS 抑鼓"]
    C --> D["本地 Basic Pitch TF.js<br/>(纯 JS DSP 兜底)"]
    D --> E["余震门控 + 泛音去噪<br/>+ 调性与和弦识别"]
    E --> F["和弦锚定 Viterbi 把位求解<br/>+ 5维难度与三档改编"]
    F --> G["动态玫瑰木指板<br/>+ Guitar Pro 纸质六线谱"]
    F --> H["真琴多采样 + 混响试听<br/>+ 多格式导出"]
```

---

## 零构建部署到 GitHub Pages

本项目为纯原生静态目录（HTML + CSS + ES Modules + 本地模型与采样），无需 Node/npm 编译：

1. Fork 或推送本仓库到你的 GitHub 账号。
2. 打开仓库 **Settings → Pages**。
3. **Source** 选择 `Deploy from a branch`，Branch 选择 `main` 与 `/ (root)`，点击 **Save** 即可上线。

## 本地预览与自动化测试

由于浏览器原生 ES Modules 与本地模型 `fetch` 需要 HTTP 协议，请在项目根目录启动任意静态服务器：

```bash
python3 -m http.server 8765
```

- 主应用：`http://localhost:8765/`
- 20 项浏览器自动化单元测试：`http://localhost:8765/tests/test.html`（线上版：[在线运行测试](https://grerat666708.github.io/fretcraft-studio/tests/test.html)）

## 后续路线图（Roadmap）

- [x] 浏览器本地「我的扒谱曲库」（IndexedDB）、`.fretcraft.json` 工程导入/导出与轻量链接分享
- [x] 移动端 / 平板竖屏触控深度优化与谱架专注模式（Wake Lock）
- [x] 复杂多乐器 MV 的混合双引擎 4 轨音轨分离（内置离线频谱 + 按需 ONNX AI）与分轨混音台
- [ ] 练琴增强：4 拍预备拍（Count-in）、A-B 循环自动递增提速与内置麦克风吉他调音器
- [ ] 小节和弦名在线编辑与弹唱歌词时间轴
