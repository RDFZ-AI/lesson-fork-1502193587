import type { Question } from '../types'

/**
 * 站内演示题库：数学 · 指数函数与对数函数（8 题，M-DEMO-001～008）
 *
 * 硬口径 §4：题库检索到的题干与解析只作溯源印证，不整段复制入库；
 * 因此这里全部为**自编仿真题**（source.type = 'self_built'），不含任何真题原文。
 *
 * 2026-12 题库导入后：这 8 题的 ID 从 M-EXP-/M-LOG- 段迁到 M-DEMO-*，
 * 把 M-EXP-/M-LOG- 段让给讲义题库；8 张演示样本（bank/samples.ts）同步指向新 ID，
 * 判题基线（overall / primary_label）保持不变。
 */
export const BUILTIN_QUESTIONS: Question[] = [
  {
    question_id: 'M-DEMO-001',
    subject: 'math',
    topic: 'exponential',
    chapter: '指数函数',
    stem: '已知 $a=2^{0.3}$，$b=2^{0.5}$，$c=0.5^{0.3}$，则 $a,b,c$ 的大小关系是（　　）',
    stem_plain: '已知 a=2^{0.3}，b=2^{0.5}，c=0.5^{0.3}，则 a、b、c 的大小关系是（  ）',
    knowledge_points: ['指数函数的单调性', '中间量法比较大小'],
    standard_solution: {
      method: '指数函数单调性 + 中间量 1',
      nodes: [
        {
          node_id: 'n1',
          goal: '用 y=2^x 的单调性比较 a、b',
          formula: String.raw`2^{0.3}<2^{0.5}`,
          depends_on: [],
          common_errors: ['概念误用', '符号错误'],
        },
        {
          node_id: 'n2',
          goal: '以 1 为中间量定位 c',
          formula: String.raw`c=0.5^{0.3}<0.5^{0}=1`,
          depends_on: ['n1'],
          common_errors: ['概念误用', '公式误用'],
        },
        {
          node_id: 'n3',
          goal: '串联三数得结论',
          formula: String.raw`b>a>1>c`,
          depends_on: ['n1', 'n2'],
          common_errors: ['符号错误', '审题偏差'],
        },
      ],
      answer: String.raw`b>a>c`,
    },
    full_derivation: [
      { text: '因为 y=2^x 在 R 上单调递增，且 0.3<0.5，所以', latex: String.raw`2^{0.3}<2^{0.5}` },
      { text: '即 a<b；又 2^0=1，故', latex: String.raw`a>2^{0}=1` },
      { text: '对于 c：y=0.5^x 在 R 上单调递减，且 0.3>0，所以', latex: String.raw`c=0.5^{0.3}<0.5^{0}=1` },
      { text: '综上', latex: String.raw`b>a>1>c` },
    ],
    difficulty: 1,
    source: { type: 'self_built', url: null, license_note: '自编仿真题，非真题原文' },
  },
  {
    question_id: 'M-DEMO-002',
    subject: 'math',
    topic: 'exponential',
    chapter: '指数函数',
    stem: '解方程 $4^{x}-5\\cdot 2^{x}+4=0$。',
    stem_plain: '解方程 4^{x}-5·2^{x}+4=0。',
    knowledge_points: ['换元法', '一元二次方程', '指数式与对数式互化'],
    standard_solution: {
      method: '换元法（令 t=2^x）',
      nodes: [
        {
          node_id: 'n1',
          goal: '换元并交代新元范围',
          formula: String.raw`t=2^{x}>0`,
          depends_on: [],
          common_errors: ['条件遗漏', '概念误用'],
        },
        {
          node_id: 'n2',
          goal: '化为关于 t 的一元二次方程',
          formula: String.raw`t^{2}-5t+4=0`,
          depends_on: ['n1'],
          common_errors: ['公式误用'],
        },
        {
          node_id: 'n3',
          goal: '因式分解求 t 的两解',
          formula: String.raw`(t-1)(t-4)=0\Rightarrow t=1\ \text{或}\ t=4`,
          depends_on: ['n2'],
          common_errors: ['跳步', '计算失误'],
        },
        {
          node_id: 'n4',
          goal: '回代求 x，两解写全',
          formula: String.raw`x=0\ \text{或}\ x=2`,
          depends_on: ['n3'],
          common_errors: ['跳步', '条件遗漏'],
        },
      ],
      answer: String.raw`x=0\ \text{或}\ x=2`,
    },
    full_derivation: [
      { text: '令 t=2^x，由指数函数值域知 t>0。', latex: String.raw`t=2^{x}\ (t>0)` },
      { text: '原方程变为', latex: String.raw`t^{2}-5t+4=0` },
      { text: '因式分解得', latex: String.raw`(t-1)(t-4)=0\Rightarrow t=1\ \text{或}\ t=4` },
      { text: '两解都满足 t>0。回代：', latex: String.raw`2^{x}=1\Rightarrow x=0,\quad 2^{x}=4\Rightarrow x=2` },
    ],
    difficulty: 2,
    source: { type: 'self_built', url: null, license_note: '自编仿真题，非真题原文' },
  },
  {
    question_id: 'M-DEMO-003',
    subject: 'math',
    topic: 'exponential',
    chapter: '指数函数',
    stem: '函数 $y=a^{x-1}+2\\ (a>0,\\ a\\neq 1)$ 的图象恒过定点 ______。',
    stem_plain: '函数 y=a^{x-1}+2（a>0，a≠1）的图象恒过定点 ______。',
    knowledge_points: ['指数函数过定点 (0,1)', '图象平移'],
    standard_solution: {
      method: '定点法（令指数为 0）',
      nodes: [
        {
          node_id: 'n1',
          goal: '令指数部分为 0，消去 a',
          formula: String.raw`x-1=0\Rightarrow x=1`,
          depends_on: [],
          common_errors: ['概念误用'],
        },
        {
          node_id: 'n2',
          goal: '代回求纵坐标',
          formula: String.raw`y=a^{0}+2=1+2=3`,
          depends_on: ['n1'],
          common_errors: ['计算失误'],
        },
        {
          node_id: 'n3',
          goal: '写出定点坐标',
          formula: String.raw`(1,3)`,
          depends_on: ['n2'],
          common_errors: ['概念误用', '符号错误'],
        },
      ],
      answer: String.raw`(1,3)`,
    },
    full_derivation: [
      { text: 'y=a^x 恒过 (0,1)，与 a 的取值无关。', latex: String.raw`a^{0}=1` },
      { text: '令 x-1=0，即 x=1，此时指数为 0：', latex: String.raw`y=a^{0}+2=3` },
      { text: '所以图象恒过定点', latex: String.raw`(1,3)` },
    ],
    difficulty: 1,
    source: { type: 'self_built', url: null, license_note: '自编仿真题，非真题原文' },
  },
  {
    question_id: 'M-DEMO-004',
    subject: 'math',
    topic: 'exponential',
    chapter: '指数函数',
    stem: '求函数 $y=\\left(\\dfrac{1}{2}\\right)^{x^{2}-2x}$ 的值域。',
    stem_plain: '求函数 y=(1/2)^{x^{2}-2x} 的值域。',
    knowledge_points: ['复合函数值域', '配方法', '指数函数的值域'],
    standard_solution: {
      method: '换元 + 二次函数最值 + 指数函数单调性',
      nodes: [
        {
          node_id: 'n1',
          goal: '配方求指数部分的范围',
          formula: String.raw`t=x^{2}-2x=(x-1)^{2}-1\ge -1`,
          depends_on: [],
          common_errors: ['计算失误', '公式误用'],
        },
        {
          node_id: 'n2',
          goal: '判断外层函数的单调性',
          formula: String.raw`y=\left(\tfrac12\right)^{t}\ \text{在}\ \mathbb{R}\ \text{上递减}`,
          depends_on: ['n1'],
          common_errors: ['概念误用'],
        },
        {
          node_id: 'n3',
          goal: '由 t≥-1 求 y 的上界',
          formula: String.raw`y\le \left(\tfrac12\right)^{-1}=2`,
          depends_on: ['n2'],
          common_errors: ['符号错误'],
        },
        {
          node_id: 'n4',
          goal: '补回指数函数本身的值域 y>0',
          formula: String.raw`0<y\le 2`,
          depends_on: ['n3'],
          common_errors: ['条件遗漏', '概念误用'],
        },
      ],
      answer: String.raw`(0,2]`,
    },
    full_derivation: [
      { text: '设 t=x^2-2x，配方得', latex: String.raw`t=(x-1)^{2}-1\ge -1` },
      { text: '外层 y=(1/2)^t 关于 t 单调递减，t 越小 y 越大，故', latex: String.raw`y\le \left(\tfrac12\right)^{-1}=2` },
      { text: '又指数函数值恒正：', latex: String.raw`y>0` },
      { text: '所以值域为', latex: String.raw`(0,2]` },
    ],
    difficulty: 2,
    source: { type: 'self_built', url: null, license_note: '自编仿真题，非真题原文' },
  },
  {
    question_id: 'M-DEMO-005',
    subject: 'math',
    topic: 'logarithm',
    chapter: '对数函数',
    stem: '计算 $\\lg 25+\\lg 4+2^{\\log_{2}3}$。',
    stem_plain: '计算 lg25+lg4+2^{log₂3}。',
    knowledge_points: ['对数的运算性质', '对数恒等式'],
    standard_solution: {
      method: '对数运算性质 + 对数恒等式',
      nodes: [
        {
          node_id: 'n1',
          goal: '同底对数相加合并为积的对数',
          formula: String.raw`\lg 25+\lg 4=\lg(25\times 4)=\lg 100=2`,
          depends_on: [],
          common_errors: ['公式误用', '计算失误'],
        },
        {
          node_id: 'n2',
          goal: '用对数恒等式化简第二项',
          formula: String.raw`2^{\log_{2}3}=3`,
          depends_on: [],
          common_errors: ['概念误用', '公式误用'],
        },
        {
          node_id: 'n3',
          goal: '两项相加',
          formula: String.raw`2+3=5`,
          depends_on: ['n1', 'n2'],
          common_errors: ['计算失误'],
        },
      ],
      answer: '5',
    },
    full_derivation: [
      { text: '由 log_a M + log_a N = log_a(MN)：', latex: String.raw`\lg 25+\lg 4=\lg 100=2` },
      { text: '由 a^{log_a N}=N：', latex: String.raw`2^{\log_{2}3}=3` },
      { text: '所以原式', latex: String.raw`=2+3=5` },
    ],
    difficulty: 1,
    source: { type: 'self_built', url: null, license_note: '自编仿真题，非真题原文' },
  },
  {
    question_id: 'M-DEMO-006',
    subject: 'math',
    topic: 'logarithm',
    chapter: '对数函数',
    stem: '函数 $f(x)=\\log_{0.5}(x^{2}-3x+2)$ 的定义域为 ______。',
    stem_plain: '函数 f(x)=log_{0.5}(x^{2}-3x+2) 的定义域为 ______。',
    knowledge_points: ['对数的真数大于 0', '一元二次不等式'],
    standard_solution: {
      method: '真数大于 0 + 解一元二次不等式',
      nodes: [
        {
          node_id: 'n1',
          goal: '写出真数大于 0 的条件',
          formula: String.raw`x^{2}-3x+2>0`,
          depends_on: [],
          common_errors: ['条件遗漏'],
        },
        {
          node_id: 'n2',
          goal: '因式分解',
          formula: String.raw`(x-1)(x-2)>0`,
          depends_on: ['n1'],
          common_errors: ['计算失误'],
        },
        {
          node_id: 'n3',
          goal: '开口向上取两边，写解集',
          formula: String.raw`x<1\ \text{或}\ x>2`,
          depends_on: ['n2'],
          common_errors: ['符号错误', '概念误用'],
        },
      ],
      answer: String.raw`(-\infty,1)\cup(2,+\infty)`,
    },
    full_derivation: [
      { text: '对数的真数必须为正：', latex: String.raw`x^{2}-3x+2>0` },
      { text: '因式分解：', latex: String.raw`(x-1)(x-2)>0` },
      { text: '二次项系数为正，解集取两根之外：', latex: String.raw`x<1\ \text{或}\ x>2` },
      { text: '写成区间：', latex: String.raw`(-\infty,1)\cup(2,+\infty)` },
    ],
    difficulty: 1,
    source: { type: 'self_built', url: null, license_note: '自编仿真题，非真题原文' },
  },
  {
    question_id: 'M-DEMO-007',
    subject: 'math',
    topic: 'logarithm',
    chapter: '对数函数',
    stem: '已知 $\\log_{a}2=m,\\ \\log_{a}3=n$，则 $\\log_{a}12=$ ______（用 $m,n$ 表示）。',
    stem_plain: '已知 log_a2=m，log_a3=n，则 log_a12= ______（用 m、n 表示）。',
    knowledge_points: ['积的对数', '幂的对数'],
    standard_solution: {
      method: '对数运算性质（拆积、提系数）',
      nodes: [
        {
          node_id: 'n1',
          goal: '把 12 拆成 2 与 3 的幂积',
          formula: String.raw`12=2^{2}\times 3`,
          depends_on: [],
          common_errors: ['概念误用'],
        },
        {
          node_id: 'n2',
          goal: '幂的对数提系数',
          formula: String.raw`\log_{a}2^{2}=2\log_{a}2=2m`,
          depends_on: ['n1'],
          common_errors: ['公式误用', '符号错误'],
        },
        {
          node_id: 'n3',
          goal: '合并得结果',
          formula: String.raw`\log_{a}12=2m+n`,
          depends_on: ['n2'],
          common_errors: ['公式误用', '符号错误'],
        },
      ],
      answer: '2m+n',
    },
    full_derivation: [
      { text: '先拆数：', latex: String.raw`12=2^{2}\times 3` },
      { text: '积的对数等于对数的和：', latex: String.raw`\log_{a}12=\log_{a}2^{2}+\log_{a}3` },
      { text: '幂的对数把指数提到前面：', latex: String.raw`=2\log_{a}2+\log_{a}3=2m+n` },
    ],
    difficulty: 2,
    source: { type: 'self_built', url: null, license_note: '自编仿真题，非真题原文' },
  },
  {
    question_id: 'M-DEMO-008',
    subject: 'math',
    topic: 'logarithm',
    chapter: '对数函数',
    stem: '设 $a=\\log_{2}3,\\ b=\\log_{3}2,\\ c=\\log_{0.5}3$，则 $a,b,c$ 的大小关系是（　　）',
    stem_plain: '设 a=log₂3，b=log₃2，c=log_{0.5}3，则 a、b、c 的大小关系是（  ）',
    knowledge_points: ['对数函数的单调性', '中间量 0 与 1'],
    standard_solution: {
      method: '中间量法（0 与 1 分界）',
      nodes: [
        {
          node_id: 'n1',
          goal: 'a 与 1 比较',
          formula: String.raw`a=\log_{2}3>\log_{2}2=1`,
          depends_on: [],
          common_errors: ['概念误用'],
        },
        {
          node_id: 'n2',
          goal: 'b 夹在 0 与 1 之间',
          formula: String.raw`0=\log_{3}1<b=\log_{3}2<\log_{3}3=1`,
          depends_on: [],
          common_errors: ['概念误用', '计算失误'],
        },
        {
          node_id: 'n3',
          goal: 'c 与 0 比较（底数 0.5<1，函数递减）',
          formula: String.raw`c=\log_{0.5}3<\log_{0.5}1=0`,
          depends_on: [],
          common_errors: ['审题偏差', '概念误用'],
        },
        {
          node_id: 'n4',
          goal: '综合排序',
          formula: String.raw`a>b>c`,
          depends_on: ['n1', 'n2', 'n3'],
          common_errors: ['符号错误'],
        },
      ],
      answer: String.raw`a>b>c`,
    },
    full_derivation: [
      { text: '底数 2>1，函数递增：', latex: String.raw`a=\log_{2}3>\log_{2}2=1` },
      { text: '底数 3>1，且真数 2 在 1 与 3 之间：', latex: String.raw`0<b=\log_{3}2<1` },
      { text: '底数 0.5<1，函数递减，真数 3>1：', latex: String.raw`c=\log_{0.5}3<\log_{0.5}1=0` },
      { text: '所以', latex: String.raw`a>b>c` },
    ],
    difficulty: 2,
    source: { type: 'self_built', url: null, license_note: '自编仿真题，非真题原文' },
  },
]

