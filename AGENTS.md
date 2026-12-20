# AGENTS.md

## 项目

象映笔记是 Bun + TypeScript + React 的本地 Markdown 笔记应用：前端由 Bun 打包，服务端使用 `Bun.serve`，数据保存在 `bun:sqlite`。UI/UX 改动前先读 `DESIGN.md`；运行、部署、备份、MCP 与 API 细节见 `README.md`。

## 代码地图与边界

- `app/`：React 前端。`editor/` 与 `workspace/` 是独立域，互不依赖；`workspace/` 下按 `actions/`、`commands/`、`drafts/`、`notes/`、`split/`、`panels/` 分域。`core/` 放查询基础设施，`services/` 放不依赖 React 的业务逻辑，`ui/` 放跨业务共享 UI。
- `server/`：API 路由与数据库访问；`shared/`：前后端共用类型与逻辑；`tests/`：Bun 测试；`dist/`：构建产物，不手改。
- `database/schema.sql` 是 schema 基线，`PRAGMA user_version` 标记版本，迁移登记在 `server/db.ts`。
- `app/core/`、`app/services/`、`app/ui/` 不得依赖具体业务域；`shared/` 与服务端不得反向依赖前端。边界由 `bun lint` 读取的 `eslint.config.mjs` 强制，并由 `tests/import-boundaries.test.ts` 固化。

## 构建、测试与开发命令

CI 固定 Bun 1.5.0。命令以 `package.json` 的 `scripts` 和 `.github/workflows/ci.yml` 为准，不要改用其他包管理器或工具链。

```bash
bun install --frozen-lockfile  # 按 bun.lock 安装，与 CI 一致
bun run dev                    # 并行运行服务端 --hot 与前端 --watch，默认监听 127.0.0.1:3000
bun run dev:client             # 只运行前端构建 --watch 到 dist/dev-client
bun run build:client           # 只构建前端生产产物到 dist/client
bun run build:server           # 只构建服务端到 dist/server
bun run build                  # 构建前端与服务端生产产物
bun run start                  # 运行 dist/server/index.js，需先执行 bun run build
```

提交前验证按 CI 顺序执行（Docker 构建与 smoke test 只在 CI 中运行）：

```bash
bun audit
bun run format --check
bun run lint
bun run typecheck
bun run build
bun run css:budget
bun run test                   # bun test --check --parallel；CI 在独立 job 中用 UTC、Asia/Shanghai、America/Los_Angeles 三种时区各跑一次
```

- 单文件测试用 `bun test tests/<文件>.test.ts`，按用例名筛选用 `bun test -t <pattern>`。
- `bun run format` 会直接改写文件；验证时用 `bun run format --check`，不要无意中格式化无关文件。
- `bun run dev` 只在回环地址默认开启自动登录；监听局域网地址时需显式设置 `HOST`、登录凭据与 `XIANGYING_DEV_AUTO_LOGIN=true`，细节见 `scripts/dev.ts` 和 `README.md`「本机运行」。
- `db:*`、`semantic:*`、`bench:*` 等运维与基准命令见 `README.md`，此处不复制，避免两处漂移。

## 开发与提交

- 每个完成的改动集都要提交。提交标题用中文，前缀 `feat:`、`fix:`、`docs:`、`test:`、`chore:` 或 `ci:`。
- 本地不构建 Docker 镜像，由 CI 负责。提交中不要包含 `dist/`、`data/`、`.env`、`.wrangler/` 或临时文件。

## 架构约束

- 生产后端只使用标准 `Request`/`Response` 与 `Bun.serve`；不要引入 Cloudflare Worker、D1、KV、Hono、Wrangler 或 Vite。
- 保持现有多阶段 Bun 镜像与 amd64/arm64 发布流程；最终镜像不包含源码、测试、开发依赖、凭据或数据库文件。
- 登录凭据只通过运行时环境变量 `XIANGYING_USERNAME`、`XIANGYING_PASSWORD` 注入，不写入代码、镜像或日志。
- 更新笔记校验 `version`，所有版本冲突统一返回 `409 VERSION_CONFLICT`。
- 迁移必须连续、逐步事务化；未知版本、缺失迁移、迁移失败或 schema 漂移时停止启动，不猜测修复。
- `notes_fts` 使用外部内容表并由触发器同步，不复制正文；保持 `auto_vacuum=INCREMENTAL`。删除依赖空闲页复用，不在请求中截断数据库。
- 生产错误返回统一 JSON；详细堆栈只写服务端日志。

## 前端约束

- 以 Safari 为首要适配目标。Markdown 是笔记内容的持久化来源；仅供展示的大纲、统计和标题 ID 不写入数据库。工作台例外保存每篇笔记当前正文字数及近 30 天净增所需的分钟差值，不保存历史正文。
- Tiptap 内部维护编辑中的正文；不要每次输入都把整篇 Markdown 复制到多个 React state，长正文要限制中间数据并及时释放资源。
- 图标按钮提供 `aria-label`；不要用 HTML `title` 或悬停提示；局部滚动区域使用 `FloatingScrollbar`。
- Escape 从局部到全局退出：`defaultPrevented` 不得阻断应用级退出，输入法组合态（`isComposing` 或 `keyCode === 229`）不得触发全局退出；顺序与边界由 `tests/workspace-shortcuts.test.ts` 固化。

## 手动验收

- 需要真实浏览器或无障碍验收时，按 `docs/Safari-验收清单.md`、`docs/无障碍验收清单.md` 执行；单元测试不能替代这些检查。
