# AI-Video-Editor

在 Mac 上把授权素材剪成可编辑的 OpenFilm 工程和 MP4。正常使用只需给素材目录和剪辑意图。项目内的 Codex 负责理解开放式任务，本地命令能独立完成常见中文剪辑、追加、定点返修、审片和导出。离线命令使用规则、Vision、Whisper 和镜头规划器。任意人物、情绪及复杂事件仍需核实。

## 第一次使用

新电脑可从[公开仓库](https://github.com/yin135714-code/AI-Video-Editor)获取源码。已有本地副本时直接进入其目录，跳过克隆。

```bash
git clone https://github.com/yin135714-code/AI-Video-Editor.git "$HOME/Projects/AI-Video-Editor"
cd "$HOME/Projects/AI-Video-Editor"
```

在项目根目录执行一次。下载的模型和运行文件留在这台电脑。

```bash
bash scripts/install.sh --speech
bash scripts/editor.sh doctor
bash scripts/editor.sh
```

在本机对话里先输入具体素材子目录，再输入需求。可直接把文件夹拖到终端。首轮会打印项目编号。用同一个编号追加、返修和查询历史。输入 `打开` 查看最近交付的工程，`继续` 恢复上次批次，`退出` 结束对话。

也可用 Codex 桌面端打开这个仓库，开一个新会话，说“用这个目录的素材剪两条不同感觉的短片”，附上电脑上的具体目录。仓库里的 [AGENTS.md](AGENTS.md) 提供执行步骤。已安装 Codex CLI 时可在仓库中运行以下入口，额外写入范围只包含独立数据根目录。

```bash
bash scripts/chat.sh
```

Codex 的登录、账号额度及对话上下文按用户现有服务设置处理。只需要本机处理时，选 `bash scripts/editor.sh`。本机入口不会把素材提交给在线模型。不要把私人素材、原话、密钥或未经授权的预览上传到远程对话。OpenFilm 自身可能检查资源目录或下载运行组件。

## 命令行速查

把第一行换成具体的素材子目录。使用有权限的本地视频、图片、音频、文案和字幕。不要指定整块硬盘或用户主目录。单一项目可跨账号、批次使用同一编号，不同客户使用不同编号。未指定编号时按首次目录路径生成。移动目录后要沿用原编号。

```bash
SOURCE="/Volumes/移动盘/这次拍摄"
bash scripts/editor.sh "$SOURCE" "剪两条 15 秒竖版快剪，保留现场声" --project demo
bash scripts/editor.sh --project demo "再剪一条不一样的，慢一点"
bash scripts/editor.sh --project demo studio f001
bash scripts/editor.sh --project demo --film f001 "第八秒换一个近景"
bash scripts/editor.sh --project demo --film f001 "音乐轻一点，保留现场声音"
bash scripts/editor.sh --project demo --film f001 "标题改成“新的标题”，换成大字报"
bash scripts/editor.sh --project demo preview f001 --range 2-5
bash scripts/editor.sh --project demo render f001
bash scripts/editor.sh --project demo history
bash scripts/editor.sh --project demo audit
bash scripts/editor.sh --project demo status
bash scripts/editor.sh --project demo resume
```

- 初次制作会先索引再规划。`--draft` 只生成工程，调整后 `resume` 继续交付。任务失败可以重试。`resume --job 任务完整编号` 指定旧批次。`--independent` 允许保留未完批次另起一批，同一项目的写任务串行。
- “几条”按三条处理。数量、时长、画幅、标题与音乐未指定时依素材估算。可明确说“横版”“9:16”“1080p”“静音”“黑白”“不要字幕”等。`--reference 相对路径` 指定目录内参考片，默认排除其画面，参考画幅、切点密度和时长。`--query 搜索词` 缩小重点，`--picks 镜头ID,镜头ID` 限制候选池。
- 有合适的授权音乐或音效才使用；文件名或所在子目录含“配乐”“音效”“配音”“参考片”等有助于角色判断。没有名称线索的录音根据音频特征做保守选择。不会自动购买或外采。自动语音转写、机器标签可能出错，上线前请复听。
- `audit` 比较当前已交付版本。实质重复的候选保留为草稿。`--allow-repeat` 只用于明确接受重用的情形。近似时长是按相似分组估算的，详见[去重方法](docs/planner.md)。
- `studio` 打开独立 OpenFilm Studio。手调后可 `render` 把最新工程写入新版本，或直接对话返修。只改时间点所在片段；明确范围会分段。保留锁和未涉及的标签，变速曲线等冲突场景先停止修改。详见[返修保护](docs/revise.md)。
- `preview` 做局部导出，不计入用量。正式导出在单独目录。相同工程、资源和帧率命中有效成片时会复用。未完成的批次、版本快照及原片链接请保留。

## 找镜头与核对原话

```bash
bash scripts/editor.sh --project demo scan "$SOURCE"
bash scripts/editor.sh --project demo search "从左到右移动" --details --limit 5
bash scripts/editor.sh --project demo inspect 镜头ID
bash scripts/editor.sh --project demo usage
bash scripts/editor.sh --project demo relink f001 --folder "/Volumes/新挂载位置/这次拍摄"
```

`search` 默认只给镜头编号、指纹、时间和证据类型。`--details` 会在本机显示文字、相对路径与缩略图位置。`inspect` 对候选逐帧解码、读完整区间声音，可用 `--start` 和 `--end` 设源片范围。重联先在新位置增量索引，只修复编辑器先前建立的、内容指纹一致的失效链接。每次扫描以指定目录为当前素材集。

关联身份只使用项目提供者已确认的依据。出镜与发声分别核对，不能凭画面、文件名或字幕猜人。以下命令中的示意参数由智能体根据经确认的资料填写。不要把本机敏感信息粘贴给远程服务。

```bash
bash scripts/editor.sh --project demo confirm --person "已确认称呼" --asset "素材指纹" --start 8 --end 15 --visible --speaking --quote "已核实原话" --basis "确认资料及对应时间码"
bash scripts/editor.sh --project demo verify --person "已确认称呼" --quote "已核实原话"
bash scripts/editor.sh --project demo "本人出镜并保留原声" --person "已确认称呼" --quote "已核实原话"
```

指定原话时，剪辑会锁定其完整时间码并在交付前检查是否被静音、倒放、截断。资料来源错误、说话人与出镜者并非同一人、音频听不清等问题无法由这一步证明。详情见[素材记忆](docs/library.md)和[语音与节拍](docs/speech.md)。

## 目录与备份

| 代码位置 | 用途 |
|---|---|
| `AGENTS.md` | 项目内 Codex 入口、隐私和协作规则 |
| `core/env.mjs`、`cli.mjs`、`intent.mjs` | 隔离环境、命令和对话意图 |
| `core/library.mjs`、`speech.mjs`、`evidence.mjs`、`relink.mjs` | 视觉、转写、人物证据、原片重联 |
| `core/planner.mjs`、`compose.mjs`、`film.mjs` | 多片分配、剪辑包装、原生工程及渲染 |
| `core/jobs.mjs`、`revise.mjs`、`qc.mjs` | 持久化任务、局部修改、技术检查 |
| `scripts/` | 安装、启动、Vision 辅助程序、提交检查与测试样本生成 |
| `tests/`、`docs/` | 自动回归与中文文档 |
| `package.json`、`package-lock.json` | Node 依赖与确切版本 |
| `.githooks/`、`.gitignore` | 提交前白名单和敏感内容检查 |
| `.runtime/`、`node_modules/` | 仅本地安装文件，禁止提交 |

数据默认在 `$HOME/Movies/AI-Video-Editor`。代码和数据不可混放。

| 数据路径 | 保存内容 |
|---|---|
| `Projects/<项目ID>/<成片ID>/` | 以 `film.html` 为最新时间线，`assets` 只链接选中源文件。另存动画页、`edit.json`、`captions.json`、`review.json`、交付报告及 `revisions`。OpenFilm 内部记录由其管理 |
| `Exports/<项目ID>/` | `成片ID-v001.mp4` 起的不可覆盖版本和局部预览 |
| `Data/` | 每项目 SQLite 文件、`batches` 下持久化的选片方案 |
| `Cache/` | 缩略图、精查帧、浏览器、临时渲染与独立测试样本。样片仍链接 `Cache/test`，清理前请确认依赖 |
| `Assets/` | 独立 OpenFilm Saved 库，存放可使用的本地资源 |
| `OpenFilmHome/` | 独立设置、模型、Studio 注册及本机允许读取的位置 |

换机步骤见[安装说明](docs/install.md)。版本标签可用 `git switch --detach v0.1.0` 在干净工作区检出，`git switch main` 返回。可用 `git clone -b main AI-Video-Editor.bundle "$HOME/Projects/AI-Video-Editor"` 从本地 Git 备份恢复到空目录。克隆后运行安装脚本。Git 只保存框架，不含工程、模型、原片、对话历史或访问凭据。

## 开发与测试

```bash
export PATH="$PWD/.runtime/bin:$PATH"
npm test
AVE_TEST_EVIDENCE_RENDER=1 npm test
node scripts/smoke.mjs
node scripts/samples.mjs
node scripts/guard.mjs --all
```

`samples.mjs` 本地生成 12 个几何动画、节拍音频和转场声，并打印目录。`smoke.mjs` 做原片链接、剪辑、实际 MP4 和重开测试。`bash scripts/editor.sh mcp` 以标准输入输出启动独立的官方 MCP 服务，供支持 MCP 的客户端按需接入。无须修改全局 Codex 设置。内置官方工具也包含外部服务动作，不得在没有授权时调用。

本版验证范围见[验收记录](docs/verification.md)。上游为 [OpenFilm 0.6.1](https://github.com/openfilm/openfilm/releases/tag/v0.6.1)，以 MIT 许可证分发其代码。其第三方资产和插件另有使用条件，项目安装器只安装依赖，未将上游源码、媒体和模型复制进本仓库。
