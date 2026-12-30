# 本机语音与节拍

首次准备 Whisper Small 需要从 OpenFilm 下载模型与推理引擎，共 267,321,088 字节。它们放在业务目录的 `OpenFilmHome/library/models`。官方安装器按清单逐文件验证 SHA-256，已完整下载的文件可复用。仅下载模型时需要联网。转写、检测人声和节拍都在本机完成，模型不可用时不会切换到在线服务。

在仓库根执行下面的命令可单独准备模型。若已在 Studio 中停用，请先在该项目的 Studio 设置里重新启用。

```sh
node --input-type=module -e 'import {init,home} from "./core/env.mjs"; import {setupSpeech} from "./core/speech.mjs"; init(); console.log(await setupSpeech({home}))'
node --test tests/speech.test.mjs
```

## 选片时的声音证据

- OpenFilm 的 RNNoise 检测第一条音轨里可能有人讲话的区间。每段前后保留短暂余量，短停顿合并成一个识别窗口。极长的连续讲话每 240 秒分段，边界处可能断词。耳语、重噪、音乐覆盖和非常短的发言可能漏检。开发者可调用 `transcribe(ctx, path, {force:true})` 跳过人声筛选。
- 每次只将一个窗口解码为 16 kHz 单声道 PCM，在项目缓存临时目录交由 OpenFilm 本机 Worker 转写，完成后清理。项目 SQLite 记录成功的窗口，重试可复用。素材库另按内容指纹和模型记录整条转写。移动到另一台电脑后需重新分析。
- 时间码单位为秒，相对原片。Whisper 识别有误差，中文分字时间也可能由词组时长推算。人物身份、真实原话、精确剪入剪出点应结合项目确认资料及对原声的复听核对。
- 节拍检测以 FFmpeg 流式解码的 24 kHz 单声道样本为输入，经 OpenFilm 波形内核生成 25 毫秒峰值，再由 Cut 插件识别成组出现的声音起点。返回空数组代表没有足够规律的起点，不能假定存在节拍。

## 版本边界

使用 [OpenFilm 0.6.1](https://github.com/openfilm/openfilm/releases/tag/v0.6.1) 的公开模块 `kernel/speech`、`kernel/server/derived` 和 `kernel/server/transcripts`。通用 `media get asr` 需先建立工程并选择服务。素材入库时尚未创建成片，故直接调用随包发布的 `src/local-models.mjs` 与 `src/local-run.mjs`，限定本机模型，不在原片旁写入转写文件。

Cut 的节拍函数未单独导出。适配器仅读取依赖锁定的插件文件 `plugins/cut/src/lib/music-beats.ts`，通过 Node 在内存中加载该函数，保留原包。部分 Node 版本会显示类型剥离功能的实验性警告。升级 OpenFilm 时应重跑脉冲、静音、中文旁白测试，检查模型安装清单、工作进程参数和节拍函数位置。

本机样本由 FFmpeg 与 macOS 的 Tingting 合成。合成旁白验证识别链路，真人采访、方言、混响及多说话人场景仍需真实授权素材验证。
