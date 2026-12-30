# 本地素材索引、检索与证据

## 工作流程

在同一个项目中指定具体素材子目录。外置存储使用挂载后的路径。扫描只递归该目录，忽略隐藏项、软链接和未下载的云端占位符，拒绝磁盘根目录和用户主目录。一次扫描结束后，当前素材集切换到本次指定的目录。移动硬盘换挂载点或改名时，重新指定目录即可按内容重联。旧索引仍在项目数据库，其他项目不会共用。

- 视频、图片与音频先用 FFprobe 读取技术参数。支持常用的 MP4、MOV、MKV、JPG、PNG、WAV、M4A 等，实际解码格式由 FFmpeg 决定。
- 文案可用 UTF-8 TXT、Markdown。SRT、VTT、ASS、SSA 与同目录同名媒体关联。优先使用有内容的本地 Whisper 时间码。未安装模型或结果为空时，保留同名字幕作为单独标识的文字证据。
- 普通视频用 [OpenFilm 0.6.1](https://github.com/openfilm/openfilm/releases/tag/v0.6.1) 公开导出的 `openfilm/kernel/server/derived` 中的 `sceneCuts` 检测硬切。长镜头再切成不超过 6 秒的检索窗口，保留未拆分前的场景边界。静态图片默认给出 5 秒可用范围。
- FFmpeg 解码每个窗口的低分辨率画面序列。计算亮度、对比度、边缘、颜色、帧间变化、前景质心方向，并为相似镜头建立亮度差值和颜色特征分组。缩略图写入项目缓存，原片目录无写入。初次查看声音时分析前 30 秒的响度、重音、停顿。
- macOS 默认把 `scripts/Vision.swift` 编译到独立 Cache/tools，首次需要本机 Swift 编译器。通过 [Vision 图像分类](https://developer.apple.com/documentation/vision/vnclassifyimagerequest)、[姿态估计](https://developer.apple.com/documentation/vision/vndetecthumanbodyposerequest)、人脸框与 [OCR](https://developer.apple.com/documentation/vision/vnrecognizetextrequest) 补充人物、景别、构图、举手线索、物体和屏幕文字。失败时返回 warnings，保留 FFmpeg 分析。
- 精查 `inspect(ctx, shot)` 将入选区段逐帧解码到 48 × 27 的 RGB 序列，连续读取 8 kHz 单声道声音。返回帧数、音频采样数、入出点运动幅度、重音和停顿。对有运动的窗口补查首尾、变化峰值附近图像，并把结果加入后续检索。图像识别与音频分析均在本机运行。

## 证据解释

`search(ctx, query, limit)` 默认最多返回 20 个候选。每条带原片时间范围、缩略图路径、相关度及匹配原因。

| match | 含义 |
|---|---|
| picture | 颜色、运动、构图或视觉模型标签命中 |
| ocr | 图像上写着有关文字 |
| speech | Whisper 转写或同名字幕提及，查看 source 区分来源 |
| confirmed-visible | 有用户确认的出镜证据 |
| confirmed-speaker | 有用户确认的本人发言证据 |
| text / subtitle | 文案或独立字幕 |

请在原片范围内核实动作和话语，不可将台词里的动作当作镜头里发生的事件。视觉模型标签和简单运动轨迹仅作选片线索。相似度分组可能错分不同文件中的相近画面，尤其是暗光、高速摇镜和构图相近的素材。中英文标签检索覆盖常见画面与动作，不保证理解任意事件、情绪或复杂因果。

`confirm(ctx, evidence)` 只记录用户已确认的资料。必须提供 asset、start、end、person 和资料依据 basis，分别用 visible 与 speaking 确认出镜及本人说话。原话 quote 需在该段完整转写或已对齐字幕中出现。后续 `verify(ctx, person, quote)` 会复查当前时间码文字，失去文字依据的原话不会返回。系统不凭人脸猜身份，也不自动把画面中出现的人认作说话者。确认依据的真实性仍依赖项目提供者。技术测试用模拟证据，未在真人采访上验证。

## 缓存和测试

每个项目的 SQLite 独立保存 lib_files、lib_assets、lib_shots、lib_inspections、lib_transcripts、lib_proofs 与 lib_state。文件大小、修改时间、状态时间、设备号和 inode 不变时跳过内容读取。新增或发生变化时以流式 SHA-256 检查完整内容，可跨文件名复用。已完成单个文件的分析先提交，扫描结束再原子切换当前素材清单。按内容、时间范围和分析版本复用精查，按模型名复用转写。缺少缩略图时重新生成相应 JPG。

在项目根执行 `node --test tests/library.test.mjs`。测试在独立 Cache/test/library 下生成纯色切点、移动方块、正弦信号、文案和模拟对齐字幕。覆盖同内容重联、更新、去重、检索、区间精查、确认资料及拒绝虚构原话。测试关闭 Vision 以兼容未安装编译器的机器。模拟重联没有覆盖真实硬盘断电或拔插。
