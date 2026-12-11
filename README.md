# 4×4 无二极管键阵扫描模块与扫描检修台

针对无二极管 4×4 键阵的三类故障——**没按也冒键（鬼影/串键）、抖动连报、主控忙时丢事件**——
提供一个单时钟、同步复位、可综合的 Verilog 扫描模块 `key_scan`，以及一个逐拍可视化的
网页扫描台。网页引擎与 RTL 同语义，并由 Icarus Verilog 自检 testbench、Node 随机压力测试、
Yosys 综合约束检查和 jsdom DOM 冒烟测试共同验证。

## 1. 功能规格与实现对照

| 规格 | 实现 |
| --- | --- |
| 单时钟同步复位 | 全部触发器在唯一一个 `always @(posedge clk)` 内，`rst_n` 同步生效 |
| 逐行拉低行线，每行 4 拍、末拍采列（低=闭合），16 拍一轮 | `beat_cnt[3:2]` 选行，`row_drive` 组合译出独低；`beat[1:0]==3` 时锁存 `col_sense` |
| 键号 = 行×4+列 | 采样按行写入 `raw_q[row*4 + col]` |
| 连续 3 轮读数与当前状态不同才翻转 | 每键 2 位 `deb_cnt`，第 1、2 轮累加，第 3 轮翻转并清零 |
| 两行两列四角同轮全闭合 → 四角保持原状态、不计轮数，直到矩形拆开 | `ghost_comb` 组合检测全部 2×2 矩形，命中角冻结去抖计数与状态 |
| 翻转以 按下/松开 + 键号 经 valid/ready 送出，valid 保持到握手 | 输出寄存器由最小键优先编码器驱动，`ev_valid` 在 ready 低时保持 |
| 停收时照常扫描 | ready 仅影响事件下发，扫描时序与采样完全独立 |
| 积压先报键号小的 | 16 路固定优先级仲裁，每拍从 head 重新仲裁 |
| 净状态变了报一次；往返后未变报一对 | 每键 2 位待发槽位：`NONE/ONE/TWO` 压缩同向、保留往返对 |

### 去抖时序（3 轮异读）

某键读数与当前状态不同的连续轮次记为第 1、2、3 轮：前两轮只累加 `deb_cnt`，
**第 3 轮**在轮首把 `key_state` 翻转并产生一个事件，随后计数清零。读数重新与状态一致时
计数立即清零。鬼影角在矩形存在期间既不翻转也不计数。

### 事件压缩

每键待发缓冲有三种状态：

- `NONE`：无积压；
- `ONE`：一个事件，方向记在 `pend_dir`；
- `TWO`：一对往返事件（按下 + 松开）。

新翻转入队时：同向则合并（净变化只报一次），反向则升级为一对；第三个同向/反向翻转
再按“最新净方向”收敛。停收结束后最小键先出队，保证不丢事件、不乱序。

## 2. 目录结构

```
rtl/key_scan.v          综合目标模块（单时钟、同步复位、无锁存器）
sim/tb_key_scan.v       Icarus 自检 testbench（无二极管连通分量列线模型，A/B 两场景）
sim/engine_parity.mjs   网页引擎与规格序列一致性
sim/crosscheck.mjs      引擎内部不变量与轨迹结构校验
sim/stress_test.mjs     40 组随机积压/压缩/鬼影压力测试 + 定向用例
sim/dom_smoke.mjs       jsdom 下真实页面的初始化/步进/场景/校验冒烟测试
synth/synth.ys          Yosys 综合脚本（导出 proc 级与门级两份 JSON）
scripts/check_synth.py  解析综合网表，统计锁存器数与触发器位数/分组
scripts/make_report.py  生成 web/synth_report.json
scripts/run_synth.sh    一键综合 + 约束检查 + 报告
web/                    扫描检修台（index.html / style.css / engine.js / app.js）
docker/                 Dockerfile（多阶段：容器内 Yosys 综合 → nginx 静态站点）+ compose
run_all.sh              本地一键全量验证
Makefile                与 run_all 等价的 make 目标
```

