# 象映笔记

> 给想法一个安静的落脚处，记下来，也慢慢理清它们之间的关系。

象映笔记是一款面向个人的 Markdown 笔记应用。它把写作、待办清单、图片、笔记整理、全文搜索和笔记关联放在同一个工作区。你可以先把内容写进收件箱，等有空时再归类、加标签，或连到相关笔记。

你可以在自己的电脑、家用服务器或 NAS 上运行象映笔记。笔记正文保存在你部署的服务所使用的 SQLite 数据库中，图片附件保存在单独的目录里；不需要把笔记交给第三方云笔记服务托管。

## 看看实际界面

以下截图来自象映笔记的浅色模式，笔记标题和正文均为虚构演示数据。

**三栏工作区：** 左侧是工作台、收件箱、笔记本等入口，中间浏览笔记，右侧直接编辑内容。新建笔记和新建随记都有独立入口。

![象映笔记浅色模式下的三栏工作区：左侧有工作台、收件箱、全部笔记、收藏、随记、任务、看板和回收站入口，中间是笔记列表，右侧是正在编辑的周报笔记。](docs/assets/screenshots/workspace-light.png)

**工作台：** 打开应用先看到时钟和最近一年的笔记足迹热力图，下面是最近更新或最近打开的笔记；右侧依次是往日回顾、待办任务和收藏笔记。点击热力图日期可以只看当天新建的笔记。足迹下方显示笔记、任务、随记与正文字数。

点击字数查看近 30 天净增。净增按设备时区计算，回收笔记扣除字数，恢复时加回，随记转为笔记时计入。图表按实际记录天数显示，首日从启用时开始计算。旧库首次启动分批补齐字数，期间显示进度。数据库备份包含当前字数及分钟差值，不保留历史正文。

![象映笔记工作台：顶部显示时钟和最近一年的笔记足迹热力图，主栏列出最近更新的笔记，右侧显示往日回顾和待办任务。](docs/assets/screenshots/workbench-light.png)

**卡片视图：** 多篇笔记并排显示，浏览时可以一起看到标题、摘要、标签和更新时间，不占用编辑区。

![象映笔记浅色模式卡片视图：多篇虚构笔记以网格排列，展示标题、正文摘要、标签和更新时间。](docs/assets/screenshots/card-view-light.png)

**关系图谱：** 浏览笔记之间的双向链接，点击虚线连接的空心点查看原文并为这一处提及添加链接。

![关系图谱以知识管理为中心，选中阅读路径中的第 2 处未链接提及，右侧高亮对应原文并显示添加链接按钮。](docs/assets/screenshots/backlinks-light.png)

## 象映笔记能帮你做什么

- **打开先看工作台：** 时钟、笔记足迹、最近更新与最近打开、往日回顾、待办任务和收藏笔记集中在一页，点任意条目直接进入对应笔记。
- **随手记录：** 在收件箱里先记下灵感、会议内容、阅读摘录、计划和待办，不必一开始就决定放在哪里。
- **慢慢整理：** 用笔记本、标签和收藏建立适合自己的分类；任务汇总和看板帮助推进手头事项，误删的内容可以先从回收站恢复。
- **方便找回：** 搜索标题和正文，用双向链接把相关笔记连起来，再通过关系图谱看到它们之间的关系。
- **带走内容：** 把笔记导出为 Markdown 原文，图片链接保持原样。
- **自己保管：** 自行部署服务、管理数据目录，并按自己的习惯备份。

## 写作时，少一点打断

编辑器支持标题、粗体、斜体、删除线、列表、任务清单、引用、代码块、链接和分隔线。它保留 Markdown 的结构，也可以直接像普通文档一样编辑。

在笔记中输入 `/mermaid` 可插入图表。在笔记或随记中也可以粘贴下面的 Markdown。图表会在设备上渲染，点「编辑图表」可在原位置修改源码。Markdown 导出保留源码，笔记长图导出包含图表。

````markdown
```mermaid
flowchart TD
  A[收集资料] --> B[整理笔记]
  B --> C[复查]
```
````

笔记标题是独立元数据，正文中的一级标题属于内容结构。应用不会自动删除或改写正文中的同名标题，避免静默改变 Markdown 原文。

新建或修改的内容会自动保存，保存状态会在编辑器里显示。正文下方可以查看字数和字符数。中文输入法组合文字也经过处理，减少输入过程中格式快捷键误触的情况。

需要插入图片时，可以使用编辑器的上传按钮，也可以粘贴或拖入图片。支持 JPEG、PNG、WebP 和 GIF；插入后可以拖动图片边角调整显示宽度。导出 Markdown 时图片链接会保留，但图片附件不会随文件下载。

Markdown 中引用的外站图片默认不会自动加载。需要查看时，点击图片位置的加载按钮；浏览器随后会向图片所在站点发起请求。

如果要专心写一会儿，可以打开沉浸模式或打字机模式；编辑区的大纲会列出正文里的 H1–H6 标题，点选标题即可跳到对应位置。

需要长时间阅读时，可以从命令菜单开启自动阅读，或按 `⌥ ⇧ R`。阅读模式会自动滚动并高亮视线所在的段落；空格暂停或继续，`F` 切换段落聚焦，`Home` 或 `R` 回到顶部，`Esc` 退出。手机上可从笔记的“更多笔记操作”进入。分屏模式暂不支持自动阅读。

## 整理方式由你决定

象映笔记提供工作台、收件箱、全部笔记、收藏、随记、任务、看板和回收站几个常用入口。收件箱适合暂存新内容；笔记本可以按项目、主题、工作或生活建立，图标和颜色也可以自选。任务页汇总全部笔记中的未完成待办，看板用收集箱、进行中、已完成三列推进笔记。

在正文里写上 `#工作`、`#读书` 这样的标签，象映笔记会为它们建立索引。之后可以点标签筛选笔记，也可以在搜索框或命令菜单中输入 `#标签名` 查找。

笔记列表默认按最近更新排列，也可以切换为卡片网格。收藏、移动和回收站操作不会改变编辑时间；回收站里的内容可以恢复，确认不再需要后再永久删除。

## 随记

随记按创建时间倒序排列，可以用搜索词、日期和标签筛选，也能转成正式笔记。随记正文只支持文本和 Markdown，不支持附件引用；创建、编辑和导入都会拒绝引用 `/api/assets/...` 的内容。月历上的数字是当前搜索词和标签筛选下的每日条数；下方标签栏是整库导航，计数始终针对全部随记，不随搜索、日期或当前标签变化，方便在筛选过程中切换标签。

## 搜索，也能把笔记连起来

全局搜索会查找笔记标题和正文，适合找一段记不清标题的记录。输入关键词后按 `Enter` 执行，使用中文输入法选字时不会提前触发查询。要在当前笔记里查找，可以从命令菜单选择“在当前笔记中查找”，再输入关键词并确认；也可以在命令框中输入 `搜索 关键词`。匹配内容会在正文中标出，按 `F3` 或 `Shift + F3` 可以移动到下一个或上一个位置。

在正文中输入 `[[`，可以从已有笔记中选择要关联的内容，也可以直接新建一篇相关笔记。例如：

```text
[[550e8400-e29b-41d4-a716-446655440000|2026 年度计划]]
[[550e8400-e29b-41d4-a716-446655440000|2026 年度计划|今年的计划]]
```