export const BUILTIN_MAP = new Map(BUILTIN_QUESTIONS.map((q) => [q.question_id, q]))

/* -------------------------------------------------------------------------- */
/* V4：判据（pass_criteria）与反例槽（misconceptions）                         */
/* 判题只按判据逐条判；无判据的节点不判分（no_rubric）。                        */
/* -------------------------------------------------------------------------- */

const RUBRIC: Record<string, string> = {
  'M-DEMO-001#n1': '写出 2^{0.3}<2^{0.5}（或明确说明底数 2>1 时指数越大幂越大），并得 a<b',
  'M-DEMO-001#n2': '说明 0.5^{0.3}<0.5^{0}=1，从而 c<1',
  'M-DEMO-001#n3': '串联得 b>a>c，三个不等号方向都正确',
  'M-DEMO-002#n1': '设 t=2^x 且明确 t>0',
  'M-DEMO-002#n2': '原方程化为 t^2-5t+4=0',
  'M-DEMO-002#n3': '因式分解 (t-1)(t-4)=0，得到 t=1 或 t=4 两个解',
  'M-DEMO-002#n4': '两个解都回代，写出 x=0 与 x=2',
  'M-DEMO-003#n1': '令指数部分 x-1=0，得 x=1（而不是令 x=0）',
  'M-DEMO-003#n2': '代回得 y=a^{0}+2=3',
  'M-DEMO-003#n3': '写出定点坐标 (1,3)',
  'M-DEMO-004#n1': '配方得 t=(x-1)^{2}-1≥-1',
  'M-DEMO-004#n2': '指出外层 y=(1/2)^t 关于 t 递减',
  'M-DEMO-004#n3': '由 t≥-1 得 y≤2',
  'M-DEMO-004#n4': '补上指数函数值域 y>0，最终 (0,2]',
  'M-DEMO-005#n1': '合并 lg25+lg4=lg100=2',
  'M-DEMO-005#n2': '用恒等式得 2^{log_2 3}=3',
  'M-DEMO-005#n3': '求和得 5',
  'M-DEMO-006#n1': '写出真数大于 0：x^2-3x+2>0',
  'M-DEMO-006#n2': '因式分解 (x-1)(x-2)>0',
  'M-DEMO-006#n3': '开口向上取两边：x<1 或 x>2',
  'M-DEMO-007#n1': '把 12 拆成 2^2×3',
  'M-DEMO-007#n2': '用积的对数与幂的对数展开为 2log_a2+log_a3',
  'M-DEMO-007#n3': '代入得 2m+n',
  'M-DEMO-008#n1': '由底数 2>1 得 a=log_2 3>1',
  'M-DEMO-008#n2': '由 1<2<3 得 0<b=log_3 2<1',
  'M-DEMO-008#n3': '由底数 0.5<1 得 c=log_{0.5}3<0',
  'M-DEMO-008#n4': '综合排序得 a>b>c',
}

