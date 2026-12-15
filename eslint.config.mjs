import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default [
  {
    ignores: ["data/**", "dist/**", "node_modules/**", "scratch/**"],
  },
  {
    files: ["**/*.{ts,tsx,mjs}"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      "no-var": "error",
      "prefer-const": "error",
      "no-debugger": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  {
    files: ["tests/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  {
    files: ["app/**/*.{ts,tsx}"],
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      "react-hooks/exhaustive-deps": "error",
      "react-hooks/rules-of-hooks": "error",
    },
  },
  {
    files: ["app/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["../../server", "../../server/*", "../../server/**"],
              message: "前端代码不得依赖服务端实现。",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["app/ui/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "../workspace",
                "../workspace/*",
                "../editor",
                "../editor/*",
                "../memos",
                "../memos/*",
                "../image-export",
                "../image-export/*",
                "../core",
                "../core/*",
                "../services",
                "../services/*",
              ],
              message: "通用 UI 不得依赖具体业务模块。",
            },
            {
              group: ["../../server", "../../server/*", "../../server/**"],
              message: "前端代码不得依赖服务端实现。",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["app/editor.tsx", "app/editor/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "./workspace",
                "./workspace/*",
                "./workspace/**",
                "../workspace",
                "../workspace/*",
                "../workspace/**",
                "../../workspace",
                "../../workspace/*",
                "../../workspace/**",
                "../../../workspace",
                "../../../workspace/*",
                "../../../workspace/**",
              ],
              message: "编辑器不得依赖工作区实现。",
            },
            {
              group: [
                "../server",
                "../server/*",
                "../server/**",
                "../../server",
                "../../server/*",
                "../../server/**",
              ],
              message: "前端代码不得依赖服务端实现。",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["app/workspace.tsx", "app/workspace/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "./editor",
                "./editor/*",
                "./editor/**",
                "../editor",
                "../editor/*",
                "../editor/**",
                "../../editor",
                "../../editor/*",
                "../../editor/**",
                "../../../editor",
                "../../../editor/*",
                "../../../editor/**",
              ],
              message: "工作区不得依赖编辑器实现。",
            },
            {
              group: [
                "../server",
                "../server/*",
                "../server/**",
                "../../server",
                "../../server/*",
                "../../server/**",
              ],
              message: "前端代码不得依赖服务端实现。",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["app/memos/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["../workspace", "../workspace/*", "../workspace/**"],
              message: "随记模块不得依赖工作区实现。",
            },
            {
              group: ["../../server", "../../server/*", "../../server/**"],
              message: "前端代码不得依赖服务端实现。",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["app/services/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["react", "react-dom", "react/*", "react-dom/*", "lucide-react"],
              message: "服务层不得依赖 React 或界面组件。",
            },
            {
              group: [
                "../workspace",
                "../workspace/*",
                "../editor",
                "../editor/*",
                "../memos",
                "../memos/*",
                "../image-export",
                "../image-export/*",
                "../../server",
                "../../server/*",
              ],
              message: "服务层不得反向依赖具体界面模块或服务端。",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["app/core/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "../workspace",
                "../workspace/*",
                "../editor",
                "../editor/*",
                "../memos",
                "../memos/*",
                "../image-export",
                "../image-export/*",
              ],
              message: "core 不得依赖具体界面模块。",
            },
            {
              group: ["../../server", "../../server/*", "../../server/**"],
              message: "前端代码不得依赖服务端实现。",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["shared/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "../app",
                "../app/*",
                "../app/**",
                "../server",
                "../server/*",
                "../server/**",
              ],
              message: "shared 只能依赖共享代码或第三方库。",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["server/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["../app", "../app/*", "../app/**"],
              message: "服务端不得依赖前端代码。",
            },
          ],
        },
      ],
    },
  },
];
