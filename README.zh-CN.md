# drawio-ai-lint

**终结 AI 画 draw.io 时的「连线穿框、字压线、箭尖悬空、判断框乱接边」。**

`drawio-ai-lint` 是一个面向 AI Agent（Claude Code、Cursor、Antigravity、Codex、`next-ai-draw-io`）的 **draw.io 渲染态几何布局审计器与零依赖拓扑对照工具**。它通过 Playwright 在标准 draw.io（`mxGraph`）中真实渲染 `.drawio` 文件，直接测量 **SVG 实际绘制路径与字框边界**，并输出确定性的 CI 退出码（`0` / `1` / `2`），让 AI 画完图能够自动发现问题并闭环自修。

[English README](./README.md)

---

## Before / After 实测对比

| 修复前（`examples/broken-ai-output.drawio` · 退出码 `1`） | 修复后（`examples/fixed-output.drawio` · 退出码 `0`） |
| :---: | :---: |
| ![修复前](./examples/screenshots/broken-ai-output-p1-Incoming-QC-Broken.png) | ![修复后](./examples/screenshots/fixed-output-p1-Incoming-QC-Fixed.png) |

---

## 核心能力

1. **拓扑接线对照（`diff`，零第三方依赖）**：纯 Node.js 标准库解析 `.drawio` / `<mxGraphModel>`（支持压缩与未压缩图页），对比底稿与保存后的连线端点、锚点、折点、走线样式和线标偏移，防止编辑器静默改线或丢线。
2. **渲染态几何审计（`layout`，适配标准 draw.io）**：
   - `edgeNodeCrossings`：连线穿入可见业务框内部（按真实 SVG `isPointInFill` 判断，不误报菱形/圆角空白角）
   - `edgeLabelCrossings` / `selfLabelCrossings`：他线穿线标、自身连线穿线标
   - `labelNodeOverlaps`：线标压框
   - `arrowEndpointGaps`：已绑定箭尖偏离目标外廓（普通箭头容差 7 画布单位）
   - `decisionPortIssues`：判断菱形入/出线偏离四尖端（容差 1 单位）或贴框未绑定（`unbound`）
   - `collinearOverlaps`：不同连线非共享段共线重叠目检提示
   - `--include-titles`：阶段标题、支路标题、注释冲突与箭形标题文字越界检测
3. **内置 Agent Skill 与制造行业预设**：
   - 通用闭环 Skill：[`skills/drawio-audit/SKILL.md`](./skills/drawio-audit/SKILL.md)
   - 制造 / MES 业务预设（`--preset manufacturing`）：[`skills/manufacturing-preset/SKILL.md`](./skills/manufacturing-preset/SKILL.md)
   - **完整制造业务绘图套件（V1.9）**：如需完整的制造/MES 业务流程图方法论、专属工业图库与 5 套端到端 `.drawio` 教学案例，请访问配套仓库 [manufacturing-flowchart-skill](https://github.com/JoJo-LeanDigitalization/manufacturing-flowchart-skill)。

---

## 快速开始

```bash
# 1. 零依赖运行拓扑对照
node bin/drawio-ai-lint.mjs diff examples/broken-ai-output.drawio examples/fixed-output.drawio

# 2. 运行渲染态几何审计（需 Node >= 20 与 Playwright Chromium）
npm install -D playwright
npx playwright install chromium

node bin/drawio-ai-lint.mjs layout examples/broken-ai-output.drawio   # 退出码 1（检出缺陷）
node bin/drawio-ai-lint.mjs layout examples/fixed-output.drawio       # 退出码 0（通过）
```

如需离线/内网运行，只需通过 `--url http://localhost:8080/` 指向本地部署的标准 draw.io 即可。

---

## 许可协议

MIT