const MISCONCEPTIONS: Record<string, { id: string; claim: string }[]> = {
  'M-DEMO-001': [{ id: 'MC_IGNORE_BASE', claim: '指数大的数一定大，不用看底数' }],
  'M-DEMO-002': [{ id: 'MC_DROP_ROOT', claim: '换元后只解出一个根就够了' }],
  'M-DEMO-003': [{ id: 'MC_ANCHOR_ZERO', claim: '定点就是令 x=0 求出的点' }],
  'M-DEMO-004': [{ id: 'MC_NO_POSITIVE', claim: '值域只看到上界，忘了指数函数恒大于 0' }],
  'M-DEMO-005': [{ id: 'MC_LOG_ADD', claim: 'lg25+lg4 可以直接把真数相加得 lg29' }],
  'M-DEMO-006': [{ id: 'MC_INTERVAL', claim: '二次不等式开口向上时取两根之间' }],
  'M-DEMO-007': [{ id: 'MC_COEFF', claim: '2log_a2 可以直接写成 log_a 2 的平方系数' }],
  'M-DEMO-008': [{ id: 'MC_BASE_LT1', claim: '底数小于 1 时对数函数仍然递增' }],
}

for (const q of BUILTIN_QUESTIONS) {
  for (const n of q.standard_solution.nodes) {
    n.pass_criteria = RUBRIC[`${q.question_id}#${n.node_id}`]
  }
  const mc = MISCONCEPTIONS[q.question_id]
  if (mc && q.standard_solution.nodes[0]) {
    q.standard_solution.nodes[0].misconceptions = mc
  }
}