点击编辑器的关系图谱按钮打开图谱。单击节点查看出处与引用片段，可切换中心，双击打开笔记。拖动空白处平移，滚轮或双指缩放。画布聚焦时用方向键选择、Enter 打开、加减键缩放、0 适合窗口。Escape 依次关闭详情、退出全屏、关闭窗口。直接相连的笔记每页最多 100 篇，单个图谱最多显示 1000 个节点和 4000 条有向链接。实线表示已保存的链接，虚线表示未链接提及。每处未链接提及对应一个空心点，标题旁的序号表示它在来源笔记里的出现顺序。选中空心点后点击「添加链接」，只会替换高亮的这一处。链接以笔记 UUID 标识目标，同名笔记可以分别链接，改名或移动时会保留关联。Markdown 格式为 `[[UUID|标题]]`，还可以写成 `[[UUID|标题|别名]]`。搜索笔记时，普通双链按目标的当前标题匹配，有别名的双链按别名匹配。

图谱默认显示两层关系。第一层包含中心笔记的入链、出链笔记和标签。第二层包含这些直接相连笔记的入链、出链笔记和标签，以及与中心笔记共用标签的笔记。第二层不再向外展开，未链接提及仅围绕中心笔记扫描。切换中心后重新计算两层关系。选中菱形标签节点，可在详情中分页浏览同标签笔记，点击标题打开笔记。选中笔记可查看最多 5 篇尚未与它直接链接的相关笔记，按共同标签数量、最近更新时间排序。浏览关联笔记不会改写正文。

关系图谱按钮的徽标显示链接引用与未链接提及的合计；提及扫描超过分页或正文预算时，徽标以 `+` 标记下限，避免把首屏数量显示成总数。

## 在电脑、平板和手机上使用

界面秉持内敛、克制、通透纯净的文人手记设计语言。暖白画布、表面卡片与复古松柏军绿协同呈现，彻底摒弃死灰粗边框与花哨彩色方盒；列表采用呼吸感浮动手记行，正文遵循出版物黄金阅读行高，顶栏与弹窗带有温润的微磨砂通透质感。

界面会根据屏幕宽度自适应调整，适合在电脑、平板和手机的浏览器中使用。浏览器支持安装时，可以把象映笔记添加到主屏幕，像应用一样打开。外观支持浅色、深色，或跟随系统。颜色系统使用 CSS `light-dark()`，需要 Safari 17.5+、Chrome 123+ 或 Firefox 120+。

在多个设备上登录同一个账号时，笔记和笔记本的变化会通知其他已打开的页面并刷新列表。正文同时在多台设备上编辑时，内容不会自动合并，建议同一时间只在一台设备上编辑同一篇笔记。

## 带走自己的内容


在命令菜单选择“导出当前笔记 Markdown”，即可将当前笔记下载为单个 `.md` 文件，文件名取自笔记标题。正文中的图片链接按原样保留，图片附件不会随文件下载。

在命令菜单选择“导出全部笔记和随记”，可下载 ZIP：笔记（含回收站）按所属笔记本分别存放，随记按当前设备时区的创建月份合并为每月一个 Markdown 文件，每条保留创建时间。图片附件保存在单独目录，Markdown 中的本地图片路径会改为解压后可用的相对路径。`metadata.json` 保留笔记本、收藏、看板和回收站状态等信息。仅导出已保存到服务的内容，随记输入框中的未发布草稿不包含在内。ZIP 用于阅读与迁移，不能直接导回象映笔记，也不能代替下方的完整数据库和附件备份。导出使用 ZIP32，超过约 4 GiB 或 65534 个条目时请使用数据卷备份。

如果你会使用 iPhone 或 Mac 的快捷指令，还可以配置导入 API，把一段 Markdown 直接送进收件箱。该功能需要在部署时设置 `XIANGYING_API_TOKEN`，详细方式见下方“快捷指令导入”。

## 语义搜索

可选配置 OpenAI 兼容的嵌入端点，将以下变量加入部署用的 `.env` 并重建容器：

```dotenv
XIANGYING_EMBEDDING_URL=https://example.com/v1/embeddings
XIANGYING_EMBEDDING_MODEL=模型名称
XIANGYING_EMBEDDING_API_KEY=服务商密钥
# XIANGYING_EMBEDDING_DIMENSIONS=1024
# XIANGYING_EMBEDDING_CHUNK_SIZE=512
# XIANGYING_EMBEDDING_CHUNK_STRATEGY=fixed
# XIANGYING_EMBEDDING_BATCH_SIZE=1
# XIANGYING_EMBEDDING_CONCURRENCY=4
# XIANGYING_EMBEDDING_MIN_SCORE=0.5
# XIANGYING_EMBEDDING_DOCUMENT_PREFIX=
# XIANGYING_EMBEDDING_QUERY_PREFIX=
# XIANGYING_EMBEDDING_ENCODING=f32
# XIANGYING_EMBEDDING_QUERY_CACHE=256
# XIANGYING_EMBEDDING_QUERY_TIMEOUT_MS=8000
# XIANGYING_EMBEDDING_MAX_SCAN_CHUNKS=250000
# XIANGYING_SEMANTIC_VECTOR_CACHE_MB=64
```

端点填写完整 embeddings URL；密钥可为空。HTTP 仅允许本机回环地址，远程端点必须使用 HTTPS。可选设置 `XIANGYING_EMBEDDING_DIMENSIONS` 指定输出维度，不设置时使用服务端默认值；所选模型和端点必须支持该维度。修改维度会重建索引，较小的维度可减少数据库体积。分段长度以 Unicode 字素簇计，默认 512，允许 64–8192，并包含标题及文档前缀；文档前缀必须至少比分段长度短 3 个字符，查询前缀不能超过分段长度，超长标题会在索引前缀中截断。字符数与模型 token 数不同，请根据模型限制调小。需要不同查询和文档前缀的模型可配置对应变量。默认使用 `fixed` 定长分段，`paragraph` 优先在 Markdown 段落、列表等边界分段；切换策略会重建语义索引。索引默认每个请求发送一个片段，端点支持数组输入时可设置 `XIANGYING_EMBEDDING_BATCH_SIZE` 为 2–32。索引默认并发 4 个请求，可通过 `XIANGYING_EMBEDDING_CONCURRENCY` 设置为 1–16；如果服务商限流，可调低并发。语义查询每次最多扫描 `XIANGYING_EMBEDDING_MAX_SCAN_CHUNKS` 个片段，默认 250000；超过上限会返回 `truncated=true`，结果标记为不完整。

查询向量默认在内存中缓存 256 条，可用 `XIANGYING_EMBEDDING_QUERY_CACHE` 设为 0–4096，设为 0 关闭。查询嵌入默认 8000 毫秒超时，可用 `XIANGYING_EMBEDDING_QUERY_TIMEOUT_MS` 调整；结构化模式超时后返回全文候选并标记 `degraded=true`，不会让请求一直等待远程服务。向量扫描缓存默认 64MB，可用 `XIANGYING_SEMANTIC_VECTOR_CACHE_MB` 设为 0–1024。结构化向量默认只保存 Float32；设置 `XIANGYING_EMBEDDING_ENCODING=int8` 后只保存 Int8，查询读取 Int8，数据库体积约为 Float32 的四分之一。已有 Float32 索引可用 `bun run semantic:quantize` 在停服后补齐 Int8 并释放 Float32 列，不需要重新调用嵌入端点。

