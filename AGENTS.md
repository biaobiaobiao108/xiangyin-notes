# AGENTS.md

## 项目

象映笔记是 Bun + TypeScript + React 的本地 Markdown 笔记软件：前端由 Bun 打包，服务端使用 `Bun.serve`，数据保存在 `bun:sqlite`。

## 代码地图

- `app/`：React 前端；`app/editor/` 放编辑器功能，`app/workspace/` 放工作区与笔记列表，其下按 `actions/`、`commands/`、`drafts/`、`notes/`、`split/`、`panels/` 分域，根目录保留工作区布局、通用列表 UI 与跨域状态；`app/ui/` 放跨业务共享的浏览器 UI 与交互工具，`app/core/` 放查询基础设施，`app/services/` 放不依赖界面模块的业务逻辑。
- `server/`：Bun 服务端；`server/routes/` 放 API 路由，`server/db.ts` 管理数据库访问。
- `shared/`：前后端共用的类型与逻辑。
- `database/schema.sql`：schema 基线；`server/migrate.ts` 实现迁移，`scripts/migrate.ts` 提供迁移命令。
- `tests/`：Bun 测试；`scripts/`：开发、构建和数据库检查脚本。
- `dist/`：构建产物，不手动编辑。

`app/core/`、`app/services/` 与 `app/ui/` 不允许依赖具体业务目录；`app/services/` 不依赖 React；`app/editor/` 与 `app/workspace/` 不得互相依赖，`app/memos/` 不依赖工作区；`shared/` 和服务端不反向依赖前端实现。边界由 ESLint 检查。

## 开发与提交

- 每次提交包含应用代码、服务端代码、脚本或测试改动时，提交前按顺序完成以下步骤：

  1. 运行 `bun run format`。
  2. 检查格式化产生的 diff，确认没有无关改动。
  3. 依次运行 `bun run lint`、`bun run typecheck`、`bun test` 和 `bun run build`。

- 上述检查全部通过后再提交。代码再次改动后，从格式化开始重新执行完整流程；任一检查失败，先修复再继续。
- 仅修改文档时可跳过上述代码检查。
- 每个完成的代码改动集都必须提交，包括重构、维护类改动和小修复，不限于新功能或 bug 修复。
- 提交标题使用中文，并按 `feat:`、`fix:`、`docs:`、`test:`、`chore:` 或 `ci:` 分类。

- 本地不需要构建 Docker 镜像；由 CI 负责。
- 创建发布 Tag 前，必须创建并完成“Safari 发布验收”和“无障碍发布验收”Issue；真实 macOS 和 iPhone Safari，以及键盘、缩放和 VoiceOver 验收均通过后才能发布。

## 运行与部署

- 生产后端使用标准 `Request` / `Response` 和 `Bun.serve`；不要引入 Cloudflare Worker、D1、KV、Hono 或 Wrangler。
- 数据库默认位于 `./data/xiangying-notes.sqlite`，Docker 中为 `/data/xiangying-notes.sqlite`，通过 volume 持久化。
- 登录凭据只通过运行时环境变量 `XIANGYING_USERNAME`、`XIANGYING_PASSWORD` 注入，不写入代码、镜像或日志。
- 仅在 HTTPS 反向代理场景设置 `COOKIE_SECURE=true`；本地 HTTP 使用 `false`。
- 保持现有多阶段 Bun 镜像、CI 检查和 amd64/arm64 发布流程；最终镜像不包含源码、测试、开发依赖、凭据或数据库文件。

## 前端约束

- 使用 React + TypeScript 和 `bun build`；不要引入 Vite。以 Safari 为首要适配目标，并延续现有暖白、石墨、松柏绿与朱砂点缀的视觉风格。
- Markdown 是笔记内容的持久化来源；仅供展示的大纲、统计和标题 ID 不写入数据库。
- 优先语义化 HTML 和 ARIA；图标按钮提供 `aria-label`。全站不绘制 `outline`，不使用 HTML `title` 或悬停提示；局部滚动使用 `FloatingScrollbar`。
- 遵循现有组件和 Hook 的职责边界；不要为了拆文件而拆分。动效尊重 `prefers-reduced-motion`。
- `use-*` 文件只放 React hook；单个文件超过 250 行时，要么按职责拆分，要么登记到 `tests/workspace-module-budget.test.ts` 的存量清单，新增超限直接失败。
- Tiptap 内部维护编辑中的正文，避免每次输入都把整篇 Markdown 复制到多个 React state；处理长正文时限制中间数据并及时清理资源。
- Escape 按局部到全局退出：弹窗/子浮层 → 沉浸模式 → 大纲 → 卡片单篇编辑 → 多选。ProseMirror 的 `defaultPrevented` 不得阻断退出；输入法组合态（`isComposing` 或 `keyCode === 229`）不得触发全局退出。

## 后端与数据

- SQLite 查询使用 prepared statements，不拼接用户输入；私有 API 校验会话和资源归属，更新笔记校验 `version`，冲突返回 `409 VERSION_CONFLICT`。
- `database/schema.sql` 是当前基线，以 `PRAGMA user_version` 标记版本。空库启动时初始化；已有库只执行已登记、连续且逐步事务化的迁移。遇到未知版本、缺失迁移、迁移失败或 schema 漂移时停止启动，不猜测修复。
- `bun run db:migrate` 执行同一升级流程；`bun run db:check` 只读检查 schema，发现漂移时以非零状态退出。
- `notes_fts` 使用外部内容表并由触发器同步；不要额外复制正文。保持 `auto_vacuum=INCREMENTAL`；已有库启用时按 SQLite 要求执行 `VACUUM`。删除操作依赖空闲页复用，不在请求中强制截断数据库。
- 生产错误返回统一 JSON；详细堆栈只写服务端日志。

## 收尾检查

- 确认改动范围正确，提交中不包含 `dist/`、`data/`、`.env`、`.wrangler/` 或临时文件。