/* V4：变异槽（供费曼提问取数；文档要求节点可带 mutation_candidates） */
const MUTATIONS: Record<string, { op: string; from: string; to: string }[]> = {
  'M-DEMO-001#n1': [{ op: '换底数', from: '底数 2', to: '底数 0.5' }],
  'M-DEMO-001#n3': [{ op: '换数字', from: '0.3', to: '0.5' }],
  'M-DEMO-002#n1': [{ op: '换系数', from: '4^x', to: '9^x' }],
  'M-DEMO-003#n1': [{ op: '换平移', from: 'x-1', to: 'x+1' }],
  'M-DEMO-004#n1': [{ op: '换底数', from: '1/2', to: '2' }],
  'M-DEMO-005#n1': [{ op: '换底', from: 'lg', to: 'ln' }],
  'M-DEMO-006#n1': [{ op: '换常数项', from: 'x^2-3x+2', to: 'x^2-3x-2' }],
  'M-DEMO-007#n1': [{ op: '换数字', from: '12', to: '18' }],
  'M-DEMO-008#n3': [{ op: '换底数', from: '0.5', to: '2' }],
}

for (const q of BUILTIN_QUESTIONS) {
  for (const n of q.standard_solution.nodes) {
    const m = MUTATIONS[`${q.question_id}#${n.node_id}`]
    if (m) n.mutation_candidates = m
  }
}