启用后，非回收站笔记的标题和正文会自动发送到该端点，历史笔记也会建立索引；语义查询同样发送到端点。索引文本保留 Wiki 链接的显示标题和别名，目标笔记改名或删除后会自动重索引引用它的笔记；图片 alt 文本和可见 HTML 文本也会进入索引。这可能产生费用，请选择信任的服务商。向量和文本片段存储在本地数据库，数据库备份会包含它们。修改端点、模型、维度、分段长度、分段策略、文档前缀或索引文本格式会触发重新索引，修改查询前缀不会。服务端日志显示启动及错误状态。索引期间可搜索已完成部分，结果标记为不完整。普通搜索不依赖嵌入服务。

旧索引模式只返回余弦相似度达到 `XIANGYING_EMBEDDING_MIN_SCORE` 的笔记，默认 0.5，允许 -1 到 1；分数越高过滤越严格。该值需要根据模型和实际笔记调整，不代表相关概率。修改阈值无需重建索引。响应中的 `total` 是达标笔记总数，`notes` 最多返回 10 条；`pending`、`failed`、`truncated` 和 `incomplete` 分别表示待索引、索引失败、扫描截断和结果不完整。搜索日志记录扫描的片段数、候选与达标笔记数、最高的 10 个分数，以及嵌入、扫描排序、结果读取三段耗时，不记录查询或笔记内容。

索引任务和已完成片段会持久化，中断后从上次进度继续。标题和正文未变时，收藏和移动笔记本会复用原索引。索引失败会记录尝试次数和最后错误；不可恢复的 HTTP 错误停止重试，服务重启后会再试一次。需要使用相同配置重新生成全部向量时，先停止服务，再运行重建命令。命令清除语义索引，启动服务后后台重新生成，期间搜索结果可能不完整。开发环境使用：

```bash
# 停止 dev 服务后执行
bun run semantic:rebuild ./data/xiangying-notes-dev.sqlite
```

按下方 Docker 示例部署时，使用同一个数据卷及当前运行版本的镜像执行：

```bash
IMAGE_ID=$(docker inspect --format '{{.Image}}' xiangying-notes) &&
docker stop xiangying-notes &&
docker run --rm --pull=never -v xiangying-notes-data:/data --entrypoint bun "$IMAGE_ID" dist/server/semantic-rebuild.js &&
docker start xiangying-notes &&
docker logs -f xiangying-notes
```

重建期间会再次调用嵌入服务并可能产生费用。不要同时运行多个服务或重建命令。重建失败时容器会保持停止。排查错误后可重试，或执行 `docker start xiangying-notes` 恢复原服务。

已有结构化索引需要转为 Int8 存储时，先把 `XIANGYING_EMBEDDING_ENCODING` 设为 `int8`，再停止服务运行量化命令。命令只读取并转换本地 Float32 向量，不调用嵌入端点；它会删除 Float32 列，完成后必须保持 `int8`，切回 `f32` 需要重新生成结构化向量。完成后运行 `bun run db:vacuum` 归还磁盘空间：

```bash
bun run semantic:quantize ./data/xiangying-notes-dev.sqlite
```

Docker 部署时使用同一数据卷和当前镜像执行 `dist/server/quantize-semantic.js`。量化完成后把 `XIANGYING_EMBEDDING_ENCODING` 设为 `int8`，查询读取 Int8 列。切回 `f32` 需要重新生成结构化向量。

点击搜索框的放大镜切换搜索模式，语义模式下输入描述并按回车；命令菜单也提供“语义搜索笔记”。结果列表在索引未完成时会自动刷新，显示待索引、失败或截断状态。MCP 的 `semantic_search_notes` 工具支持按笔记本和视图筛选，最多返回 10 条结果及索引状态。语义搜索按用户每分钟最多 30 次，超出后返回 `429 TOO_MANY_SEMANTIC_SEARCHES`。语义搜索不包含回收站和随记。

### 结构化语义搜索

以相同的嵌入配置启动新版。设置 `XIANGYING_SEMANTIC_MODE=prepare` 后，后台补齐结构化索引，搜索继续走旧索引。运行验收后改为 `hybrid` 并重新创建容器。服务确认新索引覆盖所有未删除笔记、无失败任务且有向量维度记录后，自动切换，删除旧索引，之后只维护结构化索引。切换模型或维度时先回到 `prepare`，完成重建后再切 `hybrid`；`hybrid` 模式不会重建旧索引。删除旧索引后运行 `bun run db:vacuum` 归还磁盘空间。默认 `legacy` 只构建及查询旧索引。准备期间保持嵌入端点、模型和索引参数不变。只需重建结构化索引时，停服后给语义重建命令加 `--structured`。重建期间每篇笔记的待生成向量以 Float32 暂存在 pending 表，约为最终 Int8 体积的 4 倍，部署前需预留相应磁盘空间。

网页与 MCP 共用混合排序。段落、列表项、表格行和代码块带小节上下文生成向量，段落全文索引只匹配正文。数据库升级时用现有片段重建全文索引，保留原向量。查询全文与唯一笔记标题一致且没有问答意图时直接定位，无需访问嵌入和重排服务。其他查询先在向量和全文候选中按笔记保留代表片段，再填补同篇的不同片段，单篇最多 2 段，操作类问句最多 3 段。一次查询最多重排 24 段，重复且送排内容完全一致的查询可以复用最近 5 分钟的成功分数。混合模式的 `total` 是通过本次候选筛选的去重笔记数，`semanticScore` 仍是向量相似度。达到重排门槛时返回原文摘要 `semanticSnippet`、小节和主要锚点 `semanticEvidence`，以及可选的补充引文与锚点 `semanticRelatedEvidence`；`semanticEvidenceType` 区分直接答案 `direct`、相关原文 `related` 和仅章节定位 `heading`。明确询问操作时，主引文按动作、范围、方向、否定条件和软件归属校验原文行；支持恢复、上一个/下一个、关闭全部和多意图，单条引文回答不了的动作放入补充引文。键位按原文识别，`Ctrl+w → q`、`⌘W`、`⌘[ / ]` 等写法都按动作与键的绑定校验，不预设某个软件的键位。查询点名软件时，其他软件的小节只保留定位；测试记录、预期叙述和复述问句不作为直接引文；字段问句只在同一结构单元同时出现所问词和字段值时引用，操作问句只在表格行或列表项明确绑定动作和值时引用，否则只保留小节定位。主引文和补充引文共用同一条件。结果先在同一有界候选池完成引文核验和排序，再按 `limit` 截断。点击搜索结果走主要锚点，点击编辑器上方的引文可跳至各自位置。重排成功时按引文、窗口操作和主题定位各自的规则采纳结果，可以少于请求条数或为空。重排不可用时按正文全文命中或向量最低分保留本地候选及可确认的小节路径。混合响应中的 `reranked` 表示该次查询是否成功重排，`rerankStatus` 记录成功、禁用、超时或 HTTP 错误，`lexicalStatus` 记录全文召回状态，`degraded` 和 `degradedReason` 标记嵌入或重排降级。

