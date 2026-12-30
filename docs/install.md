# 首次安装与换机

目标平台为 macOS。将框架源码放入独立的项目目录，保留 `package-lock.json`。有私有仓库访问权时可使用 GitHub 的 Code 菜单复制克隆地址，也可把已验证的源码归档解压到新电脑。无需拷贝本机的依赖、模型、配置、数据库或客户项目。

在项目根目录运行以下命令。

```sh
bash scripts/install.sh
.runtime/bin/node core/cli.mjs doctor
```

首次安装需要联网。要同时安装可选的本地 Whisper Small 模型，可将首条命令换成 `bash scripts/install.sh --speech`。已安装基础环境后，可单独执行 `.runtime/bin/node core/cli.mjs setup-speech`，详见[语音与节拍](speech.md)。模型未准备好时无法自动生成语音转写。

如果终端本身没有 Node，可在本次终端会话执行 `export PATH="$PWD/.runtime/bin:$PATH"`，这样文档里的 `node` 和 `npm` 可以直接使用，不需改 shell 启动文件。打开本项目的 Codex 对话时，确保 Codex 已有访问指定素材目录的权限。Apple Vision 使用本机 Swift 工具链，缺少时可使用基础画面分析。系统开发工具和外部账户授权由用户管理。

## 安装范围

- 默认数据根目录为 `$HOME/Movies/AI-Video-Editor`，工程、导出、数据库、缓存、资源和 OpenFilm 配置均在该目录下。若需要独立的测试环境，在安装和每次启动前将 `AVE_HOME` 设为同一个新建的绝对数据路径。不要指向根目录、源码目录或素材目录。
- `.runtime/bin` 提供项目专用的工具入口。本机已有 Node 26.13.1 和 npm 时使用链接，否则从 [Node 官方发行目录](https://nodejs.org/dist/v26.13.1/) 下载当前 Mac 架构对应的发行包，按脚本固定的 SHA-256 校验后解压到项目。SQLite 使用 Node 内置模块。
- 本机 FFmpeg 需通过 H.264、AAC 与帧率模式检测。FFprobe 需能运行。缺失或检测失败时，安装脚本从 npm 获取 [FFmpeg](https://www.npmjs.com/package/@seankit/ffmpeg) 和 [FFprobe](https://www.npmjs.com/package/@seankit/ffprobe) 的 macOS 平台包 9.0.2，逐包核对 SHA-512，仅读取相应可执行文件。二进制留在本机，分发时请遵循各包许可。
- `npm ci --ignore-scripts --no-audit --no-fund` 会重建本项目的 `node_modules`。安装前先结束本项目的剪辑和渲染任务。OpenFilm 固定为 0.6.1。[Playwright](https://playwright.dev/docs/browsers) 在数据目录的 `Cache/browsers` 内安装 Chromium Headless Shell 及其辅助程序，并启动一次无头浏览器以验证环境。npm 下载缓存使用 `Cache/npm`。
- 只有独立 Git 根目录且存在可执行的 `.githooks/pre-commit` 时，安装器才尝试启用仓库级 hooksPath。已有其他 hooksPath 的配置会保留。此时请在原钩子中加入提交检查，或在提交前手动执行 `.runtime/bin/node scripts/guard.mjs`。源码归档没有 Git 元数据时会跳过此步。

网络中断后可再次运行安装命令。若报告哈希不匹配、已有工具冲突或目录链接冲突，请核查来源和路径。不要跳过校验，也不要为此修改系统安全设置。换机器应重新安装，避免沿用指向旧电脑的工具链接。

## 验证记录

在同一台 Apple Silicon Mac 的两个新目录分别验证。每次仅复制安装与冒烟测试所需的白名单源文件，使用全新的 `AVE_HOME`、npm 缓存和浏览器目录。数据路径包含中文、空格和井号。两次都从 npm 联网安装 25 个包。Chromium 156.0.8078.4 复用已下载并校验的官方压缩包，通过临时回环地址交由 Playwright 重新安装，辅助程序 FFmpeg v1013 由 Playwright 在线下载。

| 验证方式 | 安装 | 冒烟测试总耗时 | 其中渲染与检查 |
| --- | ---: | ---: | ---: |
| 复用已有 Node 26.13.1 和 FFmpeg / FFprobe 9.0.2 | 26.885 秒 | 4.539 秒 | 2.394 秒 |
| PATH 仅含系统基础目录，自动下载并校验 Node、FFmpeg 和 FFprobe | 63.052 秒 | 4.850 秒 | 2.385 秒 |

两次均运行 `.runtime/bin/node scripts/smoke.mjs`，生成合成源片、引用两个原片区间，导出 640 × 360、30 fps、2 秒、带音轨的 H.264 MP4，完成解码检查、Studio 重开和 0.4 秒预览帧检查。验证结束后关闭了这两次临时测试启动的 Studio。

这些结果对应同机隔离安装和合成样本。没有验证第二台电脑、Intel Mac、全新系统账号、私有仓库授权流程或完整 Chromium 压缩包的重新联网下载。两份测试副本均未带 Git 元数据，也未启用可选语音模型。