## 3. 快速开始

### 本地验证（需要 iverilog、yosys、node、python3）

```bash
./run_all.sh
# 或
make all
```

预期依次看到 Verilog 两场景 `PASS`、引擎 parity/crosscheck/stress/dom 全 `PASS`、
综合 `PASS: 0 latches, 128 FF bits <= 140`。

单独运行：

```bash
make sim      # Icarus 场景 A/B
make stress   # Node 随机压力测试
make synth    # Yosys 综合 + 锁存器/触发器检查
```

### 网页扫描台

综合报告会在 `make synth` / `run_synth.sh` 时写入 `web/synth_report.json`，
随后用任意静态服务器托管 `web/` 即可：

```bash
cd web && python3 -m http.server 8080
# 浏览器打开 http://localhost:8080
```

页面支持：

- 按轮填写 16 个键的按住区间（支持 `0-19;30-35` 多段）与全局停收区间；
- 单拍 / 单轮 / 整轮运行与复位，三个内置预设（场景 A、场景 B、鬼影演示）；
- 逐拍表显示行驱动、四根列线读数（低=闭合）、末拍采样、ready/valid/握手、
  鬼影冻结与翻转、16 键去抖状态；
- 矩阵视图区分物理按住、读闭合（含鬼影）、已确认按下、矩形冻结；
- 综合面板展示触发器分组位数、总数与锁存器数。

### Docker Compose

```bash
cd docker
docker compose up --build
# 打开 http://localhost:8080
```

镜像为多阶段构建：第一阶段在 debian 内用 Yosys 综合 `rtl/key_scan.v` 并生成
`synth_report.json`，第二阶段用 nginx 提供静态扫描台，因此容器内的综合数字与
网页展示始终来自同一份 RTL。

## 4. 无二极管矩阵建模

无二极管键阵中，闭合开关把行线与列线短接，电流可经其他闭合开关多跳绕行，产生鬼影读数。
testbench 与网页引擎都采用**连通分量（flood-fill）模型**：把 4 条行线、4 条列线视为
8 个图节点，每个闭合开关是一条边；当前拉低的行是低电平源，某列节点若经开关网络连通到
该行则读低。该模型自然复现多跳串键路径，2×2 四角全闭合即被 `ghost_comb` 识别并冻结。

## 5. 综合结果

Yosys（通用门级网表，同步复位映射为 SDFF）：

| 寄存器 | 位数 | 用途 |
| --- | --- | --- |
| `beat_cnt` | 4 | 轮内 16 拍计数 |
| `round_cnt` | 6 | 轮计数（0–63 回绕） |
| `raw_q` | 16 | 各键最近采样电平 |
| `key_state` | 16 | 去抖后键状态 |
| `deb_cnt` | 32 | 每键 2 位连续异读计数 |
| `pend_slot` | 32 | 每键 2 位压缩待发状态 |
| `pend_dir` | 16 | 每键待发方向 |
| `ev_valid/ev_kind/ev_key` | 1+1+4 | 事件输出寄存器 |
| **合计** | **128** | 预算 140，**锁存器 0** |

`row_drive`、`scan_beat`、`ghost_mask` 均为组合逻辑，不占触发器；所有组合进程
在 Yosys `PROC_DLATCH` 阶段均报告 `No latch inferred`。

## 6. 题目给定场景的验证结果

输入：键 0 第 0–19 轮按住，键 1、4 第 10–30 轮按住，键 2 第 25–30 轮按住。

- **不停收**：按0、松0、按1、按4、按2、松1、松2、松4
- **第 21–40 轮停收**：按0、松0、按1、松1、按2、松2、按4、松4

两条序列均由 `sim/tb_key_scan.v`（Verilog）和 `web/engine.js`（网页）独立复现，
断言通过；停收期间扫描不中断、无握手，恢复后积压事件按键号从小到大排空。