重排端点接收本次查询与候选片段，默认超时 750 毫秒，可用 `XIANGYING_RERANK_TIMEOUT_MS` 在 100–6000 毫秒内调整。推荐在受信任的服务部署 `BAAI/bge-reranker-v2-m3` 或在线调用兼容 Jina 协议的 `Qwen/Qwen3-Reranker-4B`。以 Hugging Face Text Embeddings Inference 为例，填写完整的 `XIANGYING_RERANK_URL`（如 `https://rank.example.com/rerank`），默认协议 `tei`。使用 Jina 兼容接口时设为 `XIANGYING_RERANK_PROTOCOL=jina` 并填写 `XIANGYING_RERANK_MODEL`；Qwen3 重排模型还可设置 `XIANGYING_RERANK_INSTRUCTION`。可用 `XIANGYING_RERANK_API_KEY` 发送 Bearer 凭证。远程需 HTTPS，环回地址可用 HTTP。重排门槛 `XIANGYING_RERANK_MIN_SCORE` 默认 0.5，应按所用模型的标注评测校准；短关键词查询（最多 8 个汉字、无问句词和句末标点）按该值的 75% 接受最佳段落，避免关键词查询被问句重排模型整体拒答。重排门槛同时控制结果采纳和引文提取。`XIANGYING_RERANK_NO_ANSWER_MARGIN` 默认 0，表示关闭分数差分拒答，启用前应把无答案样本扩到至少 30 条并确认引文准确率没有下降。[TEI 重排接口](https://huggingface.co/docs/text-embeddings-inference/en/quick_tour#re-rankers)

`XIANGYING_RERANK_CONFIDENT_CANDIDATES` 默认与总预算相同，验证本地评测集上的引文与锚点准确率后可设为 12。系统只对向量和全文首段一致且领先明显的简单查询采用较小预算。

主题搜索在同一次重排中优先比较更多笔记。低于引文门槛时，完整查询至少比较 4 篇笔记，首位至少领先第二篇 0.05 分且达到其两倍，才可返回一个已有标题的章节。`XIANGYING_RERANK_TOPIC_MIN_SCORE` 默认 0.1，仅控制这类章节定位。问句继续使用原有的答案规则。

多词查询里的 `and`、`or` 不参与段落全文召回。使用 Jina 协议时，拉丁字母主题查询可用同篇向量分接近的中文正文替换无关键词命中的双语片段。送排内容包含替换后的正文时使用跨语言指令，显式设置的 `XIANGYING_RERANK_INSTRUCTION` 优先。

评测命令 `bun run bench:semantic tests/fixtures/semantic-benchmark.json holdout` 在内存数据库上比较两代索引，统计 Recall@10、首条结果、引文与锚点准确率、无答案查询的错误摘录率、p95 以及索引时间和向量字节数。样本按原文隔离为 `tune` 和 `holdout`，可传 `both` 依次评测。命令将标注指定的 Markdown 和查询发送到当前环境配置的服务，只有配置目标重排端点才能评估完整链路。

`bun run bench:semantic:snapshot <SQLite 快照> <标注 JSON> <基线 Git 提交> [tune|holdout|both]` 在同一份已完成索引的快照上运行基线和当前代码。标注文件包含 `tune` 和 `holdout`，每条样本的格式为 `{"query":"查询词","targets":[{"title":"笔记标题","quote":"可选的预期原文"}]}`，无答案样本的 `targets` 为空数组。工具检查两版向量一致，在单次评测中复用相同端点和请求体的成功响应，并统计各级召回、引文、错误结果、扣除模型等待的本地 p95 及模型请求量。评测将查询和入选片段发送至已配置的嵌入与重排服务。

## 使用前请了解

- 象映笔记目前供一个人使用，不提供公开注册、多人协作或多租户账号。
- 使用时需要连接到运行象映笔记的服务；目前不支持断网编辑和稍后自动上传。
- 多设备通知用于更新其他页面的笔记列表和内容，不会合并同时发生的正文编辑。
- 建议定期备份数据库和图片附件目录。Docker 部署时两者都在 `/data` 数据卷中；本机默认位于 `./data/`。服务运行期间不要直接复制 SQLite 数据库文件，具体备份与恢复步骤见下文。

## 快速开始

最简单的长期使用方式是用 Docker 在自己的服务器或 NAS 上运行。先在项目目录创建 `.env`：

```dotenv
XIANGYING_USERNAME=
XIANGYING_PASSWORD=
# 使用快捷指令导入或外部 API 时再设置：
# XIANGYING_API_TOKEN=
# 使用远程 MCP 时另行设置，不要与上面的 API 令牌共用：
# XIANGYING_MCP_TOKEN=
```

复制为 `.env` 后，必须先为 `XIANGYING_USERNAME` 和 `XIANGYING_PASSWORD` 填入自己的登录凭据。完整环境变量清单以 `.env.example` 为准，本文只说明部署时必须理解的变量。外部 API 与远程 MCP 是可选功能；启用时分别生成独立随机令牌并填写对应变量，令牌至少 32 字符，可用 `openssl rand -hex 32` 生成，长度不足时对应接口返回未配置错误。`XIANGYING_API_TOKEN` 同时用于快捷指令导入和只读笔记 API。

> [!WARNING]
> 修改 `XIANGYING_USERNAME` 等同于换一个账号：服务会为新用户名创建账号，原有笔记仍留在数据库中，但不再对当前登录可见，也不会自动迁移。修改 `XIANGYING_PASSWORD` 则只更新密码，并让所有已登录会话失效。确实需要改用户名时，请先备份数据库。

如果服务部署在反向代理后面（Nginx、Caddy、Cloudflare Tunnel 等），请同时设置 `TRUST_PROXY=true` 和 `TRUSTED_PROXY_ADDRESSES`，否则所有请求会被视为来自代理的同一个地址，登录失败次数也会合并计算。

创建持久化数据卷并启动：

```bash
docker volume create xiangying-notes-data

docker run -d \
  --name xiangying-notes \
  --restart unless-stopped \
  -p 3000:3000 \
  --env-file .env \
  -v xiangying-notes-data:/data \
  ghcr.io/biaobiaobiao108/xiangyin-notes:latest
```

启动后打开 `http://127.0.0.1:3000/app` 并使用 `.env` 中的账号登录。数据库和图片附件都会保存在 `xiangying-notes-data` 数据卷中。**注意：不要在 `.env` 里设置 `DATABASE_PATH`**——容器内的数据库路径固定为 `/data/xiangying-notes.sqlite`，一旦覆盖，数据和附件会写到容器内部目录而不在数据卷中，重建容器即丢失。首次启动会自动初始化空数据库；后续升级时使用同一个数据卷启动新镜像，服务会在监听请求前执行新版本中登记的迁移：

```bash
docker pull ghcr.io/biaobiaobiao108/xiangyin-notes:latest
docker stop xiangying-notes
docker rm xiangying-notes
docker run -d --name xiangying-notes --restart unless-stopped -p 3000:3000 --env-file .env -v xiangying-notes-data:/data ghcr.io/biaobiaobiao108/xiangyin-notes:latest
```

schema 基线为 v1，后续结构变更通过 `server/db.ts` 中登记的连续迁移完成；空数据库会按迁移流程初始化，受支持的旧版本会逐步升级。非空但版本未标记或不受支持的数据库不会被自动接管。新库的初始化与迁移在同一个事务中完成，已有库升级会逐步提交事务。旧版在首次初始化途中留下的库，经核对结构且确认没有账号数据后可继续初始化。版本未知、迁移失败或 schema 漂移时，服务会停止启动，原数据库不会被重建。遇到启动错误时先保留数据卷并查看日志，可用 `bun run db:check <数据库路径>` 只读检查结构。不要删除或重建 `xiangying-notes-data` 数据卷来处理迁移错误。

SQLite 页缓存默认上限为 20000 KiB。可在 `.env` 中设置 `XIANGYING_SQLITE_CACHE_KIB=8192` 并重建容器以降低上限。缓存按需分配，调小后应比较常用搜索的延迟。删除该变量并重建容器即可恢复默认值。

SQLite 文件映射默认关闭。Linux 本地数据卷可设置 `XIANGYING_SQLITE_MMAP_MIB=128`，按需映射数据库文件的前 128 MiB。设为 `0` 或删除变量后重建容器即可关闭，无需迁移数据库。

如果通过 HTTPS 反向代理从公网访问，请把 `PUBLIC_URL` 设置为实际访问的 HTTPS 根地址，并根据代理情况启用 `TRUST_PROXY=true` 和 `COOKIE_SECURE=true`。启用 `TRUST_PROXY` 时还要通过 `TRUSTED_PROXY_ADDRESSES` 配置应用实际看到的反向代理 IP（逗号分隔）；应用只信任这些代理转发的客户端 IP。反向代理应覆盖 `X-Forwarded-For` / `X-Real-IP`，并阻止公网绕过代理直连应用。仅在本机或局域网使用 HTTP 时，`COOKIE_SECURE` 保持默认的 `false`。

### 备份与恢复

备份时应同时保存 SQLite 数据库和图片附件。下面的 Docker 示例会先停止服务，再把整个数据卷打包，保证两者来自同一时间点。请把备份文件存放到数据卷以外的位置，并定期确认归档文件可读取。

```bash
(
  set -eu
  mkdir -p backups
  docker stop xiangying-notes
  trap 'docker start xiangying-notes || exit 1' EXIT
  docker run --rm \
    -v xiangying-notes-data:/data:ro \
    -v "$PWD/backups:/backup" \
    busybox@sha256:850f8d5ddea5167d5818f023fbbf809d9dcffc9d3c844e597e26b27b401ab7d5 sh -ec '
      test -s /data/xiangying-notes.sqlite
      archive="/backup/xiangying-notes-$(date +%Y%m%d-%H%M%S).tar.gz"
      test ! -e "$archive"
      tar -czf "$archive.partial" -C /data .
      tar -tzf "$archive.partial" >/dev/null
      mv "$archive.partial" "$archive"
      echo "$archive"
    '
)
```

停服成功后，无论备份是否成功都会尝试启动原容器。只使用校验完成的 `.tar.gz` 归档，失败时留下的 `.partial` 文件不能用于恢复。

恢复前将示例中的归档文件名换成实际文件名。下面的命令每次创建一个空卷，打印卷名后解包。解包或检查失败时，原服务保持停止，临时实例不会启动。若要放弃本次恢复，可执行 `docker start xiangying-notes` 重启原服务。

```bash
(
  set -eu
  archive=xiangying-notes-YYYYMMDD-HHMMSS.tar.gz
  test -s "$PWD/backups/$archive"
  docker stop xiangying-notes
  volume=$(docker volume create)
  echo "恢复卷 $volume"
  docker run --rm \
    -v "$volume:/data" \
    -v "$PWD/backups:/backup:ro" \
    busybox@sha256:850f8d5ddea5167d5818f023fbbf809d9dcffc9d3c844e597e26b27b401ab7d5 sh -ec '
      tar -xzf "/backup/$1" -C /data
      test -s /data/xiangying-notes.sqlite
      if test -e /data/attachments; then test -d /data/attachments; fi
    ' sh "$archive"
  docker run -d \
    --name xiangying-notes-restore \
    -p 127.0.0.1:3001:3000 \
    --env-file .env \
    --env DATABASE_PATH=/data/xiangying-notes.sqlite \
    --env ASSETS_PATH=/data/attachments \
    --env PORT=3000 \
    --env PUBLIC_URL=http://127.0.0.1:3001 \
    --env COOKIE_SECURE=false \
    --env TRUST_PROXY=false \
    -v "$volume:/data" \
    ghcr.io/biaobiaobiao108/xiangyin-notes:latest
)
```

上面的 `PUBLIC_URL`、`COOKIE_SECURE` 和 `TRUST_PROXY` 覆盖变量只用于绑定环回地址的临时实例。正式实例请沿用生产环境配置。临时实例请使用备份时的登录用户名。上例按默认数据布局恢复。如果原实例有自定义数据库或附件路径，先确认归档包含两者，再将恢复后的路径传给临时实例。

打开 `http://127.0.0.1:3001/app`，核对笔记本、笔记正文、图片、反向链接、随记、看板和回收站。可以在临时实例中恢复一篇已删除的笔记，确认正文仍可读取。验证完成后，先从原备份重新解压到另一个新卷，以免将验收操作带入正式实例。然后执行 `docker stop xiangying-notes-restore && docker rm xiangying-notes-restore && docker rm xiangying-notes`，再按原启动参数重建正式容器，将 `/data` 挂载到最终恢复卷。确认恢复后的服务稳定前，请保留原来的 `xiangying-notes-data` 数据卷。

若本机运行使用默认路径，停服后把整个 `data/` 归档到目录之外。恢复时解包到空目录，确认数据库文件存在，再用 `DATABASE_PATH` 和 `ASSETS_PATH` 同时指向恢复后的数据库和附件目录，并用同样的 `PUBLIC_URL=http://127.0.0.1:<端口>`、`COOKIE_SECURE=false`、`TRUST_PROXY=false` 覆盖变量启动临时实例验收。设置了自定义路径时，备份必须包含这两个位置。

### Agent 接入（MCP）

MCP 服务直接运行在象映笔记容器内，不需要另起一个服务。生成独立的访问令牌并写入容器环境：

```bash
openssl rand -hex 32
```

```dotenv
XIANGYING_MCP_TOKEN=上一步生成的随机令牌
PUBLIC_URL=https://notes.example.com
```

在 MCP 客户端中将服务地址填写为 `https://notes.example.com/mcp/<URL 编码后的令牌>`，无需额外配置 Bearer 请求头；MCP 只接受路径令牌，旧的 `Authorization` 认证方式不再生效。令牌仍从 `XIANGYING_MCP_TOKEN` 环境变量读取，拥有整个笔记库的搜索、读取、创建、更新以及笔记本、回收站和看板管理权限，请只配置给可信客户端。令牌位于 URL 路径中，可能出现在代理访问日志；请为 `/mcp/<令牌>` 配置路径脱敏，并只通过 HTTPS 访问。修改令牌后需要重新创建容器，令牌不会因单纯重启容器而从 `.env` 重新读取。

反向代理需要将 `/mcp/<令牌>` 转发到应用容器，保留 MCP 协议请求头和 POST 请求体，并允许 `text/event-stream` 响应及时传递。使用 Nginx 时为该路径关闭响应缓冲（`proxy_buffering off`）；其他代理使用对应流式响应设置。

MCP 推荐工具：

- 笔记本：`list_notebooks`、`ensure_notebook`、`update_notebook`、`delete_notebook`。
- 搜索与读取：`search_notes`、`get_note`、`get_notes_batch`、`get_note_outline`、`get_note_section`。
- 写入：`save_note`、`update_note`、`append_to_note`、`replace_in_note`、`replace_note_section`。
- 管理：`manage_notes`。回收站搜索统一用 `search_notes({view:"trash"})`。
- 看板：`list_kanban_cards`、`manage_kanban_card`。`save_note` 也支持新建时直接入板。

看板的 `inbox`、`doing`、`done` 分别对应收集箱、进行中、已完成。`list_kanban_cards` 支持按 `status`、`notebookId` 或 `noteId` 筛选，默认每页 20 张，最多 100 张。翻页沿用筛选条件，把上一页的 `nextCursor` 传给 `cursor`。返回卡片标题和状态，笔记正文通过 `get_note` 读取。

`manage_kanban_card` 用 `action:"add"` 加入已有笔记，省略 `status` 时放进收集箱。重复加入返回已有卡片和 `created:false`。`action:"move"` 可跨列移动或在同一列排序，必须传目标 `status`，可传 `beforeNoteId` 指定插到该卡片前，省略时放到列尾。`action:"remove"` 将卡片移出看板，原笔记仍保留。移动和移出都需要将卡片的 `updatedAt` 作为 `expectedUpdatedAt`，遇到 `KANBAN_CARD_CHANGED` 或 `KANBAN_POSITION_CHANGED` 时重新读取后再决定是否重试。调用 `save_note` 时传入 `kanbanStatus`，可在同一事务内创建笔记和卡片，返回 `note` 和 `card`。

按名称操作笔记本无需先查 ID。涉及笔记本的工具同时接受 `notebookId` / `notebookName`，二者同时存在时以 ID 为准；无效 ID 不回退到名称。`ensure_notebook({name})` 获取或创建并返回 `created`，已有笔记本的颜色、图标不被修改。以下调用可一次创建缺失的笔记本并保存文案：

```json
{
  "title": "文案标题",
  "contentMarkdown": "完整 Markdown 正文",
  "notebook": { "notebookName": "文案", "createIfMissing": true },
  "mode": "create"
}
```

`save_note` 的 `mode` 默认是 `create`；`create` 模式省略 `notebook` 时目标为收件箱。在目标笔记本内已有未删除的同标题笔记时，`create` 返回 `NOTE_EXISTS` 和有界候选，不再创建副本；不同笔记本允许同标题。明确需要创建同名笔记时使用 `save_note({mode:"create", allowDuplicateTitle:true})`。`upsert` 必须指定笔记本，在该笔记本内按标题匹配：不存在则创建，唯一则更新并要求提供读取时的 `expectedVersion`，多篇返回 `AMBIGUOUS_NOTE`。`tags` 追加到提交正文。笔记写入的版本参数是 `expectedVersion`，取值来自读取结果的 `note.version`。`update_note` 覆盖 `contentMarkdown` 必须提供 `expectedVersion`。仅改标题和局部编辑可以省略版本，服务端读取最新版本后仍以乐观锁保存。所有冲突的 `error.current` 只返回有界摘要、长度、版本及元数据；需要正文时再读取，旧版本不会静默覆盖新版本。

`get_note` 按 ID 或精确标题读取，不再自动退回子串搜索；`get_note` 与 `save_note` 的标题匹配均忽略 ASCII 大小写，只裁剪查询参数的首尾空白，不裁剪已存储标题。因此仅改变查询标题的大小写或首尾空白不能消歧，仅大小写不同的标题须使用 ID 区分。重复标题返回最多 5 个有界候选，可通过笔记本限定范围；`matchCount` 最多为 6，达到 6 时可能只是实际匹配数的下限，`truncated:true` 表示候选未完整列出。`get_note({includeContent:false})` 只返回元数据和摘要，节省正文传输。模糊查找用 `search_notes`，支持最多 20 个 `tags`、`tagMode=all|any`、`notebookName` 和 `sort=relevance|updated_desc|created_desc`，单标签也使用 `tags:["标签"]`。默认有查询时按相关性排序，无查询时按更新时间排序；返回命中字段 `match.field`，正文命中提供有界 `snippet`。支持视图与游标分页。每页默认 20 篇，摘要默认 120 个 Unicode 字符，不返回正文或缩略图。

长笔记可先用 `get_note_outline` 获取 `headings` 和 `version`，再用 `get_note_section` 按 `sectionId` 或精确 `heading` 读取；同名标题返回 `AMBIGUOUS_SECTION`，以从 1 开始的 `occurrence` 消歧。只识别 Markdown 文档级 ATX/setext 标题，不把代码、引用、列表或 HTML 内标题当成章节。章节包括标题和其下子章节，直到下一同级或更高级标题；`replace_note_section` 的 `contentMarkdown` 替换整个章节，必须包含希望保留的标题和子章节。建议将读取时的版本作为 `expectedVersion` 提交。正文改变后旧 `sectionId` 失效，需重新读取大纲；可传空正文删除章节。其余正文保持原样。

写操作默认不返回正文，通过 `includeContent=true` 显式请求；管理和批量更新不支持该参数。`get_notes_batch` 最多读取 50 篇，总正文预算默认 20,000、最大 100,000 个 Unicode code points（按 Markdown 源码计）；超预算项列在 `oversizedIds` / `remainingIds`，逐篇读取不构成同一时刻快照。单篇正文硬上限为 1,000,000 个 UTF-16 code units。普通笔记优先一次提交，只有客户端无法承载或 MCP 请求体超过 4.5 MB 时才用 `append_to_note` 分段，分段不能突破单篇上限。完整结果仅放在 `structuredContent` 中，`content` 只提供简短摘要，避免重复传输 JSON。客户端必须将 `structuredContent` 传递给模型；不支持仅透传文本的连接链路。省流量通过章节读取、摘要长度、批量预算和 `includeContent` 控制。

成功结果统一为 `{ok:true,...}`。版本冲突、目标不存在、标题或章节歧义等可恢复业务分支返回 `{ok:false,error:{code,message,recoverable:true,...}}`，不设置 MCP `isError`，也不通过抛异常传递；按情况提供 `suggestedAction`、`currentVersion`、有界 `current` 摘要或 `matches`，调用方根据 `error.code` 继续处理。笔记、笔记本或正文片段不存在使用 `NOT_FOUND` 并保留 `target`，章节不存在使用 `SECTION_NOT_FOUND`，不提供旧错误码别名。参数错误由 SDK 校验拒绝，或返回带 `isError:true`、`recoverable:false` 的结构化结果。正文、ID、版本和错误恢复信息均从 `structuredContent` 读取。

`replace_in_note` 支持唯一片段、`occurrence` 或 `replaceAll`；显式 `applyToLatest=true` 会在最新正文中精确查找 `oldText` 后替换，写入仍使用乐观锁，不是强制覆盖。旧参数 `force` 不再接受。需要按锚点插入时，先读取目标章节，再用 `replace_note_section` 提交包含新内容的完整章节。匹配按非重叠计数，歧义时不写入。末尾独立标签行会保留在追加正文之后。

收藏使用目标值而非 toggle。`manage_notes` 的 `isFavorite` 直接设定目标状态；标签可用 `tags` 追加、`removeTags` 移除、`replaceTags` 整体替换，整体替换与其他标签操作互斥，空数组可清空。`notes` 每项包含 `noteId`，可传读取时的 `expectedVersion`；省略时服务端读取当前版本，写入仍使用乐观锁。该工具逐项执行并报告 `updatedCount`、`noopCount`、`failedCount`。`partial` 始终为布尔值：成功（包括无需变更）与失败混合时为 `true`，全部成功或全部失败时为 `false`。根级 `ok` 仅在所有项成功时为 `true`；有失败时为 `false`，调用方必须查看 `results` 逐项判断，避免重试已经成功的项。回收站只读，先恢复再修改；单独传 `deleted:false` 可恢复。

删除笔记本可先传 `dryRun:true`，返回 `wouldDeleteNotebook` 与 `wouldMoveNotes`，不执行删除。正式删除必须 `confirm:true`，建议将 `list_notebooks` 包括回收站的 `totalCount` 作为 `expectedNoteCount`；事务中数量不一致则拒绝。删除会将全部笔记移入收件箱并使其旧版本失效，系统收件箱不能删除。MCP 不提供永久删除笔记或清空回收站。配置有效的 `PUBLIC_URL` 后，笔记结果包含 `webUrl`（`/app?note=<id>`），登录后可直接打开对应笔记。

MCP 只传输文字和 Markdown，不提供图片上传、图片数据或缩略图；正文可引用 HTTPS 图片或当前用户可用于该笔记的已上传附件，无效或不可用的图片引用会被拒绝，令牌不能用于读取 `/api/assets/` 图片。代码区外未转义的 `#标签` 会被索引，每个最多 40 个 UTF-16 code units；字面井号可用反斜杠转义。工具参数必须是 JSON 对象，结构化参数可直接传多行 Markdown；手写 JSON 的控制字符须按 JSON 规范转义。读取结果提供 ISO 时间字段。

单篇读取、批量读取及成功写入结果中的 `note` 会同时提供整篇正文统计，`includeContent:false` 时仍然返回：

| 字段 | 统计口径 |
| --- | --- |
| `textCharacterCount` | 显示正文的非空白字素数，包含标点；组合 emoji 作为一个字素 |
| `wordCount` | 每个汉字或 emoji 算一字，连续英文或数字算一词，标点和空白不计 |

笔记标题字段、图片及图片说明不计入正文；正文中的标题、代码、表格文字、链接显示文字和双链别名（无别名时为 Markdown 中记录的标题）计入。章节和大纲结果中的 `note` 统计也针对整篇笔记；搜索列表不解析全文统计。这些数字由后端解析 Markdown 并使用与编辑器共享的计数规则得到，不需要浏览器。工作台只持久化正文词数和净增所需的数据，字符数仍按需计算。内嵌 HTML 按文本结构提取，不执行 CSS 或脚本；数值及常见命名实体会解码，未支持的命名实体保留字面量。

### 本机运行

在安装了 Bun 的电脑上运行：

```bash
bun install
```

将 `.env.example` 复制为 `.env`，填写 `XIANGYING_USERNAME` 和 `XIANGYING_PASSWORD`，然后构建并启动：

```bash
bun run build
bun run start
```

访问 `http://127.0.0.1:3000/app`。修改项目并进行开发时，可以运行 `bun run dev`；开发服务器默认只监听回环地址并开启本地自动登录，监听局域网地址时需显式设置 `HOST`、登录凭据与 `XIANGYING_DEV_AUTO_LOGIN=true`。

手动测试可参考 [Safari 验收清单](docs/Safari-验收清单.md) 和 [无障碍验收清单](docs/无障碍验收清单.md)。

### 数据库初始化与升级

`database/schema.sql` 是 v1 schema 基线，通过 `PRAGMA user_version` 标记版本；迁移步骤登记在 `server/schema-migrations.ts`。首次启动时，空数据库在一个事务中初始化并迁移到当前版本。升级已有库时，服务先检查版本号和对应的结构，再依次执行迁移。每步迁移单独提交并更新版本，最后核对结构。新增结构变更或需要重建派生索引时，在 `server/db.ts` 登记从当前版本到下一版本的迁移步骤。

数据库结构变更应使用连续迁移，并递增 `CURRENT_SCHEMA_VERSION`。当前基线为 v1，当前版本为 v30，已登记 1 → 2（密码迭代次数）、2 → 3（随记）、3 → 4（移除重复链接索引）、4 → 5（随记标签覆盖索引）、5 → 6（图片附件孤立清理时间）、6 → 7（占位迁移，链接索引在 v11 统一重建）、7 → 8（导入幂等记录）、8 → 9（随记短词搜索索引）、9 → 10（随记转换回执）、10 → 11（按 UUID 重建笔记双链索引）、11 → 12（双链当前标题搜索）、12 → 13（相关性搜索游标修订号）和 13 → 14（统一双向链接 UUID 大小写并重建索引）、14 → 15（语义索引）、15 → 16（语义索引片段恢复）、16 → 17（语义索引任务队列与独立内容修订）、17 → 18（语义索引失败状态与链接标题重索引）和 18 → 19（双链目标变化推进引用笔记语义代次并重建未加别名的引用方）、19 → 20（独立结构化语义索引）、20 → 21（结构化语义向量 Int8 列）、21 → 22（拆分标题与正文短词索引）、22 → 23（重建结构化语义全文索引，保留向量）、23 → 24（为已有双链回填引用次数，保留原文和链接 ID）、24 → 25（按编辑器的 Markdown 规则更新任务索引文本）。

| 版本 | 迁移内容 |
| --- | --- |
| 25 → 26 | 结构化语义索引改用无内容 FTS5 表，常规搜索索引排除回收站笔记 |
| 26 → 27 | 增加正文字数、每分钟字数净变化和工作台统计索引 |
| 27 → 28 | 永久删除时保留笔记 UUID，阻止旧保存请求覆盖同 ID 的新笔记。升级前已删除的笔记只能从现存导入回执补录 UUID |
| 28 → 29 | 重建正常笔记的全文索引，清除旧索引中残留的回收站和已删除笔记条目 |
| 29 → 30 | 保留已删除随记的 ID，阻止重复提交恢复已删内容。升级时仅能从现存转换记录和导入记录回填 |

历史版本曾使用不同的 v17 结构，数据库结构必须与对应的版本定义匹配。`bun run db:migrate` 可手动触发相同的启动与迁移流程；`bun run db:check` 只读检查数据库结构、SQLite 完整性、外键一致性和搜索索引重建状态：

```bash
bun run db:check
```

运行 `db:check` 前请先停止服务。没有 WAL 辅助文件的已关闭数据库会使用 immutable 只读模式检查；如果检查期间 WAL 辅助文件出现，命令会提示检查状态发生变化并以失败退出，请停服后重试。

大型知识库升级时会重建全文索引，首次启动可能持续数分钟，期间服务尚未监听端口。Docker 健康检查为启动过程预留了 30 分钟，窗口内健康状态一直是 `starting`，启动失败要先看 `docker logs`，不要等健康检查判不健康；升级前仍应先备份数据卷。重建使用持久标记，进程若在中途退出，下次启动会继续重建，不会以不完整的索引提供服务；`bun run db:check` 也会提示未完成的重建。当前短词索引使用不复制正文的 contentless FTS，每篇笔记只保存去重后的单字和二字词；升级时会重建该索引。回收站笔记不进入全文与短词索引，移入回收站即退出，恢复后立即重建；回收站视图内搜索改为直接扫描回收站笔记，命中集合不变，相关性排序在回收站视图内以标题命中优先。迁移和删除笔记后，SQLite 会复用空闲页，但不会立即缩小文件；空闲页超过 1024 页且占总页数 10% 以上时，服务启动与永久删除后会自动分批回收（单次上限 2048 页），需要一次回收全部空间时，应在停服维护窗口运行 `bun run db:vacuum`。不要直接对运行中的数据库执行 SQLite `VACUUM`，以免 rowid 变化后派生索引失配。Docker 部署可按下面的顺序执行，避免服务运行期间同时写入：

```bash
docker stop xiangying-notes
docker run --rm -v xiangying-notes-data:/data ghcr.io/biaobiaobiao108/xiangyin-notes:latest bun dist/server/vacuum.js
docker start xiangying-notes
```

### 快捷指令导入

配置 `XIANGYING_API_TOKEN` 后，将快捷指令中的“获取 URL 内容”设为 `POST`，请求地址使用 `https://你的域名/api/import`，请求头添加：

```text
Authorization: Bearer 你的令牌
Content-Type: text/markdown
```

请求正文放入要保存的 Markdown 文本。每次导入都会在收件箱新建一篇笔记。请通过 HTTPS 调用，并把令牌放在请求头里，不要放进网址。

### 快捷指令写入随记

同一个 `XIANGYING_API_TOKEN` 也可以把快捷指令内容直接写成随记。请求地址使用 `https://你的域名/api/memos/import`：

```text
POST /api/memos/import
Authorization: Bearer 你的令牌
Content-Type: text/markdown
```

请求正文直接放 Markdown，标签仍使用正文里的 `#标签`。随记不接收附件引用；正文包含 `/api/assets/...` 时返回 `MEMO_ASSETS_UNSUPPORTED`。也可以发送 JSON：

```json
{
  "contentMarkdown": "今天的随记 #想法",
  "createdAt": 1767225600000
}
```

`createdAt` 可省略，使用毫秒时间戳。建议快捷指令为每次请求添加唯一的 `Idempotency-Key` 请求头，例如 `shortcuts-<当前时间>`，这样网络重试不会重复写入。该接口只写入随记，不读取或修改笔记，也不提供 MCP 能力；请通过 HTTPS 调用并只在请求头中携带令牌。

笔记与随记导入都支持 `Idempotency-Key`。使用原始 Markdown 重试时，内容仍存在则返回当前版本（`200`），已永久删除则返回 `410 IMPORTED_RESOURCE_DELETED`。同一个键提交不同 Markdown 会返回 `409 IDEMPOTENCY_CONFLICT`。升级时，旧导入使用数据库中仍存在的正文登记幂等记录。升级前已删除的导入记录无法补登。

### 只读集成 API

集成 API 使用 `XIANGYING_API_TOKEN` 的 Bearer 令牌认证。读取最近更新的笔记摘要：

```text
GET https://你的域名/api/v1/notes?sort=updated&limit=10&includeTotal=0
Authorization: Bearer 你的令牌
```

列表默认只返回未删除笔记；`sort` 支持 `updated`、`created`，`limit` 为 1 到 100。响应包含 `notes`；有下一页时还会返回 `hasMore: true` 和可继续请求的 `nextCursor`。摘要包含标题、预览、标签、笔记本和时间等元数据，不包含正文；时间字段使用 Unix 秒。读取单篇笔记正文：

```text
GET https://你的域名/api/v1/notes/笔记ID
Authorization: Bearer 你的令牌
```

该令牌也允许调用 `/api/import` 导入笔记，以及调用 `/api/memos/import` 写入随记，因此应按凭据妥善保管，通过 HTTPS 发送，并放在请求头中，不要放进网址。

## 常用快捷键

| 快捷键 | 操作 |
| --- | --- |
| `Alt + K`（macOS：`⌘ + K`） | 打开命令菜单 |
| `Ctrl + F`（macOS：`⌘ + F`） | 打开当前笔记的查找替换面板；有较短的正文选中文字时将其带入查找框 |
| `Ctrl + \` | 收起或展开侧栏 |
| `Alt + V` | 在三栏列表和卡片网格之间切换 |
| `Ctrl + Shift + F` | 进入或退出沉浸模式 |
| `Alt + Shift + T` | 开启或关闭打字机模式 |
| `F3` / `Shift + F3` | 查看当前笔记中的下一个 / 上一个查找结果 |
| `Esc` | 关闭当前浮层，或按顺序退出当前模式 |

macOS 上把 `Ctrl` 换成 `⌘`，把 `Alt` 换成 `⌥`。

## 项目信息

象映笔记使用 Bun、TypeScript、React、Bun Server 和 SQLite 构建。开发时运行 `bun run dev`，格式检查、lint、类型检查、测试和构建命令分别是 `bun run format --check`、`bun run lint`、`bun run typecheck`、`bun run test` 和 `bun run build`；`bun run css:budget` 检查样式总量预算，内容性能基准使用 `bun run bench:content`。

浏览器基准使用生产构建、临时数据库、全局 Playwright 1.64.1 和 Chromium。可用 `PLAYWRIGHT_MODULE` 指定 Playwright 的 `index.mjs` 绝对路径。

- `bun run bench:browser` 分别打开 5 KB、50 KB、250 KB 和 1 MB 的合成笔记，每组运行 3 次，报告中位数。编辑器初始化包含 Markdown 初始化，资源下载与脚本执行可能重叠，各项耗时不能相加。
- `bun run bench:stress` 切换笔记 100 次，检查图片预览与图谱关闭后的资源释放，并测量 100、500、1,000 和 2,000 个节点的布局。传入分钟数可单独测试连续输入和保存，如 `bun run bench:stress 30`。
- `bun run bench:search` 在内存数据库中测试 1,000 至 50,000 篇笔记的搜索和双链改名。每组预热 2 次后采样 20 次，报告 P95。
- `bun run bench:semantic tests/fixtures/semantic-zh.json holdout --warm` 使用 20 篇合成笔记和 100 条标注查询评测排名。可选的 `--warm` 会重复结构化查询。该命令会将测试文本发送到配置的嵌入服务，启用重排时还会请求重排服务。

本项目采用 [MIT License](LICENSE) 开源。

### 笔记图片导出

在编辑器顶栏或命令菜单选择“导出图片”，可预览并下载当前标题和正文（包含未保存修改）。采用固定浅色文人笔记排版，720px 排版宽度、2 倍分辨率，短篇单图，长篇按内容分页；多页支持逐页 PNG 或 ZIP 打包。图片导出在本机浏览器完成。外链图片需要允许跨域读取，失败时可重试或选择占位块；超高表格单行需先拆分。单次最多 200 页，ZIP 最大 128 MiB。
